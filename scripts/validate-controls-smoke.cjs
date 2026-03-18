const path = require('node:path');

const {
  createIntentRouter,
  IntentRouterCapabilityError
} = require(path.resolve(__dirname, '../apps/backend/dist/services/intent-router.js'));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const assert = (condition, message) => {
  if (!condition) {
    fail(message);
  }
};

const buildIntentBase = (intentId, utterance) => ({
  intentId,
  utterance,
  locale: 'en-US',
  requestedAt: '2026-02-01T08:00:00.000Z'
});

const playbackCalls = [];
const articleCalls = [];
const searchCalls = [];
const qaCalls = [];

const nowValues = [
  '2026-02-01T08:10:00.000Z',
  '2026-02-01T08:11:00.000Z',
  '2026-02-01T08:12:00.000Z',
  '2026-02-01T08:13:00.000Z'
];
let nowIndex = 0;

const router = createIntentRouter({
  now: () => {
    const value = nowValues[Math.min(nowIndex, nowValues.length - 1)];
    nowIndex += 1;
    return new Date(value);
  },
  executePlaybackAction: async (action) => {
    playbackCalls.push(action);
    return {
      status: 'ok',
      action,
      executedAt: '2026-02-01T08:10:01.000Z'
    };
  },
  extractArticle: async ({ url }) => {
    articleCalls.push(url);
    return {
      sourceUrl: url,
      resolvedUrl: url,
      sourceDomain: 'example.com',
      fetchedAt: '2026-02-01T08:11:01.000Z',
      title: 'Albert Routing Notes',
      excerpt: 'A short summary for commute playback.',
      curationItem: {
        id: 'article:albert-routing-notes',
        provider: 'example.com',
        kind: 'article',
        title: 'Albert Routing Notes',
        canonicalUrl: url,
        readingMinutes: 3,
        wordCount: 500,
        tags: []
      },
      narration: {
        fullText: 'A short summary for commute playback.',
        charCount: 36,
        wordCount: 6,
        chunkTargetChars: 200,
        chunks: [
          {
            id: 'chunk-001',
            index: 0,
            text: 'A short summary for commute playback.',
            charCount: 36,
            wordCount: 6
          }
        ]
      }
    };
  },
  fetchYouTubeResults: async (query) => {
    searchCalls.push(query);
    return {
      provider: 'youtube',
      source: 'search',
      query: query.q,
      fetchedAt: '2026-02-01T08:12:01.000Z',
      items: [
        {
          id: 'youtube:commute-brief',
          provider: 'youtube',
          kind: 'video',
          externalId: 'commute-brief',
          title: 'Commute Briefing',
          durationSeconds: 300,
          canonicalUrl: 'https://www.youtube.com/watch?v=commute-brief',
          videoUrl: 'https://www.youtube.com/watch?v=commute-brief',
          tags: []
        }
      ]
    };
  },
  createQaSession: async (request) => {
    qaCalls.push(request);
    return {
      provider: 'azure-openai',
      endpoint: 'https://example.openai.azure.com',
      model: 'gpt-4o-realtime-preview',
      issuedAt: '2026-02-01T08:13:01.000Z',
      session: {
        transport: request.transport,
        modalities: request.modalities
      },
      clientSecret: {
        value: 'qa-secret',
        expiresAt: 2_000_000_000
      }
    };
  }
});

(async () => {
  const playbackIntent = await router.routeIntent({
    ...buildIntentBase('intent-playback', 'skip this'),
    type: 'media',
    action: 'skip_next'
  });
  assert(playbackIntent.route === 'playback', 'Expected media intents to route as playback.');
  assert(playbackCalls.length === 1 && playbackCalls[0] === 'next', 'Expected playback intent to dispatch Spotify next.');

  const articleIntent = await router.routeIntent({
    ...buildIntentBase('intent-article', 'read this article'),
    type: 'article',
    action: 'read',
    articleUrl: 'https://example.com/articles/albert-routing-notes'
  });
  assert(articleIntent.route === 'article-narration', 'Expected article intents to route as article narration.');
  assert(articleCalls.length === 1, 'Expected article intent to call extraction adapter exactly once.');
  assert(
    articleIntent.payload &&
      typeof articleIntent.payload === 'object' &&
      articleIntent.payload.narration?.chunks?.length === 1,
    'Expected article routing payload to include narration chunks.'
  );

  const searchIntent = await router.routeIntent({
    ...buildIntentBase('intent-search', 'find commute briefing'),
    type: 'search',
    query: 'commute briefing',
    filters: {
      providers: ['youtube'],
      contentKinds: ['video'],
      maxResults: 3
    }
  });
  assert(searchIntent.route === 'search', 'Expected search intents to route as search.');
  assert(searchCalls.length === 1 && searchCalls[0].q === 'commute briefing', 'Expected search adapter call with query.');
  assert(
    searchIntent.payload &&
      typeof searchIntent.payload === 'object' &&
      Array.isArray(searchIntent.payload.items) &&
      searchIntent.payload.items.length === 1,
    'Expected search payload to include deterministic YouTube items.'
  );

  const qaIntent = await router.routeIntent({
    ...buildIntentBase('intent-qa', 'what changed in traffic'),
    type: 'qa',
    question: 'What changed in traffic?',
    responseStyle: 'brief'
  });
  assert(qaIntent.route === 'qa', 'Expected QA intents to route as qa.');
  assert(qaCalls.length === 1, 'Expected QA intent to request one realtime session.');
  assert(
    qaIntent.payload &&
      typeof qaIntent.payload === 'object' &&
      qaIntent.payload.qaSession?.clientSecret?.value === 'qa-secret',
    'Expected QA payload to include generated session handoff.'
  );

  let caughtUnavailableProvider = false;
  try {
    await router.routeIntent({
      ...buildIntentBase('intent-search-unavailable', 'search spotify'),
      type: 'search',
      query: 'commute focus',
      filters: {
        providers: ['spotify']
      }
    });
  } catch (error) {
    if (error instanceof IntentRouterCapabilityError && error.reason === 'search-provider-unavailable') {
      caughtUnavailableProvider = true;
    } else {
      throw error;
    }
  }
  assert(caughtUnavailableProvider, 'Expected unsupported search provider to throw capability error.');

  console.log('Validated intent router dispatch for playback, article narration, search, and QA intents.');
})().catch((error) => {
  console.error('Controls smoke validation failed.');
  console.error(error);
  process.exit(1);
});
