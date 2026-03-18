import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const envCandidates = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), '../../.env'),
  path.resolve(__dirname, '../../../../.env')
];

for (const candidate of envCandidates) {
  if (fs.existsSync(candidate)) {
    dotenv.config({ path: candidate, override: false });
  }
}

const OptionalEnvStringSchema = z.preprocess((value) => {
  if (typeof value !== 'string') {
    return value;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}, z.string().min(1).optional());

const parseBooleanEnvValue = (value: unknown): unknown => {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (value === 1) {
      return true;
    }
    if (value === 0) {
      return false;
    }
    return value;
  }

  if (typeof value !== 'string') {
    return value;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }

  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }

  return value;
};

const BooleanEnvSchema = z.preprocess(parseBooleanEnvValue, z.boolean());

const parseListEnv = (value: string | undefined, fallback: string[]): string[] => {
  if (!value) {
    return fallback;
  }

  const values = value
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return values.length > 0 ? values : fallback;
};

const defaultSpotifyScopes = ['user-modify-playback-state', 'user-read-playback-state'];
const defaultYouTubeScopes = ['https://www.googleapis.com/auth/youtube.readonly'];

const EnvSchema = z.object({
  APP_ENV: z.string().default('development'),
  SIMULATOR_MODE: BooleanEnvSchema.default(false),
  BACKEND_HOST: z.string().default('127.0.0.1'),
  BACKEND_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  BACKEND_AUTH_TOKEN: OptionalEnvStringSchema,
  SESSION_ENCRYPTION_KEY: z.string().min(16).default('dev-session-encryption-key'),
  JWT_SIGNING_SECRET: z.string().min(16).default('dev-jwt-signing-secret'),
  OAUTH_STATE_SECRET: z.string().min(16).default('dev-oauth-state-secret'),
  AZURE_OPENAI_ENDPOINT: OptionalEnvStringSchema,
  AZURE_OPENAI_API_KEY: OptionalEnvStringSchema,
  AZURE_OPENAI_DEPLOYMENT: OptionalEnvStringSchema,
  AZURE_OPENAI_REALTIME_MODEL: OptionalEnvStringSchema,
  SPOTIFY_CLIENT_ID: OptionalEnvStringSchema,
  SPOTIFY_CLIENT_SECRET: OptionalEnvStringSchema,
  SPOTIFY_REDIRECT_URI: OptionalEnvStringSchema,
  SPOTIFY_SCOPES: OptionalEnvStringSchema,
  SPOTIFY_REFRESH_TOKEN: OptionalEnvStringSchema,
  GOOGLE_CLIENT_ID: OptionalEnvStringSchema,
  GOOGLE_CLIENT_SECRET: OptionalEnvStringSchema,
  GOOGLE_REDIRECT_URI: OptionalEnvStringSchema,
  YOUTUBE_API_KEY: OptionalEnvStringSchema,
  YOUTUBE_SCOPES: OptionalEnvStringSchema,
  UPSTREAM_FETCH_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(10_000),
  UPSTREAM_FETCH_RETRIES: z.coerce.number().int().min(0).max(5).default(1),
  UPSTREAM_FETCH_RETRY_DELAY_MS: z.coerce.number().int().min(50).max(5_000).default(250),
  ARTICLE_FETCH_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(10_000),
  ARTICLE_MAX_CHARS: z.coerce.number().int().min(1_000).max(500_000).default(25_000),
  ARTICLE_CHUNK_TARGET_CHARS: z.coerce.number().int().min(250).max(10_000).default(1_200),
  ARTICLE_MAX_CHUNKS: z.coerce.number().int().min(1).max(500).default(40),
  ARTICLE_ALLOW_PRIVATE_NETWORK: BooleanEnvSchema.default(false)
});

const parsed = EnvSchema.parse(process.env);

export const env = {
  appEnv: parsed.APP_ENV,
  simulator: {
    enabled: parsed.SIMULATOR_MODE
  },
  backendHost: parsed.BACKEND_HOST,
  backendPort: parsed.BACKEND_PORT,
  auth: {
    token: parsed.BACKEND_AUTH_TOKEN ?? parsed.JWT_SIGNING_SECRET
  },
  secrets: {
    sessionEncryptionKey: parsed.SESSION_ENCRYPTION_KEY,
    jwtSigningSecret: parsed.JWT_SIGNING_SECRET,
    oauthStateSecret: parsed.OAUTH_STATE_SECRET
  },
  azureOpenAi: {
    endpoint: parsed.AZURE_OPENAI_ENDPOINT,
    apiKey: parsed.AZURE_OPENAI_API_KEY,
    realtimeModel: parsed.AZURE_OPENAI_REALTIME_MODEL ?? parsed.AZURE_OPENAI_DEPLOYMENT
  },
  spotify: {
    clientId: parsed.SPOTIFY_CLIENT_ID,
    clientSecret: parsed.SPOTIFY_CLIENT_SECRET,
    redirectUri: parsed.SPOTIFY_REDIRECT_URI,
    scopes: parseListEnv(parsed.SPOTIFY_SCOPES, defaultSpotifyScopes),
    refreshToken: parsed.SPOTIFY_REFRESH_TOKEN
  },
  youtube: {
    clientId: parsed.GOOGLE_CLIENT_ID,
    clientSecret: parsed.GOOGLE_CLIENT_SECRET,
    redirectUri: parsed.GOOGLE_REDIRECT_URI,
    apiKey: parsed.YOUTUBE_API_KEY,
    scopes: parseListEnv(parsed.YOUTUBE_SCOPES, defaultYouTubeScopes)
  },
  upstreamFetch: {
    timeoutMs: parsed.UPSTREAM_FETCH_TIMEOUT_MS,
    retries: parsed.UPSTREAM_FETCH_RETRIES,
    retryDelayMs: parsed.UPSTREAM_FETCH_RETRY_DELAY_MS
  },
  article: {
    fetchTimeoutMs: parsed.ARTICLE_FETCH_TIMEOUT_MS,
    maxChars: parsed.ARTICLE_MAX_CHARS,
    chunkTargetChars: parsed.ARTICLE_CHUNK_TARGET_CHARS,
    maxChunks: parsed.ARTICLE_MAX_CHUNKS,
    allowPrivateNetwork: parsed.ARTICLE_ALLOW_PRIVATE_NETWORK
  }
};
