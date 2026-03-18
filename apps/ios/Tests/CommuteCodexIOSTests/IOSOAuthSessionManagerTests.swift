import XCTest
@testable import CommuteCodexIOS

@available(macOS 12.0, iOS 15.0, *)
private final class MockOAuthAuthorizationURLProvider: IOSOAuthAuthorizationURLProviding, IOSOAuthCallbackCompleting {
    var requestedProviders: [IOSOAuthProvider] = []
    var completedCallbacks: [IOSOAuthCallback] = []
    var result: Result<URL, Error>
    var callbackCompletionResult: Result<Void, Error> = .success(())

    init(result: Result<URL, Error>) {
        self.result = result
    }

    func fetchOAuthAuthorizationURL(for provider: IOSOAuthProvider) async throws -> URL {
        requestedProviders.append(provider)
        return try result.get()
    }

    func completeOAuthCallback(_ callback: IOSOAuthCallback) async throws {
        completedCallbacks.append(callback)
        try callbackCompletionResult.get()
    }
}

@available(macOS 12.0, iOS 15.0, *)
private final class MockOAuthWebAuthenticationSessionStarter: IOSOAuthWebAuthenticationSessionStarting {
    struct Request: Equatable {
        let authURL: URL
        let callbackScheme: String
    }

    var startedRequests: [Request] = []
    var result: Result<URL, Error>

    init(result: Result<URL, Error>) {
        self.result = result
    }

    func authenticate(using authURL: URL, callbackScheme: String) async throws -> URL {
        startedRequests.append(Request(authURL: authURL, callbackScheme: callbackScheme))
        return try result.get()
    }
}

private enum MockOAuthTestError: Error {
    case webSessionFailed
}

@available(macOS 12.0, iOS 15.0, *)
final class IOSOAuthSessionManagerTests: XCTestCase {
    func testConnectFetchesAuthURLAndParsesSuccessCallback() async throws {
        let authURL = try XCTUnwrap(URL(string: "https://accounts.spotify.com/authorize?state=state-123"))
        let callbackURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback/spotify?code=spotify-code-123&state=state-123")
        )
        let authURLProvider = MockOAuthAuthorizationURLProvider(result: .success(authURL))
        let webAuthenticationSessionStarter = MockOAuthWebAuthenticationSessionStarter(result: .success(callbackURL))
        let manager = IOSOAuthSessionManager(
            callbackScheme: "commutecodex",
            authURLProvider: authURLProvider,
            callbackCompleter: authURLProvider,
            webAuthenticationSessionStarter: webAuthenticationSessionStarter
        )

        let callback = try await manager.connect(provider: .spotify)

        XCTAssertEqual(authURLProvider.requestedProviders, [.spotify])
        XCTAssertEqual(
            webAuthenticationSessionStarter.startedRequests,
            [.init(authURL: authURL, callbackScheme: "commutecodex")]
        )
        XCTAssertEqual(callback.provider, .spotify)
        XCTAssertEqual(callback.code, "spotify-code-123")
        XCTAssertEqual(callback.state, "state-123")
        XCTAssertTrue(callback.isLinkSuccess)
        XCTAssertEqual(authURLProvider.completedCallbacks, [callback])
    }

    func testConnectParsesErrorCallbackPayload() async throws {
        let authURL = try XCTUnwrap(
            URL(
                string: "https://accounts.google.com/o/oauth2/v2/auth?state=state-401&redirect_uri=com.googleusercontent.apps.12345-abc%3A%2Foauth2redirect%2Fgoogle"
            )
        )
        let callbackURL = try XCTUnwrap(
            URL(string: "com.googleusercontent.apps.12345-abc:/oauth2redirect/google?error=access_denied&state=state-401")
        )
        let authProvider = MockOAuthAuthorizationURLProvider(result: .success(authURL))
        let webAuthenticationSessionStarter = MockOAuthWebAuthenticationSessionStarter(result: .success(callbackURL))
        let manager = IOSOAuthSessionManager(
            callbackScheme: "commutecodex",
            authURLProvider: authProvider,
            callbackCompleter: authProvider,
            webAuthenticationSessionStarter: webAuthenticationSessionStarter
        )

        let callback = try await manager.connect(provider: .youtube)

        XCTAssertEqual(
            webAuthenticationSessionStarter.startedRequests,
            [.init(authURL: authURL, callbackScheme: "com.googleusercontent.apps.12345-abc")]
        )
        XCTAssertEqual(callback.provider, .youtube)
        XCTAssertEqual(callback.error, "access_denied")
        XCTAssertEqual(callback.state, "state-401")
        XCTAssertFalse(callback.isLinkSuccess)
        XCTAssertEqual(authProvider.completedCallbacks, [callback])
    }

    func testConnectMapsMissingYouTubeAuthRouteToExplicitError() async throws {
        let authProvider = MockOAuthAuthorizationURLProvider(
            result: .failure(IOSBackendClientError.server(statusCode: 404, payload: nil))
        )
        let manager = IOSOAuthSessionManager(
            callbackScheme: "commutecodex",
            authURLProvider: authProvider,
            callbackCompleter: authProvider,
            webAuthenticationSessionStarter: MockOAuthWebAuthenticationSessionStarter(
                result: .failure(MockOAuthTestError.webSessionFailed)
            )
        )

        do {
            _ = try await manager.connect(provider: .youtube)
            XCTFail("Expected connect(provider:) to throw when YouTube auth route is unavailable.")
        } catch let error as IOSOAuthSessionManagerError {
            guard case let .providerAuthRouteUnavailable(provider, path) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(provider, .youtube)
            XCTAssertEqual(path, "/youtube/auth/url")
        }
    }

    func testConnectPropagatesWebAuthenticationFailure() async throws {
        let authURL = try XCTUnwrap(URL(string: "https://accounts.spotify.com/authorize?state=state-123"))
        let authURLProvider = MockOAuthAuthorizationURLProvider(result: .success(authURL))
        let manager = IOSOAuthSessionManager(
            callbackScheme: "commutecodex",
            authURLProvider: authURLProvider,
            callbackCompleter: authURLProvider,
            webAuthenticationSessionStarter: MockOAuthWebAuthenticationSessionStarter(
                result: .failure(MockOAuthTestError.webSessionFailed)
            )
        )

        do {
            _ = try await manager.connect(provider: .spotify)
            XCTFail("Expected connect(provider:) to throw when ASWebAuthenticationSession fails.")
        } catch let error as IOSOAuthSessionManagerError {
            guard case let .authenticationSessionFailed(provider, underlying) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(provider, .spotify)
            XCTAssertTrue(underlying is MockOAuthTestError)
        }
    }

    func testConnectThrowsWhenBackendCallbackCompletionFails() async throws {
        let authURL = try XCTUnwrap(URL(string: "https://accounts.spotify.com/authorize?state=state-123"))
        let callbackURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback/spotify?code=spotify-code-123&state=state-123")
        )
        let authURLProvider = MockOAuthAuthorizationURLProvider(result: .success(authURL))
        authURLProvider.callbackCompletionResult = .failure(IOSBackendClientError.server(statusCode: 500, payload: nil))
        let manager = IOSOAuthSessionManager(
            callbackScheme: "commutecodex",
            authURLProvider: authURLProvider,
            callbackCompleter: authURLProvider,
            webAuthenticationSessionStarter: MockOAuthWebAuthenticationSessionStarter(result: .success(callbackURL))
        )

        do {
            _ = try await manager.connect(provider: .spotify)
            XCTFail("Expected connect(provider:) to throw when backend callback completion fails.")
        } catch let error as IOSOAuthSessionManagerError {
            guard case let .callbackCompletionFailed(provider, underlying) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(provider, .spotify)
            XCTAssertTrue(underlying is IOSBackendClientError)
        }
    }
}
