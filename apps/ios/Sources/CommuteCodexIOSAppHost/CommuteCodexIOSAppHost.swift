import CommuteCodexIOS

#if os(iOS)
import SwiftUI

enum IOSAppHostOAuthConfiguration {
    static let callbackScheme = "commutecodex"
    static let backendBaseURLEnvironmentKey = "COMMUTE_CODEX_BACKEND_BASE_URL"
    static let backendAuthTokenEnvironmentKey = "COMMUTE_CODEX_BACKEND_AUTH_TOKEN"
    static let userIdEnvironmentKey = "COMMUTE_CODEX_USER_ID"
    static let youtubeQueryEnvironmentKey = "COMMUTE_CODEX_YOUTUBE_QUERY"
    static let leftRemapAvailableEnvironmentKey = "COMMUTE_CODEX_LEFT_REMAP_AVAILABLE"
    static let leftRemapReliableEnvironmentKey = "COMMUTE_CODEX_LEFT_REMAP_RELIABLE"
    static let leftRemapCommuteModeEnvironmentKey = "COMMUTE_CODEX_LEFT_REMAP_COMMUTE_MODE"
    static let maestroOAuthMockEnvironmentKey = "COMMUTE_CODEX_MAESTRO_OAUTH_MOCK"
    static let defaultBackendBaseURL = "http://127.0.0.1:8787"
    static let defaultBackendAuthToken = "dev-local-auth-token"
    static let defaultUserId = "ios-app-host-user"
    static let defaultYouTubeQuery = "commute briefing"

    static func redirectURI(for provider: IOSOAuthProvider) -> String {
        "\(callbackScheme)://oauth/callback/\(provider.rawValue)"
    }

    @available(iOS 16.0, *)
    static func makeBackendClient() -> IOSBackendClient? {
        let environment = ProcessInfo.processInfo.environment
        let resolvedBaseURL = normalizedEnvironmentValue(
            environment[backendBaseURLEnvironmentKey]
        ) ?? defaultBackendBaseURL
        guard
            let baseURL = URL(string: resolvedBaseURL),
            let baseScheme = baseURL.scheme,
            !baseScheme.isEmpty
        else {
            return nil
        }

        let resolvedAuthToken = normalizedEnvironmentValue(
            environment[backendAuthTokenEnvironmentKey]
        ) ?? defaultBackendAuthToken

        return IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: resolvedAuthToken
            )
        )
    }

    @available(iOS 16.0, *)
    static func makeSessionManager(backendClient: IOSBackendClient?) -> IOSOAuthSessionManaging? {
        let environment = ProcessInfo.processInfo.environment
        if shouldUseMaestroOAuthMock(environment: environment) {
            return IOSMaestroMockOAuthSessionManager()
        }

        guard let backendClient else {
            return nil
        }

        return IOSOAuthSessionManager(
            callbackScheme: callbackScheme,
            authURLProvider: backendClient
        )
    }

    static func resolveCommuteUserId() -> String {
        normalizedEnvironmentValue(ProcessInfo.processInfo.environment[userIdEnvironmentKey]) ?? defaultUserId
    }

    static func resolveYouTubeQuery() -> String {
        normalizedEnvironmentValue(
            ProcessInfo.processInfo.environment[youtubeQueryEnvironmentKey]
        ) ?? defaultYouTubeQuery
    }

    static func resolveLeftControlRemapAvailability() -> LeftControlRemapAvailability {
        let environment = ProcessInfo.processInfo.environment
        return LeftControlRemapAvailability(
            commuteModeEnabled: environment[leftRemapCommuteModeEnvironmentKey].map(parseBoolean) ?? true,
            remapAvailable: environment[leftRemapAvailableEnvironmentKey].map(parseBoolean) ?? true,
            remapReliable: environment[leftRemapReliableEnvironmentKey].map(parseBoolean) ?? true
        )
    }

    private static func shouldUseMaestroOAuthMock(environment: [String: String]) -> Bool {
        if let rawValue = environment[maestroOAuthMockEnvironmentKey],
           parseBoolean(rawValue) {
            return true
        }

        if ProcessInfo.processInfo.arguments.contains(maestroOAuthMockEnvironmentKey) {
            return true
        }

        if let value = UserDefaults.standard.object(forKey: maestroOAuthMockEnvironmentKey) {
            if let boolValue = value as? Bool {
                return boolValue
            }
            if let stringValue = value as? String, parseBoolean(stringValue) {
                return true
            }
            if let numberValue = value as? NSNumber {
                return numberValue.boolValue
            }
        }

        return false
    }

    private static func parseBoolean(_ value: String) -> Bool {
        let normalizedValue = value
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        return normalizedValue == "1" || normalizedValue == "true" || normalizedValue == "yes"
    }

    private static func normalizedEnvironmentValue(_ value: String?) -> String? {
        guard let value else {
            return nil
        }
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }
}

@available(iOS 16.0, *)
private final class IOSMaestroMockOAuthSessionManager: IOSOAuthSessionManaging {
    func connect(provider: IOSOAuthProvider) async throws -> IOSOAuthCallback {
        IOSOAuthCallback(
            provider: provider,
            state: "maestro-state-\(provider.rawValue)",
            code: "maestro-code-\(provider.rawValue)",
            error: nil
        )
    }
}

@available(iOS 16.0, *)
@main
struct CommuteCodexIOSAppHost: App {
    @StateObject private var model: IOSShellStateModel
    @State private var hasBoundVehicleControls = false
    @State private var vehicleControls: IOSVehicleControls?

    private let backendClient: IOSBackendClient?
    private let oauthSessionManager: IOSOAuthSessionManaging?
    private let commuteUserId: String
    private let commuteYouTubeQuery: String

    init() {
        let ttsSynthesizer = IOSTTSSynthesizer()
        _model = StateObject(
            wrappedValue: IOSShellStateModel(
                articleNarrationSpeaker: { text in
                    ttsSynthesizer.speak(SpeechUtteranceRequest(text: text))
                }
            )
        )
        let backendClient = IOSAppHostOAuthConfiguration.makeBackendClient()
        self.backendClient = backendClient
        self.oauthSessionManager = IOSAppHostOAuthConfiguration.makeSessionManager(backendClient: backendClient)
        self.commuteUserId = IOSAppHostOAuthConfiguration.resolveCommuteUserId()
        self.commuteYouTubeQuery = IOSAppHostOAuthConfiguration.resolveYouTubeQuery()
    }

    var body: some Scene {
        WindowGroup {
            IOSShellFlowsView(
                model: model,
                connectOAuthProvider: { provider in
                    guard let oauthSessionManager else {
                        model.setOAuthProviderError(
                            provider,
                            message: "OAuth is unavailable. Set \(IOSAppHostOAuthConfiguration.backendBaseURLEnvironmentKey) and \(IOSAppHostOAuthConfiguration.backendAuthTokenEnvironmentKey)."
                        )
                        return false
                    }

                    return try await model.connectOAuthProvider(
                        provider,
                        sessionManager: oauthSessionManager
                    )
                },
                captureLinkWithBackend: { title, rawURL in
                    guard let backendClient else {
                        return model.captureLink(title: title, rawURL: rawURL)
                    }
                    return try await model.captureLinkUsingBackend(
                        title: title,
                        rawURL: rawURL,
                        backendClient: backendClient
                    )
                },
                startCommuteWithBackend: { commuteName in
                    guard let backendClient else {
                        return model.startCommute(named: commuteName)
                    }
                    return try await model.startCommuteUsingBackend(
                        named: commuteName,
                        userId: commuteUserId,
                        youtubeQuery: commuteYouTubeQuery,
                        backendClient: backendClient
                    )
                },
                routePlaybackCommand: { command in
                    guard let backendClient else {
                        return false
                    }
                    return try await model.routePlaybackCommand(command, backendClient: backendClient)
                },
                playSomethingSpecific: { request in
                    guard let backendClient else {
                        return false
                    }
                    return try await model.playSomethingSpecific(query: request, backendClient: backendClient)
                }
            )
                .onAppear(perform: bindVehicleControlsIfNeeded)
                .onOpenURL(perform: handleIncomingURL)
        }
    }

    private func handleIncomingURL(_ url: URL) {
        if model.handleOAuthCallback(url: url, expectedScheme: IOSAppHostOAuthConfiguration.callbackScheme) {
            return
        }
        guard let scheme = url.scheme else {
            return
        }
        _ = model.handleOAuthCallback(url: url, expectedScheme: scheme)
    }

    private func bindVehicleControlsIfNeeded() {
        guard !hasBoundVehicleControls else {
            return
        }
        guard let backendClient else {
            hasBoundVehicleControls = true
            return
        }

        hasBoundVehicleControls = true
        let baseRemapAvailability = IOSAppHostOAuthConfiguration.resolveLeftControlRemapAvailability()
        let controls = IOSVehicleControls(
            handlers: VehicleControlHandlers(
                onPlaybackIntent: { playbackIntent in
                    Task { @MainActor in
                        do {
                            _ = try await model.routeVehiclePlaybackIntent(
                                playbackIntent,
                                backendClient: backendClient
                            )
                        } catch {
                            return
                        }
                    }
                },
                onAlbertInvoke: { path in
                    Task { @MainActor in
                        model.recordAlbertInvoke(path: path)
                        do {
                            _ = try await model.sendRealtimeAudioInput(
                                base64Audio: nil,
                                transcript: "Albert invoked from vehicle controls (\(path.rawValue)).",
                                backendClient: backendClient
                            )
                        } catch {
                            return
                        }
                    }
                }
            ),
            remapAvailabilityProvider: {
                LeftControlRemapAvailability(
                    commuteModeEnabled: baseRemapAvailability.commuteModeEnabled &&
                        model.currentFlow == .nowPlaying,
                    remapAvailable: baseRemapAvailability.remapAvailable,
                    remapReliable: baseRemapAvailability.remapReliable
                )
            }
        )

        controls.bind(to: MPRemoteCommandCenterBinding())
        vehicleControls = controls
    }
}
#else
@main
enum CommuteCodexIOSAppHost {
    static func main() {}
}
#endif
