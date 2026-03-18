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
              "session":{"id":"session:smoke-user:2026-02-01","state":"ready"}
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
                  "session":{"id":"session:smoke-user:2026-02-01","state":"ready"}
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
}
