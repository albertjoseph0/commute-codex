import Foundation

#if canImport(AuthenticationServices)
import AuthenticationServices
#endif

#if canImport(UIKit)
import UIKit
#endif

@available(macOS 12.0, iOS 15.0, *)
public protocol IOSOAuthWebAuthenticationSessionStarting {
    func authenticate(using authURL: URL, callbackScheme: String) async throws -> URL
}

@available(macOS 12.0, iOS 15.0, *)
public protocol IOSOAuthSessionManaging {
    func connect(provider: IOSOAuthProvider) async throws -> IOSOAuthCallback
}

public enum IOSOAuthSessionManagerError: Error {
    case invalidCallbackURL(URL)
    case callbackProviderMismatch(expected: IOSOAuthProvider, received: IOSOAuthProvider)
    case providerAuthRouteUnavailable(provider: IOSOAuthProvider, path: String)
    case authURLFetchFailed(provider: IOSOAuthProvider, underlying: Error)
    case authenticationSessionFailed(provider: IOSOAuthProvider, underlying: Error)
    case callbackCompletionFailed(provider: IOSOAuthProvider, underlying: Error)
}

public enum IOSOAuthWebAuthenticationError: Error {
    case failedToStartSession
    case missingCallbackURL
}

@available(macOS 12.0, iOS 15.0, *)
public final class IOSOAuthSessionManager: IOSOAuthSessionManaging {
    private let callbackScheme: String
    private let authURLProvider: IOSOAuthAuthorizationURLProviding
    private let callbackCompleter: IOSOAuthCallbackCompleting
    private let webAuthenticationSessionStarter: IOSOAuthWebAuthenticationSessionStarting

    public init(
        callbackScheme: String,
        authURLProvider: IOSOAuthAuthorizationURLProviding,
        callbackCompleter: IOSOAuthCallbackCompleting,
        webAuthenticationSessionStarter: IOSOAuthWebAuthenticationSessionStarting
    ) {
        self.callbackScheme = callbackScheme
        self.authURLProvider = authURLProvider
        self.callbackCompleter = callbackCompleter
        self.webAuthenticationSessionStarter = webAuthenticationSessionStarter
    }

    public func connect(provider: IOSOAuthProvider) async throws -> IOSOAuthCallback {
        oauthLog("Connect start provider=\(provider.rawValue)")
        let authURL: URL
        do {
            authURL = try await authURLProvider.fetchOAuthAuthorizationURL(for: provider)
            oauthLog("Auth URL fetched provider=\(provider.rawValue)")
        } catch let error as IOSBackendClientError {
            oauthLog("Auth URL fetch failed provider=\(provider.rawValue) error=\(String(describing: error))")
            throw mapBackendError(error, provider: provider)
        } catch {
            oauthLog("Auth URL fetch failed provider=\(provider.rawValue) error=\(String(describing: error))")
            throw IOSOAuthSessionManagerError.authURLFetchFailed(provider: provider, underlying: error)
        }

        let resolvedCallbackScheme = resolveCallbackScheme(for: authURL)
        oauthLog("Resolved callback scheme provider=\(provider.rawValue) scheme=\(resolvedCallbackScheme)")

        let callbackURL: URL
        do {
            callbackURL = try await webAuthenticationSessionStarter.authenticate(
                using: authURL,
                callbackScheme: resolvedCallbackScheme
            )
            oauthLog("Authentication session completed provider=\(provider.rawValue)")
        } catch {
            oauthLog("Authentication session failed provider=\(provider.rawValue) error=\(String(describing: error))")
            throw IOSOAuthSessionManagerError.authenticationSessionFailed(provider: provider, underlying: error)
        }

        guard
            let callback = IOSOAuthCallbackParser.parse(
                url: callbackURL,
                expectedScheme: resolvedCallbackScheme,
                expectedProvider: provider
            )
        else {
            throw IOSOAuthSessionManagerError.invalidCallbackURL(callbackURL)
        }
        guard callback.provider == provider else {
            throw IOSOAuthSessionManagerError.callbackProviderMismatch(
                expected: provider,
                received: callback.provider
            )
        }

        do {
            try await callbackCompleter.completeOAuthCallback(callback)
            oauthLog("Callback completion succeeded provider=\(provider.rawValue)")
        } catch {
            oauthLog("Callback completion failed provider=\(provider.rawValue) error=\(String(describing: error))")
            throw IOSOAuthSessionManagerError.callbackCompletionFailed(provider: provider, underlying: error)
        }

        return callback
    }

    private func mapBackendError(
        _ error: IOSBackendClientError,
        provider: IOSOAuthProvider
    ) -> IOSOAuthSessionManagerError {
        if case let .server(statusCode, _) = error,
           provider == .youtube,
           statusCode == 404 {
            return .providerAuthRouteUnavailable(provider: provider, path: provider.authURLPath)
        }
        return .authURLFetchFailed(provider: provider, underlying: error)
    }

    private func oauthLog(_ message: String) {
        NSLog("[CommuteCodexOAuth] %@", message)
    }

    private func resolveCallbackScheme(for authURL: URL) -> String {
        guard
            let components = URLComponents(url: authURL, resolvingAgainstBaseURL: false),
            let redirectURIValue = components.queryItems?.first(where: { $0.name == "redirect_uri" })?.value,
            let redirectURI = URL(string: redirectURIValue),
            let redirectScheme = redirectURI.scheme?.trimmingCharacters(in: .whitespacesAndNewlines),
            !redirectScheme.isEmpty
        else {
            return callbackScheme
        }

        return redirectScheme
    }
}

#if canImport(AuthenticationServices) && os(iOS)
@available(macOS 12.0, iOS 15.0, *)
public extension IOSOAuthSessionManager {
    convenience init(
        callbackScheme: String,
        authURLProvider: IOSOAuthAuthorizationURLProviding & IOSOAuthCallbackCompleting
    ) {
        self.init(
            callbackScheme: callbackScheme,
            authURLProvider: authURLProvider,
            callbackCompleter: authURLProvider,
            webAuthenticationSessionStarter: IOSASWebAuthenticationSessionStarter()
        )
    }
}
#endif

#if canImport(AuthenticationServices) && os(iOS)
@available(macOS 12.0, iOS 15.0, *)
public final class IOSASWebAuthenticationSessionStarter:
    NSObject,
    IOSOAuthWebAuthenticationSessionStarting,
    ASWebAuthenticationPresentationContextProviding
{
    private final class ContinuationResumer {
        private let lock = NSLock()
        private var hasResumed = false

        func resume(_ action: () -> Void) {
            lock.lock()
            defer { lock.unlock() }
            guard !hasResumed else {
                return
            }
            hasResumed = true
            action()
        }
    }

    private var activeSession: ASWebAuthenticationSession?

    public override init() {}

    public func authenticate(using authURL: URL, callbackScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            Task { @MainActor in
                let resumer = ContinuationResumer()
                NSLog("[CommuteCodexOAuth] ASWebAuthenticationSession start url=%@", authURL.absoluteString)
                let session = ASWebAuthenticationSession(
                    url: authURL,
                    callbackURLScheme: callbackScheme
                ) { [weak self] callbackURL, error in
                    self?.activeSession = nil
                    if let error {
                        NSLog("[CommuteCodexOAuth] ASWebAuthenticationSession callback error=%@", String(describing: error))
                        resumer.resume {
                            continuation.resume(throwing: error)
                        }
                        return
                    }
                    guard let callbackURL else {
                        NSLog("[CommuteCodexOAuth] ASWebAuthenticationSession callback missing URL")
                        resumer.resume {
                            continuation.resume(throwing: IOSOAuthWebAuthenticationError.missingCallbackURL)
                        }
                        return
                    }
                    NSLog("[CommuteCodexOAuth] ASWebAuthenticationSession callback URL=%@", callbackURL.absoluteString)
                    resumer.resume {
                        continuation.resume(returning: callbackURL)
                    }
                }
                session.prefersEphemeralWebBrowserSession = true
                session.presentationContextProvider = self
                self.activeSession = session
                guard session.start() else {
                    self.activeSession = nil
                    NSLog("[CommuteCodexOAuth] ASWebAuthenticationSession start returned false")
                    resumer.resume {
                        continuation.resume(throwing: IOSOAuthWebAuthenticationError.failedToStartSession)
                    }
                    return
                }
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let foregroundScenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }
        let anchorWindow = foregroundScenes
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)
            ?? foregroundScenes.flatMap(\.windows).first
        return anchorWindow ?? ASPresentationAnchor()
    }
}
#endif
