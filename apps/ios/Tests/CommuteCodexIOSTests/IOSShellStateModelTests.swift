import XCTest
@testable import CommuteCodexIOS

@available(macOS 12.0, iOS 15.0, *)
private final class MockOAuthSessionManager: IOSOAuthSessionManaging {
    var requestedProviders: [IOSOAuthProvider] = []
    var result: Result<IOSOAuthCallback, Error>

    init(result: Result<IOSOAuthCallback, Error>) {
        self.result = result
    }

    func connect(provider: IOSOAuthProvider) async throws -> IOSOAuthCallback {
        requestedProviders.append(provider)
        return try result.get()
    }
}

@available(macOS 12.0, iOS 15.0, *)
private final class PendingOAuthSessionManager: IOSOAuthSessionManaging {
    var requestedProviders: [IOSOAuthProvider] = []
    var onConnectStarted: (() -> Void)?
    private var continuation: CheckedContinuation<IOSOAuthCallback, Error>?

    func connect(provider: IOSOAuthProvider) async throws -> IOSOAuthCallback {
        requestedProviders.append(provider)
        onConnectStarted?()
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
        }
    }

    func resume(with result: Result<IOSOAuthCallback, Error>) {
        guard let continuation else {
            return
        }
        self.continuation = nil
        continuation.resume(with: result)
    }
}

private enum MockOAuthConnectionError: Error {
    case connectFailed
}

@available(macOS 10.15, iOS 13.0, *)
@MainActor
final class IOSShellStateModelTests: XCTestCase {
    func testInitialStateStartsInOnboarding() {
        let model = IOSShellStateModel()

        XCTAssertEqual(model.currentFlow, .onboarding)
        XCTAssertNil(model.linkedAccountName)
        XCTAssertEqual(model.linkedProviderStatuses, IOSOAuthProvider.defaultLinkedStatuses)
        XCTAssertTrue(model.capturedLinks.isEmpty)
        XCTAssertNil(model.activeCommuteName)
        XCTAssertNil(model.nowPlayingTitle)
        XCTAssertNil(model.lastOAuthCallback)
        XCTAssertNil(model.oauthConnectionInProgressProvider)
        XCTAssertNil(model.oauthConnectionErrorMessage)
        XCTAssertNil(model.commuteStartBlockMessage)
        XCTAssertTrue(model.extractedArticleNarrationItems.isEmpty)
        XCTAssertFalse(model.addLinkCaptureInProgress)
        XCTAssertNil(model.addLinkErrorMessage)
        XCTAssertNil(model.activeSessionId)
        XCTAssertNil(model.activeSessionState)
        XCTAssertNil(model.queueSummary)
        XCTAssertFalse(model.playbackControlInProgress)
        XCTAssertNil(model.playbackControlErrorMessage)
        XCTAssertFalse(model.isPlaybackPaused)
        XCTAssertNil(model.lastAlbertInvokePath)
        XCTAssertNil(model.realtimeSessionId)
        XCTAssertNil(model.realtimeSessionMode)
        XCTAssertNil(model.realtimePendingResponseId)
        XCTAssertNil(model.realtimeAssistantOutput)
        XCTAssertNil(model.realtimeLastUserInput)
        XCTAssertEqual(model.realtimeBufferedAudioChunkCount, 0)
        XCTAssertTrue(model.realtimeRecentEventTypes.isEmpty)
        XCTAssertFalse(model.realtimeInteractionInProgress)
        XCTAssertNil(model.realtimeErrorMessage)
        XCTAssertEqual(model.realtimeHandoffState, .idle)
        XCTAssertFalse(model.hasLinkedProvider)
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .notLinked)
        XCTAssertEqual(model.oauthProviderStatuses[.youtube], .notLinked)
    }

    func testHappyPathTransitionsAcrossAllShellFlows() {
        let model = IOSShellStateModel()

        model.completeOnboarding()
        XCTAssertEqual(model.currentFlow, .accountLinking)

        XCTAssertTrue(model.linkAccount(named: " Spotify "))
        XCTAssertEqual(model.currentFlow, .addLinkCapture)
        XCTAssertEqual(model.linkedAccountName, "Spotify")
        XCTAssertTrue(model.hasLinkedProvider)
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .linked)

        XCTAssertTrue(
            model.captureLink(
                title: "Morning Briefing",
                rawURL: "https://example.com/briefing"
            )
        )
        XCTAssertEqual(model.currentFlow, .commuteStart)
        XCTAssertEqual(model.capturedLinks.map(\.title), ["Morning Briefing"])

        XCTAssertTrue(model.startCommute(named: "Office Route"))
        XCTAssertEqual(model.currentFlow, .nowPlaying)
        XCTAssertEqual(model.activeCommuteName, "Office Route")
        XCTAssertEqual(model.nowPlayingTitle, "Morning Briefing")

        XCTAssertTrue(model.updateNowPlaying(title: "Traffic Update"))
        XCTAssertEqual(model.nowPlayingTitle, "Traffic Update")
    }

    func testHandleOAuthCallbackMarksProviderAsLinkedAndAdvancesFlow() throws {
        let model = IOSShellStateModel(currentFlow: .accountLinking)
        let callbackURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback/spotify?code=oauth-code-123&state=state-123")
        )

        XCTAssertTrue(model.handleOAuthCallback(url: callbackURL, expectedScheme: "commutecodex"))
        XCTAssertEqual(model.currentFlow, .addLinkCapture)
        XCTAssertEqual(model.linkedAccountName, "Spotify")
        XCTAssertEqual(model.linkedProviderStatuses[.spotify], true)

        let callback = try XCTUnwrap(model.lastOAuthCallback)
        XCTAssertEqual(callback.provider, .spotify)
        XCTAssertEqual(callback.code, "oauth-code-123")
        XCTAssertEqual(callback.state, "state-123")
        XCTAssertTrue(callback.isLinkSuccess)
    }

    func testHandleOAuthCallbackFailureMarksProviderUnlinked() throws {
        let model = IOSShellStateModel(
            currentFlow: .accountLinking,
            linkedProviderStatuses: [.spotify: true, .youtube: false]
        )
        let callbackURL = try XCTUnwrap(
            URL(string: "commutecodex://oauth/callback/youtube?error=access_denied&state=state-401")
        )

        XCTAssertFalse(model.handleOAuthCallback(url: callbackURL, expectedScheme: "commutecodex"))
        XCTAssertEqual(model.currentFlow, .accountLinking)
        XCTAssertEqual(model.linkedProviderStatuses[.youtube], false)
        XCTAssertEqual(model.linkedProviderStatuses[.spotify], true)
        XCTAssertEqual(model.oauthProviderStatuses[.youtube], .error(message: "YouTube connection failed: access denied."))
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .linked)
        XCTAssertEqual(model.oauthConnectionErrorMessage, "YouTube connection failed: access denied.")

        let callback = try XCTUnwrap(model.lastOAuthCallback)
        XCTAssertEqual(callback.provider, .youtube)
        XCTAssertEqual(callback.error, "access_denied")
        XCTAssertEqual(callback.state, "state-401")
        XCTAssertFalse(callback.isLinkSuccess)
    }

    @available(macOS 12.0, iOS 15.0, *)
    func testConnectOAuthProviderUsesSessionManagerAndAppliesCallback() async throws {
        let model = IOSShellStateModel(currentFlow: .accountLinking)
        let sessionManager = MockOAuthSessionManager(
            result: .success(
                IOSOAuthCallback(
                    provider: .spotify,
                    state: "state-001",
                    code: "oauth-code-001"
                )
            )
        )

        let linked = try await model.connectOAuthProvider(.spotify, sessionManager: sessionManager)

        XCTAssertTrue(linked)
        XCTAssertEqual(sessionManager.requestedProviders, [.spotify])
        XCTAssertEqual(model.currentFlow, .addLinkCapture)
        XCTAssertEqual(model.linkedProviderStatuses[.spotify], true)
        XCTAssertEqual(model.linkedAccountName, "Spotify")
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .linked)
        XCTAssertEqual(model.lastOAuthCallback?.code, "oauth-code-001")
        XCTAssertNil(model.oauthConnectionInProgressProvider)
        XCTAssertNil(model.oauthConnectionErrorMessage)
    }

    @available(macOS 12.0, iOS 15.0, *)
    func testConnectOAuthProviderPropagatesSessionManagerFailure() async throws {
        let model = IOSShellStateModel(currentFlow: .accountLinking)
        let sessionManager = MockOAuthSessionManager(result: .failure(MockOAuthConnectionError.connectFailed))

        do {
            _ = try await model.connectOAuthProvider(.youtube, sessionManager: sessionManager)
            XCTFail("Expected connectOAuthProvider(_:sessionManager:) to throw.")
        } catch {
            XCTAssertEqual(sessionManager.requestedProviders, [.youtube])
            XCTAssertTrue(error is MockOAuthConnectionError)
            XCTAssertEqual(model.currentFlow, .accountLinking)
            XCTAssertEqual(model.linkedProviderStatuses[.youtube], false)
            XCTAssertNil(model.lastOAuthCallback)
            XCTAssertNil(model.oauthConnectionInProgressProvider)
            XCTAssertEqual(
                model.oauthProviderStatuses[.youtube],
                .error(message: "Unable to connect YouTube. Please try again.")
            )
            XCTAssertEqual(model.oauthConnectionErrorMessage, "Unable to connect YouTube. Please try again.")
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    func testConnectOAuthProviderMarksProviderInProgressWhileAwaitingCompletion() async throws {
        let model = IOSShellStateModel(currentFlow: .accountLinking)
        let sessionManager = PendingOAuthSessionManager()
        let callback = IOSOAuthCallback(provider: .spotify, state: "state-002", code: "oauth-code-002")
        let connectStartedExpectation = expectation(description: "OAuth connect request started")
        sessionManager.onConnectStarted = {
            connectStartedExpectation.fulfill()
        }

        let connectTask = Task {
            try await model.connectOAuthProvider(.spotify, sessionManager: sessionManager)
        }

        await fulfillment(of: [connectStartedExpectation], timeout: 1.0)
        XCTAssertEqual(sessionManager.requestedProviders, [.spotify])
        XCTAssertEqual(model.oauthConnectionInProgressProvider, .spotify)
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .inProgress)

        sessionManager.resume(with: .success(callback))
        let linked = try await connectTask.value

        XCTAssertTrue(linked)
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .linked)
        XCTAssertNil(model.oauthConnectionInProgressProvider)
    }

    func testStartCommuteRequiresLinkedProvider() {
        let model = IOSShellStateModel(currentFlow: .commuteStart)

        XCTAssertFalse(model.startCommute(named: "Office Route"))
        XCTAssertEqual(model.currentFlow, .commuteStart)
        XCTAssertEqual(model.activeCommuteName, nil)
        XCTAssertEqual(
            model.commuteStartBlockMessage,
            IOSShellStateModel.commuteStartProviderRequiredMessage
        )
    }

    func testInvalidInputDoesNotAdvanceFlow() {
        let model = IOSShellStateModel()

        XCTAssertFalse(model.linkAccount(named: "Should fail before onboarding"))

        model.completeOnboarding()
        XCTAssertFalse(model.linkAccount(named: "  "))
        XCTAssertEqual(model.currentFlow, .accountLinking)

        XCTAssertTrue(model.linkAccount(named: "Apple Podcasts"))
        XCTAssertFalse(model.captureLink(title: "   ", rawURL: "https://example.com"))
        XCTAssertFalse(model.captureLink(title: "News", rawURL: "ftp://example.com"))
        XCTAssertEqual(model.currentFlow, .addLinkCapture)

        XCTAssertTrue(model.captureLink(title: "News", rawURL: "https://example.com/news"))
        XCTAssertFalse(model.startCommute(named: " "))
        XCTAssertEqual(model.currentFlow, .commuteStart)
        XCTAssertNil(model.commuteStartBlockMessage)
    }

    func testRestartResetsFlowState() {
        let model = IOSShellStateModel()
        model.completeOnboarding()
        _ = model.linkAccount(named: "Spotify")
        _ = model.captureLink(title: "Morning Briefing", rawURL: "https://example.com/briefing")
        _ = model.startCommute(named: "Office Route")
        _ = model.updateNowPlaying(title: "Episode 42")
        _ = model.applyOAuthCallback(IOSOAuthCallback(provider: .spotify, code: "oauth-code"))

        model.restart()

        XCTAssertEqual(model.currentFlow, .onboarding)
        XCTAssertNil(model.linkedAccountName)
        XCTAssertEqual(model.linkedProviderStatuses, IOSOAuthProvider.defaultLinkedStatuses)
        XCTAssertTrue(model.capturedLinks.isEmpty)
        XCTAssertNil(model.activeCommuteName)
        XCTAssertNil(model.nowPlayingTitle)
        XCTAssertNil(model.lastOAuthCallback)
        XCTAssertNil(model.oauthConnectionInProgressProvider)
        XCTAssertNil(model.oauthConnectionErrorMessage)
        XCTAssertNil(model.commuteStartBlockMessage)
        XCTAssertTrue(model.extractedArticleNarrationItems.isEmpty)
        XCTAssertFalse(model.addLinkCaptureInProgress)
        XCTAssertNil(model.addLinkErrorMessage)
        XCTAssertNil(model.activeSessionId)
        XCTAssertNil(model.activeSessionState)
        XCTAssertNil(model.queueSummary)
        XCTAssertFalse(model.playbackControlInProgress)
        XCTAssertNil(model.playbackControlErrorMessage)
        XCTAssertFalse(model.isPlaybackPaused)
        XCTAssertNil(model.lastAlbertInvokePath)
        XCTAssertNil(model.realtimeSessionId)
        XCTAssertNil(model.realtimeSessionMode)
        XCTAssertNil(model.realtimePendingResponseId)
        XCTAssertNil(model.realtimeAssistantOutput)
        XCTAssertNil(model.realtimeLastUserInput)
        XCTAssertEqual(model.realtimeBufferedAudioChunkCount, 0)
        XCTAssertTrue(model.realtimeRecentEventTypes.isEmpty)
        XCTAssertFalse(model.realtimeInteractionInProgress)
        XCTAssertNil(model.realtimeErrorMessage)
        XCTAssertEqual(model.realtimeHandoffState, .idle)
        XCTAssertEqual(model.oauthProviderStatuses[.spotify], .notLinked)
        XCTAssertEqual(model.oauthProviderStatuses[.youtube], .notLinked)
    }
}
