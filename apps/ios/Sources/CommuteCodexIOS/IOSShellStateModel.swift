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

    public var hasLinkedProvider: Bool {
        linkedProviderStatuses.values.contains(true)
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
        commuteStartBlockMessage: String? = nil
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

        capturedLinks.append(CapturedCommuteLink(title: normalizedTitle, url: url))
        currentFlow = .commuteStart
        return true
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
        guard startCommute(named: commuteName) else {
            return false
        }

        let queue = try await backendClient.buildTodayQueue(
            request: IOSTodayQueueBuildRequest(
                userId: userId,
                spotifyMaxItems: 3,
                youtube: IOSYouTubeQuery(
                    q: normalizedValue(youtubeQuery),
                    maxResults: 3
                ),
                articleNarrationItems: []
            )
        )
        if let firstTitle = queue.queue.first?.title {
            nowPlayingTitle = firstTitle
        }
        return true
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
        activeCommuteName = nil
        nowPlayingTitle = nil
        lastOAuthCallback = nil
        oauthConnectionInProgressProvider = nil
        oauthConnectionErrorMessage = nil
        commuteStartBlockMessage = nil
        currentFlow = .onboarding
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
