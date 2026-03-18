const http = require('node:http');
const path = require('node:path');

const { createApp } = require(path.resolve(__dirname, '../apps/backend/dist/app.js'));
const { ArticleExtractionResultSchema } = require(path.resolve(__dirname, '../packages/contracts/dist/index.js'));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const resolveAuthToken = () => {
  const candidate =
    process.env.BACKEND_AUTH_TOKEN ?? process.env.JWT_SIGNING_SECRET ?? 'dev-jwt-signing-secret';
  if (!candidate || candidate.trim().length === 0) {
    fail('Article smoke validation requires BACKEND_AUTH_TOKEN or JWT_SIGNING_SECRET.');
  }

  return candidate.trim();
};

const startFixtureServer = () =>
  new Promise((resolve, reject) => {
    const htmlFixture = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Morning Commute Energy Guide</title>
    <meta name="author" content="Commuter Desk" />
    <meta name="description" content="A practical guide for building an energy-friendly commute routine." />
    <link rel="canonical" href="/stories/morning-commute-energy-guide" />
  </head>
  <body>
    <header><nav>Home | News | Podcasts</nav></header>
    <main>
      <article>
        <h1>Morning Commute Energy Guide</h1>
        <p>Starting the day with a predictable routine can reduce decision fatigue before the first meeting even begins. A short playlist, a saved route, and one prepared learning queue are often enough to keep attention steady.</p>
        <p>When commuters batch lightweight decisions in advance, they protect focus for harder choices at work. This principle applies whether the trip is by train, bus, bike, or a walk between transfers.</p>
        <p>Audio-first workflows help because they remove screen switching from the critical path. Teams that curate article narration in advance can publish updates quickly without sacrificing consistency in tone or pacing.</p>
        <p>Commuters also benefit from short reflection windows. A five minute recap at the end of the ride can improve retention and help prioritize the next action once the commute is complete.</p>
      </article>
    </main>
    <footer>All rights reserved.</footer>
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
        reject(new Error('Failed to bind article fixture server.'));
        return;
      }

      resolve({
        server,
        port: address.port
      });
    });
  });

const startBackendServer = () =>
  new Promise((resolve, reject) => {
    const app = createApp();
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to bind backend smoke server.'));
        return;
      }

      resolve({
        server,
        port: address.port
      });
    });

    server.once('error', reject);
  });

const stopFixtureServer = (server) =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

const stopBackendServer = (server) =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

const parseEnvInt = (name) => {
  const raw = process.env[name];
  if (!raw) {
    return undefined;
  }

  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

(async () => {
  const { server: fixtureServer, port: fixturePort } = await startFixtureServer();
  const { server: backendServer, port: backendPort } = await startBackendServer();
  const authToken = resolveAuthToken();
  try {
    const sourceUrl = `http://127.0.0.1:${fixturePort}/article`;
    const response = await fetch(`http://127.0.0.1:${backendPort}/articles/extract`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${authToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ url: sourceUrl })
    });

    const rawBody = await response.text();
    let payload = {};
    if (rawBody.trim().length > 0) {
      try {
        payload = JSON.parse(rawBody);
      } catch (error) {
        fail(`Expected JSON response from backend article extraction endpoint. Received: ${rawBody}`);
      }
    }

    if (response.status !== 200) {
      fail(
        `Expected HTTP 200 from /articles/extract but received ${response.status}. Payload: ${JSON.stringify(payload)}`
      );
    }

    const parsed = ArticleExtractionResultSchema.parse(payload);

    if (parsed.title !== 'Morning Commute Energy Guide') {
      fail(`Expected extracted title to match fixture heading. Received "${parsed.title}".`);
    }

    if (!parsed.narration.chunks.length || parsed.narration.chunks.length < 2) {
      fail('Expected extracted narration to be chunked into at least two segments.');
    }

    const articleMaxChars = parseEnvInt('ARTICLE_MAX_CHARS');
    if (articleMaxChars && parsed.narration.charCount > articleMaxChars) {
      fail(`Expected narration charCount <= ARTICLE_MAX_CHARS (${articleMaxChars}).`);
    }

    const chunkTargetChars = parseEnvInt('ARTICLE_CHUNK_TARGET_CHARS');
    if (
      chunkTargetChars &&
      parsed.narration.chunks.some((chunk, index) => index < parsed.narration.chunks.length - 1 && chunk.charCount > chunkTargetChars)
    ) {
      fail(`Expected non-terminal chunks to be <= ARTICLE_CHUNK_TARGET_CHARS (${chunkTargetChars}).`);
    }

    if (parsed.curationItem.wordCount !== parsed.narration.wordCount) {
      fail('Expected curationItem.wordCount to match narration.wordCount.');
    }

    if (parsed.curationItem.canonicalUrl !== parsed.resolvedUrl) {
      fail('Expected curationItem.canonicalUrl to match resolvedUrl.');
    }

    parsed.narration.chunks.forEach((chunk, index) => {
      if (chunk.index !== index) {
        fail(`Expected chunk index ${index} but received ${chunk.index}.`);
      }

      const expectedId = `chunk-${String(index + 1).padStart(3, '0')}`;
      if (chunk.id !== expectedId) {
        fail(`Expected chunk id "${expectedId}" but received "${chunk.id}".`);
      }
    });

    console.log(
      `Validated article extraction + chunking smoke response with ${parsed.narration.chunks.length} chunk(s).`
    );
  } finally {
    await Promise.all([stopFixtureServer(fixtureServer), stopBackendServer(backendServer)]);
  }
})().catch((error) => {
  console.error('Article extraction smoke validation failed.');
  console.error(error);
  process.exit(1);
});
