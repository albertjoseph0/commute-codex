import {
  AzureRealtimeClientSecretRequestSchema,
  AzureRealtimeClientSecretResponseSchema,
  RealtimeClientSecretResponseSchema,
  type RealtimeClientSecretRequest,
  type RealtimeClientSecretResponse
} from '@commute/contracts';
import { z } from 'zod';
import { env } from '../config/env';
import { logEvent, toPublicErrorMessage } from '../observability';
import { UpstreamFetchError, fetchWithTimeoutAndRetry } from '../upstream-fetch';

type AzureRealtimeConfig = {
  endpoint: string;
  apiKey: string;
  realtimeModel: string;
};

export class AzureRealtimeConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AzureRealtimeConfigurationError';
  }
}

export class AzureRealtimeRequestError extends Error {
  statusCode: number;
  reason: string;
  upstreamStatus?: number;

  constructor(message: string, statusCode = 500, reason = 'azure-realtime-request-failed', upstreamStatus?: number) {
    super(message);
    this.name = 'AzureRealtimeRequestError';
    this.statusCode = statusCode;
    this.reason = reason;
    this.upstreamStatus = upstreamStatus;
  }
}

const OPENAI_V1_PATH = '/openai/v1';
const AZURE_REALTIME_PROVIDER = 'azure-openai';
const SIMULATOR_REALTIME_MODEL = 'gpt-realtime-1.5-sim';

const getAzureRealtimeConfig = (): AzureRealtimeConfig => {
  const { endpoint, apiKey, realtimeModel } = env.azureOpenAi;
  if (!endpoint || !apiKey || !realtimeModel) {
    throw new AzureRealtimeConfigurationError(
      'Azure OpenAI realtime is not configured. Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, and AZURE_OPENAI_DEPLOYMENT (or AZURE_OPENAI_REALTIME_MODEL).'
    );
  }

  return {
    endpoint,
    apiKey,
    realtimeModel
  };
};

const normalizeV1BaseUrl = (endpoint: string): string => {
  const trimmed = endpoint.replace(/\/+$/, '');
  return trimmed.endsWith(OPENAI_V1_PATH) ? trimmed : `${trimmed}${OPENAI_V1_PATH}`;
};

const parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch (_error) {
    throw new AzureRealtimeRequestError('Azure realtime response was not valid JSON.', 502, 'azure-realtime-invalid-json');
  }
};

const parseAzureErrorMessage = (rawBody: string): string => {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return 'No response body.';
  }

  try {
    const parsed = z
      .object({
        error: z
          .object({
            message: z.string().optional()
          })
          .passthrough()
          .optional(),
        message: z.string().optional()
      })
      .passthrough()
      .parse(parseJson(trimmed));

    const message = parsed.error?.message ?? parsed.message;
    if (message) {
      return toPublicErrorMessage(message, 'Azure realtime request failed.');
    }
  } catch (_error) {
    // fall through to safe truncation
  }

  return toPublicErrorMessage(trimmed, 'Azure realtime request failed.');
};

const ClientSecretValueSchema = z
  .object({
    value: z.string().min(1),
    expires_at: z.number().int().positive()
  })
  .passthrough();

const extractClientSecret = (payload: unknown): z.infer<typeof ClientSecretValueSchema> => {
  const parsed = AzureRealtimeClientSecretResponseSchema.parse(payload);
  if ('client_secret' in parsed) {
    return ClientSecretValueSchema.parse(parsed.client_secret);
  }

  return ClientSecretValueSchema.parse(parsed);
};

export const createRealtimeClientSecret = async (
  request: RealtimeClientSecretRequest
): Promise<RealtimeClientSecretResponse> => {
  if (env.simulator.enabled) {
    const issuedAt = new Date().toISOString();
    const expiresAt = Math.floor(Date.now() / 1000) + 900;
    const simulatorSecret = `sim_${Math.random().toString(36).slice(2, 18)}_${expiresAt}`;

    logEvent('provider.azure-realtime.simulator.client-secret.issued', {
      provider: AZURE_REALTIME_PROVIDER,
      model: SIMULATOR_REALTIME_MODEL,
      expiresAt
    });

    return RealtimeClientSecretResponseSchema.parse({
      provider: 'azure-openai',
      endpoint: 'https://simulator.azure.local/openai/v1',
      model: SIMULATOR_REALTIME_MODEL,
      issuedAt,
      session: {
        transport: request.transport,
        modalities: request.modalities,
        voice: request.voice
      },
      clientSecret: {
        value: simulatorSecret,
        expiresAt
      }
    });
  }

  const config = getAzureRealtimeConfig();
  const openAiV1BaseUrl = normalizeV1BaseUrl(config.endpoint);
  const upstreamPayload = AzureRealtimeClientSecretRequestSchema.parse({
    session: {
      type: 'realtime',
      model: config.realtimeModel,
      instructions: request.instructions
    }
  });

  logEvent('provider.request.start', {
    provider: AZURE_REALTIME_PROVIDER,
    operation: 'realtime-client-secret',
    transport: request.transport,
    modalities: request.modalities,
    hasInstructions: typeof request.instructions === 'string' && request.instructions.trim().length > 0
  });

  let response: Response;
  try {
    response = await fetchWithTimeoutAndRetry(
      `${openAiV1BaseUrl}/realtime/client_secrets`,
      {
        method: 'POST',
        headers: {
          'api-key': config.apiKey,
          'content-type': 'application/json'
        },
        body: JSON.stringify(upstreamPayload)
      },
      {
        provider: AZURE_REALTIME_PROVIDER,
        operation: 'azure-realtime-client-secret',
        timeoutMs: env.upstreamFetch.timeoutMs,
        retries: env.upstreamFetch.retries,
        retryDelayMs: env.upstreamFetch.retryDelayMs
      }
    );
  } catch (error) {
    if (error instanceof UpstreamFetchError) {
      throw new AzureRealtimeRequestError(
        `Azure realtime client secret request failed: ${error.message}`,
        error.reason === 'timeout' ? 504 : 502,
        error.reason === 'timeout' ? 'azure-realtime-timeout' : 'azure-realtime-network-error'
      );
    }

    throw error;
  }

  const rawBody = await response.text();
  logEvent('provider.request.finish', {
    provider: AZURE_REALTIME_PROVIDER,
    operation: 'realtime-client-secret',
    statusCode: response.status
  });

  if (!response.ok) {
    const message = parseAzureErrorMessage(rawBody);
    throw new AzureRealtimeRequestError(
      `Azure realtime client secret request failed (${response.status}): ${message}`,
      502,
      'azure-realtime-upstream-failed',
      response.status
    );
  }

  const secret = extractClientSecret(parseJson(rawBody));
  logEvent('provider.azure-realtime.client-secret.issued', {
    provider: AZURE_REALTIME_PROVIDER,
    model: config.realtimeModel,
    expiresAt: secret.expires_at
  });
  return RealtimeClientSecretResponseSchema.parse({
    provider: 'azure-openai',
    endpoint: openAiV1BaseUrl,
    model: config.realtimeModel,
    issuedAt: new Date().toISOString(),
    session: {
      transport: request.transport,
      modalities: request.modalities,
      voice: request.voice
    },
    clientSecret: {
      value: secret.value,
      expiresAt: secret.expires_at
    }
  });
};
