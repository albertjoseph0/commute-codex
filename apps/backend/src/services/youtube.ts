import {
  YouTubeContentResponseSchema,
  YouTubeVideoContentItemSchema,
  type YouTubeContentQuery,
  type YouTubeContentResponse,
  type YouTubeVideoContentItem
} from '@commute/contracts';
import { z } from 'zod';
import { env } from '../config/env';
import { logEvent, toPublicErrorMessage } from '../observability';
import { UpstreamFetchError, fetchWithTimeoutAndRetry } from '../upstream-fetch';

const YOUTUBE_API_BASE_URL = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_WATCH_BASE_URL = 'https://www.youtube.com/watch';
const YOUTUBE_PROVIDER = 'youtube';
const YOUTUBE_SIMULATOR_SOURCE = 'search';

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

type YouTubeConfig = {
  apiKey: string;
  scopes: string[];
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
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

const getYouTubeConfig = (): YouTubeConfig => {
  const { apiKey, clientId, clientSecret, redirectUri, scopes } = env.youtube;
  if (!apiKey) {
    throw new YouTubeConfigurationError('YouTube is not configured. Set YOUTUBE_API_KEY.');
  }

  const hasAnyOAuthConfig = Boolean(clientId || clientSecret || redirectUri);
  const hasFullOAuthConfig = Boolean(clientId && clientSecret && redirectUri);
  if (hasAnyOAuthConfig && !hasFullOAuthConfig) {
    throw new YouTubeConfigurationError(
      'Google OAuth is partially configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI together.'
    );
  }

  return {
    apiKey,
    clientId,
    clientSecret,
    redirectUri,
    scopes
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
  const config = getYouTubeConfig();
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
