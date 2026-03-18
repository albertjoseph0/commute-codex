import {
  type ArticleExtractionResult,
  type SpotifyPlaybackAction,
  type VoiceArticleIntent,
  type VoiceIntent,
  type VoiceMediaIntent,
  type VoiceQaIntent,
  type VoiceSearchIntent
} from '@commute/contracts';
import { extractArticleContent } from './article';
import { createRealtimeClientSecret } from './azure-realtime';
import { executeSpotifyPlaybackAction } from './spotify';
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

export type RoutedIntentResponse = {
  intentId: string;
  handledAt: string;
  route: 'playback' | 'article-narration' | 'search' | 'qa';
  action: string;
  adapter: string;
  payload: unknown;
};

type IntentRouterDependencies = {
  now: () => Date;
  executePlaybackAction: (action: SpotifyPlaybackAction) => ReturnType<typeof executeSpotifyPlaybackAction>;
  extractArticle: (request: { url: string }) => Promise<ArticleExtractionResult>;
  fetchYouTubeResults: typeof fetchYouTubeContent;
  createQaSession: typeof createRealtimeClientSecret;
};

const defaultDependencies: IntentRouterDependencies = {
  now: () => new Date(),
  executePlaybackAction: (action) => executeSpotifyPlaybackAction(action),
  extractArticle: (request) => extractArticleContent(request),
  fetchYouTubeResults: (query) => fetchYouTubeContent(query),
  createQaSession: (request) => createRealtimeClientSecret(request)
};

const playbackActionMap: Partial<Record<VoiceMediaIntent['action'], SpotifyPlaybackAction>> = {
  play: 'play',
  resume: 'play',
  pause: 'pause',
  skip_next: 'next'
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

const summarizeArticle = (article: ArticleExtractionResult): string => {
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

  logEvent('intent.playback.dispatch', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    requestedAction: intent.action,
    spotifyAction: action
  });
  const playbackResult = await dependencies.executePlaybackAction(action);
  return {
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'playback',
    action: intent.action,
    adapter: 'spotify-playback',
    payload: {
      spotifyAction: action,
      result: playbackResult
    }
  };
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

  if (!intent.articleUrl) {
    throw new IntentRouterCapabilityError(
      `Article action "${intent.action}" requires articleUrl. Article ID lookups are not configured.`,
      'article-url-required',
      400
    );
  }

  logEvent('intent.article.dispatch', {
    intentRef: toPrivacySafeId(intent.intentId, 'intent'),
    action: intent.action,
    hasArticleUrl: Boolean(intent.articleUrl)
  });
  const article = await dependencies.extractArticle({ url: intent.articleUrl });
  return {
    intentId: intent.intentId,
    handledAt: dependencies.now().toISOString(),
    route: 'article-narration',
    action: intent.action,
    adapter: 'article-extraction',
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
  };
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

  return {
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
  };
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

  return {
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
  };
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
