const http = require('node:http');
const path = require('node:path');

const { createApp } = require(path.resolve(__dirname, '../apps/backend/dist/app.js'));
const {
  ArticleExtractionResultSchema,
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
    fail('Product flow smoke validation requires BACKEND_AUTH_TOKEN or JWT_SIGNING_SECRET.');
  }
  return candidate.trim();
};

const startFixtureServer = () =>
  new Promise((resolve, reject) => {
    const htmlFixture = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Post-auth Commute Flow Notes</title>
    <meta name="description" content="A short fixture article for product smoke checks." />
    <link rel="canonical" href="/stories/post-auth-commute-flow-notes" />
  </head>
  <body>
    <main>
      <article>
        <h1>Post-auth Commute Flow Notes</h1>
        <p>After linking providers, users can add a link and have the backend prepare narration chunks for commute playback.</p>
        <p>Queue build should combine Spotify, YouTube, and extracted article items so now-playing starts with deterministic content.</p>
      </article>
    </main>
  </body>
</html>`;

    const server = http.createServer((req, res) => {
      if (!req.url || !req.url.startsWith('/article')) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }

      res.statusCode = 200;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(htmlFixture);
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to bind product flow fixture server.'));
        return;
      }

      resolve({ server, port: address.port });
    });
  });

const startBackendServer = () =>
  new Promise((resolve, reject) => {
    const app = createApp();
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to bind backend server for product flow smoke.'));
        return;
      }

      resolve({ server, port: address.port });
    });

    server.once('error', reject);
  });

const stopServer = (server) =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

const requestJson = async (baseUrl, authToken, method, endpointPath, body) => {
  const headers = {
    authorization: `Bearer ${authToken}`,
    accept: 'application/json'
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

  return {
    status: response.status,
    payload
  };
};

const assertIntentRouteResponse = (payload, expectedAction) => {
  assert(payload && typeof payload === 'object', 'Expected intent route payload to be an object.');
  assert(payload.route === 'playback', `Expected routed playback path, received "${payload.route}".`);
  assert(payload.action === expectedAction, `Expected routed action "${expectedAction}", received "${payload.action}".`);
  assert(payload.adapter === 'spotify-playback', `Expected spotify-playback adapter, received "${payload.adapter}".`);
  assert(typeof payload.intentId === 'string' && payload.intentId.length > 0, 'Expected routed intentId.');
};

(async () => {
  const { server: fixtureServer, port: fixturePort } = await startFixtureServer();
  const { server: backendServer, port: backendPort } = await startBackendServer();
  const authToken = resolveAuthToken();
  const baseUrl = `http://127.0.0.1:${backendPort}`;

  try {
    const extractionResponse = await requestJson(baseUrl, authToken, 'POST', '/articles/extract', {
      url: `http://127.0.0.1:${fixturePort}/article`
    });
    assert(
      extractionResponse.status === 200,
      `Expected /articles/extract HTTP 200, received ${extractionResponse.status}.`
    );
    const extracted = ArticleExtractionResultSchema.parse(extractionResponse.payload);

    const queueBuildResponse = await requestJson(baseUrl, authToken, 'POST', '/curation/queue/today/build', {
      userId: 'product-flow-user',
      dateKey: '2026-02-03',
      spotifyMaxItems: 2,
      youtube: {
        q: 'commute',
        maxResults: 2
      },
      articleNarrationItems: [
        {
          curationItem: extracted.curationItem,
          narration: extracted.narration
        }
      ]
    });
    assert(
      queueBuildResponse.status === 200,
      `Expected /curation/queue/today/build HTTP 200, received ${queueBuildResponse.status}.`
    );
    const builtQueue = TodayQueueResponseSchema.parse(queueBuildResponse.payload);
    assert(
      builtQueue.queue.some((item) => item.id === extracted.curationItem.id),
      'Expected built queue to include extracted article item.'
    );

    const articleNarrationRoute = await requestJson(baseUrl, authToken, 'POST', '/intents/route', {
      type: 'article',
      intentId: 'intent-product-article-read',
      utterance: 'I want to listen to Post-auth Commute Flow Notes article',
      locale: 'en-US',
      requestedAt: '2026-02-03T08:00:00.000Z',
      action: 'read'
    });
    assert(
      articleNarrationRoute.status === 200,
      `Expected saved-article narration route HTTP 200, received ${articleNarrationRoute.status}.`
    );
    assert(
      articleNarrationRoute.payload.route === 'article-narration',
      `Expected saved-article narration route, received "${articleNarrationRoute.payload.route}".`
    );
    assert(
      articleNarrationRoute.payload.adapter === 'saved-article-narration',
      `Expected saved-article adapter, received "${articleNarrationRoute.payload.adapter}".`
    );
    assert(
      articleNarrationRoute.payload.payload?.article?.id === extracted.curationItem.id,
      'Expected saved-article narration lookup to resolve the captured article id.'
    );
    assert(
      typeof articleNarrationRoute.payload.payload?.narration?.fullText === 'string' &&
        articleNarrationRoute.payload.payload.narration.fullText.length > 0,
      'Expected saved-article narration route to return narration.fullText.'
    );

    const sessionTransitionResponse = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/curation/sessions/${builtQueue.session.id}/transition`,
      {
        targetState: 'active'
      }
    );
    assert(
      sessionTransitionResponse.status === 200,
      `Expected session transition HTTP 200, received ${sessionTransitionResponse.status}.`
    );
    const transitioned = CommuteSessionTransitionResponseSchema.parse(sessionTransitionResponse.payload);
    assert(transitioned.session.state === 'active', 'Expected commute session to transition to active.');

    const mediaIntentBase = {
      type: 'media',
      locale: 'en-US',
      requestedAt: '2026-02-03T08:00:00.000Z'
    };

    const pauseRoute = await requestJson(baseUrl, authToken, 'POST', '/intents/route', {
      ...mediaIntentBase,
      intentId: 'intent-product-pause',
      utterance: 'pause playback',
      action: 'pause'
    });
    assert(pauseRoute.status === 200, `Expected pause route HTTP 200, received ${pauseRoute.status}.`);
    assertIntentRouteResponse(pauseRoute.payload, 'pause');

    const playRoute = await requestJson(baseUrl, authToken, 'POST', '/intents/route', {
      ...mediaIntentBase,
      intentId: 'intent-product-play',
      utterance: 'resume playback',
      action: 'play'
    });
    assert(playRoute.status === 200, `Expected play route HTTP 200, received ${playRoute.status}.`);
    assertIntentRouteResponse(playRoute.payload, 'play');

    const nextRoute = await requestJson(baseUrl, authToken, 'POST', '/intents/route', {
      ...mediaIntentBase,
      intentId: 'intent-product-next',
      utterance: 'skip to next',
      action: 'skip_next'
    });
    assert(nextRoute.status === 200, `Expected next route HTTP 200, received ${nextRoute.status}.`);
    assertIntentRouteResponse(nextRoute.payload, 'skip_next');

    const playSpecificRoute = await requestJson(baseUrl, authToken, 'POST', '/intents/route', {
      ...mediaIntentBase,
      intentId: 'intent-product-play-specific',
      utterance: 'play something specific',
      action: 'play',
      targetContentId: extracted.curationItem.id,
      targetProvider: extracted.curationItem.provider
    });
    assert(
      playSpecificRoute.status === 200,
      `Expected play-specific route HTTP 200, received ${playSpecificRoute.status}.`
    );
    assertIntentRouteResponse(playSpecificRoute.payload, 'play');

    console.log(
      'Validated product flow chain: add-link extraction -> queue build -> saved-article narration lookup -> session activation -> playback and play-specific intent routing.'
    );
  } finally {
    await Promise.all([stopServer(fixtureServer), stopServer(backendServer)]);
  }
})().catch((error) => {
  console.error('Product flow smoke validation failed.');
  console.error(error);
  process.exit(1);
});
