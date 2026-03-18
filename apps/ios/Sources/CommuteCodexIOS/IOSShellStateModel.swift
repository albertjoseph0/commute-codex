import Combine
import Foundation

public enum IOSShellFlow: String, CaseIterable, Equatable {
    case onboarding
    case accountLinking
    case addLinkCapture
    case commuteStart
    case nowPlaying
}

public struct CapturedCommuteLink: Equatable, Identifiable {
    public let id: UUID
    public let title: String
    public let url: URL

    public init(id: UUID = UUID(), title: String, url: URL) {
        self.id = id
        self.title = title
        self.url = url
    }
}

public enum IOSOAuthProviderLinkStatus: Equatable {
    case notLinked
    case linked
    case inProgress
    case error(message: String)

    public var isLinked: Bool {
        if case .linked = self {
            return true
        }
        return false
    }
}

public enum IOSShellPlaybackCommand: Equatable {
    case play
    case pause
    case next
    case togglePlayPause
}

public enum IOSShellRealtimeHandoffState: String, Equatable {
    case idle
    case realtimeInput
    case playbackControl
}

@available(macOS 10.15, iOS 13.0, *)
@MainActor
public final class IOSShellStateModel: ObservableObject {
    public static let commuteStartProviderRequiredMessage = "Link Spotify or YouTube before starting your commute."

    @Published public private(set) var currentFlow: IOSShellFlow
    @Published public private(set) var linkedAccountName: String?
    @Published public private(set) var linkedProviderStatuses: [IOSOAuthProvider: Bool]
    @Published public private(set) var oauthProviderStatuses: [IOSOAuthProvider: IOSOAuthProviderLinkStatus]
    @Published public private(set) var capturedLinks: [CapturedCommuteLink]
    @Published public private(set) var activeCommuteName: String?
    @Published public private(set) var nowPlayingTitle: String?
    @Published public private(set) var lastOAuthCallback: IOSOAuthCallback?
    @Published public private(set) var oauthConnectionInProgressProvider: IOSOAuthProvider?
    @Published public private(set) var oauthConnectionErrorMessage: String?
    @Published public private(set) var commuteStartBlockMessage: String?
    @Published public private(set) var extractedArticleNarrationItems: [IOSCurationArticleNarrationItem]
    @Published public private(set) var addLinkCaptureInProgress: Bool
    @Published public private(set) var addLinkErrorMessage: String?
    @Published public private(set) var activeSessionId: String?
    @Published public private(set) var activeSessionState: String?
    @Published public private(set) var queueSummary: String?
    @Published public private(set) var playbackControlInProgress: Bool
    @Published public private(set) var playbackControlErrorMessage: String?
    @Published public private(set) var isPlaybackPaused: Bool
    @Published public private(set) var lastAlbertInvokePath: AlbertInvokePath?
    @Published public private(set) var realtimeSessionId: String?
    @Published public private(set) var realtimeSessionMode: String?
    @Published public private(set) var realtimePendingResponseId: String?
    @Published public private(set) var realtimeAssistantOutput: String?
    @Published public private(set) var realtimeLastUserInput: String?
    @Published public private(set) var realtimeBufferedAudioChunkCount: Int
    @Published public private(set) var realtimeRecentEventTypes: [String]
    @Published public private(set) var realtimeInteractionInProgress: Bool
    @Published public private(set) var realtimeErrorMessage: String?
    @Published public private(set) var realtimeHandoffState: IOSShellRealtimeHandoffState
    private let articleNarrationSpeaker: ((String) -> Bool)?
    private var handledNarrationToolCallIds = Set<String>()

    public var hasLinkedProvider: Bool {
        linkedProviderStatuses.values.contains(true)
    }

    public var realtimeSessionSummary: String? {
        guard let realtimeSessionId else {
            return nil
        }
        let mode = realtimeSessionMode ?? "unknown"
        if realtimePendingResponseId != nil {
            return "Albert realtime (\(mode)) is responding."
        }
        return "Albert realtime (\(mode)) ready: \(realtimeSessionId)"
    }

    public init(
        currentFlow: IOSShellFlow = .onboarding,
        linkedAccountName: String? = nil,
        linkedProviderStatuses: [IOSOAuthProvider: Bool] = IOSOAuthProvider.defaultLinkedStatuses,
        oauthProviderStatuses: [IOSOAuthProvider: IOSOAuthProviderLinkStatus]? = nil,
        capturedLinks: [CapturedCommuteLink] = [],
        activeCommuteName: String? = nil,
        nowPlayingTitle: String? = nil,
        lastOAuthCallback: IOSOAuthCallback? = nil,
        oauthConnectionInProgressProvider: IOSOAuthProvider? = nil,
        oauthConnectionErrorMessage: String? = nil,
        commuteStartBlockMessage: String? = nil,
        extractedArticleNarrationItems: [IOSCurationArticleNarrationItem] = [],
        addLinkCaptureInProgress: Bool = false,
        addLinkErrorMessage: String? = nil,
        activeSessionId: String? = nil,
        activeSessionState: String? = nil,
        queueSummary: String? = nil,
        playbackControlInProgress: Bool = false,
        playbackControlErrorMessage: String? = nil,
        isPlaybackPaused: Bool = false,
        lastAlbertInvokePath: AlbertInvokePath? = nil,
        realtimeSessionId: String? = nil,
        realtimeSessionMode: String? = nil,
        realtimePendingResponseId: String? = nil,
        realtimeAssistantOutput: String? = nil,
        realtimeLastUserInput: String? = nil,
        realtimeBufferedAudioChunkCount: Int = 0,
        realtimeRecentEventTypes: [String] = [],
        realtimeInteractionInProgress: Bool = false,
        realtimeErrorMessage: String? = nil,
        realtimeHandoffState: IOSShellRealtimeHandoffState = .idle,
        articleNarrationSpeaker: ((String) -> Bool)? = nil
    ) {
        self.currentFlow = currentFlow
        self.linkedAccountName = linkedAccountName
        self.linkedProviderStatuses = linkedProviderStatuses
        self.oauthProviderStatuses = oauthProviderStatuses ?? Self.buildDefaultOAuthProviderStatuses(
            from: linkedProviderStatuses
        )
        self.capturedLinks = capturedLinks
        self.activeCommuteName = activeCommuteName
        self.nowPlayingTitle = nowPlayingTitle
        self.lastOAuthCallback = lastOAuthCallback
        self.oauthConnectionInProgressProvider = oauthConnectionInProgressProvider
        self.oauthConnectionErrorMessage = oauthConnectionErrorMessage
        self.commuteStartBlockMessage = commuteStartBlockMessage
        self.extractedArticleNarrationItems = extractedArticleNarrationItems
        self.addLinkCaptureInProgress = addLinkCaptureInProgress
        self.addLinkErrorMessage = addLinkErrorMessage
        self.activeSessionId = activeSessionId
        self.activeSessionState = activeSessionState
        self.queueSummary = queueSummary
        self.playbackControlInProgress = playbackControlInProgress
        self.playbackControlErrorMessage = playbackControlErrorMessage
        self.isPlaybackPaused = isPlaybackPaused
        self.lastAlbertInvokePath = lastAlbertInvokePath
        self.realtimeSessionId = realtimeSessionId
        self.realtimeSessionMode = realtimeSessionMode
        self.realtimePendingResponseId = realtimePendingResponseId
        self.realtimeAssistantOutput = realtimeAssistantOutput
        self.realtimeLastUserInput = realtimeLastUserInput
        self.realtimeBufferedAudioChunkCount = max(0, realtimeBufferedAudioChunkCount)
        self.realtimeRecentEventTypes = realtimeRecentEventTypes
        self.realtimeInteractionInProgress = realtimeInteractionInProgress
        self.realtimeErrorMessage = realtimeErrorMessage
        self.realtimeHandoffState = realtimeHandoffState
        self.articleNarrationSpeaker = articleNarrationSpeaker
    }

    public func completeOnboarding() {
        guard currentFlow == .onboarding else {
            return
        }
        currentFlow = .accountLinking
    }

    @discardableResult
    public func linkAccount(named accountName: String) -> Bool {
        guard currentFlow == .accountLinking, let normalizedAccountName = normalizedValue(accountName) else {
            return false
        }

        linkedAccountName = normalizedAccountName
        if let provider = IOSOAuthProvider(rawValue: normalizedAccountName.lowercased()) {
            setProviderStatus(provider, status: .linked)
        }
        oauthConnectionErrorMessage = nil
        currentFlow = .addLinkCapture
        return true
    }

    @discardableResult
    public func captureLink(title: String, rawURL: String) -> Bool {
        guard
            currentFlow == .addLinkCapture,
            let normalizedTitle = normalizedValue(title),
            let normalizedURLString = normalizedValue(rawURL),
            let url = URL(string: normalizedURLString),
            let scheme = url.scheme?.lowercased(),
            ["http", "https"].contains(scheme),
            url.host != nil
        else {
            return false
        }

        addLinkErrorMessage = nil
        capturedLinks.append(CapturedCommuteLink(title: normalizedTitle, url: url))
        currentFlow = .commuteStart
        return true
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func captureLinkUsingBackend(
        title: String,
        rawURL: String,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        guard
            currentFlow == .addLinkCapture,
            let normalizedTitle = normalizedValue(title),
            let normalizedURLString = normalizedValue(rawURL),
            let url = URL(string: normalizedURLString),
            let scheme = url.scheme?.lowercased(),
            ["http", "https"].contains(scheme),
            url.host != nil
        else {
            return false
        }

        addLinkCaptureInProgress = true
        addLinkErrorMessage = nil
        defer {
            addLinkCaptureInProgress = false
        }

        do {
            let extraction = try await backendClient.extractArticle(url: normalizedURLString)
            capturedLinks.append(CapturedCommuteLink(title: normalizedTitle, url: url))
            extractedArticleNarrationItems.append(extraction.toCurationNarrationItem())
            currentFlow = .commuteStart
            return true
        } catch {
            let message = Self.backendErrorMessage(from: error) ??
                "Unable to extract this link right now. Please try another article URL."
            addLinkErrorMessage = message
            throw error
        }
    }

    @discardableResult
    public func startCommute(named commuteName: String) -> Bool {
        guard currentFlow == .commuteStart, let normalizedCommuteName = normalizedValue(commuteName) else {
            return false
        }
        guard hasLinkedProvider else {
            commuteStartBlockMessage = Self.commuteStartProviderRequiredMessage
            return false
        }

        commuteStartBlockMessage = nil
        activeCommuteName = normalizedCommuteName
        activeSessionId = nil
        activeSessionState = "active"
        queueSummary = nil
        playbackControlErrorMessage = nil
        isPlaybackPaused = false
        clearRealtimeSessionState()
        if nowPlayingTitle == nil {
            nowPlayingTitle = capturedLinks.last?.title ?? "Commute Mix"
        }
        currentFlow = .nowPlaying
        return true
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func startCommuteUsingBackend(
        named commuteName: String,
        userId: String,
        youtubeQuery: String,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        guard currentFlow == .commuteStart, let normalizedCommuteName = normalizedValue(commuteName) else {
            return false
        }
        guard hasLinkedProvider else {
            commuteStartBlockMessage = Self.commuteStartProviderRequiredMessage
            return false
        }

        commuteStartBlockMessage = nil
        addLinkErrorMessage = nil
        playbackControlErrorMessage = nil
        realtimeErrorMessage = nil

        do {
            let queue = try await backendClient.buildTodayQueue(
                request: IOSTodayQueueBuildRequest(
                    userId: userId,
                    spotifyMaxItems: 3,
                    youtube: IOSYouTubeQuery(
                        q: normalizedValue(youtubeQuery),
                        maxResults: 3
                    ),
                    articleNarrationItems: extractedArticleNarrationItems
                )
            )
            let transition = try await backendClient.transitionSession(
                sessionId: queue.session.id,
                request: IOSCommuteSessionTransitionRequest(targetState: "active")
            )

            activeCommuteName = normalizedCommuteName
            activeSessionId = transition.session.id
            activeSessionState = transition.session.state
            queueSummary = Self.buildQueueSummary(queue)
            nowPlayingTitle = Self.resolveNowPlayingTitle(from: queue, session: transition.session)
            isPlaybackPaused = transition.session.state == "paused"
            currentFlow = .nowPlaying
            clearRealtimeSessionState()

            do {
                _ = try await startRealtimeSession(
                    backendClient: backendClient,
                    instructions: Self.defaultRealtimeInstructions(
                        commuteName: normalizedCommuteName,
                        queueSummary: queueSummary,
                        nowPlayingTitle: nowPlayingTitle
                    ),
                    metadata: buildRealtimeMetadata()
                )
            } catch {
                // Keep commute session active even if realtime bootstrap fails.
            }
            return true
        } catch {
            commuteStartBlockMessage = Self.backendErrorMessage(from: error) ??
                "Unable to start your commute from backend right now. Please try again."
            throw error
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func startRealtimeSession(
        backendClient: IOSBackendClient,
        instructions: String? = nil,
        metadata: [String: IOSBackendJSONValue] = [:]
    ) async throws -> Bool {
        guard currentFlow == .nowPlaying else {
            return false
        }

        guard beginRealtimeInputHandoff() else {
            return false
        }

        realtimeInteractionInProgress = true
        realtimeErrorMessage = nil
        defer {
            realtimeInteractionInProgress = false
            endRealtimeHandoffIfNeeded(.realtimeInput)
        }

        do {
            let request = IOSRealtimeRelaySessionCreateRequest(
                transport: "websocket",
                modalities: ["text", "audio"],
                instructions: instructions.flatMap { normalizedValue($0) } ?? Self.defaultRealtimeInstructions(
                    commuteName: activeCommuteName,
                    queueSummary: queueSummary,
                    nowPlayingTitle: nowPlayingTitle
                ),
                metadata: metadata.isEmpty ? buildRealtimeMetadata() : metadata
            )
            let payload = try await backendClient.createRealtimeRelaySession(request: request)
            applyRealtimeSession(payload.session, emittedEvents: payload.emittedEvents)
            return true
        } catch {
            realtimeErrorMessage = Self.backendErrorMessage(from: error) ??
                "Unable to start Albert realtime session right now."
            throw error
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func sendRealtimeTextInput(
        _ text: String,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        guard currentFlow == .nowPlaying, let normalizedText = normalizedValue(text) else {
            return false
        }

        guard beginRealtimeInputHandoff() else {
            return false
        }

        realtimeInteractionInProgress = true
        realtimeErrorMessage = nil
        defer {
            realtimeInteractionInProgress = false
            endRealtimeHandoffIfNeeded(.realtimeInput)
        }

        do {
            let sessionId = try await requireRealtimeSessionId(backendClient: backendClient)
            let conversationResponse = try await backendClient.sendRealtimeRelayEvent(
                sessionId: sessionId,
                event: .conversationItemCreate(
                    eventId: Self.makeRealtimeEventId(),
                    item: IOSRealtimeRelayConversationItem(
                        content: [
                            IOSRealtimeRelayConversationInputContent(text: normalizedText)
                        ]
                    )
                )
            )
            applyRealtimeSession(conversationResponse.session, emittedEvents: conversationResponse.emittedEvents)

            let responseCreateResponse = try await backendClient.sendRealtimeRelayEvent(
                sessionId: sessionId,
                event: .responseCreate(
                    eventId: Self.makeRealtimeEventId(),
                    response: nil
                )
            )
            applyRealtimeSession(responseCreateResponse.session, emittedEvents: responseCreateResponse.emittedEvents)

            await refreshRealtimeSessionForAssistantOutput(
                sessionId: sessionId,
                backendClient: backendClient
            )
            return true
        } catch {
            realtimeErrorMessage = Self.backendErrorMessage(from: error) ??
                "Unable to send that message to Albert right now."
            throw error
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func sendRealtimeAudioInput(
        base64Audio: String?,
        transcript: String?,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        guard currentFlow == .nowPlaying else {
            return false
        }

        let normalizedAudio = normalizedValue(base64Audio ?? "")
        let normalizedTranscript = normalizedValue(transcript ?? "")
        guard normalizedAudio != nil || normalizedTranscript != nil else {
            return false
        }

        guard beginRealtimeInputHandoff() else {
            return false
        }

        realtimeInteractionInProgress = true
        realtimeErrorMessage = nil
        defer {
            realtimeInteractionInProgress = false
            endRealtimeHandoffIfNeeded(.realtimeInput)
        }

        do {
            let sessionId = try await requireRealtimeSessionId(backendClient: backendClient)
            if let normalizedAudio {
                let appendResponse = try await backendClient.sendRealtimeRelayEvent(
                    sessionId: sessionId,
                    event: .inputAudioBufferAppend(
                        eventId: Self.makeRealtimeEventId(),
                        audio: normalizedAudio
                    )
                )
                applyRealtimeSession(appendResponse.session, emittedEvents: appendResponse.emittedEvents)
            }

            let commitResponse = try await backendClient.sendRealtimeRelayEvent(
                sessionId: sessionId,
                event: .inputAudioBufferCommit(
                    eventId: Self.makeRealtimeEventId(),
                    transcript: normalizedTranscript
                )
            )
            applyRealtimeSession(commitResponse.session, emittedEvents: commitResponse.emittedEvents)

            let responseCreateResponse = try await backendClient.sendRealtimeRelayEvent(
                sessionId: sessionId,
                event: .responseCreate(
                    eventId: Self.makeRealtimeEventId(),
                    response: nil
                )
            )
            applyRealtimeSession(responseCreateResponse.session, emittedEvents: responseCreateResponse.emittedEvents)

            await refreshRealtimeSessionForAssistantOutput(
                sessionId: sessionId,
                backendClient: backendClient
            )
            return true
        } catch {
            realtimeErrorMessage = Self.backendErrorMessage(from: error) ??
                "Unable to send audio input to Albert right now."
            throw error
        }
    }

    @discardableResult
    public func handleOAuthCallback(url: URL, expectedScheme: String) -> Bool {
        guard let callback = IOSOAuthCallbackParser.parse(url: url, expectedScheme: expectedScheme) else {
            return false
        }
        return applyOAuthCallback(callback)
    }

    @discardableResult
    public func applyOAuthCallback(_ callback: IOSOAuthCallback) -> Bool {
        lastOAuthCallback = callback
        if callback.isLinkSuccess {
            setProviderStatus(callback.provider, status: .linked)
            linkedAccountName = callback.provider.displayName
            oauthConnectionErrorMessage = nil
            if currentFlow == .accountLinking {
                currentFlow = .addLinkCapture
            }
            return true
        }

        let message = Self.oauthErrorMessage(for: callback)
        setProviderStatus(callback.provider, status: .error(message: message))
        oauthConnectionErrorMessage = message
        return false
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func connectOAuthProvider(
        _ provider: IOSOAuthProvider,
        sessionManager: IOSOAuthSessionManaging
    ) async throws -> Bool {
        guard currentFlow == .accountLinking else {
            return false
        }

        oauthConnectionErrorMessage = nil
        setProviderStatus(provider, status: .inProgress)
        oauthConnectionInProgressProvider = provider
        defer {
            oauthConnectionInProgressProvider = nil
            if case .inProgress = oauthProviderStatuses[provider] {
                setProviderStatus(provider, status: .notLinked)
            }
        }
        do {
            let callback = try await sessionManager.connect(provider: provider)
            return applyOAuthCallback(callback)
        } catch {
            let message = Self.oauthErrorMessage(provider: provider, from: error)
            setProviderStatus(provider, status: .error(message: message))
            oauthConnectionErrorMessage = message
            throw error
        }
    }

    public func setOAuthProviderError(_ provider: IOSOAuthProvider, message: String) {
        let normalizedMessage = normalizedValue(message) ??
            "Unable to connect \(provider.displayName). Please try again."
        setProviderStatus(provider, status: .error(message: normalizedMessage))
        oauthConnectionErrorMessage = normalizedMessage
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func routePlaybackCommand(
        _ command: IOSShellPlaybackCommand,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        guard currentFlow == .nowPlaying else {
            return false
        }

        playbackControlInProgress = true
        playbackControlErrorMessage = nil
        defer {
            playbackControlInProgress = false
        }

        let (action, utterance): (String, String) = {
            switch command {
            case .play:
                return ("play", "resume playback")
            case .pause:
                return ("pause", "pause playback")
            case .next:
                return ("skip_next", "skip to next")
            case .togglePlayPause:
                if isPlaybackPaused {
                    return ("resume", "resume playback")
                }
                return ("pause", "pause playback")
            }
        }()

        do {
            await prepareRealtimePlaybackHandoffIfNeeded(backendClient: backendClient)
            _ = try await backendClient.routeMediaIntent(
                request: IOSMediaIntentRouteRequest(
                    intentId: "ios-\(UUID().uuidString.lowercased())",
                    utterance: utterance,
                    requestedAt: Self.isoTimestampNow(),
                    action: action
                )
            )
            switch command {
            case .play:
                isPlaybackPaused = false
            case .pause:
                isPlaybackPaused = true
            case .next:
                break
            case .togglePlayPause:
                isPlaybackPaused.toggle()
            }
            return true
        } catch {
            playbackControlErrorMessage = Self.backendErrorMessage(from: error) ??
                "Playback command failed. Please try again."
            throw error
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func playSomethingSpecific(
        query: String,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        guard currentFlow == .nowPlaying, let normalizedQuery = normalizedValue(query) else {
            return false
        }

        playbackControlInProgress = true
        playbackControlErrorMessage = nil
        defer {
            playbackControlInProgress = false
        }

        do {
            await prepareRealtimePlaybackHandoffIfNeeded(backendClient: backendClient)
            _ = try await backendClient.routeMediaIntent(
                request: IOSMediaIntentRouteRequest(
                    intentId: "ios-\(UUID().uuidString.lowercased())",
                    utterance: "play \(normalizedQuery)",
                    requestedAt: Self.isoTimestampNow(),
                    action: "play",
                    targetContentId: "query:\(normalizedQuery.lowercased())",
                    targetProvider: "voice-query"
                )
            )
            nowPlayingTitle = normalizedQuery
            isPlaybackPaused = false
            return true
        } catch {
            playbackControlErrorMessage = Self.backendErrorMessage(from: error) ??
                "Could not start the requested playback."
            throw error
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    @discardableResult
    public func routeVehiclePlaybackIntent(
        _ intent: VehiclePlaybackIntent,
        backendClient: IOSBackendClient
    ) async throws -> Bool {
        switch intent {
        case .play:
            return try await routePlaybackCommand(.play, backendClient: backendClient)
        case .pause:
            return try await routePlaybackCommand(.pause, backendClient: backendClient)
        case .togglePlayPause:
            return try await routePlaybackCommand(.togglePlayPause, backendClient: backendClient)
        case .skipNext:
            return try await routePlaybackCommand(.next, backendClient: backendClient)
        case .skipPrevious:
            playbackControlErrorMessage =
                "Skip previous is unavailable on the current backend adapter. Use Albert invoke fallback."
            return false
        }
    }

    public func recordAlbertInvoke(path: AlbertInvokePath) {
        lastAlbertInvokePath = path
    }

    @discardableResult
    public func updateNowPlaying(title: String) -> Bool {
        guard currentFlow == .nowPlaying, let normalizedTitle = normalizedValue(title) else {
            return false
        }

        nowPlayingTitle = normalizedTitle
        return true
    }

    public func restart() {
        linkedAccountName = nil
        linkedProviderStatuses = IOSOAuthProvider.defaultLinkedStatuses
        oauthProviderStatuses = Self.buildDefaultOAuthProviderStatuses(from: linkedProviderStatuses)
        capturedLinks = []
        extractedArticleNarrationItems = []
        activeCommuteName = nil
        nowPlayingTitle = nil
        activeSessionId = nil
        activeSessionState = nil
        queueSummary = nil
        lastOAuthCallback = nil
        oauthConnectionInProgressProvider = nil
        oauthConnectionErrorMessage = nil
        commuteStartBlockMessage = nil
        addLinkCaptureInProgress = false
        addLinkErrorMessage = nil
        playbackControlInProgress = false
        playbackControlErrorMessage = nil
        isPlaybackPaused = false
        lastAlbertInvokePath = nil
        clearRealtimeSessionState()
        currentFlow = .onboarding
    }

    private func clearRealtimeSessionState() {
        realtimeSessionId = nil
        realtimeSessionMode = nil
        realtimePendingResponseId = nil
        realtimeAssistantOutput = nil
        realtimeLastUserInput = nil
        realtimeBufferedAudioChunkCount = 0
        realtimeRecentEventTypes = []
        realtimeInteractionInProgress = false
        realtimeErrorMessage = nil
        realtimeHandoffState = .idle
        handledNarrationToolCallIds.removeAll()
    }

    private func buildRealtimeMetadata() -> [String: IOSBackendJSONValue] {
        var metadata: [String: IOSBackendJSONValue] = [
            "client": .string("ios-app-host")
        ]
        if let activeSessionId {
            metadata["commuteSessionId"] = .string(activeSessionId)
        }
        if let activeCommuteName {
            metadata["commuteName"] = .string(activeCommuteName)
        }
        if let activeSessionState {
            metadata["commuteState"] = .string(activeSessionState)
        }
        return metadata
    }

    private func applyRealtimeSession(
        _ session: IOSRealtimeRelaySession,
        emittedEvents: [IOSRealtimeRelayServerEvent] = []
    ) {
        realtimeSessionId = session.id
        realtimeSessionMode = session.mode
        realtimePendingResponseId = session.pendingResponseId
        realtimeBufferedAudioChunkCount = session.audioBuffer.chunkCount
        realtimeLastUserInput = session.conversation.last(where: { $0.role == "user" })?.text
        realtimeAssistantOutput =
            session.conversation.last(where: { $0.role == "assistant" })?.text ??
            session.responses.last(where: { $0.status == "completed" })?.outputText

        if let toolCallNarration = consumeUnhandledArticleNarrationToolCall(from: session) {
            if let articleTitle = toolCallNarration.articleTitle {
                realtimeAssistantOutput = "Narrating saved article: \(articleTitle)"
            }
            if let articleNarrationSpeaker {
                let didStartNarration = articleNarrationSpeaker(toolCallNarration.narrationText)
                if !didStartNarration {
                    realtimeErrorMessage = "Albert found that saved article, but TTS narration could not start."
                }
            }
        }

        if !emittedEvents.isEmpty {
            realtimeRecentEventTypes.append(contentsOf: emittedEvents.map(\.type))
            if realtimeRecentEventTypes.count > 16 {
                realtimeRecentEventTypes = Array(realtimeRecentEventTypes.suffix(16))
            }
        }
    }

    private static func nonEmptyString(from value: IOSBackendJSONValue?) -> String? {
        guard case let .string(rawValue)? = value else {
            return nil
        }
        let normalized = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }

    private static func articleNarrationText(from payload: [String: IOSBackendJSONValue]) -> String? {
        guard case let .object(narrationPayload)? = payload["narration"] else {
            return nil
        }
        return nonEmptyString(from: narrationPayload["fullText"])
    }

    private static func articleTitle(from payload: [String: IOSBackendJSONValue]) -> String? {
        guard case let .object(articlePayload)? = payload["article"] else {
            return nil
        }
        return nonEmptyString(from: articlePayload["title"])
    }

    private func consumeUnhandledArticleNarrationToolCall(
        from session: IOSRealtimeRelaySession
    ) -> (narrationText: String, articleTitle: String?)? {
        for toolCall in session.toolCalls.reversed() {
            if handledNarrationToolCallIds.contains(toolCall.toolCallId) {
                continue
            }
            guard
                toolCall.status == .succeeded,
                let routedIntent = toolCall.output?.routedIntent,
                routedIntent.route == "article-narration",
                routedIntent.action == "read",
                let narrationText = Self.articleNarrationText(from: routedIntent.payload)
            else {
                continue
            }

            handledNarrationToolCallIds.insert(toolCall.toolCallId)
            return (
                narrationText: narrationText,
                articleTitle: Self.articleTitle(from: routedIntent.payload)
            )
        }

        return nil
    }

    @available(macOS 12.0, iOS 15.0, *)
    private func requireRealtimeSessionId(
        backendClient: IOSBackendClient
    ) async throws -> String {
        if let realtimeSessionId {
            return realtimeSessionId
        }

        let payload = try await backendClient.createRealtimeRelaySession(
            request: IOSRealtimeRelaySessionCreateRequest(
                transport: "websocket",
                modalities: ["text", "audio"],
                instructions: Self.defaultRealtimeInstructions(
                    commuteName: activeCommuteName,
                    queueSummary: queueSummary,
                    nowPlayingTitle: nowPlayingTitle
                ),
                metadata: buildRealtimeMetadata()
            )
        )
        applyRealtimeSession(payload.session, emittedEvents: payload.emittedEvents)
        return payload.session.id
    }

    private func beginRealtimeInputHandoff() -> Bool {
        if playbackControlInProgress {
            realtimeErrorMessage = "Playback controls are busy. Try Albert again in a moment."
            return false
        }
        realtimeHandoffState = .realtimeInput
        return true
    }

    private func endRealtimeHandoffIfNeeded(_ handoff: IOSShellRealtimeHandoffState) {
        if realtimeHandoffState == handoff {
            realtimeHandoffState = .idle
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    private func prepareRealtimePlaybackHandoffIfNeeded(
        backendClient: IOSBackendClient
    ) async {
        guard let realtimeSessionId else {
            return
        }
        guard realtimePendingResponseId != nil || realtimeBufferedAudioChunkCount > 0 else {
            return
        }

        realtimeHandoffState = .playbackControl
        defer {
            endRealtimeHandoffIfNeeded(.playbackControl)
        }

        do {
            let interruption = try await backendClient.interruptRealtimeRelaySession(
                sessionId: realtimeSessionId,
                request: IOSRealtimeRelayInterruptionRequest(
                    action: .cancelAndClear,
                    responseId: realtimePendingResponseId
                )
            )
            applyRealtimeSession(interruption.session, emittedEvents: interruption.emittedEvents)
        } catch {
            realtimeErrorMessage = Self.backendErrorMessage(from: error) ??
                "Could not hand off from Albert to playback controls."
        }
    }

    @available(macOS 12.0, iOS 15.0, *)
    private func refreshRealtimeSessionForAssistantOutput(
        sessionId: String,
        backendClient: IOSBackendClient
    ) async {
        do {
            try await Task.sleep(nanoseconds: 300_000_000)
            let payload = try await backendClient.readRealtimeRelaySession(sessionId: sessionId)
            applyRealtimeSession(payload.session)
        } catch {
            if error is CancellationError {
                return
            }
            realtimeErrorMessage = Self.backendErrorMessage(from: error) ??
                "Albert realtime response sync failed."
        }
    }

    private static func buildDefaultOAuthProviderStatuses(
        from linkedProviderStatuses: [IOSOAuthProvider: Bool]
    ) -> [IOSOAuthProvider: IOSOAuthProviderLinkStatus] {
        Dictionary(
            uniqueKeysWithValues: IOSOAuthProvider.allCases.map { provider in
                let isLinked = linkedProviderStatuses[provider] ?? false
                return (provider, isLinked ? .linked : .notLinked)
            }
        )
    }

    private static func oauthErrorMessage(for callback: IOSOAuthCallback) -> String {
        let providerName = callback.provider.displayName
        guard let error = callback.error else {
            return "Unable to connect \(providerName). Please try again."
        }
        let normalizedError = error.replacingOccurrences(of: "_", with: " ")
        return "\(providerName) connection failed: \(normalizedError)."
    }

    private static func oauthErrorMessage(provider: IOSOAuthProvider, from error: Error) -> String {
        if let sessionError = error as? IOSOAuthSessionManagerError {
            switch sessionError {
            case .providerAuthRouteUnavailable:
                return "\(provider.displayName) connect is unavailable right now."
            case let .authURLFetchFailed(_, underlying):
                return backendErrorMessage(from: underlying) ??
                    "Unable to start \(provider.displayName) sign-in. Please try again."
            case .authenticationSessionFailed:
                return "\(provider.displayName) sign-in was canceled or failed."
            case let .callbackCompletionFailed(_, underlying):
                return backendErrorMessage(from: underlying) ??
                    "Connected to \(provider.displayName), but token exchange failed. Please try again."
            case .invalidCallbackURL, .callbackProviderMismatch:
                return "Received an invalid \(provider.displayName) callback. Please try again."
            }
        }
        return "Unable to connect \(provider.displayName). Please try again."
    }

    private func setProviderStatus(_ provider: IOSOAuthProvider, status: IOSOAuthProviderLinkStatus) {
        oauthProviderStatuses[provider] = status
        linkedProviderStatuses[provider] = status.isLinked
    }

    private func normalizedValue(_ value: String) -> String? {
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }

    private static func resolveNowPlayingTitle(
        from queue: IOSTodayQueueResponse,
        session: IOSTodayQueueResponse.Session
    ) -> String {
        if let currentItemId = session.currentItemId,
           let currentItem = queue.queue.first(where: { $0.id == currentItemId }) {
            return currentItem.title
        }
        return queue.queue.first?.title ?? "Commute Mix"
    }

    private static func buildQueueSummary(_ queue: IOSTodayQueueResponse) -> String {
        let totalCount = queue.queue.count
        let spotifyCount = queue.sources.spotify.count
        let youtubeCount = queue.sources.youtube.count
        let articleCount = queue.sources.articles.count
        return "\(totalCount) queued (\(spotifyCount) Spotify, \(youtubeCount) YouTube, \(articleCount) articles)"
    }

    private static func defaultRealtimeInstructions(
        commuteName: String?,
        queueSummary: String?,
        nowPlayingTitle: String?
    ) -> String {
        let resolvedCommuteName = commuteName ?? "Current commute"
        let resolvedQueueSummary = queueSummary ?? "Queue details unavailable."
        let resolvedNowPlayingTitle = nowPlayingTitle ?? "Nothing currently selected."
        return """
        You are Albert, the commute copilot. Keep responses concise and safe for driving.
        Commute: \(resolvedCommuteName).
        Queue: \(resolvedQueueSummary).
        Now playing: \(resolvedNowPlayingTitle).
        """
    }

    private static func makeRealtimeEventId() -> String {
        "ios-\(UUID().uuidString.lowercased())"
    }

    private static func isoTimestampNow() -> String {
        ISO8601DateFormatter().string(from: Date())
    }

    private static func backendErrorMessage(from error: Error) -> String? {
        guard let backendError = error as? IOSBackendClientError else {
            return nil
        }
        guard case let .server(_, payload) = backendError else {
            return nil
        }
        guard let payload else {
            return nil
        }
        let normalized = payload.error.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }
}
