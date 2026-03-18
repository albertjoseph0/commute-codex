import {
  ActiveCommuteSessionSchema,
  CommuteSessionSchema,
  CommuteSessionTransitionRequestSchema,
  CommuteSessionTransitionResponseSchema,
  CommuteSessionTransitionTargetStateSchema,
  TodayQueueBuildRequestSchema,
  TodayQueueReadQuerySchema,
  TodayQueueResponseSchema,
  TodayQueueSourceSummarySchema,
  type CommuteSession,
  type CommuteSessionTransitionRequest,
  type CommuteSessionTransitionResponse,
  type CommuteSessionTransitionTargetState,
  type CommuteSessionState,
  type CurationArticleNarrationItem,
  type ContentItem,
  type DateKey,
  type TodayQueueBuildRequest,
  type TodayQueueReadQuery,
  type TodayQueueResponse,
  type TodayQueueSourceSummary,
  type YouTubeContentQuery,
  type YouTubeContentResponse
} from '@commute/contracts';
import { fetchSpotifyQueueAudioItems, type SpotifyQueueAudioItemsResult } from './spotify';
import { fetchYouTubeContent } from './youtube';
import { logEvent, toErrorDetails, toPrivacySafeId } from '../observability';

type CurationServiceDependencies = {
  now: () => Date;
  fetchSpotifyItems: (maxItems: number) => Promise<SpotifyQueueAudioItemsResult>;
  fetchYouTubeItems: (query: YouTubeContentQuery) => Promise<YouTubeContentResponse>;
};

type QueueRecord = {
  queue: TodayQueueResponse;
  articleNarrationItems: CurationArticleNarrationItem[];
  builtAtMs: number;
};

const defaultDependencies: CurationServiceDependencies = {
  now: () => new Date(),
  fetchSpotifyItems: (maxItems) => fetchSpotifyQueueAudioItems(maxItems),
  fetchYouTubeItems: (query) => fetchYouTubeContent(query)
};

const toDateKey = (value: Date): DateKey => value.toISOString().slice(0, 10) as DateKey;
const toQueueStorageKey = (userId: string, dateKey: DateKey): string => `${userId}\u0000${dateKey}`;
const sanitizeSessionSegment = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/gu, '-');
const toSessionId = (userId: string, dateKey: DateKey): string => `session:${sanitizeSessionSegment(userId)}:${dateKey}`;
const normalizeLookupText = (value: string | undefined): string | undefined => {
  const normalized = value?.trim().toLowerCase();
  return normalized && normalized.length > 0 ? normalized : undefined;
};
const normalizeLookupUrl = (value: string | undefined): string | undefined => {
  const normalized = normalizeLookupText(value);
  if (!normalized) {
    return undefined;
  }

  try {
    const parsed = new URL(normalized);
    const normalizedPath = parsed.pathname.replace(/\/+$/u, '');
    return `${parsed.origin}${normalizedPath}`;
  } catch (_error) {
    return normalized.replace(/\/+$/u, '');
  }
};

const toPublishedAtMs = (item: Pick<ContentItem, 'publishedAt'>): number | null => {
  if (!item.publishedAt) {
    return null;
  }

  const parsed = Date.parse(item.publishedAt);
  return Number.isNaN(parsed) ? null : parsed;
};

const compareContentItems = (left: ContentItem, right: ContentItem): number => {
  const leftMs = toPublishedAtMs(left);
  const rightMs = toPublishedAtMs(right);
  if (leftMs !== null && rightMs !== null && leftMs !== rightMs) {
    return rightMs - leftMs;
  }

  if (leftMs === null && rightMs !== null) {
    return 1;
  }

  if (leftMs !== null && rightMs === null) {
    return -1;
  }

  return left.id.localeCompare(right.id);
};

const dedupeContentItems = (items: ContentItem[]): ContentItem[] => {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) {
      return false;
    }

    seen.add(item.id);
    return true;
  });
};

const interleaveContentGroups = (groups: ContentItem[][]): ContentItem[] => {
  const queue: ContentItem[] = [];
  for (let index = 0; ; index += 1) {
    let added = false;
    for (const group of groups) {
      if (index < group.length) {
        queue.push(group[index] as ContentItem);
        added = true;
      }
    }

    if (!added) {
      return queue;
    }
  }
};

export class TodayQueueNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TodayQueueNotFoundError';
  }
}

export class CommuteSessionNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommuteSessionNotFoundError';
  }
}

export class CommuteSessionTransitionError extends Error {
  readonly statusCode: number;
  readonly reason: string;

  constructor(message: string, statusCode: number, reason: string) {
    super(message);
    this.name = 'CommuteSessionTransitionError';
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

const allowedTransitionTargets: Record<CommuteSessionState, CommuteSessionTransitionTargetState[]> = {
  ready: ['active'],
  active: ['paused', 'ended'],
  paused: ['active', 'ended'],
  ended: []
};

const assertTransitionRequestIsValid = (
  currentState: CommuteSessionState,
  transitionRequest: CommuteSessionTransitionRequest
): void => {
  const allowedTargets = allowedTransitionTargets[currentState];
  if (!allowedTargets.includes(transitionRequest.targetState)) {
    const allowedTargetsLabel = allowedTargets.length > 0 ? allowedTargets.join(', ') : 'none';
    throw new CommuteSessionTransitionError(
      `Invalid session transition from "${currentState}" to "${transitionRequest.targetState}". Allowed target states: ${allowedTargetsLabel}.`,
      409,
      'invalid-transition'
    );
  }

  if (transitionRequest.targetState === 'ended' && !transitionRequest.endReason) {
    throw new CommuteSessionTransitionError(
      'endReason is required when transitioning a session to "ended".',
      400,
      'missing-end-reason'
    );
  }

  if (transitionRequest.targetState !== 'ended' && transitionRequest.endReason) {
    throw new CommuteSessionTransitionError(
      'endReason can only be provided when targetState is "ended".',
      400,
      'unexpected-end-reason'
    );
  }
};

const withSessionUpdatedAt = (session: CommuteSession, updatedAt: string): CommuteSession =>
  CommuteSessionSchema.parse({
    ...session,
    updatedAt
  });

const applySessionTransition = (
  session: CommuteSession,
  transitionRequest: CommuteSessionTransitionRequest,
  transitionedAt: string
): CommuteSession => {
  assertTransitionRequestIsValid(session.state, transitionRequest);

  if (session.state === 'ready' && transitionRequest.targetState === 'active') {
    return ActiveCommuteSessionSchema.parse({
      ...session,
      state: 'active',
      startedAt: transitionedAt,
      updatedAt: transitionedAt
    });
  }

  if (session.state === 'active' && transitionRequest.targetState === 'paused') {
    return CommuteSessionSchema.parse({
      ...session,
      state: 'paused',
      pausedAt: transitionedAt,
      updatedAt: transitionedAt
    });
  }

  if (session.state === 'paused' && transitionRequest.targetState === 'active') {
    const { pausedAt: _pausedAt, ...activeCandidate } = session;
    return ActiveCommuteSessionSchema.parse({
      ...activeCandidate,
      state: 'active',
      updatedAt: transitionedAt
    });
  }

  if (transitionRequest.targetState === 'ended') {
    if (session.state === 'active') {
      return CommuteSessionSchema.parse({
        ...session,
        state: 'ended',
        endedAt: transitionedAt,
        endReason: transitionRequest.endReason,
        updatedAt: transitionedAt
      });
    }

    if (session.state === 'paused') {
      const { pausedAt: _pausedAt, ...endedCandidate } = session;
      return CommuteSessionSchema.parse({
        ...endedCandidate,
        state: 'ended',
        endedAt: transitionedAt,
        endReason: transitionRequest.endReason,
        updatedAt: transitionedAt
      });
    }
  }

  throw new CommuteSessionTransitionError(
    `Transition from "${session.state}" to "${transitionRequest.targetState}" is unsupported.`,
    409,
    'invalid-transition'
  );
};

const toArticlesSourceSummary = (articleCount: number): TodayQueueSourceSummary['articles'] => {
  if (articleCount === 0) {
    return {
      status: 'included',
      count: 0,
      message: 'No article narration items were provided.'
    };
  }

  return {
    status: 'included',
    count: articleCount
  };
};

export type CurationService = {
  buildTodayQueue: (request: TodayQueueBuildRequest) => Promise<TodayQueueResponse>;
  readTodayQueue: (request: TodayQueueReadQuery) => TodayQueueResponse;
  resolveSavedArticleNarration: (request: {
    articleId?: string;
    articleUrl?: string;
    query?: string;
  }) => CurationArticleNarrationItem | undefined;
  transitionSession: (
    sessionId: string,
    request: CommuteSessionTransitionRequest
  ) => CommuteSessionTransitionResponse;
};

export const createCurationService = (
  dependencies: Partial<CurationServiceDependencies> = {}
): CurationService => {
  const resolvedDependencies: CurationServiceDependencies = {
    ...defaultDependencies,
    ...dependencies
  };
  const queuesByStorageKey = new Map<string, QueueRecord>();
  const queueStorageKeyBySessionId = new Map<string, string>();

  const resolveSavedArticleNarration: CurationService['resolveSavedArticleNarration'] = (request) => {
    const normalizedArticleId = normalizeLookupText(request.articleId);
    const normalizedArticleUrl = normalizeLookupUrl(request.articleUrl);
    const normalizedQuery = normalizeLookupText(request.query)?.replace(/\barticles?\b/gu, '').trim() || undefined;
    const records = [...queuesByStorageKey.values()].sort((left, right) => right.builtAtMs - left.builtAtMs);
    const candidatesById = new Map<string, CurationArticleNarrationItem>();

    for (const record of records) {
      for (const articleNarrationItem of record.articleNarrationItems) {
        const articleId = normalizeLookupText(articleNarrationItem.curationItem.id);
        if (!articleId || candidatesById.has(articleId)) {
          continue;
        }
        candidatesById.set(articleId, articleNarrationItem);
      }
    }

    const candidates = [...candidatesById.values()];

    if (normalizedArticleId) {
      const byId = candidates.find((candidate) => normalizeLookupText(candidate.curationItem.id) === normalizedArticleId);
      if (byId) {
        return byId;
      }
    }

    if (normalizedArticleUrl) {
      const byUrl = candidates.find(
        (candidate) => normalizeLookupUrl(candidate.curationItem.canonicalUrl) === normalizedArticleUrl
      );
      if (byUrl) {
        return byUrl;
      }
    }

    if (!normalizedQuery) {
      return undefined;
    }

    const byExactTitle = candidates.find((candidate) => normalizeLookupText(candidate.curationItem.title) === normalizedQuery);
    if (byExactTitle) {
      return byExactTitle;
    }

    const byContainedTitle = candidates.find((candidate) => {
      const title = normalizeLookupText(candidate.curationItem.title);
      return Boolean(title && (title.includes(normalizedQuery) || normalizedQuery.includes(title)));
    });
    if (byContainedTitle) {
      return byContainedTitle;
    }

    return candidates.find((candidate) => {
      const canonicalUrl = normalizeLookupUrl(candidate.curationItem.canonicalUrl);
      return Boolean(canonicalUrl && canonicalUrl.includes(normalizedQuery));
    });
  };

  const buildTodayQueue: CurationService['buildTodayQueue'] = async (request) => {
    const parsedRequest = TodayQueueBuildRequestSchema.parse(request);
    const now = resolvedDependencies.now();
    const nowIso = now.toISOString();
    const dateKey = parsedRequest.dateKey ?? toDateKey(now);
    const queueStorageKey = toQueueStorageKey(parsedRequest.userId, dateKey);
    const sessionId = toSessionId(parsedRequest.userId, dateKey);
    const userRef = toPrivacySafeId(parsedRequest.userId, 'user');

    logEvent('curation.build.start', {
      userRef,
      dateKey,
      spotifyMaxItems: parsedRequest.spotifyMaxItems,
      hasYouTubeQuery: Boolean(parsedRequest.youtube.q?.trim()),
      articleNarrationCount: parsedRequest.articleNarrationItems.length
    });

    let spotifyResult: SpotifyQueueAudioItemsResult;
    let youtubeResult: YouTubeContentResponse;
    try {
      [spotifyResult, youtubeResult] = await Promise.all([
        resolvedDependencies.fetchSpotifyItems(parsedRequest.spotifyMaxItems),
        resolvedDependencies.fetchYouTubeItems(parsedRequest.youtube)
      ]);
    } catch (error) {
      logEvent(
        'curation.build.error',
        {
          userRef,
          dateKey,
          error: toErrorDetails(error)
        },
        'error'
      );
      throw error;
    }

    const spotifyItems = (spotifyResult.status === 'included' ? [...spotifyResult.items] : [])
      .sort(compareContentItems)
      .slice(0, parsedRequest.spotifyMaxItems);
    const youtubeItems = [...youtubeResult.items].sort(compareContentItems);
    const articleItems = parsedRequest.articleNarrationItems
      .map((item) => item.curationItem)
      .sort(compareContentItems);

    const queue = dedupeContentItems(interleaveContentGroups([spotifyItems, youtubeItems, articleItems]));

    const sources = TodayQueueSourceSummarySchema.parse({
      spotify:
        spotifyResult.status === 'included'
          ? {
              status: 'included',
              count: spotifyItems.length
            }
          : {
              status: 'skipped',
              count: 0,
              reason: spotifyResult.reason,
              message: spotifyResult.message
            },
      youtube: {
        status: 'included',
        count: youtubeItems.length
      },
      articles: toArticlesSourceSummary(articleItems.length)
    });

    const session = CommuteSessionSchema.parse({
      id: sessionId,
      userId: parsedRequest.userId,
      state: 'ready',
      queue,
      currentItemId: queue[0]?.id,
      createdAt: nowIso,
      updatedAt: nowIso,
      route: parsedRequest.route,
      metadata: {
        queueDateKey: dateKey,
        sourceCounts: {
          spotify: spotifyItems.length,
          youtube: youtubeItems.length,
          articles: articleItems.length
        }
      }
    });

    const queueResponse = TodayQueueResponseSchema.parse({
      dateKey,
      builtAt: nowIso,
      queue,
      session,
      sources
    });

    queuesByStorageKey.set(queueStorageKey, {
      queue: queueResponse,
      articleNarrationItems: parsedRequest.articleNarrationItems,
      builtAtMs: now.getTime()
    });
    queueStorageKeyBySessionId.set(sessionId, queueStorageKey);

    logEvent('curation.build.finish', {
      userRef,
      dateKey,
      sessionRef: toPrivacySafeId(sessionId, 'session'),
      queueSize: queue.length,
      spotifyStatus: spotifyResult.status,
      spotifyCount: spotifyItems.length,
      youtubeCount: youtubeItems.length,
      articleCount: articleItems.length
    });

    return queueResponse;
  };

  const readTodayQueue: CurationService['readTodayQueue'] = (request) => {
    const parsedRequest = TodayQueueReadQuerySchema.parse(request);
    const dateKey = parsedRequest.dateKey ?? toDateKey(resolvedDependencies.now());
    const queueStorageKey = toQueueStorageKey(parsedRequest.userId, dateKey);
    const queueRecord = queuesByStorageKey.get(queueStorageKey);
    const userRef = toPrivacySafeId(parsedRequest.userId, 'user');
    if (!queueRecord) {
      logEvent(
        'curation.read.miss',
        {
          userRef,
          dateKey
        },
        'warn'
      );
      throw new TodayQueueNotFoundError(
        `No queue was found for user "${parsedRequest.userId}" on date "${dateKey}". Build today's queue first.`
      );
    }

    logEvent('curation.read.hit', {
      userRef,
      dateKey,
      queueSize: queueRecord.queue.queue.length
    });

    return queueRecord.queue;
  };

  const transitionSession: CurationService['transitionSession'] = (sessionId, request) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      throw new CommuteSessionTransitionError('Session id is required for transition requests.', 400, 'invalid-session-id');
    }

    const sessionRef = toPrivacySafeId(normalizedSessionId, 'session');
    const parsedRequest = CommuteSessionTransitionRequestSchema.parse(request);
    logEvent('curation.transition.start', {
      sessionRef,
      targetState: parsedRequest.targetState,
      hasEndReason: Boolean(parsedRequest.endReason)
    });
    const queueStorageKey = queueStorageKeyBySessionId.get(normalizedSessionId);
    if (!queueStorageKey) {
      logEvent(
        'curation.transition.miss',
        {
          sessionRef,
          reason: 'session-not-found'
        },
        'warn'
      );
      throw new CommuteSessionNotFoundError(`Session "${normalizedSessionId}" was not found.`);
    }

    const queueRecord = queuesByStorageKey.get(queueStorageKey);
    if (!queueRecord) {
      logEvent(
        'curation.transition.miss',
        {
          sessionRef,
          reason: 'session-not-found'
        },
        'warn'
      );
      throw new CommuteSessionNotFoundError(`Session "${normalizedSessionId}" was not found.`);
    }

    const transitionedAt = resolvedDependencies.now().toISOString();
    const previousSession = queueRecord.queue.session;
    const transitionedSession = withSessionUpdatedAt(
      applySessionTransition(previousSession, parsedRequest, transitionedAt),
      transitionedAt
    );
    const nextQueueResponse = TodayQueueResponseSchema.parse({
      ...queueRecord.queue,
      session: transitionedSession
    });
    queuesByStorageKey.set(queueStorageKey, {
      ...queueRecord,
      queue: nextQueueResponse
    });

    logEvent('curation.transition.finish', {
      sessionRef,
      previousState: previousSession.state,
      nextState: transitionedSession.state
    });

    return CommuteSessionTransitionResponseSchema.parse({
      transitionedAt,
      previousState: previousSession.state,
      session: transitionedSession
    });
  };

  return {
    buildTodayQueue,
    readTodayQueue,
    resolveSavedArticleNarration,
    transitionSession
  };
};

export const curationService = createCurationService();
