import { randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  ArticleExtractionRequestSchema,
  CommuteSessionTransitionRequestSchema,
  RealtimeClientSecretRequestSchema,
  RealtimeRelayInterruptionRequestSchema,
  RealtimeRelaySessionCreateRequestSchema,
  RealtimeRelaySessionEventRequestSchema,
  SpotifyAuthCallbackQuerySchema,
  TodayQueueBuildRequestSchema,
  TodayQueueReadQuerySchema,
  VoiceIntentSchema,
  YouTubeAuthCallbackQuerySchema,
  YouTubeContentQuerySchema,
  type ArticleExtractionResult,
  type CommuteSessionTransitionResponse,
  type HealthResponse,
  type RealtimeClientSecretResponse,
  type RealtimeRelayInterruptionResponse,
  type RealtimeRelaySessionCreateResponse,
  type RealtimeRelaySessionEventResponse,
  type RealtimeRelaySessionReadResponse,
  type SpotifyAuthCallbackResponse,
  type SpotifyAuthUrlResponse,
  type SpotifyClientCredentialsResponse,
  type SpotifyPlaybackResponse,
  type SpotifyTokenRefreshResponse,
  type TodayQueueResponse,
  type YouTubeAuthCallbackResponse,
  type YouTubeAuthUrlResponse,
  type YouTubeContentResponse
} from '@commute/contracts';
import { ZodError } from 'zod';
import { env } from './config/env';
import { logEvent, toErrorDetails, toPublicErrorMessage } from './observability';
import { ArticleRequestError, extractArticleContent } from './services/article';
import {
  AzureRealtimeConfigurationError,
  AzureRealtimeRequestError,
  createRealtimeClientSecret,
  createRealtimeRelayAssistantOutput
} from './services/azure-realtime';
import {
  RealtimeRelayConfigurationError,
  RealtimeRelayOperationError,
  RealtimeRelaySessionNotFoundError,
  createRealtimeRelayService,
  type RealtimeRelayService
} from './services/realtime-relay';
import {
  SpotifyAuthCallbackError,
  SpotifyAuthStateError,
  SpotifyConfigurationError,
  SpotifyMissingUserTokenError,
  SpotifyRequestError,
  createSpotifyAuthorizationUrl,
  executeSpotifyPlaybackAction,
  handleSpotifyCallback,
  refreshSpotifyUserAccessToken,
  verifySpotifyClientCredentials
} from './services/spotify';
import {
  YouTubeAuthCallbackError,
  YouTubeAuthStateError,
  YouTubeConfigurationError,
  YouTubeRequestError,
  createYouTubeAuthorizationUrl,
  fetchYouTubeContent,
  handleYouTubeCallback
} from './services/youtube';
import {
  CommuteSessionNotFoundError,
  CommuteSessionTransitionError,
  TodayQueueNotFoundError,
  curationService,
  type CurationService
} from './services/curation';
import {
  IntentRouterCapabilityError,
  intentRouter,
  type IntentRouter
} from './services/intent-router';

const normalizeQueryValue = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    return value[0];
  }

  return undefined;
};

type RouteErrorContext = {
  route: string;
  requestId: string;
};

const normalizeRequestId = (value: string | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }

  return /^[a-zA-Z0-9._:-]{1,120}$/u.test(normalized) ? normalized : undefined;
};

const isPublicRoute = (req: Request): boolean => {
  if (req.method === 'OPTIONS') {
    return true;
  }

  if (req.method === 'GET' && req.path === '/health') {
    return true;
  }

  if (req.method === 'GET' && (req.path === '/spotify/callback' || req.path === '/auth/spotify/callback')) {
    return true;
  }

  if (req.method === 'GET' && (req.path === '/youtube/callback' || req.path === '/auth/youtube/callback')) {
    return true;
  }

  return false;
};

const getAuthTokenFromRequest = (req: Request): string | undefined => {
  const authorization = req.header('authorization');
  if (authorization) {
    const match = /^Bearer\s+(.+)$/iu.exec(authorization.trim());
    if (match?.[1]) {
      const token = match[1].trim();
      if (token.length > 0) {
        return token;
      }
    }
  }

  const fallbackHeader = req.header('x-commute-auth');
  if (fallbackHeader?.trim()) {
    return fallbackHeader.trim();
  }

  return undefined;
};

const isAuthTokenMatch = (providedToken: string, expectedToken: string): boolean => {
  const provided = Buffer.from(providedToken, 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) {
    return false;
  }

  return timingSafeEqual(provided, expected);
};

const getRequestId = (res: Response): string => {
  const requestId = res.locals.requestId;
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : 'unknown-request';
};

const buildErrorPayload = (
  requestId: string,
  payload: {
    error: string;
    reason?: string;
    upstreamStatus?: number;
    issues?: unknown;
  }
) => ({
  ...payload,
  error: toPublicErrorMessage(payload.error, 'Request failed.'),
  requestId
});

const logRouteError = (
  error: unknown,
  context: RouteErrorContext,
  classification: string,
  level: 'warn' | 'error' = 'warn'
) => {
  logEvent(
    'http.route.error',
    {
      route: context.route,
      requestId: context.requestId,
      classification,
      error: toErrorDetails(error)
    },
    level
  );
};

const handleSpotifyRouteError = (error: unknown, res: Response, context: RouteErrorContext) => {
  if (error instanceof SpotifyConfigurationError) {
    logRouteError(error, context, 'spotify-configuration');
    return res.status(503).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'spotify-not-configured'
      })
    );
  }

  if (error instanceof SpotifyAuthStateError || error instanceof SpotifyAuthCallbackError) {
    logRouteError(error, context, 'spotify-auth-validation');
    return res.status(400).json(
      buildErrorPayload(context.requestId, {
        error: error.message
      })
    );
  }

  if (error instanceof SpotifyMissingUserTokenError) {
    logRouteError(error, context, 'spotify-missing-user-token');
    return res.status(428).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'missing-user-token'
      })
    );
  }

  if (error instanceof SpotifyRequestError) {
    logRouteError(error, context, 'spotify-upstream');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason,
        upstreamStatus: error.upstreamStatus
      })
    );
  }

  if (error instanceof ZodError) {
    logRouteError(error, context, 'spotify-schema-mismatch');
    return res.status(502).json(
      buildErrorPayload(context.requestId, {
        error: 'Spotify response did not match expected schema.',
        issues: error.issues
      })
    );
  }

  logRouteError(error, context, 'spotify-unexpected', 'error');
  return res.status(500).json(
    buildErrorPayload(context.requestId, {
      error: 'Spotify request failed.'
    })
  );
};

const handleYouTubeRouteError = (error: unknown, res: Response, context: RouteErrorContext) => {
  if (error instanceof YouTubeConfigurationError) {
    logRouteError(error, context, 'youtube-configuration');
    return res.status(503).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'youtube-not-configured'
      })
    );
  }

  if (error instanceof YouTubeAuthStateError || error instanceof YouTubeAuthCallbackError) {
    logRouteError(error, context, 'youtube-auth-validation');
    return res.status(400).json(
      buildErrorPayload(context.requestId, {
        error: error.message
      })
    );
  }

  if (error instanceof YouTubeRequestError) {
    logRouteError(error, context, 'youtube-upstream');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason,
        upstreamStatus: error.upstreamStatus
      })
    );
  }

  if (error instanceof ZodError) {
    logRouteError(error, context, 'youtube-schema-mismatch');
    return res.status(502).json(
      buildErrorPayload(context.requestId, {
        error: 'YouTube response did not match expected schema.',
        issues: error.issues
      })
    );
  }

  logRouteError(error, context, 'youtube-unexpected', 'error');
  return res.status(500).json(
    buildErrorPayload(context.requestId, {
      error: 'YouTube request failed.'
    })
  );
};

const handleArticleRouteError = (error: unknown, res: Response, context: RouteErrorContext) => {
  if (error instanceof ArticleRequestError) {
    logRouteError(error, context, 'article-request');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason
      })
    );
  }

  if (error instanceof ZodError) {
    logRouteError(error, context, 'article-schema-mismatch');
    return res.status(502).json(
      buildErrorPayload(context.requestId, {
        error: 'Article extraction result did not match expected schema.',
        issues: error.issues
      })
    );
  }

  logRouteError(error, context, 'article-unexpected', 'error');
  return res.status(500).json(
    buildErrorPayload(context.requestId, {
      error: 'Article extraction failed.'
    })
  );
};

const handleCurationRouteError = (error: unknown, res: Response, context: RouteErrorContext) => {
  if (error instanceof TodayQueueNotFoundError) {
    logRouteError(error, context, 'curation-queue-not-found');
    return res.status(404).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'queue-not-found'
      })
    );
  }

  if (error instanceof CommuteSessionNotFoundError) {
    logRouteError(error, context, 'curation-session-not-found');
    return res.status(404).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'session-not-found'
      })
    );
  }

  if (error instanceof CommuteSessionTransitionError) {
    logRouteError(error, context, 'curation-transition');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason
      })
    );
  }

  if (error instanceof SpotifyRequestError) {
    return handleSpotifyRouteError(error, res, context);
  }

  if (error instanceof YouTubeConfigurationError) {
    return handleYouTubeRouteError(error, res, context);
  }

  if (error instanceof YouTubeRequestError) {
    return handleYouTubeRouteError(error, res, context);
  }

  if (error instanceof ZodError) {
    logRouteError(error, context, 'curation-schema-mismatch');
    return res.status(502).json(
      buildErrorPayload(context.requestId, {
        error: 'Curation payload did not match expected schema.',
        issues: error.issues
      })
    );
  }

  logRouteError(error, context, 'curation-unexpected', 'error');
  return res.status(500).json(
    buildErrorPayload(context.requestId, {
      error: 'Curation request failed.'
    })
  );
};

const handleRealtimeRouteError = (error: unknown, res: Response, context: RouteErrorContext) => {
  if (error instanceof RealtimeRelayConfigurationError) {
    logRouteError(error, context, 'realtime-relay-configuration');
    return res.status(503).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'realtime-relay-not-configured'
      })
    );
  }

  if (error instanceof RealtimeRelaySessionNotFoundError) {
    logRouteError(error, context, 'realtime-relay-session-not-found');
    return res.status(404).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'session-not-found'
      })
    );
  }

  if (error instanceof RealtimeRelayOperationError) {
    logRouteError(error, context, 'realtime-relay-operation');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason
      })
    );
  }

  if (error instanceof AzureRealtimeConfigurationError) {
    logRouteError(error, context, 'realtime-configuration');
    return res.status(503).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: 'qa-not-configured'
      })
    );
  }

  if (error instanceof AzureRealtimeRequestError) {
    logRouteError(error, context, 'realtime-upstream');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason,
        upstreamStatus: error.upstreamStatus
      })
    );
  }

  if (error instanceof ZodError) {
    logRouteError(error, context, 'realtime-schema-mismatch');
    return res.status(502).json(
      buildErrorPayload(context.requestId, {
        error: 'Azure realtime response did not match expected schema.',
        issues: error.issues
      })
    );
  }

  logRouteError(error, context, 'realtime-unexpected', 'error');
  return res.status(500).json(
    buildErrorPayload(context.requestId, {
      error: 'Realtime request failed.'
    })
  );
};

const handleIntentRouteError = (error: unknown, res: Response, context: RouteErrorContext) => {
  if (error instanceof IntentRouterCapabilityError) {
    logRouteError(error, context, 'intent-capability');
    return res.status(error.statusCode).json(
      buildErrorPayload(context.requestId, {
        error: error.message,
        reason: error.reason
      })
    );
  }

  if (
    error instanceof SpotifyConfigurationError ||
    error instanceof SpotifyAuthStateError ||
    error instanceof SpotifyAuthCallbackError ||
    error instanceof SpotifyMissingUserTokenError ||
    error instanceof SpotifyRequestError
  ) {
    return handleSpotifyRouteError(error, res, context);
  }

  if (error instanceof ArticleRequestError) {
    return handleArticleRouteError(error, res, context);
  }

  if (
    error instanceof YouTubeConfigurationError ||
    error instanceof YouTubeAuthStateError ||
    error instanceof YouTubeAuthCallbackError ||
    error instanceof YouTubeRequestError
  ) {
    return handleYouTubeRouteError(error, res, context);
  }

  if (error instanceof AzureRealtimeConfigurationError) {
    return handleRealtimeRouteError(error, res, context);
  }

  if (error instanceof AzureRealtimeRequestError) {
    return handleRealtimeRouteError(error, res, context);
  }

  if (error instanceof ZodError) {
    logRouteError(error, context, 'intent-schema-mismatch');
    return res.status(502).json(
      buildErrorPayload(context.requestId, {
        error: 'Intent route response did not match expected schema.',
        issues: error.issues
      })
    );
  }

  logRouteError(error, context, 'intent-unexpected', 'error');
  return res.status(500).json(
    buildErrorPayload(context.requestId, {
      error: 'Intent routing failed.'
    })
  );
};

type CreateAppOptions = {
  curationService?: CurationService;
  intentRouter?: IntentRouter;
  realtimeRelayService?: RealtimeRelayService;
};

export const createApp = (options: CreateAppOptions = {}) => {
  const app = express();
  const curation = options.curationService ?? curationService;
  const router = options.intentRouter ?? intentRouter;
  const realtimeRelay =
    options.realtimeRelayService ??
    createRealtimeRelayService({
      hooks: {
        onResponseRequested: async ({ session, response }) => {
          if (session.mode !== 'live') {
            return undefined;
          }

          return createRealtimeRelayAssistantOutput({
            session,
            response
          });
        },
        onToolCallRequested: async ({ toolCall }) => {
          if (toolCall.name !== 'intent.route') {
            throw new RealtimeRelayOperationError(
              `Unsupported realtime relay tool call "${JSON.stringify(toolCall)}".`,
              400,
              'unsupported-tool-call'
            );
          }

          return router.routeIntent(toolCall.arguments.intent);
        }
      }
    });
  app.use(express.json());

  app.use((req, res, next) => {
    const requestId = normalizeRequestId(req.header('x-request-id') ?? undefined) ?? randomUUID();
    const startedAtMs = Date.now();
    res.locals.requestId = requestId;
    res.setHeader('x-request-id', requestId);

    logEvent('http.request.start', {
      requestId,
      method: req.method,
      path: req.path
    });

    res.on('finish', () => {
      logEvent('http.request.finish', {
        requestId,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAtMs
      });
    });

    next();
  });

  app.use((req, res, next) => {
    const requestId = getRequestId(res);
    if (isPublicRoute(req)) {
      return next();
    }

    const expectedToken = env.auth.token?.trim();
    if (!expectedToken) {
      logEvent(
        'auth.middleware.misconfigured',
        {
          requestId,
          method: req.method,
          path: req.path
        },
        'error'
      );
      return res.status(503).json(
        buildErrorPayload(requestId, {
          error: 'Backend authentication is not configured.',
          reason: 'auth-not-configured'
        })
      );
    }

    const providedToken = getAuthTokenFromRequest(req);
    if (!providedToken) {
      logEvent(
        'auth.request.denied',
        {
          requestId,
          method: req.method,
          path: req.path,
          reason: 'missing-token'
        },
        'warn'
      );
      return res.status(401).json(
        buildErrorPayload(requestId, {
          error: 'Authentication is required to access this endpoint.',
          reason: 'missing-token'
        })
      );
    }

    if (!isAuthTokenMatch(providedToken, expectedToken)) {
      logEvent(
        'auth.request.denied',
        {
          requestId,
          method: req.method,
          path: req.path,
          reason: 'invalid-token'
        },
        'warn'
      );
      return res.status(401).json(
        buildErrorPayload(requestId, {
          error: 'Authentication token is invalid.',
          reason: 'invalid-token'
        })
      );
    }

    logEvent('auth.request.allowed', {
      requestId,
      method: req.method,
      path: req.path
    });
    return next();
  });

  app.get('/health', (_req, res) => {
    const requestId = getRequestId(res);
    const payload: HealthResponse = {
      status: 'ok',
      service: 'backend',
      environment: env.appEnv,
      timestamp: new Date().toISOString()
    };

    logEvent('health.check', {
      requestId,
      status: payload.status,
      environment: payload.environment
    });
    res.status(200).json(payload);
  });

  app.post('/intents/route', async (req, res) => {
    const requestId = getRequestId(res);
    const intentRequest = VoiceIntentSchema.safeParse(req.body ?? {});
    if (!intentRequest.success) {
      logEvent(
        'intent.route.validation-failed',
        {
          requestId,
          issueCount: intentRequest.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid voice intent payload.',
          issues: intentRequest.error.issues
        })
      );
    }

    try {
      logEvent('intent.route.requested', {
        requestId,
        intentType: intentRequest.data.type
      });
      const payload = await router.routeIntent(intentRequest.data);
      logEvent('intent.route.completed', {
        requestId,
        route: payload.route,
        adapter: payload.adapter
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleIntentRouteError(error, res, {
        route: '/intents/route',
        requestId
      });
    }
  });

  app.post('/articles/extract', async (req, res) => {
    const requestId = getRequestId(res);
    const articleRequest = ArticleExtractionRequestSchema.safeParse(req.body ?? {});
    if (!articleRequest.success) {
      logEvent(
        'articles.extract.validation-failed',
        {
          requestId,
          issueCount: articleRequest.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid article extraction payload.',
          issues: articleRequest.error.issues
        })
      );
    }

    try {
      const payload: ArticleExtractionResult = await extractArticleContent(articleRequest.data);
      logEvent('articles.extract.completed', {
        requestId,
        sourceDomain: payload.sourceDomain,
        chunkCount: payload.narration.chunks.length
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleArticleRouteError(error, res, {
        route: '/articles/extract',
        requestId
      });
    }
  });

  app.post('/realtime/client-secret', async (req, res) => {
    const requestId = getRequestId(res);
    const requestParse = RealtimeClientSecretRequestSchema.safeParse(req.body ?? {});
    if (!requestParse.success) {
      logEvent(
        'realtime.client-secret.validation-failed',
        {
          requestId,
          issueCount: requestParse.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid realtime bootstrap payload.',
          issues: requestParse.error.issues
        })
      );
    }

    try {
      const payload: RealtimeClientSecretResponse = await createRealtimeClientSecret(requestParse.data);
      logEvent('realtime.client-secret.completed', {
        requestId,
        provider: payload.provider,
        model: payload.model
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleRealtimeRouteError(error, res, {
        route: '/realtime/client-secret',
        requestId
      });
    }
  });

  app.post('/realtime/relay/sessions', async (req, res) => {
    const requestId = getRequestId(res);
    const requestParse = RealtimeRelaySessionCreateRequestSchema.safeParse(req.body ?? {});
    if (!requestParse.success) {
      logEvent(
        'realtime.relay.session.create.validation-failed',
        {
          requestId,
          issueCount: requestParse.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid realtime relay session payload.',
          issues: requestParse.error.issues
        })
      );
    }

    try {
      const payload: RealtimeRelaySessionCreateResponse = await realtimeRelay.createSession(requestParse.data);
      logEvent('realtime.relay.session.create.completed', {
        requestId,
        sessionId: payload.session.id,
        mode: payload.session.mode
      });
      return res.status(201).json(payload);
    } catch (error) {
      return handleRealtimeRouteError(error, res, {
        route: '/realtime/relay/sessions',
        requestId
      });
    }
  });

  app.get('/realtime/relay/sessions/:sessionId', (req, res) => {
    const requestId = getRequestId(res);
    const sessionId = req.params.sessionId?.trim();
    if (!sessionId) {
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Session id path parameter is required.',
          reason: 'invalid-session-id'
        })
      );
    }

    try {
      const payload: RealtimeRelaySessionReadResponse = realtimeRelay.readSession(sessionId);
      logEvent('realtime.relay.session.read.completed', {
        requestId,
        sessionId: payload.session.id,
        pendingResponseId: payload.session.pendingResponseId
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleRealtimeRouteError(error, res, {
        route: '/realtime/relay/sessions/:sessionId',
        requestId
      });
    }
  });

  app.post('/realtime/relay/sessions/:sessionId/events', async (req, res) => {
    const requestId = getRequestId(res);
    const sessionId = req.params.sessionId?.trim();
    if (!sessionId) {
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Session id path parameter is required.',
          reason: 'invalid-session-id'
        })
      );
    }

    const requestParse = RealtimeRelaySessionEventRequestSchema.safeParse(req.body ?? {});
    if (!requestParse.success) {
      logEvent(
        'realtime.relay.event.validation-failed',
        {
          requestId,
          sessionId,
          issueCount: requestParse.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid realtime relay event payload.',
          issues: requestParse.error.issues
        })
      );
    }

    try {
      const payload: RealtimeRelaySessionEventResponse = await realtimeRelay.ingestEvent(sessionId, requestParse.data.event);
      logEvent('realtime.relay.event.completed', {
        requestId,
        sessionId,
        eventType: payload.acceptedEvent.type,
        emittedEventCount: payload.emittedEvents.length
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleRealtimeRouteError(error, res, {
        route: '/realtime/relay/sessions/:sessionId/events',
        requestId
      });
    }
  });

  app.post('/realtime/relay/sessions/:sessionId/interruption', async (req, res) => {
    const requestId = getRequestId(res);
    const sessionId = req.params.sessionId?.trim();
    if (!sessionId) {
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Session id path parameter is required.',
          reason: 'invalid-session-id'
        })
      );
    }

    const requestParse = RealtimeRelayInterruptionRequestSchema.safeParse(req.body ?? {});
    if (!requestParse.success) {
      logEvent(
        'realtime.relay.interruption.validation-failed',
        {
          requestId,
          sessionId,
          issueCount: requestParse.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid realtime relay interruption payload.',
          issues: requestParse.error.issues
        })
      );
    }

    try {
      const payload: RealtimeRelayInterruptionResponse = await realtimeRelay.interruptSession(sessionId, requestParse.data);
      logEvent('realtime.relay.interruption.completed', {
        requestId,
        sessionId,
        action: payload.action,
        interruptedResponseId: payload.interruptedResponseId
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleRealtimeRouteError(error, res, {
        route: '/realtime/relay/sessions/:sessionId/interruption',
        requestId
      });
    }
  });

  app.get('/youtube/content', async (req, res) => {
    const requestId = getRequestId(res);
    const contentQuery = YouTubeContentQuerySchema.safeParse({
      q: normalizeQueryValue(req.query.q),
      maxResults: normalizeQueryValue(req.query.maxResults)
    });
    if (!contentQuery.success) {
      logEvent(
        'youtube.content.validation-failed',
        {
          requestId,
          issueCount: contentQuery.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid YouTube content query parameters.',
          issues: contentQuery.error.issues
        })
      );
    }

    try {
      const payload: YouTubeContentResponse = await fetchYouTubeContent(contentQuery.data);
      logEvent('youtube.content.completed', {
        requestId,
        source: payload.source,
        itemCount: payload.items.length
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleYouTubeRouteError(error, res, {
        route: '/youtube/content',
        requestId
      });
    }
  });

  app.get('/youtube/auth/url', (_req, res) => {
    const requestId = getRequestId(res);
    try {
      const payload: YouTubeAuthUrlResponse = createYouTubeAuthorizationUrl();
      logEvent('youtube.auth-url.completed', {
        requestId,
        scopesCount: payload.scopes.length
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleYouTubeRouteError(error, res, {
        route: '/youtube/auth/url',
        requestId
      });
    }
  });

  const handleYouTubeCallbackRequest = async (
    req: Request,
    res: Response,
    route: '/youtube/callback' | '/auth/youtube/callback'
  ) => {
    const requestId = getRequestId(res);
    const callbackQuery = YouTubeAuthCallbackQuerySchema.safeParse({
      code: normalizeQueryValue(req.query.code),
      state: normalizeQueryValue(req.query.state),
      error: normalizeQueryValue(req.query.error),
      error_description: normalizeQueryValue(req.query.error_description)
    });
    if (!callbackQuery.success) {
      logEvent(
        'youtube.callback.validation-failed',
        {
          requestId,
          issueCount: callbackQuery.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid YouTube callback query parameters.',
          issues: callbackQuery.error.issues
        })
      );
    }

    try {
      const payload: YouTubeAuthCallbackResponse = await handleYouTubeCallback(callbackQuery.data);
      logEvent('youtube.callback.completed', {
        requestId,
        status: payload.status
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleYouTubeRouteError(error, res, {
        route,
        requestId
      });
    }
  };

  app.get('/youtube/callback', async (req, res) => {
    return handleYouTubeCallbackRequest(req, res, '/youtube/callback');
  });

  app.get('/auth/youtube/callback', async (req, res) => {
    return handleYouTubeCallbackRequest(req, res, '/auth/youtube/callback');
  });

  app.get('/spotify/auth/url', (_req, res) => {
    const requestId = getRequestId(res);
    try {
      const payload: SpotifyAuthUrlResponse = createSpotifyAuthorizationUrl();
      logEvent('spotify.auth-url.completed', {
        requestId,
        scopesCount: payload.scopes.length
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleSpotifyRouteError(error, res, {
        route: '/spotify/auth/url',
        requestId
      });
    }
  });

  const handleSpotifyCallbackRequest = async (
    req: Request,
    res: Response,
    route: '/spotify/callback' | '/auth/spotify/callback'
  ) => {
    const requestId = getRequestId(res);
    const callbackQuery = SpotifyAuthCallbackQuerySchema.safeParse({
      code: normalizeQueryValue(req.query.code),
      state: normalizeQueryValue(req.query.state),
      error: normalizeQueryValue(req.query.error),
      error_description: normalizeQueryValue(req.query.error_description)
    });
    if (!callbackQuery.success) {
      logEvent(
        'spotify.callback.validation-failed',
        {
          requestId,
          issueCount: callbackQuery.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid Spotify callback query parameters.',
          issues: callbackQuery.error.issues
        })
      );
    }

    try {
      const payload: SpotifyAuthCallbackResponse = await handleSpotifyCallback(callbackQuery.data);
      logEvent('spotify.callback.completed', {
        requestId,
        status: payload.status
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleSpotifyRouteError(error, res, {
        route,
        requestId
      });
    }
  };

  app.get('/spotify/callback', async (req, res) => {
    return handleSpotifyCallbackRequest(req, res, '/spotify/callback');
  });

  app.get('/auth/spotify/callback', async (req, res) => {
    return handleSpotifyCallbackRequest(req, res, '/auth/spotify/callback');
  });

  app.post('/spotify/tokens/client-credentials', async (_req, res) => {
    const requestId = getRequestId(res);
    try {
      const payload: SpotifyClientCredentialsResponse = await verifySpotifyClientCredentials();
      logEvent('spotify.client-credentials.completed', {
        requestId,
        status: payload.status
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleSpotifyRouteError(error, res, {
        route: '/spotify/tokens/client-credentials',
        requestId
      });
    }
  });

  app.post('/spotify/tokens/refresh', async (_req, res) => {
    const requestId = getRequestId(res);
    try {
      const payload: SpotifyTokenRefreshResponse = await refreshSpotifyUserAccessToken();
      logEvent('spotify.token-refresh.completed', {
        requestId,
        status: payload.status
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleSpotifyRouteError(error, res, {
        route: '/spotify/tokens/refresh',
        requestId
      });
    }
  });

  for (const action of ['pause', 'play', 'next'] as const) {
    app.post(`/spotify/playback/${action}`, async (_req, res) => {
      const requestId = getRequestId(res);
      try {
        const payload: SpotifyPlaybackResponse = await executeSpotifyPlaybackAction(action);
        logEvent('spotify.playback.completed', {
          requestId,
          action,
          status: payload.status
        });
        return res.status(200).json(payload);
      } catch (error) {
        return handleSpotifyRouteError(error, res, {
          route: `/spotify/playback/${action}`,
          requestId
        });
      }
    });
  }

  app.post('/curation/queue/today/build', async (req, res) => {
    const requestId = getRequestId(res);
    const queueRequest = TodayQueueBuildRequestSchema.safeParse(req.body ?? {});
    if (!queueRequest.success) {
      logEvent(
        'curation.build.validation-failed',
        {
          requestId,
          issueCount: queueRequest.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid queue build payload.',
          issues: queueRequest.error.issues
        })
      );
    }

    try {
      const payload: TodayQueueResponse = await curation.buildTodayQueue(queueRequest.data);
      logEvent('curation.build.completed', {
        requestId,
        dateKey: payload.dateKey,
        queueSize: payload.queue.length,
        sessionState: payload.session.state
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleCurationRouteError(error, res, {
        route: '/curation/queue/today/build',
        requestId
      });
    }
  });

  app.get('/curation/queue/today', (req, res) => {
    const requestId = getRequestId(res);
    const queueQuery = TodayQueueReadQuerySchema.safeParse({
      userId: normalizeQueryValue(req.query.userId),
      dateKey: normalizeQueryValue(req.query.dateKey)
    });
    if (!queueQuery.success) {
      logEvent(
        'curation.read.validation-failed',
        {
          requestId,
          issueCount: queueQuery.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid queue read query parameters.',
          issues: queueQuery.error.issues
        })
      );
    }

    try {
      const payload: TodayQueueResponse = curation.readTodayQueue(queueQuery.data);
      logEvent('curation.read.completed', {
        requestId,
        dateKey: payload.dateKey,
        queueSize: payload.queue.length
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleCurationRouteError(error, res, {
        route: '/curation/queue/today',
        requestId
      });
    }
  });

  app.post('/curation/sessions/:sessionId/transition', (req, res) => {
    const requestId = getRequestId(res);
    const transitionRequest = CommuteSessionTransitionRequestSchema.safeParse(req.body ?? {});
    if (!transitionRequest.success) {
      logEvent(
        'curation.transition.validation-failed',
        {
          requestId,
          issueCount: transitionRequest.error.issues.length
        },
        'warn'
      );
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Invalid commute session transition payload.',
          issues: transitionRequest.error.issues
        })
      );
    }

    const sessionId = req.params.sessionId?.trim();
    if (!sessionId) {
      return res.status(400).json(
        buildErrorPayload(requestId, {
          error: 'Session id path parameter is required.',
          reason: 'invalid-session-id'
        })
      );
    }

    try {
      const payload: CommuteSessionTransitionResponse = curation.transitionSession(sessionId, transitionRequest.data);
      logEvent('curation.transition.completed', {
        requestId,
        previousState: payload.previousState,
        nextState: payload.session.state
      });
      return res.status(200).json(payload);
    } catch (error) {
      return handleCurationRouteError(error, res, {
        route: '/curation/sessions/:sessionId/transition',
        requestId
      });
    }
  });

  app.use((req, res) =>
    res.status(404).json(
      buildErrorPayload(getRequestId(res), {
        error: `Route not found for ${req.method} ${req.path}.`,
        reason: 'route-not-found'
      })
    )
  );

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = getRequestId(res);
    logEvent(
      'http.unhandled.error',
      {
        requestId,
        method: req.method,
        path: req.path,
        error: toErrorDetails(error)
      },
      'error'
    );

    res.status(500).json(
      buildErrorPayload(requestId, {
        error: 'Unhandled backend error.',
        reason: 'unhandled-error'
      })
    );
  });

  return app;
};
