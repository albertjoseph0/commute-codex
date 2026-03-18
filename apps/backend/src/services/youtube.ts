import crypto from 'node:crypto';
import {
  YouTubeAuthCallbackResponseSchema,
  YouTubeAuthUrlResponseSchema,
  YouTubeContentResponseSchema,
  YouTubeTokenExchangeResponseSchema,
  YouTubeVideoContentItemSchema,
  type YouTubeAuthCallbackQuery,
  type YouTubeAuthCallbackResponse,
  type YouTubeAuthUrlResponse,
  type YouTubeContentQuery,
  type YouTubeContentResponse,
  type YouTubeTokenExchangeResponse,
  type YouTubeVideoContentItem
} from '@commute/contracts';
import { z } from 'zod';
import { env } from '../config/env';
import { logEvent, toPrivacySafeId, toPublicErrorMessage } from '../observability';
import { UpstreamFetchError, fetchWithTimeoutAndRetry } from '../upstream-fetch';

const YOUTUBE_API_BASE_URL = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_WATCH_BASE_URL = 'https://www.youtube.com/watch';
const YOUTUBE_OAUTH_AUTHORIZE_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const YOUTUBE_OAUTH_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const YOUTUBE_PROVIDER = 'youtube';
const YOUTUBE_SIMULATOR_SOURCE = 'search';
const AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const SIMULATOR_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';

const simulatorYouTubeItems = [
  {
    id: 'youtube:sim-commute-brief',
    provider: 'youtube',
    kind: 'video',
    externalId: 'sim-commute-brief',
    title: 'Simulator Commute Briefing',
    description: 'Deterministic simulator fixture for commute briefing.',
    canonicalUrl: 'https://www.youtube.com/watch?v=sim-commute-brief',
    videoUrl: 'https://www.youtube.com/watch?v=sim-commute-brief',
    durationSeconds: 320,
    channelName: 'Commute Codex Simulator',
    publishedAt: '2026-02-01T08:00:00.000Z',
    tags: ['simulator', 'commute'],
    hasTranscript: false
  },
  {
    id: 'youtube:sim-traffic-update',
    provider: 'youtube',
    kind: 'video',
    externalId: 'sim-traffic-update',
    title: 'Simulator Traffic Update',
    description: 'Deterministic simulator fixture for traffic update.',
    canonicalUrl: 'https://www.youtube.com/watch?v=sim-traffic-update',
    videoUrl: 'https://www.youtube.com/watch?v=sim-traffic-update',
    durationSeconds: 280,
    channelName: 'Commute Codex Simulator',
    publishedAt: '2026-02-01T07:45:00.000Z',
    tags: ['simulator', 'traffic'],
    hasTranscript: false
  }
] as const;

type YouTubeDataConfig = {
  apiKey: string;
};

type YouTubeOAuthClientType = 'web' | 'ios-pkce';

type YouTubeOAuthConfig = {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  scopes: string[];
  clientType: YouTubeOAuthClientType;
  usePkce: boolean;
};

type PendingAuthorization = {
  createdAtMs: number;
  codeVerifier?: string;
};

type StoredUserTokenState = {
  accessToken?: string;
  refreshToken?: string;
  expiresAtMs?: number;
  scopes: string[];
};

const YouTubeThumbnailSchema = z
  .object({
    url: z.string().url()
  })
  .passthrough();

const YouTubeVideoItemSchema = z
  .object({
    id: z.string().min(1),
    snippet: z
      .object({
        title: z.string().min(1),
        description: z.string().optional(),
        publishedAt: z.string().optional(),
        channelTitle: z.string().optional(),
        defaultLanguage: z.string().optional(),
        defaultAudioLanguage: z.string().optional(),
        tags: z.array(z.string()).optional(),
        thumbnails: z.record(YouTubeThumbnailSchema).optional()
      })
      .passthrough(),
    contentDetails: z
      .object({
        duration: z.string().min(1)
      })
      .passthrough()
  })
  .passthrough();

const YouTubeVideosResponseSchema = z
  .object({
    items: z.array(YouTubeVideoItemSchema).default([])
  })
  .passthrough();

const YouTubeSearchResponseSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z
              .object({
                videoId: z.string().optional()
              })
              .passthrough()
          })
          .passthrough()
      )
      .default([])
  })
  .passthrough();

const YouTubeErrorSchema = z
  .object({
    error: z
      .object({
        message: z.string().optional(),
        errors: z
          .array(
            z
              .object({
                reason: z.string().optional(),
                message: z.string().optional()
              })
              .passthrough()
          )
          .optional()
      })
      .passthrough()
  })
  .passthrough();

type YouTubeVideoItem = z.infer<typeof YouTubeVideoItemSchema>;

export class YouTubeConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YouTubeConfigurationError';
  }
}

export class YouTubeAuthStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YouTubeAuthStateError';
  }
}

export class YouTubeAuthCallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YouTubeAuthCallbackError';
  }
}

export class YouTubeRequestError extends Error {
  statusCode: number;
  upstreamStatus: number;
  reason: string;

  constructor(message: string, statusCode: number, upstreamStatus: number, reason: string) {
    super(message);
    this.name = 'YouTubeRequestError';
    this.statusCode = statusCode;
    this.upstreamStatus = upstreamStatus;
    this.reason = reason;
  }
}

const pendingAuthorizations = new Map<string, PendingAuthorization>();
const userTokenState: StoredUserTokenState = {
  scopes: []
};

const parseScopes = (scope: string | undefined): string[] => {
  if (!scope) {
    return [];
  }

  return scope
    .split(' ')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
};

const ensureSimulatorUserTokens = () => {
  userTokenState.refreshToken = 'simulator-refresh-token';
  userTokenState.accessToken = `simulator-access-${Math.random().toString(36).slice(2, 14)}`;
  userTokenState.expiresAtMs = Date.now() + 60 * 60 * 1000;
  userTokenState.scopes = parseScopes(SIMULATOR_SCOPE);
};

const cleanupExpiredPendingAuthorizations = (): void => {
  const now = Date.now();
  for (const [state, pending] of pendingAuthorizations.entries()) {
    if (now - pending.createdAtMs > AUTH_STATE_TTL_MS) {
      pendingAuthorizations.delete(state);
    }
  }
};

const toBase64Url = (input: Buffer): string =>
  input
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const createOAuthState = (): string => toBase64Url(crypto.randomBytes(32));
const createPkceCodeVerifier = (): string => toBase64Url(crypto.randomBytes(64));
const createPkceCodeChallenge = (codeVerifier: string): string =>
  toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());

const GOOGLE_CLIENT_ID_SUFFIX = '.apps.googleusercontent.com';
const GOOGLE_IOS_REDIRECT_ROUTE = ['oauth2redirect', 'google'] as const;

const tokenExpiryIso = (expiresAtMs: number | undefined): string => {
  if (!expiresAtMs) {
    return new Date().toISOString();
  }

  return new Date(expiresAtMs).toISOString();
};

const getYouTubeDataConfig = (): YouTubeDataConfig => {
  const { apiKey } = env.youtube;
  if (!apiKey) {
    throw new YouTubeConfigurationError('YouTube is not configured. Set YOUTUBE_API_KEY.');
  }

  return {
    apiKey
  };
};

const callbackRouteComponents = (uri: URL): string[] => {
  const components: string[] = [];
  if (uri.host) {
    const normalizedHost = uri.host.trim().toLowerCase();
    if (normalizedHost.length > 0) {
      components.push(normalizedHost);
    }
  }
  components.push(
    ...uri.pathname
      .split('/')
      .map((segment) => segment.trim().toLowerCase())
      .filter((segment) => segment.length > 0)
  );
  return components;
};

const normalizeUriScheme = (uri: URL): string => uri.protocol.replace(/:$/u, '').toLowerCase();

const hasGoogleIosCallbackRoute = (uri: URL): boolean => {
  const routeComponents = callbackRouteComponents(uri);
  return (
    routeComponents.length >= 2 &&
    routeComponents[0] === GOOGLE_IOS_REDIRECT_ROUTE[0] &&
    routeComponents[1] === GOOGLE_IOS_REDIRECT_ROUTE[1]
  );
};

const expectedGoogleIosScheme = (clientId: string): string | undefined => {
  if (!clientId.endsWith(GOOGLE_CLIENT_ID_SUFFIX)) {
    return undefined;
  }
  const clientPrefix = clientId.slice(0, -GOOGLE_CLIENT_ID_SUFFIX.length).trim();
  if (clientPrefix.length === 0) {
    return undefined;
  }
  return `com.googleusercontent.apps.${clientPrefix}`.toLowerCase();
};

const isHttpRedirectUri = (uri: URL): boolean => uri.protocol === 'http:' || uri.protocol === 'https:';

const getYouTubeOAuthConfig = (): YouTubeOAuthConfig => {
  const { clientId, clientSecret, redirectUri, scopes } = env.youtube;
  if (!clientId && !clientSecret && !redirectUri) {
    throw new YouTubeConfigurationError(
      'YouTube OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_REDIRECT_URI.'
    );
  }

  if (!clientId || !redirectUri) {
    throw new YouTubeConfigurationError(
      'Google OAuth is partially configured. Set GOOGLE_CLIENT_ID and GOOGLE_REDIRECT_URI together.'
    );
  }

  let parsedRedirectUri: URL;
  try {
    parsedRedirectUri = new URL(redirectUri);
  } catch (_error) {
    throw new YouTubeConfigurationError(
      'GOOGLE_REDIRECT_URI must be a valid URI. For iOS OAuth clients use com.googleusercontent.apps.<client-id-prefix>:/oauth2redirect/google.'
    );
  }

  if (isHttpRedirectUri(parsedRedirectUri)) {
    if (!clientSecret) {
      throw new YouTubeConfigurationError(
        'Google OAuth redirect URIs using http(s) require GOOGLE_CLIENT_SECRET. For iOS, use a reverse-client-id redirect URI instead.'
      );
    }

    return {
      clientId,
      clientSecret,
      redirectUri,
      scopes,
      clientType: 'web',
      usePkce: false
    };
  }

  const expectedScheme = expectedGoogleIosScheme(clientId);
  if (!expectedScheme) {
    throw new YouTubeConfigurationError(
      'GOOGLE_CLIENT_ID must be an iOS OAuth client ID ending with .apps.googleusercontent.com when using custom-scheme redirect URIs.'
    );
  }

  const redirectScheme = normalizeUriScheme(parsedRedirectUri);
  if (redirectScheme !== expectedScheme) {
    throw new YouTubeConfigurationError(
      `GOOGLE_REDIRECT_URI must use the reverse client ID scheme ${expectedScheme}:/oauth2redirect/google for iOS OAuth clients.`
    );
  }

  if (!hasGoogleIosCallbackRoute(parsedRedirectUri)) {
    throw new YouTubeConfigurationError(
      'GOOGLE_REDIRECT_URI must route to /oauth2redirect/google for iOS OAuth clients.'
    );
  }

  return {
    clientId,
    redirectUri,
    scopes,
    clientType: 'ios-pkce',
    usePkce: true
  };
};

const youtubeFetchOptions = (operation: string, retries = env.upstreamFetch.retries) => ({
  provider: YOUTUBE_PROVIDER,
  operation,
  timeoutMs: env.upstreamFetch.timeoutMs,
  retries,
  retryDelayMs: env.upstreamFetch.retryDelayMs
});

const parseYouTubeJson = (rawBody: string): unknown => {
  try {
    return JSON.parse(rawBody);
  } catch (_error) {
    throw new YouTubeRequestError('YouTube response was not valid JSON.', 502, 502, 'invalid-json');
  }
};

const parseYouTubeError = (rawBody: string): { message: string; reason: string } => {
  if (!rawBody) {
    return {
      message: 'No response body',
      reason: 'empty-response'
    };
  }

  try {
    const parsed = YouTubeErrorSchema.parse(parseYouTubeJson(rawBody));
    const firstError = parsed.error.errors?.[0];
    return {
      message: firstError?.message ?? parsed.error.message ?? rawBody.slice(0, 300),
      reason: firstError?.reason ?? 'youtube-request-failed'
    };
  } catch (_error) {
    return {
      message: rawBody.slice(0, 300),
      reason: 'youtube-request-failed'
    };
  }
};

const requestYouTubeJson = async (
  endpointPath: string,
  params: Record<string, string | number | undefined>
): Promise<unknown> => {
  const config = getYouTubeDataConfig();
  const operation = endpointPath.replace(/^\//u, '') || 'unknown-endpoint';
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      query.set(key, String(value));
    }
  }
  query.set('key', config.apiKey);

  logEvent('provider.request.start', {
    provider: YOUTUBE_PROVIDER,
    operation,
    hasQuery: typeof params.q === 'string' && params.q.trim().length > 0,
    maxResults: typeof params.maxResults === 'number' ? params.maxResults : undefined
  });

  let response: Response;
  try {
    response = await fetchWithTimeoutAndRetry(
      `${YOUTUBE_API_BASE_URL}${endpointPath}?${query.toString()}`,
      {
        headers: {
          accept: 'application/json'
        }
      },
      youtubeFetchOptions(`youtube-${operation}`)
    );
  } catch (error) {
    if (error instanceof UpstreamFetchError) {
      throw new YouTubeRequestError(
        `YouTube API request failed: ${error.message}`,
        error.reason === 'timeout' ? 504 : 502,
        502,
        error.reason === 'timeout' ? 'youtube-request-timeout' : 'youtube-request-network-error'
      );
    }

    throw error;
  }

  const rawBody = await response.text();
  logEvent('provider.request.finish', {
    provider: YOUTUBE_PROVIDER,
    operation,
    statusCode: response.status
  });

  if (!response.ok) {
    const parsedError = parseYouTubeError(rawBody);
    throw new YouTubeRequestError(
      `YouTube API request failed (${response.status}): ${toPublicErrorMessage(
        parsedError.message,
        'youtube-request-failed'
      )}`,
      502,
      response.status,
      parsedError.reason
    );
  }

  return parseYouTubeJson(rawBody);
};

const parseYouTubeTokenError = (rawBody: string): { message: string; reason: string } => {
  if (!rawBody) {
    return {
      message: 'No response body',
      reason: 'empty-response'
    };
  }

  try {
    const parsed = z
      .object({
        error: z.string().optional(),
        error_description: z.string().optional()
      })
      .passthrough()
      .parse(parseYouTubeJson(rawBody));
    return {
      message: parsed.error_description ?? parsed.error ?? rawBody.slice(0, 300),
      reason: parsed.error ?? 'youtube-token-request-failed'
    };
  } catch (_error) {
    return {
      message: rawBody.slice(0, 300),
      reason: 'youtube-token-request-failed'
    };
  }
};

const buildYouTubeAuthFailureMessage = (
  errorCode: string,
  errorDescription: string | undefined
): string => {
  const normalizedDescription = errorDescription?.trim();
  const descriptionSuffix = normalizedDescription ? `: ${normalizedDescription}` : '';
  const normalizedContext = `${errorCode} ${normalizedDescription ?? ''}`.toLowerCase();

  if (normalizedContext.includes('oauth 2.0 policy') || normalizedContext.includes('access blocked')) {
    return `YouTube authorization failed (${errorCode})${descriptionSuffix}. Verify your Google OAuth consent screen is complete, add this Google account as a test user while the app is in Testing, and enable YouTube Data API v3 in the same project.`;
  }

  if (normalizedContext.includes('redirect_uri')) {
    return `YouTube authorization failed (${errorCode})${descriptionSuffix}. GOOGLE_REDIRECT_URI must be your iOS reverse client ID redirect URI (com.googleusercontent.apps.<client-id-prefix>:/oauth2redirect/google).`;
  }

  return `YouTube authorization failed (${errorCode})${descriptionSuffix}`;
};

const requestYouTubeToken = async (body: URLSearchParams): Promise<YouTubeTokenExchangeResponse> => {
  const config = getYouTubeOAuthConfig();
  body.set('client_id', config.clientId);
  if (config.clientSecret) {
    body.set('client_secret', config.clientSecret);
  }

  const grantType = body.get('grant_type') ?? 'unknown';
  logEvent('provider.request.start', {
    provider: YOUTUBE_PROVIDER,
    operation: 'token',
    grantType,
    oauthClientType: config.clientType,
    pkceEnabled: config.usePkce
  });

  let response: Response;
  try {
    response = await fetchWithTimeoutAndRetry(
      YOUTUBE_OAUTH_TOKEN_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body
      },
      youtubeFetchOptions('youtube-token-request')
    );
  } catch (error) {
    if (error instanceof UpstreamFetchError) {
      throw new YouTubeRequestError(
        `YouTube token request failed: ${error.message}`,
        error.reason === 'timeout' ? 504 : 502,
        502,
        error.reason === 'timeout' ? 'youtube-token-timeout' : 'youtube-token-network-error'
      );
    }

    throw error;
  }

  const rawBody = await response.text();
  logEvent('provider.request.finish', {
    provider: YOUTUBE_PROVIDER,
    operation: 'token',
    grantType,
    statusCode: response.status
  });

  if (!response.ok) {
    const parsedError = parseYouTubeTokenError(rawBody);
    throw new YouTubeRequestError(
      `YouTube token request failed (${response.status}): ${toPublicErrorMessage(
        parsedError.message,
        'youtube-token-request-failed'
      )}`,
      502,
      response.status,
      parsedError.reason
    );
  }

  return YouTubeTokenExchangeResponseSchema.parse(parseYouTubeJson(rawBody));
};

const storeUserTokens = (tokenResponse: YouTubeTokenExchangeResponse): void => {
  userTokenState.accessToken = tokenResponse.access_token;
  userTokenState.expiresAtMs = Date.now() + tokenResponse.expires_in * 1000;

  if (tokenResponse.scope !== undefined) {
    userTokenState.scopes = parseScopes(tokenResponse.scope);
  }

  if (tokenResponse.refresh_token) {
    userTokenState.refreshToken = tokenResponse.refresh_token;
  }
};

const parseDurationSeconds = (duration: string): number => {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/u.exec(duration);
  if (!match) {
    return 0;
  }

  const days = Number(match[1] ?? '0');
  const hours = Number(match[2] ?? '0');
  const minutes = Number(match[3] ?? '0');
  const seconds = Number(match[4] ?? '0');
  return days * 24 * 60 * 60 + hours * 60 * 60 + minutes * 60 + seconds;
};

const normalizeIsoDate = (rawDate: string | undefined): string | undefined => {
  if (!rawDate) {
    return undefined;
  }

  const dateMs = Date.parse(rawDate);
  if (Number.isNaN(dateMs)) {
    return undefined;
  }

  return new Date(dateMs).toISOString();
};

const normalizeLanguage = (language: string | undefined): string | undefined => {
  if (!language) {
    return undefined;
  }

  const normalized = language.trim();
  if (normalized.length < 2 || normalized.length > 16) {
    return undefined;
  }

  return normalized;
};

const normalizeTags = (tags: string[] | undefined): string[] => {
  if (!tags) {
    return [];
  }

  return tags
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
};

const selectThumbnailUrl = (thumbnails: Record<string, { url: string }> | undefined): string | undefined => {
  if (!thumbnails) {
    return undefined;
  }

  for (const quality of ['maxres', 'standard', 'high', 'medium', 'default']) {
    const candidate = thumbnails[quality];
    if (candidate?.url) {
      return candidate.url;
    }
  }

  for (const candidate of Object.values(thumbnails)) {
    if (candidate?.url) {
      return candidate.url;
    }
  }

  return undefined;
};

const normalizeVideoItem = (item: YouTubeVideoItem): YouTubeVideoContentItem | null => {
  const externalId = item.id.trim();
  if (!externalId) {
    return null;
  }

  const durationSeconds = parseDurationSeconds(item.contentDetails.duration);
  if (!Number.isInteger(durationSeconds) || durationSeconds <= 0) {
    return null;
  }

  const title = item.snippet.title.trim();
  if (!title) {
    return null;
  }

  const watchUrl = `${YOUTUBE_WATCH_BASE_URL}?v=${encodeURIComponent(externalId)}`;
  const description = item.snippet.description?.trim();
  const channelName = item.snippet.channelTitle?.trim();

  return YouTubeVideoContentItemSchema.parse({
    id: `youtube:${externalId}`,
    provider: 'youtube',
    kind: 'video',
    externalId,
    title,
    description: description && description.length > 0 ? description : undefined,
    thumbnailUrl: selectThumbnailUrl(item.snippet.thumbnails),
    canonicalUrl: watchUrl,
    publishedAt: normalizeIsoDate(item.snippet.publishedAt),
    language: normalizeLanguage(item.snippet.defaultAudioLanguage ?? item.snippet.defaultLanguage),
    tags: normalizeTags(item.snippet.tags),
    durationSeconds,
    videoUrl: watchUrl,
    channelName: channelName && channelName.length > 0 ? channelName : undefined,
    hasTranscript: false
  });
};

const fetchVideoIdsForQuery = async (query: string, maxResults: number): Promise<string[]> => {
  const payload = YouTubeSearchResponseSchema.parse(
    await requestYouTubeJson('/search', {
      part: 'snippet',
      type: 'video',
      q: query,
      maxResults
    })
  );

  return Array.from(
    new Set(
      payload.items
        .map((item) => item.id.videoId?.trim())
        .filter((videoId): videoId is string => Boolean(videoId && videoId.length > 0))
    )
  );
};

const fetchVideosByIds = async (videoIds: string[]): Promise<YouTubeVideoItem[]> => {
  if (videoIds.length === 0) {
    return [];
  }

  const payload = YouTubeVideosResponseSchema.parse(
    await requestYouTubeJson('/videos', {
      part: 'snippet,contentDetails',
      id: videoIds.join(','),
      maxResults: videoIds.length
    })
  );

  return payload.items;
};

const fetchMostPopularVideos = async (maxResults: number): Promise<YouTubeVideoItem[]> => {
  const payload = YouTubeVideosResponseSchema.parse(
    await requestYouTubeJson('/videos', {
      part: 'snippet,contentDetails',
      chart: 'mostPopular',
      regionCode: 'US',
      maxResults
    })
  );

  return payload.items;
};

export const createYouTubeAuthorizationUrl = (): YouTubeAuthUrlResponse => {
  if (env.simulator.enabled) {
    const state = 'simulator-state';
    const redirectUri = env.youtube.redirectUri ?? 'http://127.0.0.1:8787/auth/youtube/callback';
    const scopes = parseScopes(SIMULATOR_SCOPE);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: env.youtube.clientId ?? 'simulator-client-id',
      redirect_uri: redirectUri,
      scope: scopes.join(' '),
      state,
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent'
    });

    logEvent('provider.youtube.auth-url.generated.simulator', {
      provider: YOUTUBE_PROVIDER,
      stateRef: toPrivacySafeId(state, 'youtube-state'),
      scopesCount: scopes.length
    });

    return YouTubeAuthUrlResponseSchema.parse({
      authUrl: `${YOUTUBE_OAUTH_AUTHORIZE_ENDPOINT}?${query.toString()}`,
      state,
      redirectUri,
      scopes,
      generatedAt: new Date().toISOString()
    });
  }

  const config = getYouTubeOAuthConfig();
  cleanupExpiredPendingAuthorizations();

  const state = createOAuthState();
  const pendingAuthorization: PendingAuthorization = {
    createdAtMs: Date.now()
  };

  const query = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scopes.join(' '),
    state,
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent'
  });
  if (config.usePkce) {
    const codeVerifier = createPkceCodeVerifier();
    pendingAuthorization.codeVerifier = codeVerifier;
    query.set('code_challenge_method', 'S256');
    query.set('code_challenge', createPkceCodeChallenge(codeVerifier));
  }

  pendingAuthorizations.set(state, pendingAuthorization);

  logEvent('provider.youtube.auth-url.generated', {
    provider: YOUTUBE_PROVIDER,
    stateRef: toPrivacySafeId(state, 'youtube-state'),
    scopesCount: config.scopes.length,
    oauthClientType: config.clientType,
    pkceEnabled: config.usePkce
  });

  return YouTubeAuthUrlResponseSchema.parse({
    authUrl: `${YOUTUBE_OAUTH_AUTHORIZE_ENDPOINT}?${query.toString()}`,
    state,
    redirectUri: config.redirectUri,
    scopes: config.scopes,
    generatedAt: new Date().toISOString()
  });
};

export const handleYouTubeCallback = async (
  query: YouTubeAuthCallbackQuery
): Promise<YouTubeAuthCallbackResponse> => {
  if (env.simulator.enabled) {
    ensureSimulatorUserTokens();
    return YouTubeAuthCallbackResponseSchema.parse({
      status: 'connected',
      connectedAt: new Date().toISOString(),
      expiresAt: tokenExpiryIso(userTokenState.expiresAtMs),
      scopes: userTokenState.scopes
    });
  }

  logEvent('provider.youtube.callback.received', {
    provider: YOUTUBE_PROVIDER,
    hasCode: Boolean(query.code),
    hasState: Boolean(query.state),
    hasError: Boolean(query.error)
  });

  if (query.error) {
    throw new YouTubeAuthCallbackError(buildYouTubeAuthFailureMessage(query.error, query.error_description));
  }

  if (!query.code) {
    throw new YouTubeAuthCallbackError('YouTube callback is missing an authorization code.');
  }

  if (!query.state) {
    throw new YouTubeAuthStateError('YouTube callback is missing state.');
  }

  cleanupExpiredPendingAuthorizations();
  const pending = pendingAuthorizations.get(query.state);
  pendingAuthorizations.delete(query.state);
  if (!pending) {
    throw new YouTubeAuthStateError('YouTube callback state is invalid or expired. Generate a new auth URL.');
  }

  const config = getYouTubeOAuthConfig();
  if (config.usePkce && !pending.codeVerifier) {
    throw new YouTubeAuthStateError('YouTube callback state is missing PKCE verifier. Generate a new auth URL.');
  }

  const tokenRequestBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: query.code,
    redirect_uri: config.redirectUri
  });
  if (pending.codeVerifier) {
    tokenRequestBody.set('code_verifier', pending.codeVerifier);
  }

  const tokenResponse = await requestYouTubeToken(tokenRequestBody);

  storeUserTokens(tokenResponse);
  logEvent('provider.youtube.callback.connected', {
    provider: YOUTUBE_PROVIDER,
    scopesCount: userTokenState.scopes.length,
    expiresAt: tokenExpiryIso(userTokenState.expiresAtMs)
  });
  return YouTubeAuthCallbackResponseSchema.parse({
    status: 'connected',
    connectedAt: new Date().toISOString(),
    expiresAt: tokenExpiryIso(userTokenState.expiresAtMs),
    scopes: userTokenState.scopes
  });
};

export const fetchYouTubeContent = async (query: YouTubeContentQuery): Promise<YouTubeContentResponse> => {
  const normalizedQuery = query.q?.trim();
  const source = normalizedQuery ? 'search' : 'most-popular';
  const maxResults = query.maxResults;

  if (env.simulator.enabled) {
    const items = simulatorYouTubeItems
      .map((item) => YouTubeVideoContentItemSchema.parse(item))
      .slice(0, maxResults);

    logEvent('provider.youtube.content.fetch.simulator', {
      provider: YOUTUBE_PROVIDER,
      source: YOUTUBE_SIMULATOR_SOURCE,
      itemCount: items.length,
      hasQuery: Boolean(normalizedQuery),
      maxResults
    });

    return YouTubeContentResponseSchema.parse({
      provider: 'youtube',
      source: YOUTUBE_SIMULATOR_SOURCE,
      query: normalizedQuery,
      fetchedAt: new Date().toISOString(),
      items
    });
  }

  logEvent('provider.youtube.content.fetch.start', {
    provider: YOUTUBE_PROVIDER,
    source,
    hasQuery: Boolean(normalizedQuery),
    maxResults
  });

  const upstreamVideos = normalizedQuery
    ? await fetchVideosByIds(await fetchVideoIdsForQuery(normalizedQuery, maxResults))
    : await fetchMostPopularVideos(maxResults);

  const items = upstreamVideos
    .map((video) => normalizeVideoItem(video))
    .filter((item): item is YouTubeVideoContentItem => item !== null)
    .slice(0, maxResults);

  logEvent('provider.youtube.content.fetch.finish', {
    provider: YOUTUBE_PROVIDER,
    source,
    itemCount: items.length
  });

  return YouTubeContentResponseSchema.parse({
    provider: 'youtube',
    source,
    query: normalizedQuery,
    fetchedAt: new Date().toISOString(),
    items
  });
};
