import XCTest
@testable import CommuteCodexIOS

@available(macOS 12.0, iOS 15.0, *)
private final class MockBackendSession: IOSBackendURLSessioning {
    struct RecordedRequest {
        let url: URL
        let method: String?
        let headers: [String: String]
        let body: Data?
    }

    private(set) var requests: [RecordedRequest] = []
    var responder: ((URLRequest) throws -> (Data, URLResponse))?

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        requests.append(
            RecordedRequest(
                url: request.url!,
                method: request.httpMethod,
                headers: request.allHTTPHeaderFields ?? [:],
                body: request.httpBody
            )
        )

        guard let responder else {
            throw URLError(.badServerResponse)
        }

        return try responder(request)
    }
}

private func makeHTTPResponse(
    url: URL,
    statusCode: Int = 200
) -> HTTPURLResponse {
    HTTPURLResponse(
        url: url,
        statusCode: statusCode,
        httpVersion: nil,
        headerFields: ["content-type": "application/json"]
    )!
}

private func queryValue(named name: String, in url: URL) -> String? {
    URLComponents(url: url, resolvingAgainstBaseURL: false)?
        .queryItems?
        .first(where: { $0.name == name })?
        .value
}

private func jsonObject(from data: Data?) throws -> [String: Any] {
    let payload = try XCTUnwrap(data)
    let object = try JSONSerialization.jsonObject(with: payload, options: [])
    return try XCTUnwrap(object as? [String: Any])
}

@available(macOS 12.0, iOS 15.0, *)
final class IOSBackendClientTests: XCTestCase {
    func testFetchOAuthAuthorizationURLForSpotifyUsesExpectedEndpoint() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "authUrl":"https://accounts.spotify.com/authorize?state=spotify-state-123",
              "state":"spotify-state-123",
              "redirectUri":"commutecodex://oauth/callback/spotify",
              "scopes":["user-read-email"],
              "generatedAt":"2026-02-01T08:00:00.000Z"
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let authURL = try await client.fetchOAuthAuthorizationURL(for: .spotify)

        XCTAssertEqual(authURL.host, "accounts.spotify.com")
        XCTAssertEqual(session.requests.first?.method, "GET")
        XCTAssertEqual(session.requests.first?.url.path, "/spotify/auth/url")
    }

    func testFetchOAuthAuthorizationURLForYouTubeUsesExpectedEndpoint() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "authUrl":"https://accounts.google.com/o/oauth2/v2/auth?state=youtube-state-123",
              "state":"youtube-state-123",
              "redirectUri":"com.googleusercontent.apps.12345-abc:/oauth2redirect/google",
              "scopes":["https://www.googleapis.com/auth/youtube.readonly"],
              "generatedAt":"2026-02-01T08:00:00.000Z"
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let authURL = try await client.fetchOAuthAuthorizationURL(for: .youtube)

        XCTAssertEqual(authURL.host, "accounts.google.com")
        XCTAssertEqual(session.requests.first?.method, "GET")
        XCTAssertEqual(session.requests.first?.url.path, "/youtube/auth/url")
    }

    func testCompleteOAuthCallbackForSpotifyUsesExpectedEndpointAndQuery() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {"status":"connected","connectedAt":"2026-02-01T08:00:00.000Z","expiresAt":"2026-02-01T09:00:00.000Z","scopes":["user-read-email"]}
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        try await client.completeOAuthCallback(
            IOSOAuthCallback(provider: .spotify, state: "spotify-state-123", code: "spotify-code-123", error: nil)
        )

        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.method, "GET")
        XCTAssertEqual(request.url.path, "/auth/spotify/callback")
        XCTAssertEqual(queryValue(named: "state", in: request.url), "spotify-state-123")
        XCTAssertEqual(queryValue(named: "code", in: request.url), "spotify-code-123")
    }

    func testCompleteOAuthCallbackForYouTubeForwardsOAuthError() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {"status":"connected","connectedAt":"2026-02-01T08:00:00.000Z","expiresAt":"2026-02-01T09:00:00.000Z","scopes":[]}
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        try await client.completeOAuthCallback(
            IOSOAuthCallback(provider: .youtube, state: "youtube-state-456", code: nil, error: "access_denied")
        )

        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.method, "GET")
        XCTAssertEqual(request.url.path, "/auth/youtube/callback")
        XCTAssertEqual(queryValue(named: "state", in: request.url), "youtube-state-456")
        XCTAssertEqual(queryValue(named: "error", in: request.url), "access_denied")
    }

    func testFetchHealthIncludesBearerAuthAndDecodesPayload() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {"status":"ok","service":"backend","environment":"development","timestamp":"2026-02-01T08:00:00.000Z"}
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let response = try await client.fetchHealth()

        XCTAssertEqual(response.status, "ok")
        XCTAssertEqual(response.service, "backend")
        XCTAssertEqual(session.requests.count, 1)
        XCTAssertEqual(session.requests.first?.method, "GET")
        let authorizationHeader = session.requests.first?.headers.first { $0.key.lowercased() == "authorization" }?.value
        XCTAssertEqual(authorizationHeader, "Bearer test-token")
        XCTAssertEqual(session.requests.first?.url.absoluteString, "http://127.0.0.1:8787/health")
    }

    func testBuildTodayQueueSendsExpectedRequestAndDecodesQueue() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "dateKey":"2026-02-01",
              "builtAt":"2026-02-01T08:00:00.000Z",
              "queue":[{"id":"spotify:sim-track-001","provider":"spotify","kind":"audio","title":"Simulator Morning Focus"}],
              "session":{
                "id":"session:smoke-user:2026-02-01",
                "userId":"smoke-user",
                "state":"ready",
                "currentItemId":"spotify:sim-track-001",
                "createdAt":"2026-02-01T08:00:00.000Z",
                "updatedAt":"2026-02-01T08:00:00.000Z"
              },
              "sources":{
                "spotify":{"status":"included","count":1},
                "youtube":{"status":"included","count":0},
                "articles":{"status":"included","count":0}
              }
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let queue = try await client.buildTodayQueue(
            request: IOSTodayQueueBuildRequest(
                userId: "smoke-user",
                spotifyMaxItems: 2,
                youtube: IOSYouTubeQuery(q: "commute", maxResults: 2)
            )
        )

        XCTAssertEqual(queue.dateKey, "2026-02-01")
        XCTAssertEqual(queue.queue.first?.title, "Simulator Morning Focus")
        XCTAssertEqual(session.requests.count, 1)
        XCTAssertEqual(session.requests.first?.method, "POST")
        XCTAssertEqual(session.requests.first?.url.path, "/curation/queue/today/build")
        XCTAssertNotNil(session.requests.first?.body)
    }

    func testExtractArticleSendsExpectedRequestAndDecodesResponse() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "sourceUrl":"https://example.com/commute",
              "resolvedUrl":"https://example.com/commute",
              "sourceDomain":"example.com",
              "fetchedAt":"2026-02-01T08:00:00.000Z",
              "title":"Commute Notes",
              "excerpt":"Quick summary.",
              "curationItem":{
                "id":"article:commute-notes",
                "provider":"example.com",
                "kind":"article",
                "title":"Commute Notes",
                "canonicalUrl":"https://example.com/commute",
                "readingMinutes":2.5,
                "wordCount":420,
                "tags":[]
              },
              "narration":{
                "fullText":"Quick summary.",
                "charCount":14,
                "wordCount":2,
                "chunkTargetChars":200,
                "chunks":[
                  {"id":"chunk-001","index":0,"text":"Quick summary.","charCount":14,"wordCount":2}
                ]
              }
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let extraction = try await client.extractArticle(url: "https://example.com/commute")

        XCTAssertEqual(extraction.curationItem.id, "article:commute-notes")
        XCTAssertEqual(session.requests.first?.method, "POST")
        XCTAssertEqual(session.requests.first?.url.path, "/articles/extract")
        XCTAssertNotNil(session.requests.first?.body)
    }

    func testRouteMediaIntentUsesIntentRouteEndpoint() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "intentId":"ios-intent-1",
              "handledAt":"2026-02-01T08:00:00.000Z",
              "route":"playback",
              "action":"play",
              "adapter":"spotify-playback",
              "payload":{"spotifyAction":"play","result":{"status":"ok","action":"play","executedAt":"2026-02-01T08:00:01.000Z"}}
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let routed = try await client.routeMediaIntent(
            request: IOSMediaIntentRouteRequest(
                intentId: "ios-intent-1",
                utterance: "play",
                requestedAt: "2026-02-01T08:00:00.000Z",
                action: "play"
            )
        )

        XCTAssertEqual(routed.route, "playback")
        XCTAssertEqual(session.requests.first?.method, "POST")
        XCTAssertEqual(session.requests.first?.url.path, "/intents/route")
    }

    func testCreateRealtimeRelaySessionUsesExpectedEndpointAndBody() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "session":{
                "id":"relay_session_001",
                "provider":"azure-openai",
                "mode":"simulator",
                "endpoint":"wss://example.azure.com/realtime/relay",
                "model":"gpt-realtime-1.5-sim",
                "createdAt":"2026-02-01T08:00:00.000Z",
                "updatedAt":"2026-02-01T08:00:00.000Z",
                "config":{"transport":"websocket","modalities":["text","audio"],"instructions":"Speak briefly."},
                "audioBuffer":{"chunkCount":0,"byteCount":0},
                "conversation":[],
                "responses":[],
                "metadata":{"client":"ios-app-host"}
              },
              "emittedEvents":[
                {
                  "eventId":"relay-event-001",
                  "type":"session.created",
                  "sessionId":"relay_session_001",
                  "emittedAt":"2026-02-01T08:00:00.000Z",
                  "details":{"mode":"simulator"}
                }
              ]
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!, statusCode: 201)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let response = try await client.createRealtimeRelaySession(
            request: IOSRealtimeRelaySessionCreateRequest(
                transport: "websocket",
                modalities: ["text", "audio"],
                instructions: "Speak briefly.",
                metadata: [
                    "client": .string("ios-app-host"),
                    "part": .number(11)
                ]
            )
        )

        XCTAssertEqual(response.session.id, "relay_session_001")
        XCTAssertEqual(response.session.mode, "simulator")
        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.url.path, "/realtime/relay/sessions")
        let body = try jsonObject(from: request.body)
        XCTAssertEqual(body["transport"] as? String, "websocket")
        XCTAssertEqual(body["instructions"] as? String, "Speak briefly.")
        let metadata = try XCTUnwrap(body["metadata"] as? [String: Any])
        XCTAssertEqual(metadata["client"] as? String, "ios-app-host")
        XCTAssertEqual(metadata["part"] as? Double, 11)
    }

    func testReadRealtimeRelaySessionUsesExpectedEndpoint() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "session":{
                "id":"relay_session_001",
                "provider":"azure-openai",
                "mode":"simulator",
                "endpoint":"wss://example.azure.com/realtime/relay",
                "model":"gpt-realtime-1.5-sim",
                "createdAt":"2026-02-01T08:00:00.000Z",
                "updatedAt":"2026-02-01T08:00:02.000Z",
                "config":{"transport":"websocket","modalities":["text","audio"]},
                "audioBuffer":{"chunkCount":0,"byteCount":0},
                "conversation":[],
                "responses":[],
                "metadata":{}
              }
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let response = try await client.readRealtimeRelaySession(sessionId: "relay_session_001")

        XCTAssertEqual(response.session.id, "relay_session_001")
        XCTAssertEqual(session.requests.first?.method, "GET")
        XCTAssertEqual(session.requests.first?.url.path, "/realtime/relay/sessions/relay_session_001")
    }

    func testSendRealtimeRelayEventUsesSessionEventsEndpoint() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "session":{
                "id":"relay_session_001",
                "provider":"azure-openai",
                "mode":"simulator",
                "endpoint":"wss://example.azure.com/realtime/relay",
                "model":"gpt-realtime-1.5-sim",
                "createdAt":"2026-02-01T08:00:00.000Z",
                "updatedAt":"2026-02-01T08:00:02.000Z",
                "config":{"transport":"websocket","modalities":["text","audio"]},
                "audioBuffer":{"chunkCount":0,"byteCount":0},
                "pendingResponseId":"relay_response_001",
                "conversation":[
                  {
                    "id":"relay_turn_001",
                    "role":"user",
                    "modality":"text",
                    "text":"Give me traffic updates.",
                    "createdAt":"2026-02-01T08:00:02.000Z",
                    "sourceEventType":"conversation.item.create"
                  }
                ],
                "responses":[
                  {
                    "id":"relay_response_001",
                    "status":"pending",
                    "createdAt":"2026-02-01T08:00:02.500Z"
                  }
                ],
                "metadata":{}
              },
              "acceptedEvent":{
                "type":"conversation.item.create",
                "eventId":"ios-event-1",
                "item":{
                  "type":"message",
                  "role":"user",
                  "content":[{"type":"input_text","text":"Give me traffic updates."}]
                }
              },
              "emittedEvents":[
                {
                  "eventId":"relay-event-002",
                  "type":"conversation.turn.created",
                  "sessionId":"relay_session_001",
                  "emittedAt":"2026-02-01T08:00:02.000Z",
                  "details":{"role":"user"}
                }
              ]
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let response = try await client.sendRealtimeRelayEvent(
            sessionId: "relay_session_001",
            event: .conversationItemCreate(
                eventId: "ios-event-1",
                item: IOSRealtimeRelayConversationItem(
                    content: [IOSRealtimeRelayConversationInputContent(text: "Give me traffic updates.")]
                )
            )
        )

        XCTAssertEqual(response.session.pendingResponseId, "relay_response_001")
        if case let .conversationItemCreate(eventId, item) = response.acceptedEvent {
            XCTAssertEqual(eventId, "ios-event-1")
            XCTAssertEqual(item.content.first?.text, "Give me traffic updates.")
        } else {
            XCTFail("Expected accepted event to decode as conversation.item.create.")
        }

        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.url.path, "/realtime/relay/sessions/relay_session_001/events")
        let body = try jsonObject(from: request.body)
        let event = try XCTUnwrap(body["event"] as? [String: Any])
        XCTAssertEqual(event["type"] as? String, "conversation.item.create")
    }

    func testInterruptRealtimeRelaySessionUsesExpectedEndpoint() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let payload = """
            {
              "session":{
                "id":"relay_session_001",
                "provider":"azure-openai",
                "mode":"simulator",
                "endpoint":"wss://example.azure.com/realtime/relay",
                "model":"gpt-realtime-1.5-sim",
                "createdAt":"2026-02-01T08:00:00.000Z",
                "updatedAt":"2026-02-01T08:00:03.000Z",
                "config":{"transport":"websocket","modalities":["text","audio"]},
                "audioBuffer":{"chunkCount":0,"byteCount":0},
                "conversation":[],
                "responses":[
                  {
                    "id":"relay_response_001",
                    "status":"cancelled",
                    "createdAt":"2026-02-01T08:00:02.000Z",
                    "cancelledAt":"2026-02-01T08:00:03.000Z"
                  }
                ],
                "metadata":{}
              },
              "action":"cancel_and_clear",
              "interruptedResponseId":"relay_response_001",
              "clearedAudioBuffer":true,
              "emittedEvents":[
                {
                  "eventId":"relay-event-003",
                  "type":"response.cancelled",
                  "sessionId":"relay_session_001",
                  "emittedAt":"2026-02-01T08:00:03.000Z",
                  "responseId":"relay_response_001",
                  "details":{"reason":"cancel_and_clear"}
                }
              ]
            }
            """
            return (
                Data(payload.utf8),
                makeHTTPResponse(url: request.url!)
            )
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )

        let response = try await client.interruptRealtimeRelaySession(
            sessionId: "relay_session_001",
            request: IOSRealtimeRelayInterruptionRequest(
                action: .cancelAndClear,
                responseId: "relay_response_001"
            )
        )

        XCTAssertEqual(response.action, .cancelAndClear)
        XCTAssertEqual(response.interruptedResponseId, "relay_response_001")
        XCTAssertEqual(response.session.responses.first?.status, "cancelled")
        XCTAssertEqual(session.requests.first?.method, "POST")
        XCTAssertEqual(session.requests.first?.url.path, "/realtime/relay/sessions/relay_session_001/interruption")
    }

    @MainActor
    func testStateModelStartCommuteUsingBackendUpdatesNowPlayingFromQueue() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            if request.url?.path == "/curation/queue/today/build" {
                let payload = """
                {
                  "dateKey":"2026-02-01",
                  "builtAt":"2026-02-01T08:00:00.000Z",
                  "queue":[{"id":"youtube:sim-commute-brief","provider":"youtube","kind":"video","title":"Simulator Commute Briefing"}],
                  "session":{
                    "id":"session:smoke-user:2026-02-01",
                    "userId":"smoke-user",
                    "state":"ready",
                    "currentItemId":"youtube:sim-commute-brief",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:00.000Z"
                  },
                  "sources":{
                    "spotify":{"status":"included","count":0},
                    "youtube":{"status":"included","count":1},
                    "articles":{"status":"included","count":1}
                  }
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            if request.url?.path == "/curation/sessions/session:smoke-user:2026-02-01/transition" {
                let payload = """
                {
                  "transitionedAt":"2026-02-01T08:00:03.000Z",
                  "previousState":"ready",
                  "session":{
                    "id":"session:smoke-user:2026-02-01",
                    "userId":"smoke-user",
                    "state":"active",
                    "currentItemId":"youtube:sim-commute-brief",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:03.000Z",
                    "startedAt":"2026-02-01T08:00:03.000Z"
                  }
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            throw URLError(.badURL)
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )
        let model = IOSShellStateModel()

        model.completeOnboarding()
        XCTAssertTrue(model.linkAccount(named: "Spotify"))
        XCTAssertTrue(model.captureLink(title: "Article", rawURL: "https://example.com/article"))
        XCTAssertEqual(model.currentFlow, .commuteStart)

        let started = try await model.startCommuteUsingBackend(
            named: "Office",
            userId: "smoke-user",
            youtubeQuery: "commute",
            backendClient: client
        )

        XCTAssertTrue(started)
        XCTAssertEqual(model.currentFlow, .nowPlaying)
        XCTAssertEqual(model.nowPlayingTitle, "Simulator Commute Briefing")
    }

    @MainActor
    func testStateModelSendRealtimeTextInputStartsSessionAndCapturesAssistantOutput() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let path = request.url?.path
            if path == "/realtime/relay/sessions" {
                let payload = """
                {
                  "session":{
                    "id":"relay_session_001",
                    "provider":"azure-openai",
                    "mode":"simulator",
                    "endpoint":"wss://example.azure.com/realtime/relay",
                    "model":"gpt-realtime-1.5-sim",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:00.000Z",
                    "config":{"transport":"websocket","modalities":["text","audio"]},
                    "audioBuffer":{"chunkCount":0,"byteCount":0},
                    "conversation":[],
                    "responses":[],
                    "metadata":{"client":"ios-app-host"}
                  },
                  "emittedEvents":[
                    {
                      "eventId":"relay-event-001",
                      "type":"session.created",
                      "sessionId":"relay_session_001",
                      "emittedAt":"2026-02-01T08:00:00.000Z",
                      "details":{"mode":"simulator"}
                    }
                  ]
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!, statusCode: 201)
                )
            }

            if path == "/realtime/relay/sessions/relay_session_001/events" {
                let body = try jsonObject(from: request.httpBody)
                let event = try XCTUnwrap(body["event"] as? [String: Any])
                let eventType = try XCTUnwrap(event["type"] as? String)
                if eventType == "conversation.item.create" {
                    let payload = """
                    {
                      "session":{
                        "id":"relay_session_001",
                        "provider":"azure-openai",
                        "mode":"simulator",
                        "endpoint":"wss://example.azure.com/realtime/relay",
                        "model":"gpt-realtime-1.5-sim",
                        "createdAt":"2026-02-01T08:00:00.000Z",
                        "updatedAt":"2026-02-01T08:00:01.000Z",
                        "config":{"transport":"websocket","modalities":["text","audio"]},
                        "audioBuffer":{"chunkCount":0,"byteCount":0},
                        "conversation":[
                          {
                            "id":"relay_turn_user_001",
                            "role":"user",
                            "modality":"text",
                            "text":"What's traffic?",
                            "createdAt":"2026-02-01T08:00:01.000Z",
                            "sourceEventType":"conversation.item.create"
                          }
                        ],
                        "responses":[],
                        "metadata":{"client":"ios-app-host"}
                      },
                      "acceptedEvent":{
                        "type":"conversation.item.create",
                        "eventId":"ios-event-1",
                        "item":{
                          "type":"message",
                          "role":"user",
                          "content":[{"type":"input_text","text":"What's traffic?"}]
                        }
                      },
                      "emittedEvents":[
                        {
                          "eventId":"relay-event-002",
                          "type":"conversation.turn.created",
                          "sessionId":"relay_session_001",
                          "emittedAt":"2026-02-01T08:00:01.000Z",
                          "details":{"role":"user"}
                        }
                      ]
                    }
                    """
                    return (
                        Data(payload.utf8),
                        makeHTTPResponse(url: request.url!)
                    )
                }

                if eventType == "response.create" {
                    let payload = """
                    {
                      "session":{
                        "id":"relay_session_001",
                        "provider":"azure-openai",
                        "mode":"simulator",
                        "endpoint":"wss://example.azure.com/realtime/relay",
                        "model":"gpt-realtime-1.5-sim",
                        "createdAt":"2026-02-01T08:00:00.000Z",
                        "updatedAt":"2026-02-01T08:00:02.000Z",
                        "config":{"transport":"websocket","modalities":["text","audio"]},
                        "audioBuffer":{"chunkCount":0,"byteCount":0},
                        "pendingResponseId":"relay_response_001",
                        "conversation":[
                          {
                            "id":"relay_turn_user_001",
                            "role":"user",
                            "modality":"text",
                            "text":"What's traffic?",
                            "createdAt":"2026-02-01T08:00:01.000Z",
                            "sourceEventType":"conversation.item.create"
                          }
                        ],
                        "responses":[
                          {
                            "id":"relay_response_001",
                            "status":"pending",
                            "createdAt":"2026-02-01T08:00:02.000Z"
                          }
                        ],
                        "metadata":{"client":"ios-app-host"}
                      },
                      "acceptedEvent":{"type":"response.create","eventId":"ios-event-2"},
                      "emittedEvents":[
                        {
                          "eventId":"relay-event-003",
                          "type":"response.created",
                          "sessionId":"relay_session_001",
                          "emittedAt":"2026-02-01T08:00:02.000Z",
                          "responseId":"relay_response_001",
                          "details":{"mode":"simulator"}
                        }
                      ]
                    }
                    """
                    return (
                        Data(payload.utf8),
                        makeHTTPResponse(url: request.url!)
                    )
                }
            }

            if path == "/realtime/relay/sessions/relay_session_001" {
                let payload = """
                {
                  "session":{
                    "id":"relay_session_001",
                    "provider":"azure-openai",
                    "mode":"simulator",
                    "endpoint":"wss://example.azure.com/realtime/relay",
                    "model":"gpt-realtime-1.5-sim",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:03.000Z",
                    "config":{"transport":"websocket","modalities":["text","audio"]},
                    "audioBuffer":{"chunkCount":0,"byteCount":0},
                    "conversation":[
                      {
                        "id":"relay_turn_user_001",
                        "role":"user",
                        "modality":"text",
                        "text":"What's traffic?",
                        "createdAt":"2026-02-01T08:00:01.000Z",
                        "sourceEventType":"conversation.item.create"
                      },
                      {
                        "id":"relay_turn_assistant_001",
                        "role":"assistant",
                        "modality":"text",
                        "text":"Simulator response: Route is clear.",
                        "createdAt":"2026-02-01T08:00:03.000Z",
                        "sourceEventType":"response.create",
                        "responseId":"relay_response_001"
                      }
                    ],
                    "responses":[
                      {
                        "id":"relay_response_001",
                        "status":"completed",
                        "createdAt":"2026-02-01T08:00:02.000Z",
                        "completedAt":"2026-02-01T08:00:03.000Z",
                        "outputText":"Simulator response: Route is clear."
                      }
                    ],
                    "metadata":{"client":"ios-app-host"}
                  }
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            throw URLError(.badURL)
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )
        let model = IOSShellStateModel(
            currentFlow: .nowPlaying,
            activeCommuteName: "Office",
            nowPlayingTitle: "Briefing"
        )

        let sent = try await model.sendRealtimeTextInput("What's traffic?", backendClient: client)

        XCTAssertTrue(sent)
        XCTAssertEqual(model.realtimeSessionId, "relay_session_001")
        XCTAssertEqual(model.realtimeLastUserInput, "What's traffic?")
        XCTAssertEqual(model.realtimeAssistantOutput, "Simulator response: Route is clear.")
        XCTAssertNil(model.realtimePendingResponseId)
        XCTAssertTrue(model.realtimeRecentEventTypes.contains("response.created"))
    }

    @MainActor
    func testStateModelSendRealtimeAudioInputCommitsTranscriptAndRequestsResponse() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let path = request.url?.path
            if path == "/realtime/relay/sessions/relay_session_001/events" {
                let body = try jsonObject(from: request.httpBody)
                let event = try XCTUnwrap(body["event"] as? [String: Any])
                let eventType = try XCTUnwrap(event["type"] as? String)
                if eventType == "input_audio_buffer.commit" {
                    let payload = """
                    {
                      "session":{
                        "id":"relay_session_001",
                        "provider":"azure-openai",
                        "mode":"simulator",
                        "endpoint":"wss://example.azure.com/realtime/relay",
                        "model":"gpt-realtime-1.5-sim",
                        "createdAt":"2026-02-01T08:00:00.000Z",
                        "updatedAt":"2026-02-01T08:00:01.000Z",
                        "config":{"transport":"websocket","modalities":["text","audio"]},
                        "audioBuffer":{"chunkCount":0,"byteCount":0,"lastCommittedAt":"2026-02-01T08:00:01.000Z"},
                        "conversation":[
                          {
                            "id":"relay_turn_user_audio_001",
                            "role":"user",
                            "modality":"audio",
                            "text":"Hello Albert.",
                            "createdAt":"2026-02-01T08:00:01.000Z",
                            "sourceEventType":"input_audio_buffer.commit"
                          }
                        ],
                        "responses":[],
                        "metadata":{}
                      },
                      "acceptedEvent":{"type":"input_audio_buffer.commit","eventId":"ios-event-commit","transcript":"Hello Albert."},
                      "emittedEvents":[
                        {
                          "eventId":"relay-event-commit",
                          "type":"input_audio_buffer.committed",
                          "sessionId":"relay_session_001",
                          "emittedAt":"2026-02-01T08:00:01.000Z",
                          "details":{"hasTranscript":true}
                        }
                      ]
                    }
                    """
                    return (
                        Data(payload.utf8),
                        makeHTTPResponse(url: request.url!)
                    )
                }

                if eventType == "response.create" {
                    let payload = """
                    {
                      "session":{
                        "id":"relay_session_001",
                        "provider":"azure-openai",
                        "mode":"simulator",
                        "endpoint":"wss://example.azure.com/realtime/relay",
                        "model":"gpt-realtime-1.5-sim",
                        "createdAt":"2026-02-01T08:00:00.000Z",
                        "updatedAt":"2026-02-01T08:00:02.000Z",
                        "config":{"transport":"websocket","modalities":["text","audio"]},
                        "audioBuffer":{"chunkCount":0,"byteCount":0,"lastCommittedAt":"2026-02-01T08:00:01.000Z"},
                        "pendingResponseId":"relay_response_audio_001",
                        "conversation":[
                          {
                            "id":"relay_turn_user_audio_001",
                            "role":"user",
                            "modality":"audio",
                            "text":"Hello Albert.",
                            "createdAt":"2026-02-01T08:00:01.000Z",
                            "sourceEventType":"input_audio_buffer.commit"
                          }
                        ],
                        "responses":[
                          {
                            "id":"relay_response_audio_001",
                            "status":"pending",
                            "createdAt":"2026-02-01T08:00:02.000Z"
                          }
                        ],
                        "metadata":{}
                      },
                      "acceptedEvent":{"type":"response.create","eventId":"ios-event-response"},
                      "emittedEvents":[
                        {
                          "eventId":"relay-event-response",
                          "type":"response.created",
                          "sessionId":"relay_session_001",
                          "emittedAt":"2026-02-01T08:00:02.000Z",
                          "responseId":"relay_response_audio_001",
                          "details":{"mode":"simulator"}
                        }
                      ]
                    }
                    """
                    return (
                        Data(payload.utf8),
                        makeHTTPResponse(url: request.url!)
                    )
                }
            }

            if path == "/realtime/relay/sessions/relay_session_001" {
                let payload = """
                {
                  "session":{
                    "id":"relay_session_001",
                    "provider":"azure-openai",
                    "mode":"simulator",
                    "endpoint":"wss://example.azure.com/realtime/relay",
                    "model":"gpt-realtime-1.5-sim",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:03.000Z",
                    "config":{"transport":"websocket","modalities":["text","audio"]},
                    "audioBuffer":{"chunkCount":0,"byteCount":0,"lastCommittedAt":"2026-02-01T08:00:01.000Z"},
                    "conversation":[
                      {
                        "id":"relay_turn_user_audio_001",
                        "role":"user",
                        "modality":"audio",
                        "text":"Hello Albert.",
                        "createdAt":"2026-02-01T08:00:01.000Z",
                        "sourceEventType":"input_audio_buffer.commit"
                      },
                      {
                        "id":"relay_turn_assistant_audio_001",
                        "role":"assistant",
                        "modality":"text",
                        "text":"Simulator response: Hello back.",
                        "createdAt":"2026-02-01T08:00:03.000Z",
                        "sourceEventType":"response.create",
                        "responseId":"relay_response_audio_001"
                      }
                    ],
                    "responses":[
                      {
                        "id":"relay_response_audio_001",
                        "status":"completed",
                        "createdAt":"2026-02-01T08:00:02.000Z",
                        "completedAt":"2026-02-01T08:00:03.000Z",
                        "outputText":"Simulator response: Hello back."
                      }
                    ],
                    "metadata":{}
                  }
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            throw URLError(.badURL)
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )
        let model = IOSShellStateModel(
            currentFlow: .nowPlaying,
            activeCommuteName: "Office",
            nowPlayingTitle: "Briefing",
            realtimeSessionId: "relay_session_001",
            realtimeSessionMode: "simulator"
        )

        let sent = try await model.sendRealtimeAudioInput(
            base64Audio: nil,
            transcript: "Hello Albert.",
            backendClient: client
        )

        XCTAssertTrue(sent)
        XCTAssertEqual(model.realtimeLastUserInput, "Hello Albert.")
        XCTAssertEqual(model.realtimeAssistantOutput, "Simulator response: Hello back.")

        let eventRequests = session.requests.filter { $0.url.path == "/realtime/relay/sessions/relay_session_001/events" }
        XCTAssertEqual(eventRequests.count, 2)
        let firstEventBody = try jsonObject(from: eventRequests.first?.body)
        let firstEvent = try XCTUnwrap(firstEventBody["event"] as? [String: Any])
        XCTAssertEqual(firstEvent["type"] as? String, "input_audio_buffer.commit")
    }

    @MainActor
    func testStateModelPlaybackCommandInterruptsRealtimeBeforeRoutingIntent() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let path = request.url?.path
            if path == "/realtime/relay/sessions/relay_session_001/interruption" {
                let payload = """
                {
                  "session":{
                    "id":"relay_session_001",
                    "provider":"azure-openai",
                    "mode":"simulator",
                    "endpoint":"wss://example.azure.com/realtime/relay",
                    "model":"gpt-realtime-1.5-sim",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:04.000Z",
                    "config":{"transport":"websocket","modalities":["text","audio"]},
                    "audioBuffer":{"chunkCount":0,"byteCount":0},
                    "conversation":[],
                    "responses":[
                      {
                        "id":"relay_response_001",
                        "status":"cancelled",
                        "createdAt":"2026-02-01T08:00:02.000Z",
                        "cancelledAt":"2026-02-01T08:00:04.000Z"
                      }
                    ],
                    "metadata":{}
                  },
                  "action":"cancel_and_clear",
                  "interruptedResponseId":"relay_response_001",
                  "clearedAudioBuffer":true,
                  "emittedEvents":[
                    {
                      "eventId":"relay-event-handoff",
                      "type":"response.cancelled",
                      "sessionId":"relay_session_001",
                      "emittedAt":"2026-02-01T08:00:04.000Z",
                      "responseId":"relay_response_001",
                      "details":{"reason":"cancel_and_clear"}
                    }
                  ]
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            if path == "/intents/route" {
                let payload = """
                {
                  "intentId":"ios-intent-1",
                  "handledAt":"2026-02-01T08:00:05.000Z",
                  "route":"playback",
                  "action":"pause",
                  "adapter":"spotify-playback"
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            throw URLError(.badURL)
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )
        let model = IOSShellStateModel(
            currentFlow: .nowPlaying,
            realtimeSessionId: "relay_session_001",
            realtimeSessionMode: "simulator",
            realtimePendingResponseId: "relay_response_001",
            realtimeBufferedAudioChunkCount: 2
        )

        let routed = try await model.routePlaybackCommand(.pause, backendClient: client)

        XCTAssertTrue(routed)
        XCTAssertTrue(model.isPlaybackPaused)
        XCTAssertNil(model.realtimePendingResponseId)
        XCTAssertEqual(session.requests.map(\.url.path), [
            "/realtime/relay/sessions/relay_session_001/interruption",
            "/intents/route"
        ])
    }

    @MainActor
    func testStateModelPlaybackCommandContinuesWhenRealtimeInterruptionFails() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        session.responder = { request in
            let path = request.url?.path
            if path == "/realtime/relay/sessions/relay_session_001/interruption" {
                let payload = """
                {
                  "error":"Relay handoff unavailable."
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!, statusCode: 503)
                )
            }

            if path == "/intents/route" {
                let payload = """
                {
                  "intentId":"ios-intent-2",
                  "handledAt":"2026-02-01T08:00:06.000Z",
                  "route":"playback",
                  "action":"play",
                  "adapter":"spotify-playback"
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            throw URLError(.badURL)
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )
        let model = IOSShellStateModel(
            currentFlow: .nowPlaying,
            isPlaybackPaused: true,
            realtimeSessionId: "relay_session_001",
            realtimeSessionMode: "simulator",
            realtimePendingResponseId: "relay_response_002",
            realtimeBufferedAudioChunkCount: 1
        )

        let routed = try await model.routePlaybackCommand(.play, backendClient: client)

        XCTAssertTrue(routed)
        XCTAssertFalse(model.isPlaybackPaused)
        XCTAssertEqual(model.realtimeErrorMessage, "Relay handoff unavailable.")
        XCTAssertEqual(session.requests.map(\.url.path), [
            "/realtime/relay/sessions/relay_session_001/interruption",
            "/intents/route"
        ])
    }

    @MainActor
    func testStateModelInvokesArticleNarrationSpeakerFromRealtimeToolCallResult() async throws {
        let session = MockBackendSession()
        let baseURL = URL(string: "http://127.0.0.1:8787")!
        var eventRequestCount = 0
        session.responder = { request in
            let path = request.url?.path
            if path == "/realtime/relay/sessions/relay_session_001/events" {
                eventRequestCount += 1
                if eventRequestCount == 1 {
                    let payload = """
                    {
                      "session":{
                        "id":"relay_session_001",
                        "provider":"azure-openai",
                        "mode":"simulator",
                        "endpoint":"wss://example.azure.com/realtime/relay",
                        "model":"gpt-realtime-1.5-sim",
                        "createdAt":"2026-02-01T08:00:00.000Z",
                        "updatedAt":"2026-02-01T08:00:01.000Z",
                        "config":{"transport":"websocket","modalities":["text","audio"]},
                        "audioBuffer":{"chunkCount":0,"byteCount":0,"lastCommittedAt":"2026-02-01T08:00:01.000Z"},
                        "conversation":[
                          {
                            "id":"relay_turn_user_audio_001",
                            "role":"user",
                            "modality":"audio",
                            "text":"I want to listen to Post-auth Commute Flow Notes article.",
                            "createdAt":"2026-02-01T08:00:01.000Z",
                            "sourceEventType":"input_audio_buffer.commit"
                          }
                        ],
                        "responses":[],
                        "metadata":{}
                      },
                      "acceptedEvent":{"type":"input_audio_buffer.commit","transcript":"I want to listen to Post-auth Commute Flow Notes article."},
                      "emittedEvents":[
                        {
                          "eventId":"relay-event-article-001",
                          "type":"input_audio_buffer.committed",
                          "sessionId":"relay_session_001",
                          "emittedAt":"2026-02-01T08:00:01.000Z",
                          "details":{"hasTranscript":true}
                        }
                      ]
                    }
                    """
                    return (
                        Data(payload.utf8),
                        makeHTTPResponse(url: request.url!)
                    )
                }

                let payload = """
                {
                  "session":{
                    "id":"relay_session_001",
                    "provider":"azure-openai",
                    "mode":"simulator",
                    "endpoint":"wss://example.azure.com/realtime/relay",
                    "model":"gpt-realtime-1.5-sim",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:02.000Z",
                    "config":{"transport":"websocket","modalities":["text","audio"]},
                    "audioBuffer":{"chunkCount":0,"byteCount":0,"lastCommittedAt":"2026-02-01T08:00:01.000Z"},
                    "pendingResponseId":"relay_response_article_001",
                    "conversation":[
                      {
                        "id":"relay_turn_user_audio_001",
                        "role":"user",
                        "modality":"audio",
                        "text":"I want to listen to Post-auth Commute Flow Notes article.",
                        "createdAt":"2026-02-01T08:00:01.000Z",
                        "sourceEventType":"input_audio_buffer.commit"
                      }
                    ],
                    "responses":[
                      {
                        "id":"relay_response_article_001",
                        "status":"pending",
                        "createdAt":"2026-02-01T08:00:02.000Z"
                      }
                    ],
                    "metadata":{}
                  },
                  "acceptedEvent":{"type":"response.create"},
                  "emittedEvents":[
                    {
                      "eventId":"relay-event-article-002",
                      "type":"response.created",
                      "sessionId":"relay_session_001",
                      "emittedAt":"2026-02-01T08:00:02.000Z",
                      "responseId":"relay_response_article_001",
                      "details":{"mode":"simulator"}
                    }
                  ]
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            if path == "/realtime/relay/sessions/relay_session_001" {
                let payload = """
                {
                  "session":{
                    "id":"relay_session_001",
                    "provider":"azure-openai",
                    "mode":"simulator",
                    "endpoint":"wss://example.azure.com/realtime/relay",
                    "model":"gpt-realtime-1.5-sim",
                    "createdAt":"2026-02-01T08:00:00.000Z",
                    "updatedAt":"2026-02-01T08:00:03.000Z",
                    "config":{"transport":"websocket","modalities":["text","audio"]},
                    "audioBuffer":{"chunkCount":0,"byteCount":0,"lastCommittedAt":"2026-02-01T08:00:01.000Z"},
                    "conversation":[
                      {
                        "id":"relay_turn_user_audio_001",
                        "role":"user",
                        "modality":"audio",
                        "text":"I want to listen to Post-auth Commute Flow Notes article.",
                        "createdAt":"2026-02-01T08:00:01.000Z",
                        "sourceEventType":"input_audio_buffer.commit"
                      },
                      {
                        "id":"relay_turn_assistant_001",
                        "role":"assistant",
                        "modality":"text",
                        "text":"Tool call intent.route completed via saved-article-narration for article-narration/read.",
                        "createdAt":"2026-02-01T08:00:03.000Z",
                        "sourceEventType":"tool.call",
                        "responseId":"relay_response_article_001"
                      }
                    ],
                    "responses":[
                      {
                        "id":"relay_response_article_001",
                        "status":"completed",
                        "createdAt":"2026-02-01T08:00:02.000Z",
                        "completedAt":"2026-02-01T08:00:03.000Z",
                        "outputText":"Tool call intent.route completed via saved-article-narration for article-narration/read."
                      }
                    ],
                    "toolCalls":[
                      {
                        "toolCallId":"relay_tool_call_article_001",
                        "name":"intent.route",
                        "status":"succeeded",
                        "completedAt":"2026-02-01T08:00:03.000Z",
                        "output":{
                          "routedIntent":{
                            "intentId":"intent-article-read",
                            "handledAt":"2026-02-01T08:00:03.000Z",
                            "route":"article-narration",
                            "action":"read",
                            "adapter":"saved-article-narration",
                            "payload":{
                              "article":{
                                "id":"article:post-auth-commute-flow-notes",
                                "provider":"example.com",
                                "kind":"article",
                                "title":"Post-auth Commute Flow Notes",
                                "canonicalUrl":"https://example.com/stories/post-auth-commute-flow-notes",
                                "readingMinutes":2,
                                "wordCount":320,
                                "tags":[]
                              },
                              "narration":{
                                "fullText":"Narrated commute article body.",
                                "charCount":29,
                                "wordCount":4,
                                "chunkTargetChars":200,
                                "chunks":[
                                  {
                                    "id":"chunk-001",
                                    "index":0,
                                    "text":"Narrated commute article body.",
                                    "charCount":29,
                                    "wordCount":4
                                  }
                                ]
                              }
                            }
                          }
                        }
                      }
                    ],
                    "metadata":{}
                  }
                }
                """
                return (
                    Data(payload.utf8),
                    makeHTTPResponse(url: request.url!)
                )
            }

            throw URLError(.badURL)
        }

        let client = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: "test-token"
            ),
            session: session
        )
        var spokenNarrations: [String] = []
        let model = IOSShellStateModel(
            currentFlow: .nowPlaying,
            activeCommuteName: "Office",
            nowPlayingTitle: "Briefing",
            realtimeSessionId: "relay_session_001",
            realtimeSessionMode: "simulator",
            articleNarrationSpeaker: { narration in
                spokenNarrations.append(narration)
                return true
            }
        )

        let sent = try await model.sendRealtimeAudioInput(
            base64Audio: nil,
            transcript: "I want to listen to Post-auth Commute Flow Notes article.",
            backendClient: client
        )

        XCTAssertTrue(sent)
        XCTAssertEqual(spokenNarrations, ["Narrated commute article body."])
        XCTAssertEqual(model.realtimeAssistantOutput, "Narrating saved article: Post-auth Commute Flow Notes")
    }
}
