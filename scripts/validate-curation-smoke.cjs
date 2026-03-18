const path = require('node:path');

const { createApp } = require(path.resolve(__dirname, '../apps/backend/dist/app.js'));
const { createCurationService } = require(path.resolve(__dirname, '../apps/backend/dist/services/curation.js'));
const {
  CommuteSessionTransitionResponseSchema,
  TodayQueueResponseSchema
} = require(path.resolve(__dirname, '../packages/contracts/dist/index.js'));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const assert = (condition, message) => {
  if (!condition) {
    fail(message);
  }
};

const resolveAuthToken = () => {
  const candidate =
    process.env.BACKEND_AUTH_TOKEN ?? process.env.JWT_SIGNING_SECRET ?? 'dev-jwt-signing-secret';
  if (!candidate || candidate.trim().length === 0) {
    fail('Curation smoke validation requires BACKEND_AUTH_TOKEN or JWT_SIGNING_SECRET.');
  }

  return candidate.trim();
};

const stableNowValues = [
  '2026-02-01T08:00:00.000Z',
  '2026-02-01T08:00:05.000Z',
  '2026-02-01T08:00:10.000Z',
  '2026-02-01T08:00:15.000Z',
  '2026-02-01T08:00:20.000Z',
  '2026-02-01T08:00:25.000Z',
  '2026-02-01T08:00:30.000Z',
  '2026-02-01T08:00:35.000Z',
  '2026-02-02T08:00:00.000Z'
];
let nowIndex = 0;

const spotifyItems = [
  {
    id: 'spotify:track-001',
    provider: 'spotify',
    kind: 'audio',
    externalId: 'track-001',
    title: 'Morning Focus',
    durationSeconds: 210,
    artist: 'The Commute Signals',
    album: 'City Sessions',
    canonicalUrl: 'https://open.spotify.com/track/track-001',
    publishedAt: '2026-01-31T08:00:00.000Z',
    tags: []
  },
  {
    id: 'spotify:track-002',
    provider: 'spotify',
    kind: 'audio',
    externalId: 'track-002',
    title: 'Transit Mode',
    durationSeconds: 180,
    artist: 'The Commute Signals',
    album: 'City Sessions',
    canonicalUrl: 'https://open.spotify.com/track/track-002',
    publishedAt: '2026-01-30T08:00:00.000Z',
    tags: []
  }
];

const youtubeItems = [
  {
    id: 'youtube:video-100',
    provider: 'youtube',
    kind: 'video',
    externalId: 'video-100',
    title: 'Daily Commute Briefing',
    durationSeconds: 420,
    canonicalUrl: 'https://www.youtube.com/watch?v=video-100',
    videoUrl: 'https://www.youtube.com/watch?v=video-100',
    publishedAt: '2026-01-31T07:30:00.000Z',
    tags: []
  },
  {
    id: 'youtube:video-200',
    provider: 'youtube',
    kind: 'video',
    externalId: 'video-200',
    title: 'Transit Tech Recap',
    durationSeconds: 360,
    canonicalUrl: 'https://www.youtube.com/watch?v=video-200',
    videoUrl: 'https://www.youtube.com/watch?v=video-200',
    publishedAt: '2026-01-30T07:30:00.000Z',
    tags: []
  }
];

const articleNarrationItems = [
  {
    curationItem: {
      id: 'article:city-routing',
      provider: 'example.com',
      kind: 'article',
      title: 'How to Reduce Route Switching',
      canonicalUrl: 'https://example.com/articles/route-switching',
      readingMinutes: 4,
      wordCount: 720,
      publishedAt: '2026-01-31T07:00:00.000Z',
      tags: []
    },
    narration: {
      fullText: 'Routing article narration text.',
      charCount: 30,
      wordCount: 5,
      chunkTargetChars: 200,
      chunks: [
        {
          id: 'chunk-001',
          index: 0,
          text: 'Routing article narration text.',
          charCount: 30,
          wordCount: 5
        }
      ]
    }
  },
  {
    curationItem: {
      id: 'article:focus-pacing',
      provider: 'example.com',
      kind: 'article',
      title: 'Audio Pacing for Better Recall',
      canonicalUrl: 'https://example.com/articles/audio-pacing',
      readingMinutes: 3,
      wordCount: 540,
      publishedAt: '2026-01-30T07:00:00.000Z',
      tags: []
    },
    narration: {
      fullText: 'Pacing article narration text.',
      charCount: 29,
      wordCount: 4,
      chunkTargetChars: 200,
      chunks: [
        {
          id: 'chunk-001',
          index: 0,
          text: 'Pacing article narration text.',
          charCount: 29,
          wordCount: 4
        }
      ]
    }
  }
];

let spotifyFetchCalls = 0;
const curationService = createCurationService({
  now: () => {
    const index = Math.min(nowIndex, stableNowValues.length - 1);
    nowIndex += 1;
    return new Date(stableNowValues[index]);
  },
  fetchSpotifyItems: async (maxItems) => {
    spotifyFetchCalls += 1;
    if (spotifyFetchCalls === 1) {
      return {
        status: 'included',
        items: spotifyItems.slice(0, maxItems)
      };
    }

    return {
      status: 'skipped',
      reason: 'missing-user-token',
      message: 'No Spotify user token exists. Complete Spotify auth via /spotify/auth/url and /spotify/callback first.',
      items: []
    };
  },
  fetchYouTubeItems: async () => ({
    provider: 'youtube',
    source: 'search',
    query: 'commute',
    fetchedAt: '2026-01-31T08:30:00.000Z',
    items: youtubeItems
  })
});

const requestJson = async (baseUrl, authToken, method, endpointPath, body) => {
  const headers = {
    authorization: `Bearer ${authToken}`
  };
  if (body) {
    headers['content-type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${endpointPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const rawBody = await response.text();
  let payload = {};
  if (rawBody.trim().length > 0) {
    try {
      payload = JSON.parse(rawBody);
    } catch (_error) {
      fail(`Expected JSON response from ${method} ${endpointPath}. Received: ${rawBody}`);
    }
  }

  return { status: response.status, payload };
};

(async () => {
  const app = createApp({ curationService });
  const server = app.listen(0, '127.0.0.1');

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    fail('Failed to bind curation smoke backend server.');
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const authToken = resolveAuthToken();

  try {
    const buildResponse = await requestJson(baseUrl, authToken, 'POST', '/curation/queue/today/build', {
      userId: 'smoke-user',
      dateKey: '2026-02-01',
      spotifyMaxItems: 2,
      youtube: {
        q: 'commute',
        maxResults: 2
      },
      articleNarrationItems
    });

    assert(buildResponse.status === 200, `Expected build queue HTTP 200, received ${buildResponse.status}.`);
    const builtQueue = TodayQueueResponseSchema.parse(buildResponse.payload);
    const expectedOrder = [
      'spotify:track-001',
      'youtube:video-100',
      'article:city-routing',
      'spotify:track-002',
      'youtube:video-200',
      'article:focus-pacing'
    ];
    assert(
      JSON.stringify(builtQueue.queue.map((item) => item.id)) === JSON.stringify(expectedOrder),
      `Expected deterministic queue ordering ${expectedOrder.join(' -> ')}.`
    );
    assert(builtQueue.sources.spotify.status === 'included', 'Expected Spotify source to be included on first build.');

    const readResponse = await requestJson(
      baseUrl,
      authToken,
      'GET',
      '/curation/queue/today?userId=smoke-user&dateKey=2026-02-01'
    );
    assert(readResponse.status === 200, `Expected queue read HTTP 200, received ${readResponse.status}.`);
    const readQueue = TodayQueueResponseSchema.parse(readResponse.payload);
    assert(
      JSON.stringify(readQueue.queue.map((item) => item.id)) === JSON.stringify(expectedOrder),
      'Expected queue read endpoint to return deterministic ordering.'
    );

    const sessionId = builtQueue.session.id;

    const invalidReadyToPaused = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'paused'
    });
    assert(
      invalidReadyToPaused.status === 409 && invalidReadyToPaused.payload.reason === 'invalid-transition',
      'Expected ready -> paused transition to be rejected with invalid-transition.'
    );

    const readyToActive = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'active'
    });
    assert(readyToActive.status === 200, `Expected ready -> active HTTP 200, received ${readyToActive.status}.`);
    assert(
      CommuteSessionTransitionResponseSchema.parse(readyToActive.payload).session.state === 'active',
      'Expected ready -> active to transition session state to active.'
    );

    const missingEndReason = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'ended'
    });
    assert(
      missingEndReason.status === 400 && missingEndReason.payload.reason === 'missing-end-reason',
      'Expected ending transition without endReason to fail with missing-end-reason.'
    );

    const activeToPaused = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'paused'
    });
    assert(activeToPaused.status === 200, `Expected active -> paused HTTP 200, received ${activeToPaused.status}.`);
    assert(
      CommuteSessionTransitionResponseSchema.parse(activeToPaused.payload).session.state === 'paused',
      'Expected active -> paused to transition session state to paused.'
    );

    const pausedToActive = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'active'
    });
    assert(pausedToActive.status === 200, `Expected paused -> active HTTP 200, received ${pausedToActive.status}.`);
    assert(
      CommuteSessionTransitionResponseSchema.parse(pausedToActive.payload).session.state === 'active',
      'Expected paused -> active to transition session state to active.'
    );

    const activeToEnded = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'ended',
      endReason: 'completed'
    });
    assert(activeToEnded.status === 200, `Expected active -> ended HTTP 200, received ${activeToEnded.status}.`);
    const endedSession = CommuteSessionTransitionResponseSchema.parse(activeToEnded.payload).session;
    assert(endedSession.state === 'ended', 'Expected active -> ended transition to end the session.');

    const endedToActive = await requestJson(baseUrl, authToken, 'POST', `/curation/sessions/${sessionId}/transition`, {
      targetState: 'active'
    });
    assert(
      endedToActive.status === 409 && endedToActive.payload.reason === 'invalid-transition',
      'Expected ended -> active transition to be rejected with invalid-transition.'
    );

    const spotifySkippedBuild = await requestJson(baseUrl, authToken, 'POST', '/curation/queue/today/build', {
      userId: 'smoke-user',
      dateKey: '2026-02-02',
      spotifyMaxItems: 2,
      youtube: {
        q: 'commute',
        maxResults: 2
      },
      articleNarrationItems
    });
    assert(
      spotifySkippedBuild.status === 200,
      `Expected second queue build HTTP 200, received ${spotifySkippedBuild.status}.`
    );
    const spotifySkippedQueue = TodayQueueResponseSchema.parse(spotifySkippedBuild.payload);
    assert(
      spotifySkippedQueue.sources.spotify.status === 'skipped' &&
        spotifySkippedQueue.sources.spotify.reason === 'missing-user-token',
      'Expected Spotify source to be skipped with missing-user-token when user token is unavailable.'
    );
    const expectedWithoutSpotify = [
      'youtube:video-100',
      'article:city-routing',
      'youtube:video-200',
      'article:focus-pacing'
    ];
    assert(
      JSON.stringify(spotifySkippedQueue.queue.map((item) => item.id)) === JSON.stringify(expectedWithoutSpotify),
      `Expected deterministic ordering without Spotify items: ${expectedWithoutSpotify.join(' -> ')}.`
    );

    console.log('Validated curation queue ordering and commute lifecycle transitions.');
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
})().catch((error) => {
  console.error('Curation smoke validation failed.');
  console.error(error);
  process.exit(1);
});
