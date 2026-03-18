import Foundation

public enum IOSOAuthProvider: String, CaseIterable, Hashable {
    case spotify
    case youtube

    public var authURLPath: String {
        switch self {
        case .spotify:
            return "/spotify/auth/url"
        case .youtube:
            return "/youtube/auth/url"
        }
    }

    public var callbackPath: String {
        switch self {
        case .spotify:
            return "/auth/spotify/callback"
        case .youtube:
            return "/auth/youtube/callback"
        }
    }

    public var displayName: String {
        switch self {
        case .spotify:
            return "Spotify"
        case .youtube:
            return "YouTube"
        }
    }

    public static var defaultLinkedStatuses: [IOSOAuthProvider: Bool] {
        Dictionary(uniqueKeysWithValues: allCases.map { ($0, false) })
    }
}

public struct IOSOAuthCallback: Equatable {
    public let provider: IOSOAuthProvider
    public let state: String?
    public let code: String?
    public let error: String?

    public init(
        provider: IOSOAuthProvider,
        state: String? = nil,
        code: String? = nil,
        error: String? = nil
    ) {
        self.provider = provider
        self.state = Self.normalizedValue(state)
        self.code = Self.normalizedValue(code)
        self.error = Self.normalizedValue(error)
    }

    public var isLinkSuccess: Bool {
        code != nil && error == nil
    }

    private static func normalizedValue(_ value: String?) -> String? {
        guard let value else {
            return nil
        }
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }
}

public enum IOSOAuthCallbackParser {
    public static let callbackHost = "oauth"
    public static let callbackPathComponent = "callback"
    public static let googleIOSCallbackHost = "oauth2redirect"
    public static let googleIOSCallbackPathComponent = "google"

    public static func parse(
        url: URL,
        expectedScheme: String,
        expectedProvider: IOSOAuthProvider? = nil
    ) -> IOSOAuthCallback? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        guard hasExpectedScheme(components.scheme, expectedScheme: expectedScheme) else {
            return nil
        }
        let routeComponents = callbackRouteComponents(host: components.host, path: components.path)

        let provider: IOSOAuthProvider
        if let expectedProvider {
            guard hasSupportedCallbackRoute(routeComponents: routeComponents, provider: expectedProvider) else {
                return nil
            }
            provider = expectedProvider
        } else {
            let providerValue = providerPathComponent(routeComponents: routeComponents)
                ?? queryValue(named: "provider", from: components.queryItems)
                ?? providerFromKnownRoute(routeComponents: routeComponents)?.rawValue
            guard
                let normalizedProvider = normalizedValue(providerValue)?.lowercased(),
                let parsedProvider = IOSOAuthProvider(rawValue: normalizedProvider),
                hasSupportedCallbackRoute(routeComponents: routeComponents, provider: parsedProvider)
            else {
                return nil
            }
            provider = parsedProvider
        }

        let code = queryValue(named: "code", from: components.queryItems)
        let error = queryValue(named: "error", from: components.queryItems)
        guard (code == nil) != (error == nil) else {
            return nil
        }

        let state = queryValue(named: "state", from: components.queryItems)
        return IOSOAuthCallback(provider: provider, state: state, code: code, error: error)
    }

    private static func hasExpectedScheme(_ scheme: String?, expectedScheme: String) -> Bool {
        normalizedValue(scheme)?.lowercased() == normalizedValue(expectedScheme)?.lowercased()
    }

    private static func hasSupportedCallbackRoute(
        routeComponents: [String],
        provider: IOSOAuthProvider
    ) -> Bool {
        switch provider {
        case .spotify:
            return matchesCanonicalRoute(routeComponents: routeComponents, provider: provider)
        case .youtube:
            return matchesCanonicalRoute(routeComponents: routeComponents, provider: provider) ||
                matchesGoogleIOSRoute(routeComponents: routeComponents)
        }
    }

    private static func matchesCanonicalRoute(
        routeComponents: [String],
        provider: IOSOAuthProvider
    ) -> Bool {
        guard hasCanonicalRoute(routeComponents: routeComponents) else {
            return false
        }
        guard let providerPathComponent = routeComponents.dropFirst(2).first else {
            return true
        }
        return providerPathComponent.lowercased() == provider.rawValue
    }

    private static func hasCanonicalRoute(routeComponents: [String]) -> Bool {
        guard routeComponents.count >= 2 else {
            return false
        }
        return routeComponents[0].lowercased() == callbackHost &&
            routeComponents[1].lowercased() == callbackPathComponent
    }

    private static func matchesGoogleIOSRoute(routeComponents: [String]) -> Bool {
        guard routeComponents.count >= 2 else {
            return false
        }
        return routeComponents[0].lowercased() == googleIOSCallbackHost &&
            routeComponents[1].lowercased() == googleIOSCallbackPathComponent
    }

    private static func providerFromKnownRoute(routeComponents: [String]) -> IOSOAuthProvider? {
        if matchesGoogleIOSRoute(routeComponents: routeComponents) {
            return .youtube
        }
        return nil
    }

    private static func providerPathComponent(routeComponents: [String]) -> String? {
        routeComponents.dropFirst(2).first
    }

    private static func callbackRouteComponents(host: String?, path: String) -> [String] {
        var components: [String] = []
        if let normalizedHost = normalizedValue(host) {
            components.append(normalizedHost)
        }
        components.append(
            contentsOf: path
                .split(separator: "/")
                .compactMap { normalizedValue(String($0)) }
        )
        return components
    }

    private static func queryValue(named name: String, from queryItems: [URLQueryItem]?) -> String? {
        let value = queryItems?.first(where: { $0.name == name })?.value
        return normalizedValue(value)
    }

    private static func normalizedValue(_ value: String?) -> String? {
        guard let value else {
            return nil
        }
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }
}
