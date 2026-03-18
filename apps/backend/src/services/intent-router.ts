import {
  type ArticleExtractionResult,
  type CurationArticleNarrationItem,
  RoutedIntentResponseSchema,
  type SpotifyPlaybackAction,
  type RoutedIntentResponse,
  type VoiceArticleIntent,
  type VoiceIntent,
  type VoiceMediaIntent,
  type VoiceQaIntent,
  type VoiceSearchIntent
} from '@commute/contracts';
import { extractArticleContent } from './article';
import { createRealtimeClientSecret } from './azure-realtime';
import { curationService } from './curation';
import {
  executeSpotifyPlaybackAction,
  executeSpotifyTargetedPlayback,
  type SpotifyTargetedPlaybackRequest,
  type SpotifyTargetedPlaybackResult
} from './spotify';
import { fetchYouTubeContent } from './youtube';
import { logEvent, toErrorDetails, toPrivacySafeId } from '../observability';

export class IntentRouterCapabilityError extends Error {
  readonly statusCode: number;
  readonly reason: string;

  constructor(message: string, reason: string, statusCode = 503) {
    super(message);
    this.name = 'IntentRouterCapabilityError';
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

export type { RoutedIntentResponse } from '@commute/contracts';

type IntentRouterDependencies = {
  now: () => Date;
  executePlaybackAction: (action: SpotifyPlaybackAction) => ReturnType<typeof executeSpotifyPlaybackAction>;
  executeTargetedSpotifyPlayback: (
    request: SpotifyTargetedPlaybackRequest
  ) => Promise<SpotifyTargetedPlaybackResult>;
  extractArticle: (request: { url: string }) => Promise<ArticleExtractionResult>;
  resolveSavedArticleNarration: (request: {
    articleId?: string;
    articleUrl?: string;
    query?: string;
  }) => Promise<CurationArticleNarrationItem | undefined> | CurationArticleNarrationItem | undefined;
  fetchYouTubeResults: typeof fetchYouTubeContent;
  createQaSession: typeof createRealtimeClientSecret;
};

const defaultDependencies: IntentRouterDependencies = {
  now: () => new Date(),
  executePlaybackAction: (action) => executeSpotifyPlaybackAction(action),
  executeTargetedSpotifyPlayback: (request) => executeSpotifyTargetedPlayback(request),
  extractArticle: (request) => extractArticleContent(request),
  resolveSavedArticleNarration: (request) => curationService.resolveSavedArticleNarration(request),
  fetchYouTubeResults: (query) => fetchYouTubeContent(query),
  createQaSession: (request) => createRealtimeClientSecret(request)
};

const playbackActionMap: Partial<Record<VoiceMediaIntent['action'], SpotifyPlaybackAction>> = {
  play: 'play',
  resume: 'play',
  pause: 'pause',
  skip_next: 'next'
};

type PlaybackTargetProvider = 'spotify' | 'youtube';

type TargetedPlaybackRequest = {
  provider: PlaybackTargetProvider;
  targetContentId?: string;
  query?: string;
};

const genericPlaybackQueries = new Set([
  'music',
  'playback',
  'something',
  'something specific',
  'on',
  'from',
  'in',
  'via',
  'spotify',
  'youtube',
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

const normalizePlaybackProvider = (value: string | undefined): PlaybackTargetProvider | undefined => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }

  if (normalized.includes('spotify')) {
    return 'spotify';
  }

  if (normalized.includes('youtube') || normalized === 'yt') {
    return 'youtube';
  }

  return undefined;
};

const isSpotifyReference = (value: string): boolean => {
  const normalized = value.toLowerCase();
  return normalized.startsWith('spotify:') || normalized.includes('open.spotify.com') || normalized.includes('play.spotify.com');
};

const isYouTubeReference = (value: string): boolean => {
  const normalized = value.toLowerCase();
  return normalized.startsWith('youtube:') || normalized.includes('youtube.com') || normalized.includes('youtu.be');
};

const inferProviderFromTargetContentId = (targetContentId: string | undefined): PlaybackTargetProvider | undefined => {
  if (!targetContentId) {
    return undefined;
  }

  if (isSpotifyReference(targetContentId)) {
    return 'spotify';
  }

  if (isYouTubeReference(targetContentId)) {
    return 'youtube';
  }

  return undefined;
};

const inferProviderFromUtterance = (utterance: string): PlaybackTargetProvider | undefined => {
  const normalized = utterance.toLowerCase();
  if (normalized.includes('youtube') || normalized.includes('youtu.be')) {
    return 'youtube';
  }

  if (normalized.includes('spotify') || normalized.includes('open.spotify.com')) {
    return 'spotify';
  }

  return undefined;
};

const normalizePlaybackQuery = (value: string): string | undefined => {
  const normalized = value.replace(/\s+/gu, ' ').replace(/^['"`“”]+|['"`“”]+$/gu, '').trim();
  if (normalized.length === 0) {
    return undefined;
  }

  return genericPlaybackQueries.has(normalized.toLowerCase()) ? undefined : normalized;
};

const extractQueryFromTargetContentId = (targetContentId: string | undefined): string | undefined => {
  const normalized = normalizeOptionalText(targetContentId);
  if (!normalized) {
    return undefined;
  }

  const prefixedMatch = /^query:(.+)$/iu.exec(normalized);
  if (prefixedMatch?.[1]) {
    return normalizePlaybackQuery(prefixedMatch[1]);
  }

  if (
    normalized.includes(' ') &&
    !normalized.includes('://') &&
    !isSpotifyReference(normalized) &&
    !isYouTubeReference(normalized)
  ) {
    return normalizePlaybackQuery(normalized);
  }

  return undefined;
};

const extractQueryFromUtterance = (utterance: string): string | undefined => {
  let normalized = utterance.trim().replace(/\s+/gu, ' ');
  if (normalized.length === 0) {
    return undefined;
  }

  normalized = normalized.replace(/^(?:please\s+)?(?:can you\s+)?(?:play|resume|start)\s+/iu, '');
  normalized = normalized.replace(/^(?:on|from|in|via)\s+(?:spotify|youtube)\b/iu, '');
  normalized = normalized.replace(/\s+(?:on|from|in|via)\s+(?:spotify|youtube)\b/iu, '');
  normalized = normalized.replace(/\b(?:spotify|youtube)\b/giu, '');
  normalized = normalized.replace(/^(?:on|from|in|via)\s+/iu, '');
  normalized = normalized.replace(/\bplease\b/giu, '');

  return normalizePlaybackQuery(normalized);
};

const normalizeArticleLookupQuery = (value: string | undefined): string | undefined => {
  const normalized = value
    ?.replace(/\s+/gu, ' ')
    .replace(/^['"`“”]+|['"`“”]+$/gu, '')
    .trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
};

const extractArticleLookupQueryFromUtterance = (utterance: string): string | undefined => {
  let normalized = utterance.trim().replace(/\s+/gu, ' ');
  if (normalized.length === 0) {
    return undefined;
  }

  normalized = normalized.replace(
    /^(?:please\s+)?(?:can you\s+)?(?:i(?:\s+would|'d)?\s+like\s+to|i\s+want\s+to)\s+/iu,
    ''
  );
  normalized = normalized.replace(/^(?:listen\s+to|read|summarize|open)\s+/iu, '');
  normalized = normalized.replace(/\b(?:saved|bookmarked?|queued|queue|for later|later)\b/giu, ' ');
  normalized = normalized.replace(/\b(?:my|the)\b/giu, ' ');
  normalized = normalized.replace(/\barticles?\b/giu, ' ');
  normalized = normalized.replace(/\s+/gu, ' ');

  return normalizeArticleLookupQuery(normalized);
};

const resolveTargetedPlaybackRequest = (intent: VoiceMediaIntent): TargetedPlaybackRequest | null => {
  if (intent.action !== 'play' && intent.action !== 'resume') {
    return null;
  }

  const targetContentId = normalizeOptionalText(intent.targetContentId);
  const queryFromTargetContentId = extractQueryFromTargetContentId(targetContentId);
  const queryFromUtterance = extractQueryFromUtterance(intent.utterance);
  const query = normalizeOptionalText(queryFromTargetContentId ?? queryFromUtterance);
  const explicitProvider = normalizePlaybackProvider(intent.targetProvider);
  const providerFromTargetContentId = inferProviderFromTargetContentId(targetContentId);
  const providerFromUtterance = inferProviderFromUtterance(intent.utterance);
  const provider = explicitProvider ?? providerFromTargetContentId ?? providerFromUtterance;

  if (!targetContentId && !query) {
    return null;
  }

  if (provider === 'spotify' || provider === 'youtube') {
    return {
      provider,
      targetContentId,
      query
    };
  }

  if (query) {
    return {
      provider: 'spotify',
      targetContentId,
      query
    };
  }

  if (providerFromTargetContentId) {
    return {
      provider: providerFromTargetContentId,
      targetContentId,
      query
    };
  }

  return null;
};

const toYouTubeWatchUrl = (externalId: string): string =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(externalId)}`;

const extractYouTubeVideoIdFromUrl = (rawUrl: string): string | undefined => {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be') {
      return parsed.pathname.split('/').filter(Boolean)[0];
    }

    if (!host.endsWith('youtube.com')) {
      return undefined;
    }

    if (parsed.pathname === '/watch') {
      return parsed.searchParams.get('v') ?? undefined;
    }

    const pathSegments = parsed.pathname.split('/').filter(Boolean);
    if (pathSegments[0] === 'shorts' && pathSegments[1]) {
      return pathSegments[1];
    }
  } catch (_error) {
    return undefined;
  }

  return undefined;
};

const resolveYouTubeDirectTarget = (targetContentId: string | undefined): Record<string, unknown> | undefined => {
  const normalized = normalizeOptionalText(targetContentId);
  if (!normalized) {
    return undefined;
  }

  const prefixedId = /^youtube:([A-Za-z0-9_-]+)$/iu.exec(normalized)?.[1];
  const extractedId = prefixedId ?? extractYouTubeVideoIdFromUrl(normalized);
  if (extractedId) {
    const watchUrl = toYouTubeWatchUrl(extractedId);
    return {
      id: `youtube:${extractedId}`,
      provider: 'youtube',
      kind: 'video',
      externalId: extractedId,
      canonicalUrl: watchUrl,
      videoUrl: watchUrl
    };
  }

  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('youtube.com') || host === 'youtu.be') {
      return {
        provider: 'youtube',
        kind: 'link',
        canonicalUrl: normalized,
        videoUrl: normalized
      };
    }
  } catch (_error) {
    return undefined;
  }

  return undefined;
};

const routeYouTubeTargetedPlaybackIntent = async (
  intent: VoiceMediaIntent,
  target: TargetedPlaybackRequest,
  dependencies: IntentRouterDependencies
): Promise<RoutedIntentResponse> => {
  const directTarget = resolveYouTubeDirectTarget(target.targetContentId);
  const normalizedQuery = normalizeOptionalText(target.query);
  let resolvedTarget: Record<string, unknown> | undefined = directTarget;
  if (!resolvedTarget && normalizedQuery) {
    const youtubeSearchResult = await dependencies.fetchYouTubeResults({
      q: normalizedQuery,
      maxResults: 1
    });
    const firstItem = youtubeSearchResult.items[0];
    if (!firstItem) {
      throw new IntentRouterCapabilityError(
        `No YouTube content was found for "${normalizedQuery}".`,
        'youtube-target-not-found',
        404
      );
    }

    resolvedTarget = firstItem as unknown as Record<string, unknown>;
  }

  if (!resolvedTarget) {
    throw new IntentRouterCapabilityError(
      'YouTube targeted playback requires a query, YouTube URL, or YouTube content id.',
      'youtube-target-required',
      400
    );
  }

  logEvent('intent.playback.youtube.handoff', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    requestedAction: intent.action,
    hasQuery: Boolean(normalizedQuery),
    hasTargetContentId: Boolean(target.targetContentId)
  });

  return RoutedIntentResponseSchema.parse({
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'playback',
    action: intent.action,
    adapter: 'youtube-playback-handoff',
    payload: {
      provider: 'youtube',
      query: normalizedQuery,
      targetContentId: target.targetContentId,
      resolvedTarget,
      handoff: {
        required: true,
        reason: 'youtube-direct-playback-not-supported',
        message:
          'Direct YouTube playback control is not available in this backend adapter. Use the resolved YouTube URL for client handoff playback.'
      }
    }
  });
};

const toIntentAction = (intent: VoiceIntent): string => {
  switch (intent.type) {
    case 'media':
      return intent.action;
    case 'article':
      return intent.action;
    case 'search':
      return 'search';
    case 'qa':
      return 'answer';
    default: {
      const exhaustiveIntent: never = intent;
      return JSON.stringify(exhaustiveIntent);
    }
  }
};

type SummarizableArticle = Pick<ArticleExtractionResult, 'excerpt' | 'narration'>;

const summarizeArticle = (article: SummarizableArticle): string => {
  if (article.excerpt) {
    return article.excerpt;
  }

  const firstChunk = article.narration.chunks[0]?.text;
  if (firstChunk) {
    return firstChunk
      .split(/\s+/u)
      .slice(0, 40)
      .join(' ');
  }

  return article.narration.fullText
    .split(/\s+/u)
    .slice(0, 40)
    .join(' ');
};

const routePlaybackIntent = async (
  intent: VoiceMediaIntent,
  dependencies: IntentRouterDependencies
): Promise<RoutedIntentResponse> => {
  const action = playbackActionMap[intent.action];
  if (!action) {
    throw new IntentRouterCapabilityError(
      `Playback action "${intent.action}" is unavailable. Supported actions: play, resume, pause, skip_next.`,
      'playback-action-unavailable'
    );
  }

  const targetedRequest = resolveTargetedPlaybackRequest(intent);
  if (targetedRequest?.provider === 'spotify') {
    logEvent('intent.playback.targeted.dispatch', {
      intentRef: toPrivacySafeId(intent.intentId, 'intent'),
      requestedAction: intent.action,
      targetProvider: targetedRequest.provider,
      hasTargetContentId: Boolean(targetedRequest.targetContentId),
      hasQuery: Boolean(targetedRequest.query)
    });

    const targetedResult = await dependencies.executeTargetedSpotifyPlayback({
      targetContentId: targetedRequest.targetContentId,
      query: targetedRequest.query,
      utterance: intent.utterance
    });

    return RoutedIntentResponseSchema.parse({
      intentId: intent.intentId,
      handledAt: dependencies.now().toISOString(),
      route: 'playback',
      action: intent.action,
      adapter: 'spotify-playback',
      payload: {
        spotifyAction: 'play',
        mode: 'targeted',
        target: targetedResult.target,
        result: targetedResult.result
      }
    });
  }

  if (targetedRequest?.provider === 'youtube') {
    return routeYouTubeTargetedPlaybackIntent(intent, targetedRequest, dependencies);
  }

  logEvent('intent.playback.dispatch', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    requestedAction: intent.action,
    spotifyAction: action
  });
  const playbackResult = await dependencies.executePlaybackAction(action);
  return RoutedIntentResponseSchema.parse({
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'playback',
    action: intent.action,
    adapter: 'spotify-playback',
    payload: {
      spotifyAction: action,
      result: playbackResult
    }
  });
};

const routeArticleIntent = async (
  intent: VoiceArticleIntent,
  dependencies: IntentRouterDependencies
): Promise<RoutedIntentResponse> => {
  if (intent.action !== 'read' && intent.action !== 'summarize') {
    throw new IntentRouterCapabilityError(
      `Article action "${intent.action}" is unavailable for backend narration controls. Supported actions: read, summarize.`,
      'article-action-unavailable'
    );
  }

  const normalizedArticleUrl = normalizeOptionalText(intent.articleUrl);
  const normalizedArticleId = normalizeOptionalText(intent.articleId);
  const articleLookupQuery = extractArticleLookupQueryFromUtterance(intent.utterance);

  logEvent('intent.article.dispatch', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    action: intent.action,
    hasArticleUrl: Boolean(normalizedArticleUrl),
    hasArticleId: Boolean(normalizedArticleId),
    hasLookupQuery: Boolean(articleLookupQuery)
  });

  let adapter: string;
  let article: SummarizableArticle & {
    curationItem: ArticleExtractionResult['curationItem'];
  };

  if (normalizedArticleUrl) {
    const extractedArticle = await dependencies.extractArticle({ url: normalizedArticleUrl });
    adapter = 'article-extraction';
    article = {
      curationItem: extractedArticle.curationItem,
      narration: extractedArticle.narration,
      excerpt: extractedArticle.excerpt
    };
  } else {
    if (!normalizedArticleId && !articleLookupQuery) {
      throw new IntentRouterCapabilityError(
        `Article action "${intent.action}" requires articleUrl or a saved article reference in the utterance/articleId.`,
        'saved-article-reference-required',
        400
      );
    }

    const savedArticle = await dependencies.resolveSavedArticleNarration({
      articleId: normalizedArticleId,
      articleUrl: normalizedArticleUrl,
      query: articleLookupQuery
    });
    if (!savedArticle) {
      throw new IntentRouterCapabilityError(
        `No saved article matched "${articleLookupQuery ?? normalizedArticleId ?? 'request'}". Save that article first or provide articleUrl.`,
        'saved-article-not-found',
        404
      );
    }

    adapter = 'saved-article-narration';
    article = {
      curationItem: savedArticle.curationItem,
      narration: savedArticle.narration
    };
  }

  return RoutedIntentResponseSchema.parse({
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'article-narration',
    action: intent.action,
    adapter,
    payload:
      intent.action === 'read'
        ? {
            article: article.curationItem,
            narration: article.narration
          }
        : {
            article: article.curationItem,
            summary: summarizeArticle(article)
          }
  });
};

const routeSearchIntent = async (
  intent: VoiceSearchIntent,
  dependencies: IntentRouterDependencies
): Promise<RoutedIntentResponse> => {
  const providerFilters = intent.filters?.providers?.map((provider) => provider.toLowerCase()) ?? ['youtube'];
  const unsupportedProviders = providerFilters.filter((provider) => provider !== 'youtube');
  if (unsupportedProviders.length > 0) {
    throw new IntentRouterCapabilityError(
      `Search providers are unavailable: ${unsupportedProviders.join(', ')}. Supported providers: youtube.`,
      'search-provider-unavailable'
    );
  }

  if (!providerFilters.includes('youtube')) {
    throw new IntentRouterCapabilityError(
      'No supported search provider was requested. Include provider "youtube".',
      'search-provider-unavailable'
    );
  }

  const requestedKinds = intent.filters?.contentKinds;
  const unsupportedKinds = requestedKinds?.filter((kind) => kind !== 'video') ?? [];
  if (unsupportedKinds.length > 0) {
    throw new IntentRouterCapabilityError(
      `Search content kinds are unavailable: ${unsupportedKinds.join(', ')}. Supported content kind: video.`,
      'search-content-kind-unavailable'
    );
  }

  const maxResults = Math.min(intent.filters?.maxResults ?? 10, 25);
  logEvent('intent.search.dispatch', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    maxResults,
    providerCount: providerFilters.length
  });
  const results = await dependencies.fetchYouTubeResults({
    q: intent.query,
    maxResults
  });

  return RoutedIntentResponseSchema.parse({
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'search',
    action: 'search',
    adapter: 'youtube-content',
    payload: {
      provider: results.provider,
      source: results.source,
      query: results.query,
      items: results.items
    }
  });
};

const buildQaInstructions = (intent: VoiceQaIntent): string => {
  const styleInstruction =
    intent.responseStyle === 'detailed'
      ? 'Provide a detailed answer with concrete examples.'
      : 'Provide a concise answer with the key point first.';
  const contextInstruction = intent.contextContentId
    ? `Focus the answer on context content id "${intent.contextContentId}".`
    : 'Use general commute context.';

  return [
    'You are Albert, a hands-free commute copilot.',
    styleInstruction,
    contextInstruction,
    `Question: ${intent.question}`
  ].join(' ');
};

const routeQaIntent = async (
  intent: VoiceQaIntent,
  dependencies: IntentRouterDependencies
): Promise<RoutedIntentResponse> => {
  logEvent('intent.qa.dispatch', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    responseStyle: intent.responseStyle,
    questionLength: intent.question.trim().length
  });
  const qaSession = await dependencies.createQaSession({
    transport: 'websocket',
    modalities: ['text'],
    instructions: buildQaInstructions(intent)
  });

  return RoutedIntentResponseSchema.parse({
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'qa',
    action: 'answer',
    adapter: 'azure-realtime',
    payload: {
      question: intent.question,
      responseStyle: intent.responseStyle,
      qaSession
    }
  });
};

export type IntentRouter = {
  routeIntent: (intent: VoiceIntent) => Promise<RoutedIntentResponse>;
};

export const createIntentRouter = (
  dependencies: Partial<IntentRouterDependencies> = {}
): IntentRouter => {
  const resolvedDependencies: IntentRouterDependencies = {
    ...defaultDependencies,
    ...dependencies
  };

  const routeIntent: IntentRouter['routeIntent'] = async (intent) => {
    const intentRef = toPrivacySafeId(intent.intentId, 'intent');
    logEvent('intent.route.start', {
      intentRef,
      intentType: intent.type,
      action: toIntentAction(intent)
    });

    try {
      let routedResponse: RoutedIntentResponse;
      switch (intent.type) {
        case 'media':
          routedResponse = await routePlaybackIntent(intent, resolvedDependencies);
          break;
        case 'article':
          routedResponse = await routeArticleIntent(intent, resolvedDependencies);
          break;
        case 'search':
          routedResponse = await routeSearchIntent(intent, resolvedDependencies);
          break;
        case 'qa':
          routedResponse = await routeQaIntent(intent, resolvedDependencies);
          break;
        default: {
          const exhaustiveIntentType: never = intent;
          throw new IntentRouterCapabilityError(
            `Unsupported intent type "${JSON.stringify(exhaustiveIntentType)}".`,
            'intent-type-unavailable'
          );
        }
      }

      logEvent('intent.route.finish', {
        intentRef,
        route: routedResponse.route,
        adapter: routedResponse.adapter
      });
      return routedResponse;
    } catch (error) {
      logEvent(
        'intent.route.error',
        {
          intentRef,
          intentType: intent.type,
          error: toErrorDetails(error)
        },
        error instanceof IntentRouterCapabilityError ? 'warn' : 'error'
      );
      throw error;
    }
  };

  return {
    routeIntent
  };
};

export const intentRouter = createIntentRouter();
