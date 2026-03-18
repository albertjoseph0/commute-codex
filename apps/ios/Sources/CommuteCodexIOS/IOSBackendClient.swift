import Foundation

public struct IOSBackendConfiguration: Equatable {
    public let baseURL: URL
    public let authToken: String
    public let timeoutSeconds: TimeInterval

    public init(
        baseURL: URL,
        authToken: String,
        timeoutSeconds: TimeInterval = 15
    ) {
        self.baseURL = baseURL
        self.authToken = authToken
        self.timeoutSeconds = timeoutSeconds
    }
}

public struct IOSBackendErrorPayload: Decodable, Equatable {
    public let error: String
    public let reason: String?
    public let requestId: String?
}

public enum IOSBackendClientError: Error {
    case invalidURL(String)
    case invalidResponse
    case requestEncodingFailed(Error)
    case responseDecodingFailed(Error)
    case server(statusCode: Int, payload: IOSBackendErrorPayload?)
}

@available(macOS 12.0, iOS 15.0, *)
public protocol IOSBackendURLSessioning {
    func data(for request: URLRequest) async throws -> (Data, URLResponse)
}

@available(macOS 12.0, iOS 15.0, *)
extension URLSession: IOSBackendURLSessioning {}

@available(macOS 12.0, iOS 15.0, *)
public protocol IOSOAuthAuthorizationURLProviding {
    func fetchOAuthAuthorizationURL(for provider: IOSOAuthProvider) async throws -> URL
}

@available(macOS 12.0, iOS 15.0, *)
public protocol IOSOAuthCallbackCompleting {
    func completeOAuthCallback(_ callback: IOSOAuthCallback) async throws
}

public struct IOSRealtimeClientSecretRequest: Encodable, Equatable {
    public let transport: String
    public let modalities: [String]
    public let voice: String?
    public let instructions: String?

    public init(
        transport: String = "websocket",
        modalities: [String] = ["text"],
        voice: String? = nil,
        instructions: String? = nil
    ) {
        self.transport = transport
        self.modalities = modalities
        self.voice = voice
        self.instructions = instructions
    }
}

public struct IOSRealtimeClientSecretResponse: Decodable, Equatable {
    public struct Session: Decodable, Equatable {
        public let transport: String
        public let modalities: [String]
        public let voice: String?
    }

    public struct ClientSecret: Decodable, Equatable {
        public let value: String
        public let expiresAt: Int
    }

    public let provider: String
    public let endpoint: String
    public let model: String
    public let issuedAt: String
    public let session: Session
    public let clientSecret: ClientSecret
}

public struct IOSOAuthAuthorizationURLResponse: Decodable, Equatable {
    public let authUrl: String
    public let state: String
    public let redirectUri: String
    public let scopes: [String]
    public let generatedAt: String
}

public struct IOSOAuthCallbackCompletionResponse: Decodable, Equatable {
    public let status: String
    public let connectedAt: String
    public let expiresAt: String?
    public let scopes: [String]
}

public struct IOSYouTubeQuery: Encodable, Equatable {
    public let q: String?
    public let maxResults: Int

    public init(q: String?, maxResults: Int) {
        self.q = q
        self.maxResults = maxResults
    }
}

public struct IOSCurationArticleNarrationItem: Encodable, Equatable {
    public struct CurationItem: Encodable, Equatable {
        public let id: String
        public let provider: String
        public let kind: String
        public let title: String
        public let canonicalUrl: String
        public let readingMinutes: Double
        public let wordCount: Int
        public let tags: [String]

        public init(
            id: String,
            provider: String,
            kind: String = "article",
            title: String,
            canonicalUrl: String,
            readingMinutes: Double,
            wordCount: Int,
            tags: [String] = []
        ) {
            self.id = id
            self.provider = provider
            self.kind = kind
            self.title = title
            self.canonicalUrl = canonicalUrl
            self.readingMinutes = readingMinutes
            self.wordCount = wordCount
            self.tags = tags
        }
    }

    public struct Narration: Encodable, Equatable {
        public struct Chunk: Encodable, Equatable {
            public let id: String
            public let index: Int
            public let text: String
            public let charCount: Int
            public let wordCount: Int

            public init(id: String, index: Int, text: String, charCount: Int, wordCount: Int) {
                self.id = id
                self.index = index
                self.text = text
                self.charCount = charCount
                self.wordCount = wordCount
            }
        }

        public let fullText: String
        public let charCount: Int
        public let wordCount: Int
        public let chunkTargetChars: Int
        public let chunks: [Chunk]

        public init(
            fullText: String,
            charCount: Int,
            wordCount: Int,
            chunkTargetChars: Int,
            chunks: [Chunk]
        ) {
            self.fullText = fullText
            self.charCount = charCount
            self.wordCount = wordCount
            self.chunkTargetChars = chunkTargetChars
            self.chunks = chunks
        }
    }

    public let curationItem: CurationItem
    public let narration: Narration

    public init(curationItem: CurationItem, narration: Narration) {
        self.curationItem = curationItem
        self.narration = narration
    }
}

public struct IOSTodayQueueBuildRequest: Encodable, Equatable {
    public let userId: String
    public let dateKey: String?
    public let spotifyMaxItems: Int
    public let youtube: IOSYouTubeQuery
    public let articleNarrationItems: [IOSCurationArticleNarrationItem]

    public init(
        userId: String,
        dateKey: String? = nil,
        spotifyMaxItems: Int = 3,
        youtube: IOSYouTubeQuery,
        articleNarrationItems: [IOSCurationArticleNarrationItem] = []
    ) {
        self.userId = userId
        self.dateKey = dateKey
        self.spotifyMaxItems = spotifyMaxItems
        self.youtube = youtube
        self.articleNarrationItems = articleNarrationItems
    }
}

public struct IOSTodayQueueResponse: Decodable, Equatable {
    public struct QueueItem: Decodable, Equatable {
        public let id: String
        public let provider: String
        public let kind: String
        public let title: String
    }

    public struct SessionSummary: Decodable, Equatable {
        public let id: String
        public let state: String
    }

    public let dateKey: String
    public let builtAt: String
    public let queue: [QueueItem]
    public let session: SessionSummary
}

@available(macOS 12.0, iOS 15.0, *)
public final class IOSBackendClient {
    private let configuration: IOSBackendConfiguration
    private let session: IOSBackendURLSessioning
    private let decoder: JSONDecoder
    private let encoder: JSONEncoder

    public init(
        configuration: IOSBackendConfiguration,
        session: IOSBackendURLSessioning = URLSession.shared
    ) {
        self.configuration = configuration
        self.session = session
        self.decoder = JSONDecoder()
        self.encoder = JSONEncoder()
    }

    public func fetchHealth() async throws -> IOSHealthResponse {
        try await request(path: "/health", method: "GET", queryItems: [], body: Optional<NoRequestBody>.none)
    }

    public func fetchOAuthAuthorizationURL(for provider: IOSOAuthProvider) async throws -> URL {
        let response: IOSOAuthAuthorizationURLResponse = try await request(
            path: provider.authURLPath,
            method: "GET",
            queryItems: [],
            body: Optional<NoRequestBody>.none
        )
        guard let url = URL(string: response.authUrl), url.scheme != nil else {
            throw IOSBackendClientError.invalidURL(response.authUrl)
        }
        return url
    }

    public func completeOAuthCallback(_ callback: IOSOAuthCallback) async throws {
        var queryItems: [URLQueryItem] = []
        if let code = callback.code {
            queryItems.append(URLQueryItem(name: "code", value: code))
        }
        if let state = callback.state {
            queryItems.append(URLQueryItem(name: "state", value: state))
        }
        if let error = callback.error {
            queryItems.append(URLQueryItem(name: "error", value: error))
        }

        _ = try await request(
            path: callback.provider.callbackPath,
            method: "GET",
            queryItems: queryItems,
            body: Optional<NoRequestBody>.none
        ) as IOSOAuthCallbackCompletionResponse
    }

    public func createRealtimeClientSecret(
        request: IOSRealtimeClientSecretRequest
    ) async throws -> IOSRealtimeClientSecretResponse {
        try await self.request(path: "/realtime/client-secret", method: "POST", queryItems: [], body: request)
    }

    public func buildTodayQueue(request: IOSTodayQueueBuildRequest) async throws -> IOSTodayQueueResponse {
        try await self.request(path: "/curation/queue/today/build", method: "POST", queryItems: [], body: request)
    }

    public func readTodayQueue(userId: String, dateKey: String? = nil) async throws -> IOSTodayQueueResponse {
        var queryItems: [URLQueryItem] = [URLQueryItem(name: "userId", value: userId)]
        if let dateKey {
            queryItems.append(URLQueryItem(name: "dateKey", value: dateKey))
        }

        return try await request(path: "/curation/queue/today", method: "GET", queryItems: queryItems, body: Optional<NoRequestBody>.none)
    }

    private func request<ResponseType: Decodable, BodyType: Encodable>(
        path: String,
        method: String,
        queryItems: [URLQueryItem],
        body: BodyType?
    ) async throws -> ResponseType {
        var components = URLComponents(url: configuration.baseURL, resolvingAgainstBaseURL: false)
        let normalizedPath = path.hasPrefix("/") ? String(path.dropFirst()) : path
        let basePath = components?.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")) ?? ""
        components?.path = "/" + [basePath, normalizedPath].filter { !$0.isEmpty }.joined(separator: "/")
        components?.queryItems = queryItems.isEmpty ? nil : queryItems

        guard let url = components?.url else {
            throw IOSBackendClientError.invalidURL(path)
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = configuration.timeoutSeconds
        request.setValue("application/json", forHTTPHeaderField: "accept")
        request.setValue("Bearer \(configuration.authToken)", forHTTPHeaderField: "authorization")

        if let body {
            do {
                request.httpBody = try encoder.encode(body)
                request.setValue("application/json", forHTTPHeaderField: "content-type")
            } catch {
                throw IOSBackendClientError.requestEncodingFailed(error)
            }
        }

        let (data, urlResponse) = try await session.data(for: request)
        guard let httpResponse = urlResponse as? HTTPURLResponse else {
            throw IOSBackendClientError.invalidResponse
        }

        if (200..<300).contains(httpResponse.statusCode) {
            do {
                return try decoder.decode(ResponseType.self, from: data)
            } catch {
                throw IOSBackendClientError.responseDecodingFailed(error)
            }
        }

        let payload = try? decoder.decode(IOSBackendErrorPayload.self, from: data)
        throw IOSBackendClientError.server(statusCode: httpResponse.statusCode, payload: payload)
    }
}

@available(macOS 12.0, iOS 15.0, *)
extension IOSBackendClient: IOSOAuthAuthorizationURLProviding, IOSOAuthCallbackCompleting {}

public struct IOSHealthResponse: Decodable, Equatable {
    public let status: String
    public let service: String
    public let environment: String
    public let timestamp: String
}

private struct NoRequestBody: Encodable {}
