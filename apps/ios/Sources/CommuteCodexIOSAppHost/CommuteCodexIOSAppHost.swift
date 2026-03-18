import CommuteCodexIOS

#if os(iOS)
import SwiftUI

enum IOSAppHostOAuthConfiguration {
    static let callbackScheme = "commutecodex"
    static let backendBaseURLEnvironmentKey = "COMMUTE_CODEX_BACKEND_BASE_URL"
    static let backendAuthTokenEnvironmentKey = "COMMUTE_CODEX_BACKEND_AUTH_TOKEN"
    static let maestroOAuthMockEnvironmentKey = "COMMUTE_CODEX_MAESTRO_OAUTH_MOCK"
    static let defaultBackendBaseURL = "http://127.0.0.1:8787"
    static let defaultBackendAuthToken = "dev-local-auth-token"

    static func redirectURI(for provider: IOSOAuthProvider) -> String {
        "\(callbackScheme)://oauth/callback/\(provider.rawValue)"
    }

    @available(iOS 16.0, *)
    static func makeSessionManager() -> IOSOAuthSessionManaging? {
        let environment = ProcessInfo.processInfo.environment
        if shouldUseMaestroOAuthMock(environment: environment) {
            return IOSMaestroMockOAuthSessionManager()
        }

        let rawBaseURL = environment[backendBaseURLEnvironmentKey]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedBaseURL = ((rawBaseURL?.isEmpty == false) ? rawBaseURL : nil) ?? defaultBackendBaseURL
        guard
            let baseURL = URL(string: resolvedBaseURL),
            let baseScheme = baseURL.scheme,
            !baseScheme.isEmpty
        else {
            return nil
        }

        let rawAuthToken = environment[backendAuthTokenEnvironmentKey]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedAuthToken = {
            guard let rawAuthToken, !rawAuthToken.isEmpty else {
                return defaultBackendAuthToken
            }
            return rawAuthToken
        }()

        let backendClient = IOSBackendClient(
            configuration: IOSBackendConfiguration(
                baseURL: baseURL,
                authToken: resolvedAuthToken
            )
        )
        return IOSOAuthSessionManager(
            callbackScheme: callbackScheme,
            authURLProvider: backendClient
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
    @StateObject private var model = IOSShellStateModel()
    private let oauthSessionManager = IOSAppHostOAuthConfiguration.makeSessionManager()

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
                }
            )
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
}
#else
@main
enum CommuteCodexIOSAppHost {
    static func main() {}
}
#endif
