import SwiftUI

#if canImport(UIKit)
@MainActor
public struct IOSShellFlowsView: View {
    @ObservedObject private var model: IOSShellStateModel
    private let connectOAuthProvider: ((IOSOAuthProvider) async throws -> Bool)?

    public init(
        model: IOSShellStateModel,
        connectOAuthProvider: ((IOSOAuthProvider) async throws -> Bool)? = nil
    ) {
        self.model = model
        self.connectOAuthProvider = connectOAuthProvider
    }

    public var body: some View {
        Group {
            switch model.currentFlow {
            case .onboarding:
                OnboardingFlowView(onContinue: model.completeOnboarding)
            case .accountLinking:
                AccountLinkingFlowView(
                    providerStatuses: model.oauthProviderStatuses,
                    linkedAccountName: model.linkedAccountName,
                    onConnectProvider: { provider in
                        Task { @MainActor in
                            guard let connectOAuthProvider else {
                                model.setOAuthProviderError(
                                    provider,
                                    message: "OAuth session is unavailable. Configure backend access to connect accounts."
                                )
                                return
                            }

                            do {
                                _ = try await connectOAuthProvider(provider)
                            } catch {
                                if case .error = model.oauthProviderStatuses[provider] {
                                    return
                                }
                                model.setOAuthProviderError(
                                    provider,
                                    message: "Unable to connect \(provider.displayName). Please try again."
                                )
                            }
                        }
                    }
                )
            case .addLinkCapture:
                AddLinkCaptureFlowView(
                    onCaptureLink: { title, urlString in
                        _ = model.captureLink(title: title, rawURL: urlString)
                    }
                )
            case .commuteStart:
                CommuteStartFlowView(
                    activeCommuteName: model.activeCommuteName,
                    canStartCommute: model.hasLinkedProvider,
                    blockedMessage: model.hasLinkedProvider
                        ? model.commuteStartBlockMessage
                        : IOSShellStateModel.commuteStartProviderRequiredMessage,
                    onStartCommute: { commuteName in
                        _ = model.startCommute(named: commuteName)
                    }
                )
            case .nowPlaying:
                NowPlayingFlowView(
                    nowPlayingTitle: model.nowPlayingTitle,
                    onUpdateNowPlaying: { title in
                        _ = model.updateNowPlaying(title: title)
                    },
                    onRestart: model.restart
                )
            }
        }
        .padding(24)
    }
}

private struct OnboardingFlowView: View {
    let onContinue: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Text("Welcome to Commute Codex")
                .font(.title2)
                .fontWeight(.semibold)
                .multilineTextAlignment(.center)
            Text("Set up your account, capture a link, and start your commute audio.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button("Get Started", action: onContinue)
                .buttonStyle(.borderedProminent)
        }
    }
}

private struct AccountLinkingFlowView: View {
    let providerStatuses: [IOSOAuthProvider: IOSOAuthProviderLinkStatus]
    let linkedAccountName: String?
    let onConnectProvider: (IOSOAuthProvider) -> Void

    var body: some View {
        VStack(spacing: 16) {
            Text("Link your account")
                .font(.title3)
                .fontWeight(.semibold)
            Text("Connect Spotify and/or YouTube to continue.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            ForEach(IOSOAuthProvider.allCases, id: \.self) { provider in
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(provider.displayName)
                            .fontWeight(.medium)
                        Spacer()
                        Text(statusLabel(for: provider))
                            .font(.footnote)
                            .foregroundStyle(statusColor(for: provider))
                    }
                    Button("Connect \(provider.displayName)") {
                        onConnectProvider(provider)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isConnectButtonDisabled(for: provider))

                    if case let .error(message) = providerStatuses[provider] ?? .notLinked {
                        Text(message)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                }
            }
            if let linkedAccountName {
                Text("Linked: \(linkedAccountName)")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func isConnectButtonDisabled(for provider: IOSOAuthProvider) -> Bool {
        if case .inProgress = providerStatuses[provider] ?? .notLinked {
            return true
        }
        return providerStatuses.values.contains { status in
            if case .inProgress = status {
                return true
            }
            return false
        }
    }

    private func statusLabel(for provider: IOSOAuthProvider) -> String {
        switch providerStatuses[provider] ?? .notLinked {
        case .notLinked:
            return "Not linked"
        case .linked:
            return "Linked"
        case .inProgress:
            return "In progress"
        case .error:
            return "Error"
        }
    }

    private func statusColor(for provider: IOSOAuthProvider) -> Color {
        switch providerStatuses[provider] ?? .notLinked {
        case .notLinked:
            return .secondary
        case .linked:
            return .green
        case .inProgress:
            return .orange
        case .error:
            return .red
        }
    }
}

private struct AddLinkCaptureFlowView: View {
    let onCaptureLink: (String, String) -> Void

    @State private var title = ""
    @State private var urlString = ""

    var body: some View {
        VStack(spacing: 16) {
            Text("Add a link")
                .font(.title3)
                .fontWeight(.semibold)
            TextField("Link title", text: $title)
                .textFieldStyle(.roundedBorder)
            TextField("https://example.com/audio", text: $urlString)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
            Button("Capture Link") {
                onCaptureLink(title, urlString)
            }
            .buttonStyle(.borderedProminent)
            .disabled(normalizedTitle == nil || normalizedURL == nil)
        }
    }

    private var normalizedTitle: String? {
        title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : title
    }

    private var normalizedURL: String? {
        urlString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : urlString
    }
}

private struct CommuteStartFlowView: View {
    let activeCommuteName: String?
    let canStartCommute: Bool
    let blockedMessage: String?
    let onStartCommute: (String) -> Void

    @State private var commuteName = ""

    var body: some View {
        VStack(spacing: 16) {
            Text("Start commute")
                .font(.title3)
                .fontWeight(.semibold)
            TextField("Commute name", text: $commuteName)
                .textFieldStyle(.roundedBorder)
            Button("Start") {
                onStartCommute(commuteName)
            }
            .buttonStyle(.borderedProminent)
            .disabled(normalizedCommuteName == nil || !canStartCommute)
            if let blockedMessage {
                Text(blockedMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }
            if let activeCommuteName {
                Text("Current commute: \(activeCommuteName)")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var normalizedCommuteName: String? {
        commuteName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : commuteName
    }
}

private struct NowPlayingFlowView: View {
    let nowPlayingTitle: String?
    let onUpdateNowPlaying: (String) -> Void
    let onRestart: () -> Void

    @State private var updatedTitle = ""

    var body: some View {
        VStack(spacing: 16) {
            Text("Now Playing")
                .font(.title3)
                .fontWeight(.semibold)
            Text(nowPlayingTitle ?? "Nothing selected")
                .font(.headline)
            TextField("Update title", text: $updatedTitle)
                .textFieldStyle(.roundedBorder)
            Button("Update Now Playing") {
                onUpdateNowPlaying(updatedTitle)
            }
            .buttonStyle(.bordered)
            .disabled(normalizedUpdatedTitle == nil)
            Button("Start Over", action: onRestart)
                .buttonStyle(.borderedProminent)
        }
    }

    private var normalizedUpdatedTitle: String? {
        updatedTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : updatedTitle
    }
}
#endif
