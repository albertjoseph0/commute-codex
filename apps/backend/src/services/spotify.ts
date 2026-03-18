import crypto from 'node:crypto';
import {
  SpotifyAudioContentItemSchema,
  SpotifyAuthCallbackResponseSchema,
  SpotifyAuthUrlResponseSchema,
  SpotifyClientCredentialsResponseSchema,
  SpotifyPlaybackResponseSchema,
  SpotifyTokenExchangeResponseSchema,
  SpotifyTokenRefreshResponseSchema,
  type SpotifyAudioContentItem,
  type SpotifyAuthCallbackQuery,
  type SpotifyAuthCallbackResponse,
  type SpotifyAuthUrlResponse,
  type SpotifyClientCredentialsResponse,
  type SpotifyPlaybackAction,
  type SpotifyPlaybackResponse,
  type SpotifyTokenExchangeResponse,
  type SpotifyTokenRefreshResponse
} from '@commute/contracts';
import { z } from 'zod';
import { env } from '../config/env';
import { logEvent, toPublicErrorMessage, toPrivacySafeId } from '../observability';
import { UpstreamFetchError, fetchWithTimeoutAndRetry } from '../upstream-fetch';

const SPOTIFY_AUTHORIZE_ENDPOINT = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE_URL = 'https://api.spotify.com/v1';
const SPOTIFY_PROVIDER = 'spotify';
const AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_REFRESH_LEEWAY_MS = 45 * 1000;
const SIMULATOR_REFRESH_TOKEN = 'simulator-refresh-token';
const SIMULATOR_SCOPE = 'user-modify-playback-state user-read-playback-state';

type SpotifyConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
};

type SpotifyPlayableKind = 'track' | 'album' | 'artist' | 'playlist';

type SpotifyTargetSource = 'uri' | 'url' | 'query';

export type SpotifyTargetedPlaybackRequest = {
  targetContentId?: string;
  query?: string;
  utterance?: string;
};

export type SpotifyResolvedPlaybackTarget = {
  provider: 'spotify';
  kind: SpotifyPlayableKind;
  source: SpotifyTargetSource;
  uri: string;
  canonicalUrl?: string;
  query?: string;
  title?: string;
  artist?: string;
};

export type SpotifyTargetedPlaybackResult = {
  result: SpotifyPlaybackResponse;
  target: SpotifyResolvedPlaybackTarget;
};

type PendingAuthorization = {
  codeVerifier: string;
  createdAtMs: number;
};

type StoredUserTokenState = {
  accessToken?: string;
  refreshToken?: string;
  expiresAtMs?: number;
  scopes: string[];
};

export class SpotifyConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpotifyConfigurationError';
  }
}

export class SpotifyAuthStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpotifyAuthStateError';
  }
}

export class SpotifyAuthCallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpotifyAuthCallbackError';
  }
}

export class SpotifyMissingUserTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpotifyMissingUserTokenError';
  }
}

export class SpotifyRequestError extends Error {
  statusCode: number;
  upstreamStatus: number;
  reason: string;

  constructor(message: string, statusCode: number, upstreamStatus: number, reason: string) {
    super(message);
    this.name = 'SpotifyRequestError';
    this.statusCode = statusCode;
    this.upstreamStatus = upstreamStatus;
    this.reason = reason;
  }
}

const pendingAuthorizations = new Map<string, PendingAuthorization>();
const userTokenState: StoredUserTokenState = {
  refreshToken: env.spotify.refreshToken,
  scopes: []
};

const simulatorSpotifyItems = [
  {
    id: 'spotify:sim-track-001',
    provider: 'spotify',
    kind: 'audio',
    externalId: 'sim-track-001',
    title: 'Simulator Morning Focus',
    durationSeconds: 205,
    artist: 'Commute Codex Simulator',
    album: 'Simulator Commute Set',
    canonicalUrl: 'https://open.spotify.com/track/sim-track-001',
    publishedAt: '2026-02-01T08:00:00.000Z',
    tags: [],
    explicit: false
  },
  {
    id: 'spotify:sim-track-002',
    provider: 'spotify',
    kind: 'audio',
    externalId: 'sim-track-002',
    title: 'Simulator Drive Pulse',
    durationSeconds: 188,
    artist: 'Commute Codex Simulator',
    album: 'Simulator Commute Set',
    canonicalUrl: 'https://open.spotify.com/track/sim-track-002',
    publishedAt: '2026-02-01T07:50:00.000Z',
    tags: [],
    explicit: false
  },
  {
    id: 'spotify:sim-track-003',
    provider: 'spotify',
    kind: 'audio',
    externalId: 'sim-track-003',
    title: 'Simulator Traffic Calm',
    durationSeconds: 224,
    artist: 'Commute Codex Simulator',
    album: 'Simulator Commute Set',
    canonicalUrl: 'https://open.spotify.com/track/sim-track-003',
    publishedAt: '2026-02-01T07:40:00.000Z',
    tags: [],
    explicit: false
  }
] as const;

const ensureSimulatorUserTokens = () => {
  userTokenState.refreshToken = SIMULATOR_REFRESH_TOKEN;
  userTokenState.accessToken = `simulator-access-${Math.random().toString(36).slice(2, 14)}`;
  userTokenState.expiresAtMs = Date.now() + 60 * 60 * 1000;
  userTokenState.scopes = parseScopes(SIMULATOR_SCOPE);
};

const getSpotifyConfig = (): SpotifyConfig => {
  const { clientId, clientSecret, redirectUri, scopes } = env.spotify;
  if (!clientId || !clientSecret || !redirectUri) {
    throw new SpotifyConfigurationError(
      'Spotify is not configured. Set SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, and SPOTIFY_REDIRECT_URI.'
    );
  }

  return {
    clientId,
    clientSecret,
    redirectUri,
    scopes
  };
};

const spotifyFetchOptions = (operation: string, retries = env.upstreamFetch.retries) => ({
  provider: SPOTIFY_PROVIDER,
  operation,
  timeoutMs: env.upstreamFetch.timeoutMs,
  retries,
  retryDelayMs: env.upstreamFetch.retryDelayMs
});

const toBase64Url = (input: Buffer): string =>
  input
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const createPkceCodeVerifier = (): string => toBase64Url(crypto.randomBytes(64));
const createPkceCodeChallenge = (codeVerifier: string): string =>
  toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
const createOAuthState = (): string => toBase64Url(crypto.randomBytes(32));

const parseScopes = (scope: string | undefined): string[] => {
  if (!scope) {
    return [];
  }

  return scope
    .split(' ')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
};

const cleanupExpiredPendingAuthorizations = (): void => {
  const now = Date.now();
  for (const [state, pending] of pendingAuthorizations.entries()) {
    if (now - pending.createdAtMs > AUTH_STATE_TTL_MS) {
      pendingAuthorizations.delete(state);
    }
  }
};

const parseSpotifyJson = (rawBody: string): unknown => {
  try {
    return JSON.parse(rawBody);
  } catch (_error) {
    throw new SpotifyRequestError('Spotify response was not valid JSON.', 502, 502, 'invalid-json');
  }
};

const parseSpotifyErrorMessage = (rawBody: string): string => {
  if (!rawBody) {
    return 'No response body';
  }

  try {
    const payload = parseSpotifyJson(rawBody);
    const parsed = z
      .object({
        error: z
          .union([
            z.string(),
            z.object({
              message: z.string().min(1)
            })
          ])
          .optional(),
        error_description: z.string().optional()
      })
      .passthrough()
      .parse(payload);

    if (parsed.error_description) {
      return parsed.error_description;
    }

    if (typeof parsed.error === 'string') {
      return parsed.error;
    }

    if (parsed.error?.message) {
      return parsed.error.message;
    }
  } catch (_error) {
    // fall through
  }

  return rawBody.slice(0, 300);
};

const SpotifyRecentlyPlayedTrackSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    duration_ms: z.number().int().positive(),
    explicit: z.boolean().optional(),
    preview_url: z.string().url().nullable().optional(),
    artists: z
      .array(
        z
          .object({
            name: z.string().min(1)
          })
          .passthrough()
      )
      .default([]),
    album: z
      .object({
        name: z.string().min(1).optional(),
        images: z
          .array(
            z
              .object({
                url: z.string().url()
              })
              .passthrough()
          )
          .default([])
      })
      .passthrough()
      .optional(),
    external_urls: z
      .object({
        spotify: z.string().url().optional()
      })
      .passthrough()
      .optional()
  })
  .passthrough();

const SpotifyRecentlyPlayedResponseSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            played_at: z.string().optional(),
            track: SpotifyRecentlyPlayedTrackSchema
          })
          .passthrough()
      )
      .default([])
  })
  .passthrough();

const SpotifySearchExternalUrlsSchema = z
  .object({
    spotify: z.string().url().optional()
  })
  .passthrough()
  .optional();

const SpotifySearchArtistSchema = z
  .object({
    name: z.string().min(1)
  })
  .passthrough();

const SpotifySearchTrackItemSchema = z
  .object({
    uri: z.string().min(1),
    name: z.string().min(1),
    artists: z.array(SpotifySearchArtistSchema).default([]),
    external_urls: SpotifySearchExternalUrlsSchema
  })
  .passthrough();

const SpotifySearchContextItemSchema = z
  .object({
    uri: z.string().min(1),
    name: z.string().min(1),
    external_urls: SpotifySearchExternalUrlsSchema
  })
  .passthrough();

const SpotifySearchResponseSchema = z
  .object({
    tracks: z
      .object({
        items: z.array(SpotifySearchTrackItemSchema).default([])
      })
      .passthrough()
      .optional(),
    albums: z
      .object({
        items: z.array(SpotifySearchContextItemSchema).default([])
      })
      .passthrough()
      .optional(),
    artists: z
      .object({
        items: z.array(SpotifySearchContextItemSchema).default([])
      })
      .passthrough()
      .optional(),
    playlists: z
      .object({
        items: z.array(SpotifySearchContextItemSchema).default([])
      })
      .passthrough()
      .optional()
  })
  .passthrough();

const requestSpotifyToken = async (body: URLSearchParams): Promise<SpotifyTokenExchangeResponse> => {
  const config = getSpotifyConfig();
  const basicAuth = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
  const grantType = body.get('grant_type') ?? 'unknown';

  logEvent('provider.request.start', {
    provider: SPOTIFY_PROVIDER,
    operation: 'token',
    grantType
  });

  let response: Response;
  try {
    response = await fetchWithTimeoutAndRetry(
      SPOTIFY_TOKEN_ENDPOINT,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${basicAuth}`,
          'content-type': 'application/x-www-form-urlencoded'
        },
        body
      },
      spotifyFetchOptions('spotify-token-request')
    );
  } catch (error) {
    if (error instanceof UpstreamFetchError) {
      throw new SpotifyRequestError(
        `Spotify token request failed: ${error.message}`,
        error.reason === 'timeout' ? 504 : 502,
        502,
        error.reason === 'timeout' ? 'spotify-token-timeout' : 'spotify-token-network-error'
      );
    }

    throw error;
  }

  const rawBody = await response.text();
  logEvent('provider.request.finish', {
    provider: SPOTIFY_PROVIDER,
    operation: 'token',
    grantType,
    statusCode: response.status
  });

  if (!response.ok) {
    const message = toPublicErrorMessage(parseSpotifyErrorMessage(rawBody), 'Spotify token request failed.');
    throw new SpotifyRequestError(
      `Spotify token request failed (${response.status}): ${message}`,
      502,
      response.status,
      'spotify-token-request-failed'
    );
  }

  return SpotifyTokenExchangeResponseSchema.parse(parseSpotifyJson(rawBody));
};

const storeUserTokens = (tokenResponse: SpotifyTokenExchangeResponse): void => {
  userTokenState.accessToken = tokenResponse.access_token;
  userTokenState.expiresAtMs = Date.now() + tokenResponse.expires_in * 1000;

  if (tokenResponse.scope !== undefined) {
    userTokenState.scopes = parseScopes(tokenResponse.scope);
  }

  if (tokenResponse.refresh_token) {
    userTokenState.refreshToken = tokenResponse.refresh_token;
  }
};

const tokenExpiryIso = (expiresAtMs: number | undefined): string => {
  if (!expiresAtMs) {
    return new Date().toISOString();
  }

  return new Date(expiresAtMs).toISOString();
};

const ensureValidUserAccessToken = async (): Promise<string> => {
  if (
    userTokenState.accessToken &&
    (!userTokenState.expiresAtMs || Date.now() < userTokenState.expiresAtMs - ACCESS_TOKEN_REFRESH_LEEWAY_MS)
  ) {
    return userTokenState.accessToken;
  }

  const refreshResult = await refreshSpotifyUserAccessToken();
  if (refreshResult.status !== 'refreshed' || !userTokenState.accessToken) {
    throw new SpotifyMissingUserTokenError(
      'No Spotify user token exists. Complete Spotify auth via /spotify/auth/url and /spotify/callback first.'
    );
  }

  return userTokenState.accessToken;
};

export const createSpotifyAuthorizationUrl = (): SpotifyAuthUrlResponse => {
  if (env.simulator.enabled) {
    const state = 'simulator-state';
    const redirectUri = env.spotify.redirectUri ?? 'http://127.0.0.1:8787/auth/spotify/callback';
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: env.spotify.clientId ?? 'simulator-client-id',
      redirect_uri: redirectUri,
      state,
      code_challenge_method: 'S256',
      code_challenge: 'simulator-code-challenge',
      scope: SIMULATOR_SCOPE
    });

    logEvent('provider.spotify.auth-url.generated.simulator', {
      provider: SPOTIFY_PROVIDER,
      stateRef: toPrivacySafeId(state, 'spotify-state'),
      scopesCount: parseScopes(SIMULATOR_SCOPE).length
    });

    return SpotifyAuthUrlResponseSchema.parse({
      authUrl: `${SPOTIFY_AUTHORIZE_ENDPOINT}?${query.toString()}`,
      state,
      redirectUri,
      codeChallengeMethod: 'S256',
      scopes: parseScopes(SIMULATOR_SCOPE),
      generatedAt: new Date().toISOString()
    });
  }

  const config = getSpotifyConfig();
  cleanupExpiredPendingAuthorizations();

  const codeVerifier = createPkceCodeVerifier();
  const codeChallenge = createPkceCodeChallenge(codeVerifier);
  const state = createOAuthState();
  pendingAuthorizations.set(state, {
    codeVerifier,
    createdAtMs: Date.now()
  });

  logEvent('provider.spotify.auth-url.generated', {
    provider: SPOTIFY_PROVIDER,
    stateRef: toPrivacySafeId(state, 'spotify-state'),
    scopesCount: config.scopes.length
  });

  const query = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state,
    code_challenge_method: 'S256',
    code_challenge: codeChallenge,
    scope: config.scopes.join(' ')
  });

  return SpotifyAuthUrlResponseSchema.parse({
    authUrl: `${SPOTIFY_AUTHORIZE_ENDPOINT}?${query.toString()}`,
    state,
    redirectUri: config.redirectUri,
    codeChallengeMethod: 'S256',
    scopes: config.scopes,
    generatedAt: new Date().toISOString()
  });
};

export const handleSpotifyCallback = async (
  query: SpotifyAuthCallbackQuery
): Promise<SpotifyAuthCallbackResponse> => {
  if (env.simulator.enabled) {
    ensureSimulatorUserTokens();
    return SpotifyAuthCallbackResponseSchema.parse({
      status: 'connected',
      connectedAt: new Date().toISOString(),
      expiresAt: tokenExpiryIso(userTokenState.expiresAtMs),
      scopes: userTokenState.scopes
    });
  }

  logEvent('provider.spotify.callback.received', {
    provider: SPOTIFY_PROVIDER,
    hasCode: Boolean(query.code),
    hasState: Boolean(query.state),
    hasError: Boolean(query.error)
  });

  if (query.error) {
    const description = query.error_description ? `: ${query.error_description}` : '';
    throw new SpotifyAuthCallbackError(`Spotify authorization failed (${query.error})${description}`);
  }

  if (!query.code) {
    throw new SpotifyAuthCallbackError('Spotify callback is missing an authorization code.');
  }

  if (!query.state) {
    throw new SpotifyAuthStateError('Spotify callback is missing state.');
  }

  cleanupExpiredPendingAuthorizations();
  const pending = pendingAuthorizations.get(query.state);
  pendingAuthorizations.delete(query.state);
  if (!pending) {
    throw new SpotifyAuthStateError('Spotify callback state is invalid or expired. Generate a new auth URL.');
  }

  const config = getSpotifyConfig();
  const tokenResponse = await requestSpotifyToken(
    new URLSearchParams({
      grant_type: 'authorization_code',
      code: query.code,
      redirect_uri: config.redirectUri,
      code_verifier: pending.codeVerifier
    })
  );

  storeUserTokens(tokenResponse);
  logEvent('provider.spotify.callback.connected', {
    provider: SPOTIFY_PROVIDER,
    scopesCount: userTokenState.scopes.length,
    expiresAt: tokenExpiryIso(userTokenState.expiresAtMs)
  });
  return SpotifyAuthCallbackResponseSchema.parse({
    status: 'connected',
    connectedAt: new Date().toISOString(),
    expiresAt: tokenExpiryIso(userTokenState.expiresAtMs),
    scopes: userTokenState.scopes
  });
};

export const verifySpotifyClientCredentials = async (): Promise<SpotifyClientCredentialsResponse> => {
  if (env.simulator.enabled) {
    logEvent('provider.spotify.client-credentials.verify.simulator', {
      provider: SPOTIFY_PROVIDER
    });
    return SpotifyClientCredentialsResponseSchema.parse({
      status: 'ok',
      tokenType: 'Bearer',
      expiresIn: 3600,
      scope: SIMULATOR_SCOPE,
      checkedAt: new Date().toISOString()
    });
  }

  logEvent('provider.spotify.client-credentials.verify.start', {
    provider: SPOTIFY_PROVIDER
  });
  const tokenResponse = await requestSpotifyToken(
    new URLSearchParams({
      grant_type: 'client_credentials'
    })
  );

  const normalizedScope = tokenResponse.scope?.trim();
  logEvent('provider.spotify.client-credentials.verify.finish', {
    provider: SPOTIFY_PROVIDER,
    tokenType: tokenResponse.token_type,
    expiresIn: tokenResponse.expires_in
  });
  return SpotifyClientCredentialsResponseSchema.parse({
    status: 'ok',
    tokenType: tokenResponse.token_type,
    expiresIn: tokenResponse.expires_in,
    scope: normalizedScope && normalizedScope.length > 0 ? normalizedScope : undefined,
    checkedAt: new Date().toISOString()
  });
};

export const refreshSpotifyUserAccessToken = async (): Promise<SpotifyTokenRefreshResponse> => {
  if (env.simulator.enabled) {
    ensureSimulatorUserTokens();
    return SpotifyTokenRefreshResponseSchema.parse({
      status: 'refreshed',
      refreshedAt: new Date().toISOString(),
      expiresAt: tokenExpiryIso(userTokenState.expiresAtMs),
      scopes: userTokenState.scopes
    });
  }

  getSpotifyConfig();

  if (!userTokenState.refreshToken) {
    logEvent('provider.spotify.refresh.skipped', {
      provider: SPOTIFY_PROVIDER,
      reason: 'missing-refresh-token'
    });
    return SpotifyTokenRefreshResponseSchema.parse({
      status: 'skipped',
      reason: 'missing-refresh-token',
      message:
        'No Spotify refresh token is stored yet. Complete Spotify auth via /spotify/auth/url and /spotify/callback.'
    });
  }

  const tokenResponse = await requestSpotifyToken(
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: userTokenState.refreshToken
    })
  );

  storeUserTokens(tokenResponse);
  logEvent('provider.spotify.refresh.finish', {
    provider: SPOTIFY_PROVIDER,
    status: 'refreshed',
    scopesCount: userTokenState.scopes.length,
    expiresAt: tokenExpiryIso(userTokenState.expiresAtMs)
  });
  return SpotifyTokenRefreshResponseSchema.parse({
    status: 'refreshed',
    refreshedAt: new Date().toISOString(),
    expiresAt: tokenExpiryIso(userTokenState.expiresAtMs),
    scopes: userTokenState.scopes
  });
};

const requestSpotifyApiJson = async (accessToken: string, path: string): Promise<unknown> => {
  logEvent('provider.request.start', {
    provider: SPOTIFY_PROVIDER,
    operation: 'api-json',
    path
  });

  let response: Response;
  try {
    response = await fetchWithTimeoutAndRetry(
      `${SPOTIFY_API_BASE_URL}${path}`,
      {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json'
        }
      },
      spotifyFetchOptions(`spotify-api-${path}`)
    );
  } catch (error) {
    if (error instanceof UpstreamFetchError) {
      throw new SpotifyRequestError(
        `Spotify API request failed: ${error.message}`,
        error.reason === 'timeout' ? 504 : 502,
        502,
        error.reason === 'timeout' ? 'spotify-api-timeout' : 'spotify-api-network-error'
      );
    }

    throw error;
  }

  const rawBody = await response.text();
  logEvent('provider.request.finish', {
    provider: SPOTIFY_PROVIDER,
    operation: 'api-json',
    path,
    statusCode: response.status
  });

  if (!response.ok) {
    const message = toPublicErrorMessage(parseSpotifyErrorMessage(rawBody), 'Spotify API request failed.');
    throw new SpotifyRequestError(
      `Spotify API request failed (${response.status}): ${message}`,
      502,
      response.status,
      'spotify-api-request-failed'
    );
  }

  return parseSpotifyJson(rawBody);
};

const spotifySearchKindPriority: SpotifyPlayableKind[] = ['track', 'playlist', 'album', 'artist'];

const genericSpotifyPlaybackQueries = new Set([
  'music',
  'playback',
  'something',
  'something specific',
  'something else',
  'on',
  'from',
  'in',
  'via',
  'spotify',
  'resume',
  'resume playback',
  'play',
  'it',
  'this',
  'that'
]);

const normalizeOptionalText = (value: string | undefined): string | undefined => {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
};

const normalizeSearchQuery = (value: string): string | undefined => {
  const normalized = value.replace(/\s+/gu, ' ').replace(/^['"`“”]+|['"`“”]+$/gu, '').trim();
  if (normalized.length === 0) {
    return undefined;
  }

  return genericSpotifyPlaybackQueries.has(normalized.toLowerCase()) ? undefined : normalized;
};

const toSpotifyCanonicalUrl = (kind: SpotifyPlayableKind, id: string): string =>
  `https://open.spotify.com/${kind}/${encodeURIComponent(id)}`;

const extractSpotifyQueryDirective = (value: string | undefined): string | undefined => {
  const normalized = normalizeOptionalText(value);
  if (!normalized) {
    return undefined;
  }

  const prefixedMatch = /^query:(.+)$/iu.exec(normalized);
  if (!prefixedMatch?.[1]) {
    return undefined;
  }

  return normalizeSearchQuery(prefixedMatch[1]);
};

const parseSpotifyUriReference = (value: string): SpotifyResolvedPlaybackTarget | null => {
  const normalized = value.trim();
  const directMatch = /^spotify:(track|album|artist|playlist):([A-Za-z0-9-]+)$/iu.exec(normalized);
  if (directMatch) {
    const kind = directMatch[1].toLowerCase() as SpotifyPlayableKind;
    const id = directMatch[2];
    return {
      provider: 'spotify',
      kind,
      source: 'uri',
      uri: `spotify:${kind}:${id}`,
      canonicalUrl: toSpotifyCanonicalUrl(kind, id)
    };
  }

  const legacyPlaylistMatch = /^spotify:user:[^:\s]+:playlist:([A-Za-z0-9-]+)$/iu.exec(normalized);
  if (legacyPlaylistMatch) {
    const playlistId = legacyPlaylistMatch[1];
    return {
      provider: 'spotify',
      kind: 'playlist',
      source: 'uri',
      uri: `spotify:playlist:${playlistId}`,
      canonicalUrl: toSpotifyCanonicalUrl('playlist', playlistId)
    };
  }

  const compactIdMatch = /^spotify:([A-Za-z0-9-]+)$/iu.exec(normalized);
  if (compactIdMatch) {
    const trackId = compactIdMatch[1];
    return {
      provider: 'spotify',
      kind: 'track',
      source: 'uri',
      uri: `spotify:track:${trackId}`,
      canonicalUrl: toSpotifyCanonicalUrl('track', trackId)
    };
  }

  return null;
};

const parseSpotifyUrlReference = (value: string): SpotifyResolvedPlaybackTarget | null => {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(value);
  } catch (_error) {
    return null;
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (host !== 'open.spotify.com' && host !== 'play.spotify.com') {
    return null;
  }

  const pathSegments = parsedUrl.pathname
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  while (pathSegments[0]?.toLowerCase().startsWith('intl-')) {
    pathSegments.shift();
  }
  if (pathSegments[0]?.toLowerCase() === 'embed') {
    pathSegments.shift();
  }

  const primarySegment = pathSegments[0]?.toLowerCase();
  const secondarySegment = pathSegments[1];
  if (
    secondarySegment &&
    (primarySegment === 'track' || primarySegment === 'album' || primarySegment === 'artist' || primarySegment === 'playlist')
  ) {
    const kind = primarySegment as SpotifyPlayableKind;
    const id = decodeURIComponent(secondarySegment);
    return {
      provider: 'spotify',
      kind,
      source: 'url',
      uri: `spotify:${kind}:${id}`,
      canonicalUrl: toSpotifyCanonicalUrl(kind, id)
    };
  }

  if (
    primarySegment === 'user' &&
    pathSegments[2]?.toLowerCase() === 'playlist' &&
    pathSegments[3] &&
    pathSegments[1]
  ) {
    const playlistId = decodeURIComponent(pathSegments[3]);
    return {
      provider: 'spotify',
      kind: 'playlist',
      source: 'url',
      uri: `spotify:playlist:${playlistId}`,
      canonicalUrl: toSpotifyCanonicalUrl('playlist', playlistId)
    };
  }

  return null;
};

const trimTrailingReferencePunctuation = (value: string): string => value.replace(/[),.;!?]+$/gu, '').trim();

const extractSpotifyReferenceFromText = (value: string | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }

  const spotifyUriMatch = value.match(/spotify:(?:track|album|artist|playlist):[A-Za-z0-9-]+/iu);
  if (spotifyUriMatch?.[0]) {
    return trimTrailingReferencePunctuation(spotifyUriMatch[0]);
  }

  const legacyPlaylistUriMatch = value.match(/spotify:user:[^:\s]+:playlist:[A-Za-z0-9-]+/iu);
  if (legacyPlaylistUriMatch?.[0]) {
    return trimTrailingReferencePunctuation(legacyPlaylistUriMatch[0]);
  }

  const spotifyUrlMatch = value.match(/https?:\/\/(?:open|play)\.spotify\.com\/[^\s]+/iu);
  if (spotifyUrlMatch?.[0]) {
    return trimTrailingReferencePunctuation(spotifyUrlMatch[0]);
  }

  return undefined;
};

const resolveDirectSpotifyTarget = (
  request: SpotifyTargetedPlaybackRequest
): SpotifyResolvedPlaybackTarget | null => {
  const candidates = [
    normalizeOptionalText(request.targetContentId),
    normalizeOptionalText(request.query),
    extractSpotifyReferenceFromText(request.utterance)
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    const parsedUri = parseSpotifyUriReference(candidate);
    if (parsedUri) {
      return parsedUri;
    }

    const parsedUrl = parseSpotifyUrlReference(candidate);
    if (parsedUrl) {
      return parsedUrl;
    }
  }

  return null;
};

const extractSpotifyQueryFromUtterance = (utterance: string | undefined): string | undefined => {
  const normalizedUtterance = normalizeOptionalText(utterance);
  if (!normalizedUtterance) {
    return undefined;
  }

  let query = normalizedUtterance.replace(/\s+/gu, ' ');
  query = query.replace(/^(?:please\s+)?(?:can you\s+)?(?:play|resume|start)\s+/iu, '');
  query = query.replace(/^(?:on|from|in|via)\s+spotify\b/iu, '');
  query = query.replace(/\s+(?:on|from|in|via)\s+spotify\b/iu, '');
  query = query.replace(/\bspotify\b/iu, '');
  query = query.replace(/^(?:on|from|in|via)\s+/iu, '');
  query = query.replace(/\bplease\b/giu, '');

  return normalizeSearchQuery(query);
};

const resolveSpotifySearchQuery = (request: SpotifyTargetedPlaybackRequest): string | undefined => {
  const directQuery = normalizeOptionalText(request.query);
  if (directQuery) {
    const prefixedQuery = extractSpotifyQueryDirective(directQuery);
    return prefixedQuery ?? normalizeSearchQuery(directQuery);
  }

  const targetContentDirective = extractSpotifyQueryDirective(request.targetContentId);
  if (targetContentDirective) {
    return targetContentDirective;
  }

  return extractSpotifyQueryFromUtterance(request.utterance);
};

const resolveSpotifySearchOrder = (query: string): SpotifyPlayableKind[] => {
  const normalized = query.toLowerCase();

  if (/\bplaylist\b/u.test(normalized)) {
    return ['playlist', 'track', 'album', 'artist'];
  }

  if (/\balbum\b/u.test(normalized)) {
    return ['album', 'track', 'artist', 'playlist'];
  }

  if (/\bartist\b/u.test(normalized)) {
    return ['artist', 'track', 'album', 'playlist'];
  }

  if (/\b(song|track)\b/u.test(normalized)) {
    return ['track', 'album', 'artist', 'playlist'];
  }

  return spotifySearchKindPriority;
};

const searchSpotifyPlaybackTarget = async (
  accessToken: string,
  query: string
): Promise<SpotifyResolvedPlaybackTarget | null> => {
  const params = new URLSearchParams({
    q: query,
    type: 'track,playlist,album,artist',
    limit: '5'
  });
  const payload = SpotifySearchResponseSchema.parse(await requestSpotifyApiJson(accessToken, `/search?${params.toString()}`));
  const searchOrder = resolveSpotifySearchOrder(query);

  for (const kind of searchOrder) {
    if (kind === 'track') {
      const track = payload.tracks?.items[0];
      if (track) {
        const artists = track.artists
          .map((artist) => artist.name.trim())
          .filter((artistName) => artistName.length > 0)
          .join(', ');
        return {
          provider: 'spotify',
          kind: 'track',
          source: 'query',
          uri: track.uri,
          canonicalUrl: track.external_urls?.spotify,
          query,
          title: track.name,
          artist: artists.length > 0 ? artists : undefined
        };
      }
      continue;
    }

    if (kind === 'playlist') {
      const playlist = payload.playlists?.items[0];
      if (playlist) {
        return {
          provider: 'spotify',
          kind: 'playlist',
          source: 'query',
          uri: playlist.uri,
          canonicalUrl: playlist.external_urls?.spotify,
          query,
          title: playlist.name
        };
      }
      continue;
    }

    if (kind === 'album') {
      const album = payload.albums?.items[0];
      if (album) {
        return {
          provider: 'spotify',
          kind: 'album',
          source: 'query',
          uri: album.uri,
          canonicalUrl: album.external_urls?.spotify,
          query,
          title: album.name
        };
      }
      continue;
    }

    const artist = payload.artists?.items[0];
    if (artist) {
      return {
        provider: 'spotify',
        kind: 'artist',
        source: 'query',
        uri: artist.uri,
        canonicalUrl: artist.external_urls?.spotify,
        query,
        title: artist.name,
        artist: artist.name
      };
    }
  }

  return null;
};

const resolveSimulatorSpotifyQueryTarget = (query: string): SpotifyResolvedPlaybackTarget | null => {
  const normalizedQuery = normalizeSearchQuery(query);
  if (!normalizedQuery) {
    return null;
  }

  const lowerCasedQuery = normalizedQuery.toLowerCase();
  const matchedItem =
    simulatorSpotifyItems.find((item) => {
      const title = item.title.toLowerCase();
      const artist = item.artist.toLowerCase();
      const album = item.album.toLowerCase();
      return (
        title.includes(lowerCasedQuery) ||
        artist.includes(lowerCasedQuery) ||
        album.includes(lowerCasedQuery) ||
        lowerCasedQuery.includes(title) ||
        lowerCasedQuery.includes(artist)
      );
    }) ?? simulatorSpotifyItems[0];

  return {
    provider: 'spotify',
    kind: 'track',
    source: 'query',
    uri: `spotify:track:${matchedItem.externalId}`,
    canonicalUrl: matchedItem.canonicalUrl,
    query: normalizedQuery,
    title: matchedItem.title,
    artist: matchedItem.artist
  };
};

const buildTargetedPlaybackBody = (target: SpotifyResolvedPlaybackTarget): { uris?: [string]; context_uri?: string } => {
  if (target.kind === 'track') {
    return {
      uris: [target.uri]
    };
  }

  return {
    context_uri: target.uri
  };
};

const normalizePlayedAt = (value: string | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }

  const parsedMs = Date.parse(value);
  if (Number.isNaN(parsedMs)) {
    return undefined;
  }

  return new Date(parsedMs).toISOString();
};

const normalizeRecentlyPlayedItem = (
  item: z.infer<typeof SpotifyRecentlyPlayedResponseSchema>['items'][number]
): SpotifyAudioContentItem | null => {
  const externalId = item.track.id.trim();
  if (!externalId) {
    return null;
  }

  const title = item.track.name.trim();
  if (!title) {
    return null;
  }

  const durationSeconds = Math.floor(item.track.duration_ms / 1000);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }

  const artists = item.track.artists
    .map((artist) => artist.name.trim())
    .filter((artistName) => artistName.length > 0);
  const primaryArtist = artists.length > 0 ? artists.join(', ') : undefined;
  const albumName = item.track.album?.name?.trim();
  const thumbnailUrl = item.track.album?.images.find((image) => image.url)?.url;
  const canonicalUrl = item.track.external_urls?.spotify;
  const audioUrl = item.track.preview_url ?? undefined;

  return SpotifyAudioContentItemSchema.parse({
    id: `spotify:${externalId}`,
    provider: 'spotify',
    kind: 'audio',
    externalId,
    title,
    durationSeconds,
    audioUrl,
    artist: primaryArtist,
    album: albumName && albumName.length > 0 ? albumName : undefined,
    thumbnailUrl,
    canonicalUrl,
    publishedAt: normalizePlayedAt(item.played_at),
    tags: [],
    explicit: item.track.explicit ?? false
  });
};

const compareAudioItems = (left: SpotifyAudioContentItem, right: SpotifyAudioContentItem): number => {
  const leftPublishedAt = left.publishedAt ? Date.parse(left.publishedAt) : Number.NaN;
  const rightPublishedAt = right.publishedAt ? Date.parse(right.publishedAt) : Number.NaN;
  if (Number.isFinite(leftPublishedAt) && Number.isFinite(rightPublishedAt) && leftPublishedAt !== rightPublishedAt) {
    return rightPublishedAt - leftPublishedAt;
  }

  if (Number.isFinite(leftPublishedAt) && !Number.isFinite(rightPublishedAt)) {
    return -1;
  }

  if (!Number.isFinite(leftPublishedAt) && Number.isFinite(rightPublishedAt)) {
    return 1;
  }

  return left.id.localeCompare(right.id);
};

export type SpotifyQueueAudioItemsResult =
  | {
      status: 'included';
      items: SpotifyAudioContentItem[];
    }
  | {
      status: 'skipped';
      reason: 'spotify-not-configured' | 'missing-user-token';
      message: string;
      items: [];
    };

export const fetchSpotifyQueueAudioItems = async (maxItems: number): Promise<SpotifyQueueAudioItemsResult> => {
  const normalizedMaxItems = Math.max(1, Math.min(25, Math.floor(maxItems)));

  if (env.simulator.enabled) {
    const items = simulatorSpotifyItems
      .map((item) => SpotifyAudioContentItemSchema.parse(item))
      .slice(0, normalizedMaxItems);
    logEvent('provider.spotify.queue.fetch.simulator', {
      provider: SPOTIFY_PROVIDER,
      maxItems: normalizedMaxItems,
      itemCount: items.length
    });
    return {
      status: 'included',
      items
    };
  }

  logEvent('provider.spotify.queue.fetch.start', {
    provider: SPOTIFY_PROVIDER,
    maxItems: normalizedMaxItems
  });

  try {
    getSpotifyConfig();
  } catch (error) {
    if (error instanceof SpotifyConfigurationError) {
      logEvent(
        'provider.spotify.queue.fetch.skipped',
        {
          provider: SPOTIFY_PROVIDER,
          reason: 'spotify-not-configured'
        },
        'warn'
      );
      return {
        status: 'skipped',
        reason: 'spotify-not-configured',
        message: error.message,
        items: []
      };
    }

    throw error;
  }

  let accessToken: string;
  try {
    accessToken = await ensureValidUserAccessToken();
  } catch (error) {
    if (error instanceof SpotifyMissingUserTokenError) {
      logEvent(
        'provider.spotify.queue.fetch.skipped',
        {
          provider: SPOTIFY_PROVIDER,
          reason: 'missing-user-token'
        },
        'warn'
      );
      return {
        status: 'skipped',
        reason: 'missing-user-token',
        message: error.message,
        items: []
      };
    }

    if (error instanceof SpotifyConfigurationError) {
      logEvent(
        'provider.spotify.queue.fetch.skipped',
        {
          provider: SPOTIFY_PROVIDER,
          reason: 'spotify-not-configured'
        },
        'warn'
      );
      return {
        status: 'skipped',
        reason: 'spotify-not-configured',
        message: error.message,
        items: []
      };
    }

    throw error;
  }

  const payload = SpotifyRecentlyPlayedResponseSchema.parse(
    await requestSpotifyApiJson(accessToken, `/me/player/recently-played?limit=${normalizedMaxItems}`)
  );
  const seenExternalIds = new Set<string>();
  const normalizedItems = payload.items
    .map((item) => normalizeRecentlyPlayedItem(item))
    .filter((item): item is SpotifyAudioContentItem => item !== null)
    .filter((item) => {
      if (seenExternalIds.has(item.externalId)) {
        return false;
      }

      seenExternalIds.add(item.externalId);
      return true;
    })
    .sort(compareAudioItems)
    .slice(0, normalizedMaxItems);

  logEvent('provider.spotify.queue.fetch.finish', {
    provider: SPOTIFY_PROVIDER,
    itemCount: normalizedItems.length
  });

  return {
    status: 'included',
    items: normalizedItems
  };
};

const playbackCommandConfig: Record<SpotifyPlaybackAction, { method: 'PUT' | 'POST'; path: string }> = {
  pause: { method: 'PUT', path: '/me/player/pause' },
  play: { method: 'PUT', path: '/me/player/play' },
  next: { method: 'POST', path: '/me/player/next' }
};

type SpotifyPlaybackRequest = {
  action: SpotifyPlaybackAction;
  method: 'PUT' | 'POST';
  path: string;
  accessToken: string;
  operation: string;
  body?: { uris?: [string]; context_uri?: string };
  context?: Record<string, unknown>;
};

const executeSpotifyPlaybackRequest = async ({
  action,
  method,
  path,
  accessToken,
  operation,
  body,
  context
}: SpotifyPlaybackRequest): Promise<SpotifyPlaybackResponse> => {
  logEvent('provider.spotify.playback.start', {
    provider: SPOTIFY_PROVIDER,
    action,
    ...context
  });

  const headers: Record<string, string> = {
    authorization: `Bearer ${accessToken}`
  };
  let serializedBody: string | undefined;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    serializedBody = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetchWithTimeoutAndRetry(
      `${SPOTIFY_API_BASE_URL}${path}`,
      {
        method,
        headers,
        body: serializedBody
      },
      spotifyFetchOptions(operation, 0)
    );
  } catch (error) {
    if (error instanceof UpstreamFetchError) {
      throw new SpotifyRequestError(
        `Spotify playback action ${action} failed: ${error.message}`,
        error.reason === 'timeout' ? 504 : 502,
        502,
        error.reason === 'timeout' ? 'spotify-playback-timeout' : 'spotify-playback-network-error'
      );
    }

    throw error;
  }

  if (response.ok) {
    logEvent('provider.spotify.playback.finish', {
      provider: SPOTIFY_PROVIDER,
      action,
      status: 'ok',
      ...context
    });
    return SpotifyPlaybackResponseSchema.parse({
      status: 'ok',
      action,
      executedAt: new Date().toISOString()
    });
  }

  const rawBody = await response.text();
  const message = toPublicErrorMessage(parseSpotifyErrorMessage(rawBody), `Spotify playback action ${action} failed.`);

  logEvent(
    'provider.spotify.playback.error',
    {
      provider: SPOTIFY_PROVIDER,
      action,
      statusCode: response.status,
      reason: message,
      ...context
    },
    'warn'
  );

  if (response.status === 401) {
    userTokenState.accessToken = undefined;
  }

  if (message.toLowerCase().includes('no active device')) {
    throw new SpotifyRequestError(
      `Spotify playback action ${action} requires an active playback device.`,
      409,
      response.status,
      'no-active-device'
    );
  }

  throw new SpotifyRequestError(
    `Spotify playback action ${action} failed (${response.status}): ${message}`,
    502,
    response.status,
    'spotify-playback-failed'
  );
};

export const executeSpotifyPlaybackAction = async (
  action: SpotifyPlaybackAction
): Promise<SpotifyPlaybackResponse> => {
  if (env.simulator.enabled) {
    ensureSimulatorUserTokens();
    logEvent('provider.spotify.playback.simulator', {
      provider: SPOTIFY_PROVIDER,
      action
    });
    return SpotifyPlaybackResponseSchema.parse({
      status: 'ok',
      action,
      executedAt: new Date().toISOString()
    });
  }

  const command = playbackCommandConfig[action];
  const accessToken = await ensureValidUserAccessToken();
  return executeSpotifyPlaybackRequest({
    action,
    method: command.method,
    path: command.path,
    accessToken,
    operation: `spotify-playback-${action}`
  });
};

export const executeSpotifyTargetedPlayback = async (
  request: SpotifyTargetedPlaybackRequest
): Promise<SpotifyTargetedPlaybackResult> => {
  const directTarget = resolveDirectSpotifyTarget(request);
  const resolvedQuery = resolveSpotifySearchQuery(request);

  if (env.simulator.enabled) {
    ensureSimulatorUserTokens();
    const resolvedTarget = directTarget ?? (resolvedQuery ? resolveSimulatorSpotifyQueryTarget(resolvedQuery) : null);
    if (!resolvedTarget) {
      throw new SpotifyRequestError(
        'Spotify targeted playback requires a Spotify URI/URL or a search query.',
        400,
        400,
        'spotify-target-required'
      );
    }

    logEvent('provider.spotify.playback.targeted.simulator', {
      provider: SPOTIFY_PROVIDER,
      targetKind: resolvedTarget.kind,
      targetSource: resolvedTarget.source,
      hasQuery: Boolean(resolvedTarget.query)
    });

    return {
      result: SpotifyPlaybackResponseSchema.parse({
        status: 'ok',
        action: 'play',
        executedAt: new Date().toISOString()
      }),
      target: resolvedTarget
    };
  }

  const accessToken = await ensureValidUserAccessToken();
  const resolvedTarget = directTarget ?? (resolvedQuery ? await searchSpotifyPlaybackTarget(accessToken, resolvedQuery) : null);
  if (!resolvedTarget) {
    if (resolvedQuery) {
      throw new SpotifyRequestError(
        `No Spotify content was found for "${resolvedQuery}".`,
        404,
        404,
        'spotify-target-not-found'
      );
    }

    throw new SpotifyRequestError(
      'Spotify targeted playback requires a Spotify URI/URL or a search query.',
      400,
      400,
      'spotify-target-required'
    );
  }

  logEvent('provider.spotify.playback.targeted.resolved', {
    provider: SPOTIFY_PROVIDER,
    targetKind: resolvedTarget.kind,
    targetSource: resolvedTarget.source,
    hasCanonicalUrl: Boolean(resolvedTarget.canonicalUrl),
    hasQuery: Boolean(resolvedTarget.query)
  });

  const result = await executeSpotifyPlaybackRequest({
    action: 'play',
    method: playbackCommandConfig.play.method,
    path: playbackCommandConfig.play.path,
    accessToken,
    operation: 'spotify-playback-targeted',
    body: buildTargetedPlaybackBody(resolvedTarget),
    context: {
      targetKind: resolvedTarget.kind,
      targetSource: resolvedTarget.source
    }
  });

  return {
    result,
    target: resolvedTarget
  };
};
