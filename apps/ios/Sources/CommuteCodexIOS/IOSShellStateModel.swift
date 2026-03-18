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

@available(macOS 10.15, iOS 13.0, *)
@MainActor
public final class IOSShellStateModel: ObservableObject {
    @Published public private(set) var currentFlow: IOSShellFlow
    @Published public private(set) var linkedAccountName: String?
    @Published public private(set) var capturedLinks: [CapturedCommuteLink]
    @Published public private(set) var activeCommuteName: String?
    @Published public private(set) var nowPlayingTitle: String?

    public init(
        currentFlow: IOSShellFlow = .onboarding,
        linkedAccountName: String? = nil,
        capturedLinks: [CapturedCommuteLink] = [],
        activeCommuteName: String? = nil,
        nowPlayingTitle: String? = nil
    ) {
        self.currentFlow = currentFlow
        self.linkedAccountName = linkedAccountName
        self.capturedLinks = capturedLinks
        self.activeCommuteName = activeCommuteName
        self.nowPlayingTitle = nowPlayingTitle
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
    public func updateNowPlaying(title: String) -> Bool {
        guard currentFlow == .nowPlaying, let normalizedTitle = normalizedValue(title) else {
            return false
        }

        nowPlayingTitle = normalizedTitle
        return true
    }

    public func restart() {
        linkedAccountName = nil
        capturedLinks = []
        activeCommuteName = nil
        nowPlayingTitle = nil
        currentFlow = .onboarding
    }

    private func normalizedValue(_ value: String) -> String? {
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }
}
