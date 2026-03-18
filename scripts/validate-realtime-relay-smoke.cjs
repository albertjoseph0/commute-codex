process.env.SIMULATOR_MODE = process.env.SIMULATOR_MODE ?? 'true';

const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const { createApp } = require(path.resolve(__dirname, '../apps/backend/dist/app.js'));
const {
  RealtimeRelayInterruptionResponseSchema,
  RealtimeRelaySessionCreateResponseSchema,
  RealtimeRelaySessionEventResponseSchema,
  RealtimeRelaySessionReadResponseSchema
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
    fail('Realtime relay smoke validation requires BACKEND_AUTH_TOKEN or JWT_SIGNING_SECRET.');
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

const assertHasEventType = (eventPayload, expectedType, context) => {
  assert(
    Array.isArray(eventPayload.emittedEvents) &&
      eventPayload.emittedEvents.some((event) => event.type === expectedType),
    `Expected ${context} to emit "${expectedType}".`
  );
};

const waitForResponseStatus = async (baseUrl, authToken, sessionId, responseId, expectedStatus) => {
  const timeoutMs = 3000;
  const pollIntervalMs = 40;
  const startedAt = Date.now();
  let lastObservedStatus = 'missing';

  while (Date.now() - startedAt <= timeoutMs) {
    const readSessionResponse = await requestJson(baseUrl, authToken, 'GET', `/realtime/relay/sessions/${sessionId}`);
    assert(
      readSessionResponse.status === 200,
      `Expected session read HTTP 200 while waiting for "${expectedStatus}", received ${readSessionResponse.status}.`
    );
    const readPayload = RealtimeRelaySessionReadResponseSchema.parse(readSessionResponse.payload);
    const trackedResponse = readPayload.session.responses.find((response) => response.id === responseId);
    lastObservedStatus = trackedResponse?.status ?? 'missing';

    if (trackedResponse?.status === expectedStatus) {
      return readPayload;
    }

    await sleep(pollIntervalMs);
  }

  fail(
    `Timed out waiting for response "${responseId}" to reach "${expectedStatus}" (last observed status: "${lastObservedStatus}").`
  );
};

(async () => {
  const app = createApp();
  const server = app.listen(0, '127.0.0.1');

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    fail('Failed to bind realtime relay smoke backend server.');
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const authToken = resolveAuthToken();

  try {
    const createSessionResponse = await requestJson(baseUrl, authToken, 'POST', '/realtime/relay/sessions', {
      transport: 'websocket',
      modalities: ['text', 'audio'],
      instructions: 'You are Albert simulator mode for relay smoke validation.'
    });
    assert(
      createSessionResponse.status === 201,
      `Expected relay session create HTTP 201, received ${createSessionResponse.status}.`
    );

    const createdSessionPayload = RealtimeRelaySessionCreateResponseSchema.parse(createSessionResponse.payload);
    const sessionId = createdSessionPayload.session.id;
    assert(createdSessionPayload.session.mode === 'simulator', 'Expected relay session mode to be simulator.');
    assertHasEventType(createdSessionPayload, 'session.created', 'session creation');

    const updateResponse = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'session.update',
          session: {
            instructions: 'Updated simulator instructions for deterministic validation.'
          }
        }
      }
    );
    assert(updateResponse.status === 200, `Expected session.update HTTP 200, received ${updateResponse.status}.`);
    const updatePayload = RealtimeRelaySessionEventResponseSchema.parse(updateResponse.payload);
    assert(
      updatePayload.session.config.instructions === 'Updated simulator instructions for deterministic validation.',
      'Expected session.update to persist updated instructions.'
    );
    assertHasEventType(updatePayload, 'session.updated', 'session.update');

    const textEventResponse = await requestJson(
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
                text: 'Summarize commute options for this morning.'
              }
            ]
          }
        }
      }
    );
    assert(textEventResponse.status === 200, `Expected conversation.item.create HTTP 200, received ${textEventResponse.status}.`);
    const textEventPayload = RealtimeRelaySessionEventResponseSchema.parse(textEventResponse.payload);
    assertHasEventType(textEventPayload, 'conversation.turn.created', 'conversation.item.create');

    const audioChunkOne = Buffer.from('audio-chunk-1', 'utf8').toString('base64');
    const audioChunkTwo = Buffer.from('audio-chunk-2', 'utf8').toString('base64');
    const appendAudioOne = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'input_audio_buffer.append',
          audio: audioChunkOne
        }
      }
    );
    assert(appendAudioOne.status === 200, `Expected input_audio_buffer.append HTTP 200, received ${appendAudioOne.status}.`);
    const appendAudioOnePayload = RealtimeRelaySessionEventResponseSchema.parse(appendAudioOne.payload);
    assertHasEventType(appendAudioOnePayload, 'input_audio_buffer.appended', 'first input_audio_buffer.append');

    const appendAudioTwo = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'input_audio_buffer.append',
          audio: audioChunkTwo
        }
      }
    );
    assert(appendAudioTwo.status === 200, `Expected second input_audio_buffer.append HTTP 200, received ${appendAudioTwo.status}.`);
    const appendAudioTwoPayload = RealtimeRelaySessionEventResponseSchema.parse(appendAudioTwo.payload);
    assertHasEventType(appendAudioTwoPayload, 'input_audio_buffer.appended', 'second input_audio_buffer.append');

    const commitAudio = await requestJson(baseUrl, authToken, 'POST', `/realtime/relay/sessions/${sessionId}/events`, {
      event: {
        type: 'input_audio_buffer.commit',
        transcript: 'Please include quick weather and route updates.'
      }
    });
    assert(commitAudio.status === 200, `Expected input_audio_buffer.commit HTTP 200, received ${commitAudio.status}.`);
    const commitAudioPayload = RealtimeRelaySessionEventResponseSchema.parse(commitAudio.payload);
    assertHasEventType(commitAudioPayload, 'input_audio_buffer.committed', 'input_audio_buffer.commit');
    assertHasEventType(commitAudioPayload, 'conversation.turn.created', 'input_audio_buffer.commit');

    const firstResponseCreate = await requestJson(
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
    assert(firstResponseCreate.status === 200, `Expected first response.create HTTP 200, received ${firstResponseCreate.status}.`);
    const firstResponsePayload = RealtimeRelaySessionEventResponseSchema.parse(firstResponseCreate.payload);
    const pendingResponseId = firstResponsePayload.session.pendingResponseId;
    assert(pendingResponseId, 'Expected first response.create to create a pending response id.');
    assertHasEventType(firstResponsePayload, 'response.created', 'first response.create');
    assertHasEventType(firstResponsePayload, 'relay.notice', 'first response.create');

    const interruptionResponse = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/interruption`,
      {
        action: 'cancel_and_clear',
        responseId: pendingResponseId
      }
    );
    assert(interruptionResponse.status === 200, `Expected interruption HTTP 200, received ${interruptionResponse.status}.`);
    const interruptionPayload = RealtimeRelayInterruptionResponseSchema.parse(interruptionResponse.payload);
    assert(
      interruptionPayload.interruptedResponseId === pendingResponseId,
      'Expected interruption to cancel the pending response id from response.create.'
    );
    assert(interruptionPayload.session.pendingResponseId === undefined, 'Expected interruption to clear pendingResponseId.');
    assertHasEventType(interruptionPayload, 'response.cancelled', 'cancel_and_clear interruption');
    assertHasEventType(interruptionPayload, 'input_audio_buffer.cleared', 'cancel_and_clear interruption');

    const bargeInUtterance = 'Actually skip weather and focus on traffic only.';
    const followUpUserInputResponse = await requestJson(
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
                text: bargeInUtterance
              }
            ]
          }
        }
      }
    );
    assert(
      followUpUserInputResponse.status === 200,
      `Expected follow-up conversation.item.create HTTP 200, received ${followUpUserInputResponse.status}.`
    );
    const followUpUserInputPayload = RealtimeRelaySessionEventResponseSchema.parse(followUpUserInputResponse.payload);
    assertHasEventType(
      followUpUserInputPayload,
      'conversation.turn.created',
      'follow-up conversation.item.create after interruption'
    );

    const secondResponseCreate = await requestJson(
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
    assert(secondResponseCreate.status === 200, `Expected second response.create HTTP 200, received ${secondResponseCreate.status}.`);
    const secondResponsePayload = RealtimeRelaySessionEventResponseSchema.parse(secondResponseCreate.payload);
    const secondResponseId = secondResponsePayload.session.pendingResponseId;
    assert(secondResponseId, 'Expected second response.create to register a pending response id.');
    assertHasEventType(secondResponsePayload, 'response.created', 'second response.create');
    assertHasEventType(secondResponsePayload, 'relay.notice', 'second response.create');

    const cancelledReadPayload = await waitForResponseStatus(
      baseUrl,
      authToken,
      sessionId,
      pendingResponseId,
      'cancelled'
    );
    const cancelledResponse = cancelledReadPayload.session.responses.find((response) => response.id === pendingResponseId);
    assert(
      cancelledResponse && cancelledResponse.status === 'cancelled',
      'Expected cancelled response to persist cancelled lifecycle status.'
    );
    assert(
      !cancelledResponse.outputText,
      'Expected cancelled response to avoid completed output text after interruption.'
    );

    const completedReadPayload = await waitForResponseStatus(
      baseUrl,
      authToken,
      sessionId,
      secondResponseId,
      'completed'
    );

    const completedResponse = completedReadPayload.session.responses.find((response) => response.id === secondResponseId);
    assert(
      completedResponse && completedResponse.status === 'completed',
      'Expected simulator response lifecycle to complete after deterministic delay.'
    );
    assert(
      completedResponse.outputText === `Simulator response: ${bargeInUtterance}`,
      'Expected follow-up response text to reflect the post-interruption user turn.'
    );
    assert(
      completedReadPayload.session.conversation.some((turn) => turn.role === 'user' && turn.text === bargeInUtterance),
      'Expected interrupted turn-taking flow to persist the post-barge-in user turn.'
    );

    assert(
      completedReadPayload.session.conversation.some(
        (turn) => turn.role === 'assistant' && turn.responseId === secondResponseId && turn.text.startsWith('Simulator response:')
      ),
      'Expected completed simulator response to append an assistant conversation turn.'
    );

    const thirdResponseCreate = await requestJson(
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
    assert(thirdResponseCreate.status === 200, `Expected third response.create HTTP 200, received ${thirdResponseCreate.status}.`);
    const thirdResponsePayload = RealtimeRelaySessionEventResponseSchema.parse(thirdResponseCreate.payload);
    const thirdResponseId = thirdResponsePayload.session.pendingResponseId;
    assert(thirdResponseId, 'Expected third response.create to register a pending response id for tool-call completion.');

    const toolCallResponse = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'tool.call',
          responseId: thirdResponseId,
          toolCall: {
            name: 'intent.route',
            arguments: {
              intent: {
                intentId: 'intent-relay-tool-call-pause',
                utterance: 'pause playback',
                locale: 'en-US',
                requestedAt: '2026-02-01T08:14:00.000Z',
                type: 'media',
                action: 'pause'
              }
            }
          }
        }
      }
    );
    assert(toolCallResponse.status === 200, `Expected tool.call HTTP 200, received ${toolCallResponse.status}.`);
    const toolCallPayload = RealtimeRelaySessionEventResponseSchema.parse(toolCallResponse.payload);
    assert(toolCallPayload.toolCallResult, 'Expected tool.call response to include toolCallResult.');
    assert(
      toolCallPayload.toolCallResult.status === 'succeeded',
      `Expected tool.call status "succeeded", received "${toolCallPayload.toolCallResult.status}".`
    );
    assert(
      toolCallPayload.toolCallResult.output.routedIntent.route === 'playback',
      'Expected tool.call routed intent to execute playback route.'
    );
    assert(
      toolCallPayload.toolCallResult.output.routedIntent.action === 'pause',
      'Expected tool.call routed intent action to be pause.'
    );
    assert(
      toolCallPayload.emittedEvents.some((event) => event.type === 'tool.call.requested') &&
        toolCallPayload.emittedEvents.some((event) => event.type === 'tool.call.result') &&
        toolCallPayload.emittedEvents.some((event) => event.type === 'response.completed'),
      'Expected tool.call to emit request/result/response.completed lifecycle events.'
    );
    assert(toolCallPayload.session.pendingResponseId === undefined, 'Expected tool.call completion to clear pendingResponseId.');

    const postToolCallReadResponse = await requestJson(
      baseUrl,
      authToken,
      'GET',
      `/realtime/relay/sessions/${sessionId}`
    );
    assert(postToolCallReadResponse.status === 200, `Expected post-tool session read HTTP 200, received ${postToolCallReadResponse.status}.`);
    const postToolCallReadPayload = RealtimeRelaySessionReadResponseSchema.parse(postToolCallReadResponse.payload);

    assert(
      postToolCallReadPayload.session.toolCalls.some(
        (result) => result.toolCallId === toolCallPayload.toolCallResult.toolCallId && result.status === 'succeeded'
      ),
      'Expected successful tool call result to persist in session.toolCalls history.'
    );
    assert(
      postToolCallReadPayload.session.responses.some(
        (response) => response.id === thirdResponseId && response.status === 'completed'
      ),
      'Expected tool.call completion to mark the targeted response as completed.'
    );
    assert(
      postToolCallReadPayload.session.conversation.some(
        (turn) =>
          turn.role === 'assistant' &&
          turn.responseId === thirdResponseId &&
          turn.text.startsWith('Tool call intent.route completed')
      ),
      'Expected tool.call completion to append an assistant acknowledgement turn.'
    );

    const cancelWithoutPending = await requestJson(
      baseUrl,
      authToken,
      'POST',
      `/realtime/relay/sessions/${sessionId}/events`,
      {
        event: {
          type: 'response.cancel'
        }
      }
    );
    assert(cancelWithoutPending.status === 200, `Expected response.cancel HTTP 200, received ${cancelWithoutPending.status}.`);
    const cancelWithoutPendingPayload = RealtimeRelaySessionEventResponseSchema.parse(cancelWithoutPending.payload);
    assert(
      cancelWithoutPendingPayload.emittedEvents.some((event) => event.type === 'relay.notice'),
      'Expected response.cancel without pending response to emit a relay.notice event.'
    );

    console.log('Validated realtime relay session/update/input/response/interruption flow, including intent tool-call bridge execution.');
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
  console.error('Realtime relay smoke validation failed.');
  console.error(error);
  process.exit(1);
});
