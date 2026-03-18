process.env.SIMULATOR_MODE = 'false';

const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const { createApp } = require(path.resolve(__dirname, '../apps/backend/dist/app.js'));
const {
  RealtimeRelaySessionCreateResponseSchema,
  RealtimeRelaySessionEventResponseSchema,
  RealtimeRelaySessionReadResponseSchema
} = require(path.resolve(__dirname, '../packages/contracts/dist/index.js'));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const blocked = (message) => {
  console.log(`REALTIME_LIVE_RELAY_BLOCKED: ${message}`);
  process.exit(2);
};

const assert = (condition, message) => {
  if (!condition) {
    fail(message);
  }
};

const requireLiveEnv = () => {
  const missing = [];
  if (!process.env.AZURE_OPENAI_ENDPOINT || process.env.AZURE_OPENAI_ENDPOINT.trim().length === 0) {
    missing.push('AZURE_OPENAI_ENDPOINT');
  }
  if (!process.env.AZURE_OPENAI_API_KEY || process.env.AZURE_OPENAI_API_KEY.trim().length === 0) {
    missing.push('AZURE_OPENAI_API_KEY');
  }
  const realtimeModel =
    process.env.AZURE_OPENAI_REALTIME_MODEL?.trim() || process.env.AZURE_OPENAI_DEPLOYMENT?.trim();
  if (!realtimeModel) {
    missing.push('AZURE_OPENAI_REALTIME_MODEL|AZURE_OPENAI_DEPLOYMENT');
  }

  if (missing.length > 0) {
    blocked(`Missing required Azure realtime env: ${missing.join(', ')}`);
  }
};

const resolveAuthToken = () => {
  const candidate =
    process.env.BACKEND_AUTH_TOKEN ?? process.env.JWT_SIGNING_SECRET ?? 'dev-jwt-signing-secret';
  if (!candidate || candidate.trim().length === 0) {
    fail('Realtime live relay smoke validation requires BACKEND_AUTH_TOKEN or JWT_SIGNING_SECRET.');
  }

  return candidate.trim();
};

const requestJson = async (baseUrl, authToken, method, endpointPath, body) => {
  const headers = {
    authorization: `Bearer ${authToken}`
  };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${endpointPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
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

const waitForResponseCompleted = async (baseUrl, authToken, sessionId, responseId) => {
  const timeoutMs = 25_000;
  const pollIntervalMs = 150;
  const startedAt = Date.now();
  let lastStatus = 'missing';

  while (Date.now() - startedAt <= timeoutMs) {
    const readSessionResponse = await requestJson(baseUrl, authToken, 'GET', `/realtime/relay/sessions/${sessionId}`);
    assert(
      readSessionResponse.status === 200,
      `Expected session read HTTP 200 while waiting for live completion, received ${readSessionResponse.status}.`
    );

    const sessionPayload = RealtimeRelaySessionReadResponseSchema.parse(readSessionResponse.payload);
    const trackedResponse = sessionPayload.session.responses.find((response) => response.id === responseId);
    lastStatus = trackedResponse?.status ?? 'missing';

    if (trackedResponse?.status === 'completed') {
      return sessionPayload;
    }

    if (trackedResponse?.status === 'cancelled') {
      fail(`Live relay response "${responseId}" was cancelled before completion.`);
    }

    await sleep(pollIntervalMs);
  }

  fail(
    `Timed out waiting for live relay response "${responseId}" to complete (last observed status: "${lastStatus}").`
  );
};

(async () => {
  requireLiveEnv();

  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    fail('Failed to bind realtime live relay smoke backend server.');
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const authToken = resolveAuthToken();

  try {
    const createSessionResponse = await requestJson(baseUrl, authToken, 'POST', '/realtime/relay/sessions', {
      transport: 'websocket',
      modalities: ['text'],
      instructions: 'You are Albert. Reply briefly and clearly.'
    });
    assert(
      createSessionResponse.status === 201,
      `Expected relay session create HTTP 201, received ${createSessionResponse.status}.`
    );
    const createdSessionPayload = RealtimeRelaySessionCreateResponseSchema.parse(createSessionResponse.payload);
    const sessionId = createdSessionPayload.session.id;
    assert(createdSessionPayload.session.mode === 'live', 'Expected relay session mode to be live.');

    const userInputResponse = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'conversation.item.create',
          item: {
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: 'Give me a quick commute briefing in one sentence.'
              }
            ]
          }
        }
      }
    );
    assert(userInputResponse.status === 200, `Expected conversation.item.create HTTP 200, received ${userInputResponse.status}.`);
    RealtimeRelaySessionEventResponseSchema.parse(userInputResponse.payload);

    const responseCreate = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'response.create'
        }
      }
    );
    assert(responseCreate.status === 200, `Expected response.create HTTP 200, received ${responseCreate.status}.`);
    const responseCreatePayload = RealtimeRelaySessionEventResponseSchema.parse(responseCreate.payload);

    const createdResponse = responseCreatePayload.session.responses.at(-1);
    assert(createdResponse, 'Expected response.create to append a relay response entry.');
    assert(
      responseCreatePayload.emittedEvents.some((event) => event.type === 'response.created'),
      'Expected response.create to emit response.created.'
    );

    const completedPayload = await waitForResponseCompleted(baseUrl, authToken, sessionId, createdResponse.id);
    const completedResponse = completedPayload.session.responses.find((response) => response.id === createdResponse.id);
    assert(completedResponse && completedResponse.status === 'completed', 'Expected live relay response to complete.');
    assert(
      typeof completedResponse.outputText === 'string' && completedResponse.outputText.trim().length > 0,
      'Expected live relay response outputText to be non-empty.'
    );
    assert(
      completedPayload.session.conversation.some(
        (turn) => turn.role === 'assistant' && turn.responseId === createdResponse.id && turn.text.trim().length > 0
      ),
      'Expected live relay completion to append an assistant conversation turn.'
    );

    console.log(`Validated live relay response orchestration for session ${sessionId}.`);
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
  if (typeof error?.message === 'string' && error.message.includes('Azure OpenAI realtime relay is not configured')) {
    blocked(error.message);
    return;
  }

  console.error('Realtime live relay smoke validation failed.');
  console.error(error);
  process.exit(1);
});
