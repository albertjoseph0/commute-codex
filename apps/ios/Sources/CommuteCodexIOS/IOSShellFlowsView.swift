import SwiftUI

#if canImport(UIKit)
@MainActor
public struct IOSShellFlowsView: View {
    @ObservedObject private var model: IOSShellStateModel

    public init(model: IOSShellStateModel) {
        self.model = model
    }

    public var body: some View {
        Group {
            switch model.currentFlow {
            case .onboarding:
                OnboardingFlowView(onContinue: model.completeOnboarding)
            case .accountLinking:
                AccountLinkingFlowView(
                    linkedAccountName: model.linkedAccountName,
                    onLinkAccount: { accountName in
                        _ = model.linkAccount(named: accountName)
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
    let linkedAccountName: String?
    let onLinkAccount: (String) -> Void

    @State private var accountName = ""

    var body: some View {
        VStack(spacing: 16) {
            Text("Link your account")
                .font(.title3)
                .fontWeight(.semibold)
            TextField("Account name", text: $accountName)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
            Button("Link Account") {
                onLinkAccount(accountName)
            }
            .buttonStyle(.borderedProminent)
            .disabled(normalizedAccountName == nil)
            if let linkedAccountName {
                Text("Linked: \(linkedAccountName)")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var normalizedAccountName: String? {
        accountName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : accountName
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
            .disabled(normalizedCommuteName == nil)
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
