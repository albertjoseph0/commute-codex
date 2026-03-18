import { randomUUID } from 'node:crypto';
import {
  RealtimeRelayClientEventSchema,
  RealtimeRelayConversationTurnSchema,
  RealtimeRelayInterruptionRequestSchema,
  RealtimeRelayInterruptionResponseSchema,
  RealtimeRelayResponseSchema,
  RealtimeRelayServerEventSchema,
  RealtimeRelaySessionCreateRequestSchema,
  RealtimeRelaySessionCreateResponseSchema,
  RealtimeRelaySessionEventResponseSchema,
  RealtimeRelaySessionReadResponseSchema,
  RealtimeRelaySessionSchema,
  RealtimeRelayToolCallRequestedEventDetailsSchema,
  RealtimeRelayToolCallResultEventDetailsSchema,
  RealtimeRelayToolCallResultSchema,
  RoutedIntentResponseSchema,
  type RealtimeRelayClientEvent,
  type RealtimeRelayConversationTurn,
  type RealtimeRelayInterruptionAction,
  type RealtimeRelayInterruptionRequest,
  type RealtimeRelayInterruptionResponse,
  type RealtimeRelayResponse,
  type RealtimeRelaySession,
  type RealtimeRelaySessionCreateRequest,
  type RealtimeRelaySessionCreateResponse,
  type RealtimeRelaySessionEventResponse,
  type RealtimeRelaySessionReadResponse,
  type RealtimeRelayServerEvent,
  type RealtimeRelayServerEventType,
  type RealtimeRelayToolCall,
  type RealtimeRelayToolCallResult,
  type RoutedIntentResponse
} from '@commute/contracts';
import { env } from '../config/env';
import { logEvent, toErrorDetails, toPrivacySafeId, toPublicErrorMessage } from '../observability';

const OPENAI_V1_PATH = '/openai/v1';
const SIMULATOR_REALTIME_ENDPOINT = 'https://simulator.azure.local/openai/v1';
const SIMULATOR_REALTIME_MODEL = 'gpt-realtime-1.5-sim';

export class RealtimeRelayConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RealtimeRelayConfigurationError';
  }
}

export class RealtimeRelaySessionNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RealtimeRelaySessionNotFoundError';
  }
}

export class RealtimeRelayOperationError extends Error {
  readonly statusCode: number;
  readonly reason: string;

  constructor(message: string, statusCode: number, reason: string) {
    super(message);
    this.name = 'RealtimeRelayOperationError';
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

type RealtimeRelayProviderConfig = {
  mode: 'simulator' | 'live';
  endpoint: string;
  model: string;
};

export type RealtimeRelayResponseOrchestrationResult = {
  outputText: string;
  completedAt?: string;
};

export type RealtimeRelayHooks = {
  onResponseRequested?: (payload: {
    session: RealtimeRelaySession;
    response: RealtimeRelayResponse;
  }) => Promise<RealtimeRelayResponseOrchestrationResult | void> | RealtimeRelayResponseOrchestrationResult | void;
  onToolCallRequested?: (payload: {
    session: RealtimeRelaySession;
    responseId?: string;
    toolCallId: string;
    toolCall: RealtimeRelayToolCall;
  }) => Promise<RoutedIntentResponse> | RoutedIntentResponse;
  onInterruption?: (payload: {
    session: RealtimeRelaySession;
    action: RealtimeRelayInterruptionAction;
    interruptedResponseId?: string;
  }) => Promise<void> | void;
};

type RealtimeRelayServiceDependencies = {
  now: () => Date;
  createId: (prefix: string) => string;
  simulatorResponseDelayMs: number;
  hooks: RealtimeRelayHooks;
};

type SessionRecord = {
  session: RealtimeRelaySession;
  audioChunks: string[];
  pendingSimulatorCompletion?: NodeJS.Timeout;
};

const normalizeOpenAiV1Endpoint = (endpoint: string): string => {
  const trimmed = endpoint.replace(/\/+$/, '');
  return trimmed.endsWith(OPENAI_V1_PATH) ? trimmed : `${trimmed}${OPENAI_V1_PATH}`;
};

const resolveProviderConfig = (): RealtimeRelayProviderConfig => {
  if (env.simulator.enabled) {
    return {
      mode: 'simulator',
      endpoint: SIMULATOR_REALTIME_ENDPOINT,
      model: SIMULATOR_REALTIME_MODEL
    };
  }

  const { endpoint, apiKey, realtimeModel } = env.azureOpenAi;
  if (!endpoint || !apiKey || !realtimeModel) {
    throw new RealtimeRelayConfigurationError(
      'Azure OpenAI realtime relay is not configured. Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, and AZURE_OPENAI_DEPLOYMENT (or AZURE_OPENAI_REALTIME_MODEL), or set SIMULATOR_MODE=true for deterministic local relay flow.'
    );
  }

  return {
    mode: 'live',
    endpoint: normalizeOpenAiV1Endpoint(endpoint),
    model: realtimeModel
  };
};

const createIdFactory = (): ((prefix: string) => string) => {
  let simulatorSequence = 0;
  return (prefix: string) => {
    if (env.simulator.enabled) {
      simulatorSequence += 1;
      return `${prefix}_sim_${simulatorSequence.toString(10).padStart(6, '0')}`;
    }

    return `${prefix}_${randomUUID()}`;
  };
};

const hasOwnProperty = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

const toSessionRef = (sessionId: string): string => toPrivacySafeId(sessionId, 'relay-session');

const getLatestUserTurn = (session: RealtimeRelaySession): RealtimeRelayConversationTurn | undefined => {
  for (let index = session.conversation.length - 1; index >= 0; index -= 1) {
    const turn = session.conversation[index];
    if (turn?.role === 'user') {
      return turn;
    }
  }

  return undefined;
};

const toSimulatorResponseText = (session: RealtimeRelaySession): string => {
  const latestUserTurn = getLatestUserTurn(session);
  if (!latestUserTurn) {
    return 'Simulator response: I am ready for your next commute request.';
  }

  const normalized = latestUserTurn.text.replace(/\s+/gu, ' ').trim();
  if (!normalized) {
    return 'Simulator response: I am ready for your next commute request.';
  }

  if (latestUserTurn.modality === 'audio') {
    return `Simulator response: I heard you say "${normalized}".`;
  }

  return `Simulator response: ${normalized}`;
};

const toToolCallFailureCode = (error: unknown): string => {
  if (
    typeof error === 'object' &&
    error !== null &&
    'reason' in error &&
    typeof (error as { reason?: unknown }).reason === 'string' &&
    (error as { reason: string }).reason.trim().length > 0
  ) {
    return (error as { reason: string }).reason;
  }

  if (error instanceof Error && error.name.trim().length > 0) {
    return error.name
      .replace(/([a-z0-9])([A-Z])/gu, '$1-$2')
      .replace(/[^a-z0-9-]+/giu, '-')
      .replace(/^-+|-+$/gu, '')
      .toLowerCase();
  }

  return 'tool-call-failed';
};

const toToolCallFailureResult = (
  toolCallId: string,
  toolCall: RealtimeRelayToolCall,
  completedAt: string,
  error: unknown
): RealtimeRelayToolCallResult =>
  RealtimeRelayToolCallResultSchema.parse({
    toolCallId,
    name: toolCall.name,
    status: 'failed',
    completedAt,
    error: {
      code: toToolCallFailureCode(error),
      message: toPublicErrorMessage(
        error instanceof Error ? error.message : error,
        `Tool call "${toolCall.name}" failed.`
      )
    }
  });

const toToolCallResponseText = (result: RealtimeRelayToolCallResult): string => {
  if (result.status === 'succeeded') {
    const routedIntent = result.output.routedIntent;
    return `Tool call ${result.name} completed via ${routedIntent.adapter} for ${routedIntent.route}/${routedIntent.action}.`;
  }

  return `Tool call ${result.name} failed (${result.error.code}): ${result.error.message}`;
};

export type RealtimeRelayService = {
  createSession: (request: RealtimeRelaySessionCreateRequest) => Promise<RealtimeRelaySessionCreateResponse>;
  readSession: (sessionId: string) => RealtimeRelaySessionReadResponse;
  ingestEvent: (sessionId: string, event: RealtimeRelayClientEvent) => Promise<RealtimeRelaySessionEventResponse>;
  interruptSession: (sessionId: string, request: RealtimeRelayInterruptionRequest) => Promise<RealtimeRelayInterruptionResponse>;
};

export const createRealtimeRelayService = (
  dependencies: Partial<RealtimeRelayServiceDependencies> = {}
): RealtimeRelayService => {
  const resolvedDependencies: RealtimeRelayServiceDependencies = {
    now: dependencies.now ?? (() => new Date()),
    createId: dependencies.createId ?? createIdFactory(),
    simulatorResponseDelayMs: dependencies.simulatorResponseDelayMs ?? 120,
    hooks: {
      ...(dependencies.hooks ?? {})
    }
  };

  const sessionsById = new Map<string, SessionRecord>();

  const nowIso = (): string => resolvedDependencies.now().toISOString();

  const toServerEvent = (
    sessionId: string,
    type: RealtimeRelayServerEventType,
    emittedAt: string,
    details: Record<string, unknown> = {},
    responseId?: string
  ): RealtimeRelayServerEvent =>
    RealtimeRelayServerEventSchema.parse({
      eventId: resolvedDependencies.createId('relay_event'),
      type,
      sessionId,
      emittedAt,
      responseId,
      details
    });

  const normalizeSessionId = (sessionId: string): string => {
    const normalized = sessionId.trim();
    if (!normalized) {
      throw new RealtimeRelayOperationError('Realtime relay session id is required.', 400, 'invalid-session-id');
    }

    return normalized;
  };

  const getSessionRecord = (sessionId: string): SessionRecord => {
    const normalized = normalizeSessionId(sessionId);
    const record = sessionsById.get(normalized);
    if (!record) {
      throw new RealtimeRelaySessionNotFoundError(`Realtime relay session "${normalized}" was not found.`);
    }

    return record;
  };

  const persistSession = (record: SessionRecord): RealtimeRelaySession => {
    record.session = RealtimeRelaySessionSchema.parse(record.session);
    return record.session;
  };

  const appendConversationTurn = (
    record: SessionRecord,
    payload: {
      role: 'user' | 'assistant';
      modality: 'text' | 'audio';
      text: string;
      createdAt: string;
      sourceEventType: string;
      responseId?: string;
    }
  ): RealtimeRelayConversationTurn => {
    const nextTurn = RealtimeRelayConversationTurnSchema.parse({
      id: resolvedDependencies.createId('relay_turn'),
      role: payload.role,
      modality: payload.modality,
      text: payload.text,
      createdAt: payload.createdAt,
      sourceEventType: payload.sourceEventType,
      responseId: payload.responseId
    });

    record.session.conversation.push(nextTurn);
    record.session.updatedAt = payload.createdAt;
    return nextTurn;
  };

  const clearAudioBuffer = (record: SessionRecord, clearedAt: string): boolean => {
    const hadBufferedAudio =
      record.audioChunks.length > 0 ||
      record.session.audioBuffer.chunkCount > 0 ||
      record.session.audioBuffer.byteCount > 0;
    record.audioChunks = [];
    record.session.audioBuffer.chunkCount = 0;
    record.session.audioBuffer.byteCount = 0;
    record.session.updatedAt = clearedAt;
    return hadBufferedAudio;
  };

  const cancelPendingResponse = (
    record: SessionRecord,
    cancelledAt: string,
    requestedResponseId?: string
  ): string | undefined => {
    const targetResponseId = requestedResponseId ?? record.session.pendingResponseId;
    if (!targetResponseId) {
      return undefined;
    }

    const response = record.session.responses.find((candidate) => candidate.id === targetResponseId);
    if (!response || response.status !== 'pending') {
      return undefined;
    }

    response.status = 'cancelled';
    response.cancelledAt = cancelledAt;
    if (record.session.pendingResponseId === response.id) {
      record.session.pendingResponseId = undefined;
    }
    if (record.pendingSimulatorCompletion) {
      clearTimeout(record.pendingSimulatorCompletion);
      record.pendingSimulatorCompletion = undefined;
    }
    record.session.updatedAt = cancelledAt;
    return response.id;
  };

  const findPendingResponse = (record: SessionRecord, requestedResponseId?: string): RealtimeRelayResponse | undefined => {
    const targetResponseId = requestedResponseId ?? record.session.pendingResponseId;
    if (!targetResponseId) {
      return undefined;
    }

    const response = record.session.responses.find((candidate) => candidate.id === targetResponseId);
    if (!response || response.status !== 'pending') {
      return undefined;
    }

    return response;
  };

  const completePendingResponse = (
    record: SessionRecord,
    payload: {
      responseId: string;
      completedAt: string;
      outputText: string;
      sourceEventType: string;
    }
  ): { response: RealtimeRelayResponse; assistantTurn: RealtimeRelayConversationTurn } | undefined => {
    const response = findPendingResponse(record, payload.responseId);
    if (!response) {
      return undefined;
    }

    const normalizedOutputText = payload.outputText.trim() || 'Relay response completed.';
    response.status = 'completed';
    response.completedAt = payload.completedAt;
    response.outputText = normalizedOutputText;
    if (record.session.pendingResponseId === response.id) {
      record.session.pendingResponseId = undefined;
    }
    if (record.pendingSimulatorCompletion) {
      clearTimeout(record.pendingSimulatorCompletion);
      record.pendingSimulatorCompletion = undefined;
    }

    const assistantTurn = appendConversationTurn(record, {
      role: 'assistant',
      modality: 'text',
      text: normalizedOutputText,
      createdAt: payload.completedAt,
      sourceEventType: payload.sourceEventType,
      responseId: response.id
    });

    record.session.updatedAt = payload.completedAt;
    return {
      response,
      assistantTurn
    };
  };

  const invokeHook = async <TPayload, TResult = void>(
    hookName: keyof RealtimeRelayHooks,
    sessionId: string,
    payload: TPayload,
    options: {
      suppressErrors?: boolean;
    } = {}
  ): Promise<TResult | undefined> => {
    const hook = resolvedDependencies.hooks[hookName] as ((value: TPayload) => Promise<TResult> | TResult) | undefined;
    if (!hook) {
      return undefined;
    }

    try {
      return await hook(payload);
    } catch (error) {
      logEvent(
        'realtime.relay.hook.error',
        {
          sessionRef: toSessionRef(sessionId),
          hookName,
          error: toErrorDetails(error)
        },
        'warn'
      );
      if (options.suppressErrors) {
        return undefined;
      }
      throw error;
    }
  };

  const executeToolCall = async (
    sessionId: string,
    record: SessionRecord,
    payload: {
      responseId?: string;
      toolCallId: string;
      toolCall: RealtimeRelayToolCall;
      completedAt: string;
    }
  ): Promise<RealtimeRelayToolCallResult> => {
    const hook = resolvedDependencies.hooks.onToolCallRequested;
    if (!hook) {
      throw new RealtimeRelayOperationError(
        'Realtime relay tool bridge is not configured. Attach an onToolCallRequested hook that routes supported tool calls.',
        503,
        'relay-tool-bridge-not-configured'
      );
    }

    try {
      const hookResult = await hook({
        session: RealtimeRelaySessionSchema.parse(record.session),
        responseId: payload.responseId,
        toolCallId: payload.toolCallId,
        toolCall: payload.toolCall
      });

      if (payload.toolCall.name !== 'intent.route') {
        throw new RealtimeRelayOperationError(
          `Unsupported relay tool call "${JSON.stringify(payload.toolCall)}".`,
          400,
          'unsupported-tool-call'
        );
      }

      const routedIntent = RoutedIntentResponseSchema.parse(hookResult);
      return RealtimeRelayToolCallResultSchema.parse({
        toolCallId: payload.toolCallId,
        name: payload.toolCall.name,
        status: 'succeeded',
        completedAt: payload.completedAt,
        output: {
          routedIntent
        }
      });
    } catch (error) {
      const failedResult = toToolCallFailureResult(payload.toolCallId, payload.toolCall, payload.completedAt, error);
      logEvent(
        'realtime.relay.tool-call.failed',
        {
          sessionRef: toSessionRef(sessionId),
          toolCallId: payload.toolCallId,
          toolName: payload.toolCall.name,
          error: toErrorDetails(error)
        },
        'warn'
      );
      return failedResult;
    }
  };

  const completeSimulatorResponse = (sessionId: string, responseId: string): void => {
    const record = sessionsById.get(sessionId);
    if (!record) {
      return;
    }

    const completedAt = nowIso();
    const completion = completePendingResponse(record, {
      responseId,
      completedAt,
      outputText: toSimulatorResponseText(record.session),
      sourceEventType: 'response.create'
    });
    if (!completion) {
      return;
    }

    persistSession(record);

    logEvent('realtime.relay.response.completed', {
      sessionRef: toSessionRef(sessionId),
      responseRef: toPrivacySafeId(completion.response.id, 'relay-response'),
      assistantTurnRef: toPrivacySafeId(completion.assistantTurn.id, 'relay-turn'),
      mode: record.session.mode
    });
  };

  const createSession: RealtimeRelayService['createSession'] = async (request) => {
    const parsedRequest = RealtimeRelaySessionCreateRequestSchema.parse(request);
    if (parsedRequest.transport !== 'websocket') {
      throw new RealtimeRelayOperationError(
        'Realtime relay event orchestration currently supports transport "websocket" only. Use /realtime/client-secret for WebRTC bootstrap sessions.',
        400,
        'unsupported-transport'
      );
    }

    const providerConfig = resolveProviderConfig();
    const createdAt = nowIso();
    const session = RealtimeRelaySessionSchema.parse({
      id: resolvedDependencies.createId('relay_session'),
      provider: 'azure-openai',
      mode: providerConfig.mode,
      endpoint: providerConfig.endpoint,
      model: providerConfig.model,
      createdAt,
      updatedAt: createdAt,
      config: {
        transport: parsedRequest.transport,
        modalities: parsedRequest.modalities,
        voice: parsedRequest.voice,
        instructions: parsedRequest.instructions
      },
      audioBuffer: {
        chunkCount: 0,
        byteCount: 0
      },
      conversation: [],
      responses: [],
      metadata: parsedRequest.metadata
    });

    sessionsById.set(session.id, {
      session,
      audioChunks: []
    });

    logEvent('realtime.relay.session.created', {
      sessionRef: toSessionRef(session.id),
      mode: session.mode,
      transport: session.config.transport,
      modalities: session.config.modalities
    });

    return RealtimeRelaySessionCreateResponseSchema.parse({
      session,
      emittedEvents: [
        toServerEvent(session.id, 'session.created', createdAt, {
          mode: session.mode,
          model: session.model,
          transport: session.config.transport
        })
      ]
    });
  };

  const readSession: RealtimeRelayService['readSession'] = (sessionId) => {
    const record = getSessionRecord(sessionId);
    return RealtimeRelaySessionReadResponseSchema.parse({
      session: RealtimeRelaySessionSchema.parse(record.session)
    });
  };

  const ingestEvent: RealtimeRelayService['ingestEvent'] = async (sessionId, event) => {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const record = getSessionRecord(normalizedSessionId);
    const parsedEvent = RealtimeRelayClientEventSchema.parse(event);
    const emittedAt = nowIso();
    const emittedEvents: RealtimeRelayServerEvent[] = [];
    let toolCallResult: RealtimeRelayToolCallResult | undefined;

    switch (parsedEvent.type) {
      case 'session.update': {
        if (parsedEvent.session.modalities) {
          record.session.config.modalities = parsedEvent.session.modalities;
        }

        if (hasOwnProperty(parsedEvent.session, 'voice')) {
          record.session.config.voice = parsedEvent.session.voice ?? undefined;
        }

        if (hasOwnProperty(parsedEvent.session, 'instructions')) {
          record.session.config.instructions = parsedEvent.session.instructions ?? undefined;
        }

        record.session.updatedAt = emittedAt;
        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'session.updated', emittedAt, {
            updatedFields: Object.keys(parsedEvent.session)
          })
        );
        break;
      }
      case 'conversation.item.create': {
        const text = parsedEvent.item.content
          .map((segment) => segment.text.trim())
          .filter((segment) => segment.length > 0)
          .join('\n')
          .trim();
        if (!text) {
          throw new RealtimeRelayOperationError(
            'conversation.item.create requires at least one non-empty input_text segment.',
            400,
            'invalid-conversation-item'
          );
        }

        const turn = appendConversationTurn(record, {
          role: 'user',
          modality: 'text',
          text,
          createdAt: emittedAt,
          sourceEventType: parsedEvent.type
        });
        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'conversation.turn.created', emittedAt, {
            turnId: turn.id,
            role: turn.role,
            modality: turn.modality
          })
        );
        break;
      }
      case 'input_audio_buffer.append': {
        let byteLength = 0;
        try {
          byteLength = Buffer.from(parsedEvent.audio, 'base64').byteLength;
        } catch (_error) {
          throw new RealtimeRelayOperationError(
            'input_audio_buffer.append expects base64 audio data.',
            400,
            'invalid-audio-base64'
          );
        }

        if (byteLength <= 0) {
          byteLength = Buffer.byteLength(parsedEvent.audio, 'utf8');
        }

        record.audioChunks.push(parsedEvent.audio);
        record.session.audioBuffer.chunkCount = record.audioChunks.length;
        record.session.audioBuffer.byteCount += byteLength;
        record.session.updatedAt = emittedAt;
        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'input_audio_buffer.appended', emittedAt, {
            chunkCount: record.session.audioBuffer.chunkCount,
            byteCount: record.session.audioBuffer.byteCount
          })
        );
        break;
      }
      case 'input_audio_buffer.commit': {
        if (record.audioChunks.length === 0 && !parsedEvent.transcript) {
          throw new RealtimeRelayOperationError(
            'input_audio_buffer.commit requires buffered audio chunks or an explicit transcript.',
            409,
            'audio-buffer-empty'
          );
        }

        const transcript =
          parsedEvent.transcript ??
          `Simulated transcript from ${record.session.audioBuffer.chunkCount} chunk(s), ${record.session.audioBuffer.byteCount} byte(s).`;
        const turn = appendConversationTurn(record, {
          role: 'user',
          modality: 'audio',
          text: transcript,
          createdAt: emittedAt,
          sourceEventType: parsedEvent.type
        });

        record.audioChunks = [];
        record.session.audioBuffer.chunkCount = 0;
        record.session.audioBuffer.byteCount = 0;
        record.session.audioBuffer.lastCommittedAt = emittedAt;
        record.session.updatedAt = emittedAt;

        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'input_audio_buffer.committed', emittedAt, {
            turnId: turn.id,
            hasTranscript: Boolean(parsedEvent.transcript)
          })
        );
        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'conversation.turn.created', emittedAt, {
            turnId: turn.id,
            role: turn.role,
            modality: turn.modality
          })
        );
        break;
      }
      case 'input_audio_buffer.clear': {
        const hadBufferedAudio = clearAudioBuffer(record, emittedAt);
        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'input_audio_buffer.cleared', emittedAt, {
            hadBufferedAudio
          })
        );
        break;
      }
      case 'response.create': {
        if (record.session.pendingResponseId) {
          throw new RealtimeRelayOperationError(
            `Response "${record.session.pendingResponseId}" is still pending. Cancel it before creating another response.`,
            409,
            'response-already-pending'
          );
        }

        if (
          record.session.mode === 'live' &&
          !resolvedDependencies.hooks.onResponseRequested &&
          !resolvedDependencies.hooks.onToolCallRequested
        ) {
          throw new RealtimeRelayOperationError(
            'Live realtime relay response orchestration is not configured. Attach an onResponseRequested or onToolCallRequested hook for websocket/tool-bridge transport, or run with SIMULATOR_MODE=true.',
            503,
            'live-relay-transport-not-configured'
          );
        }

        const response = RealtimeRelayResponseSchema.parse({
          id: resolvedDependencies.createId('relay_response'),
          status: 'pending',
          createdAt: emittedAt,
          triggerEventId: parsedEvent.eventId
        });
        record.session.responses.push(response);
        record.session.pendingResponseId = response.id;
        record.session.updatedAt = emittedAt;

        emittedEvents.push(
          toServerEvent(
            normalizedSessionId,
            'response.created',
            emittedAt,
            {
              mode: record.session.mode,
              hasOverrideInstructions: Boolean(parsedEvent.response?.instructions)
            },
            response.id
          )
        );

        const responseOrchestration = await invokeHook<
          {
            session: RealtimeRelaySession;
            response: RealtimeRelayResponse;
          },
          RealtimeRelayResponseOrchestrationResult | void
        >(
          'onResponseRequested',
          normalizedSessionId,
          {
            session: RealtimeRelaySessionSchema.parse(record.session),
            response
          }
        );

        if (record.session.mode === 'simulator') {
          if (record.pendingSimulatorCompletion) {
            clearTimeout(record.pendingSimulatorCompletion);
          }
          record.pendingSimulatorCompletion = setTimeout(() => {
            try {
              completeSimulatorResponse(normalizedSessionId, response.id);
            } catch (error) {
              logEvent(
                'realtime.relay.simulator-response.error',
                {
                  sessionRef: toSessionRef(normalizedSessionId),
                  responseRef: toPrivacySafeId(response.id, 'relay-response'),
                  error: toErrorDetails(error)
                },
                'error'
              );
            }
          }, resolvedDependencies.simulatorResponseDelayMs);

          emittedEvents.push(
            toServerEvent(
              normalizedSessionId,
              'relay.notice',
              emittedAt,
              {
                message: `Simulator response completion scheduled in ${resolvedDependencies.simulatorResponseDelayMs}ms.`
              },
                response.id
              )
            );
        } else if (responseOrchestration && typeof responseOrchestration.outputText === 'string') {
          const completionTimestamp = responseOrchestration.completedAt?.trim() || nowIso();
          const completion = completePendingResponse(record, {
            responseId: response.id,
            completedAt: completionTimestamp,
            outputText: responseOrchestration.outputText,
            sourceEventType: parsedEvent.type
          });
          if (completion) {
            emittedEvents.push(
              toServerEvent(
                normalizedSessionId,
                'response.completed',
                completionTimestamp,
                {
                  sourceEventType: parsedEvent.type,
                  mode: record.session.mode,
                  orchestrator: 'onResponseRequested'
                },
                completion.response.id
              )
            );
            logEvent('realtime.relay.response.completed', {
              sessionRef: toSessionRef(normalizedSessionId),
              responseRef: toPrivacySafeId(completion.response.id, 'relay-response'),
              assistantTurnRef: toPrivacySafeId(completion.assistantTurn.id, 'relay-turn'),
              mode: record.session.mode,
              sourceEventType: parsedEvent.type
            });
          } else {
            emittedEvents.push(
              toServerEvent(
                normalizedSessionId,
                'relay.notice',
                completionTimestamp,
                {
                  message: `Live relay orchestrator produced output, but response "${response.id}" was no longer pending.`
                },
                response.id
              )
            );
          }
        } else {
          emittedEvents.push(
            toServerEvent(
              normalizedSessionId,
              'relay.notice',
              emittedAt,
                {
                  message:
                    'Live relay response is pending orchestration completion. Attach upstream transport/tool bridge handlers, or submit a tool.call event to complete this response.'
                },
                response.id
              )
            );
        }
        break;
      }
      case 'response.cancel': {
        const interruptedResponseId = cancelPendingResponse(record, emittedAt, parsedEvent.responseId);
        if (interruptedResponseId) {
          emittedEvents.push(
            toServerEvent(
              normalizedSessionId,
              'response.cancelled',
              emittedAt,
              {
                reason: 'response.cancel'
              },
              interruptedResponseId
            )
          );
        } else {
          emittedEvents.push(
            toServerEvent(normalizedSessionId, 'relay.notice', emittedAt, {
              message: 'No pending response was available to cancel.'
            })
          );
        }

        await invokeHook(
          'onInterruption',
          normalizedSessionId,
          {
            session: RealtimeRelaySessionSchema.parse(record.session),
            action: 'cancel_pending_response',
            interruptedResponseId
          },
          {
            suppressErrors: true
          }
        );
        break;
      }
      case 'tool.call': {
        const toolCallId = parsedEvent.toolCallId?.trim() || resolvedDependencies.createId('relay_tool_call');
        const targetResponseId = parsedEvent.responseId ?? record.session.pendingResponseId;
        emittedEvents.push(
          toServerEvent(
            normalizedSessionId,
            'tool.call.requested',
            emittedAt,
            RealtimeRelayToolCallRequestedEventDetailsSchema.parse({
              toolCallId,
              name: parsedEvent.toolCall.name,
              responseId: targetResponseId
            }),
            targetResponseId
          )
        );

        toolCallResult = await executeToolCall(normalizedSessionId, record, {
          responseId: targetResponseId,
          toolCallId,
          toolCall: parsedEvent.toolCall,
          completedAt: emittedAt
        });
        record.session.toolCalls.push(toolCallResult);
        record.session.updatedAt = emittedAt;

        emittedEvents.push(
          toServerEvent(
            normalizedSessionId,
            'tool.call.result',
            emittedAt,
            RealtimeRelayToolCallResultEventDetailsSchema.parse({
              result: toolCallResult
            }),
            targetResponseId
          )
        );

        logEvent('realtime.relay.tool-call.completed', {
          sessionRef: toSessionRef(normalizedSessionId),
          toolCallId,
          toolName: parsedEvent.toolCall.name,
          status: toolCallResult.status,
          responseRef: targetResponseId ? toPrivacySafeId(targetResponseId, 'relay-response') : undefined
        });

        if (targetResponseId) {
          const completion = completePendingResponse(record, {
            responseId: targetResponseId,
            completedAt: emittedAt,
            outputText: toToolCallResponseText(toolCallResult),
            sourceEventType: parsedEvent.type
          });
          if (completion) {
            emittedEvents.push(
              toServerEvent(
                normalizedSessionId,
                'response.completed',
                emittedAt,
                {
                  sourceEventType: parsedEvent.type,
                  toolCallId,
                  status: toolCallResult.status
                },
                completion.response.id
              )
            );
            logEvent('realtime.relay.response.completed', {
              sessionRef: toSessionRef(normalizedSessionId),
              responseRef: toPrivacySafeId(completion.response.id, 'relay-response'),
              assistantTurnRef: toPrivacySafeId(completion.assistantTurn.id, 'relay-turn'),
              mode: record.session.mode,
              sourceEventType: parsedEvent.type
            });
          } else {
            emittedEvents.push(
              toServerEvent(
                normalizedSessionId,
                'relay.notice',
                emittedAt,
                {
                  message: `Tool call completed but response "${targetResponseId}" was not pending.`
                },
                targetResponseId
              )
            );
          }
        }

        break;
      }
      default: {
        const exhaustive: never = parsedEvent;
        throw new RealtimeRelayOperationError(
          `Unsupported realtime relay event type: ${JSON.stringify(exhaustive)}.`,
          400,
          'unsupported-relay-event'
        );
      }
    }

    persistSession(record);

    logEvent('realtime.relay.event.ingested', {
      sessionRef: toSessionRef(normalizedSessionId),
      eventType: parsedEvent.type,
      emittedEventCount: emittedEvents.length
    });

    return RealtimeRelaySessionEventResponseSchema.parse({
      session: RealtimeRelaySessionSchema.parse(record.session),
      acceptedEvent: parsedEvent,
      emittedEvents,
      toolCallResult
    });
  };

  const interruptSession: RealtimeRelayService['interruptSession'] = async (sessionId, request) => {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const record = getSessionRecord(normalizedSessionId);
    const parsedRequest = RealtimeRelayInterruptionRequestSchema.parse(request);
    const emittedAt = nowIso();
    const emittedEvents: RealtimeRelayServerEvent[] = [];

    let interruptedResponseId: string | undefined;
    if (parsedRequest.action === 'cancel_pending_response' || parsedRequest.action === 'cancel_and_clear') {
      interruptedResponseId = cancelPendingResponse(record, emittedAt, parsedRequest.responseId);
      if (interruptedResponseId) {
        emittedEvents.push(
          toServerEvent(
            normalizedSessionId,
            'response.cancelled',
            emittedAt,
            {
              reason: parsedRequest.action
            },
            interruptedResponseId
          )
        );
      } else {
        emittedEvents.push(
          toServerEvent(normalizedSessionId, 'relay.notice', emittedAt, {
            message: 'No pending response was available to cancel.'
          })
        );
      }
    }

    let clearedAudioBuffer = false;
    if (parsedRequest.action === 'clear_audio_buffer' || parsedRequest.action === 'cancel_and_clear') {
      clearedAudioBuffer = clearAudioBuffer(record, emittedAt);
      emittedEvents.push(
        toServerEvent(normalizedSessionId, 'input_audio_buffer.cleared', emittedAt, {
          hadBufferedAudio: clearedAudioBuffer
        })
      );
    }

    persistSession(record);

    await invokeHook(
      'onInterruption',
      normalizedSessionId,
      {
        session: RealtimeRelaySessionSchema.parse(record.session),
        action: parsedRequest.action,
        interruptedResponseId
      },
      {
        suppressErrors: true
      }
    );

    logEvent('realtime.relay.interruption.applied', {
      sessionRef: toSessionRef(normalizedSessionId),
      action: parsedRequest.action,
      interruptedResponseRef: interruptedResponseId ? toPrivacySafeId(interruptedResponseId, 'relay-response') : undefined,
      clearedAudioBuffer
    });

    return RealtimeRelayInterruptionResponseSchema.parse({
      session: RealtimeRelaySessionSchema.parse(record.session),
      action: parsedRequest.action,
      interruptedResponseId,
      clearedAudioBuffer,
      emittedEvents
    });
  };

  return {
    createSession,
    readSession,
    ingestEvent,
    interruptSession
  };
};

export const realtimeRelayService = createRealtimeRelayService();
