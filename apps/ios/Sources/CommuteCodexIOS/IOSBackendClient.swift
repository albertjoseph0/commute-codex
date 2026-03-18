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

public enum IOSBackendJSONValue: Codable, Equatable {
    case string(String)
    case number(Double)
    case boolean(Bool)
    case object([String: IOSBackendJSONValue])
    case array([IOSBackendJSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
            return
        }
        if let value = try? container.decode(Bool.self) {
            self = .boolean(value)
            return
        }
        if let value = try? container.decode(Double.self) {
            self = .number(value)
            return
        }
        if let value = try? container.decode(String.self) {
            self = .string(value)
            return
        }
        if let value = try? container.decode([String: IOSBackendJSONValue].self) {
            self = .object(value)
            return
        }
        if let value = try? container.decode([IOSBackendJSONValue].self) {
            self = .array(value)
            return
        }

        throw DecodingError.dataCorruptedError(
            in: container,
            debugDescription: "Unsupported JSON payload value."
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(value):
            try container.encode(value)
        case let .number(value):
            try container.encode(value)
        case let .boolean(value):
            try container.encode(value)
        case let .object(value):
            try container.encode(value)
        case let .array(value):
            try container.encode(value)
        case .null:
            try container.encodeNil()
        }
    }
}

public struct IOSRealtimeRelaySessionConfig: Codable, Equatable {
    public let transport: String
    public let modalities: [String]
    public let voice: String?
    public let instructions: String?

    public init(
        transport: String = "websocket",
        modalities: [String] = ["text", "audio"],
        voice: String? = nil,
        instructions: String? = nil
    ) {
        self.transport = transport
        self.modalities = modalities
        self.voice = voice
        self.instructions = instructions
    }
}

public struct IOSRealtimeRelaySessionCreateRequest: Encodable, Equatable {
    public let transport: String
    public let modalities: [String]
    public let voice: String?
    public let instructions: String?
    public let metadata: [String: IOSBackendJSONValue]

    public init(
        transport: String = "websocket",
        modalities: [String] = ["text", "audio"],
        voice: String? = nil,
        instructions: String? = nil,
        metadata: [String: IOSBackendJSONValue] = [:]
    ) {
        self.transport = transport
        self.modalities = modalities
        self.voice = voice
        self.instructions = instructions
        self.metadata = metadata
    }
}

public struct IOSRealtimeRelaySessionUpdate: Codable, Equatable {
    public let modalities: [String]?
    public let voice: String?
    public let instructions: String?

    public init(
        modalities: [String]? = nil,
        voice: String? = nil,
        instructions: String? = nil
    ) {
        self.modalities = modalities
        self.voice = voice
        self.instructions = instructions
    }
}

public struct IOSRealtimeRelayConversationInputContent: Codable, Equatable {
    public let type: String
    public let text: String

    public init(type: String = "input_text", text: String) {
        self.type = type
        self.text = text
    }
}

public struct IOSRealtimeRelayConversationItem: Codable, Equatable {
    public let type: String
    public let role: String
    public let content: [IOSRealtimeRelayConversationInputContent]

    public init(
        type: String = "message",
        role: String = "user",
        content: [IOSRealtimeRelayConversationInputContent]
    ) {
        self.type = type
        self.role = role
        self.content = content
    }
}

public struct IOSRealtimeRelayResponseCreatePayload: Codable, Equatable {
    public let modalities: [String]?
    public let instructions: String?

    public init(modalities: [String]? = nil, instructions: String? = nil) {
        self.modalities = modalities
        self.instructions = instructions
    }
}

public enum IOSRealtimeRelayClientEvent: Codable, Equatable {
    case sessionUpdate(eventId: String?, session: IOSRealtimeRelaySessionUpdate)
    case conversationItemCreate(eventId: String?, item: IOSRealtimeRelayConversationItem)
    case inputAudioBufferAppend(eventId: String?, audio: String)
    case inputAudioBufferCommit(eventId: String?, transcript: String?)
    case inputAudioBufferClear(eventId: String?)
    case responseCreate(eventId: String?, response: IOSRealtimeRelayResponseCreatePayload?)
    case responseCancel(eventId: String?, responseId: String?)

    private enum CodingKeys: String, CodingKey {
        case type
        case eventId
        case session
        case item
        case audio
        case transcript
        case response
        case responseId
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)

        switch type {
        case "session.update":
            self = .sessionUpdate(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId),
                session: try container.decode(IOSRealtimeRelaySessionUpdate.self, forKey: .session)
            )
        case "conversation.item.create":
            self = .conversationItemCreate(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId),
                item: try container.decode(IOSRealtimeRelayConversationItem.self, forKey: .item)
            )
        case "input_audio_buffer.append":
            self = .inputAudioBufferAppend(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId),
                audio: try container.decode(String.self, forKey: .audio)
            )
        case "input_audio_buffer.commit":
            self = .inputAudioBufferCommit(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId),
                transcript: try container.decodeIfPresent(String.self, forKey: .transcript)
            )
        case "input_audio_buffer.clear":
            self = .inputAudioBufferClear(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId)
            )
        case "response.create":
            self = .responseCreate(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId),
                response: try container.decodeIfPresent(IOSRealtimeRelayResponseCreatePayload.self, forKey: .response)
            )
        case "response.cancel":
            self = .responseCancel(
                eventId: try container.decodeIfPresent(String.self, forKey: .eventId),
                responseId: try container.decodeIfPresent(String.self, forKey: .responseId)
            )
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unsupported realtime relay event type: \(type)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .sessionUpdate(eventId, session):
            try container.encode("session.update", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
            try container.encode(session, forKey: .session)
        case let .conversationItemCreate(eventId, item):
            try container.encode("conversation.item.create", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
            try container.encode(item, forKey: .item)
        case let .inputAudioBufferAppend(eventId, audio):
            try container.encode("input_audio_buffer.append", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
            try container.encode(audio, forKey: .audio)
        case let .inputAudioBufferCommit(eventId, transcript):
            try container.encode("input_audio_buffer.commit", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
            try container.encodeIfPresent(transcript, forKey: .transcript)
        case let .inputAudioBufferClear(eventId):
            try container.encode("input_audio_buffer.clear", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
        case let .responseCreate(eventId, response):
            try container.encode("response.create", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
            try container.encodeIfPresent(response, forKey: .response)
        case let .responseCancel(eventId, responseId):
            try container.encode("response.cancel", forKey: .type)
            try container.encodeIfPresent(eventId, forKey: .eventId)
            try container.encodeIfPresent(responseId, forKey: .responseId)
        }
    }
}

public struct IOSRealtimeRelayAudioBufferState: Decodable, Equatable {
    public let chunkCount: Int
    public let byteCount: Int
    public let lastCommittedAt: String?
}

public struct IOSRealtimeRelayConversationTurn: Decodable, Equatable {
    public let id: String
    public let role: String
    public let modality: String
    public let text: String
    public let createdAt: String
    public let sourceEventType: String
    public let responseId: String?
}

public struct IOSRealtimeRelayResponse: Decodable, Equatable {
    public let id: String
    public let status: String
    public let createdAt: String
    public let completedAt: String?
    public let cancelledAt: String?
    public let outputText: String?
    public let triggerEventId: String?
}

public enum IOSRealtimeRelayToolCallStatus: String, Decodable, Equatable {
    case succeeded
    case failed
}

public struct IOSRealtimeRelayRoutedIntent: Decodable, Equatable {
    public let intentId: String
    public let handledAt: String
    public let route: String
    public let action: String
    public let adapter: String
    public let payload: [String: IOSBackendJSONValue]
}

public struct IOSRealtimeRelayToolCallSuccessOutput: Decodable, Equatable {
    public let routedIntent: IOSRealtimeRelayRoutedIntent
}

public struct IOSRealtimeRelayToolCallError: Decodable, Equatable {
    public let code: String
    public let message: String
}

public struct IOSRealtimeRelayToolCallResult: Decodable, Equatable {
    public let toolCallId: String
    public let name: String
    public let status: IOSRealtimeRelayToolCallStatus
    public let completedAt: String
    public let output: IOSRealtimeRelayToolCallSuccessOutput?
    public let error: IOSRealtimeRelayToolCallError?
}

public struct IOSRealtimeRelaySession: Decodable, Equatable {
    public let id: String
    public let provider: String
    public let mode: String
    public let endpoint: String
    public let model: String
    public let createdAt: String
    public let updatedAt: String
    public let config: IOSRealtimeRelaySessionConfig
    public let audioBuffer: IOSRealtimeRelayAudioBufferState
    public let pendingResponseId: String?
    public let conversation: [IOSRealtimeRelayConversationTurn]
    public let responses: [IOSRealtimeRelayResponse]
    public let toolCalls: [IOSRealtimeRelayToolCallResult]
    public let metadata: [String: IOSBackendJSONValue]

    private enum CodingKeys: String, CodingKey {
        case id
        case provider
        case mode
        case endpoint
        case model
        case createdAt
        case updatedAt
        case config
        case audioBuffer
        case pendingResponseId
        case conversation
        case responses
        case toolCalls
        case metadata
    }

    public init(
        id: String,
        provider: String,
        mode: String,
        endpoint: String,
        model: String,
        createdAt: String,
        updatedAt: String,
        config: IOSRealtimeRelaySessionConfig,
        audioBuffer: IOSRealtimeRelayAudioBufferState,
        pendingResponseId: String? = nil,
        conversation: [IOSRealtimeRelayConversationTurn] = [],
        responses: [IOSRealtimeRelayResponse] = [],
        toolCalls: [IOSRealtimeRelayToolCallResult] = [],
        metadata: [String: IOSBackendJSONValue] = [:]
    ) {
        self.id = id
        self.provider = provider
        self.mode = mode
        self.endpoint = endpoint
        self.model = model
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.config = config
        self.audioBuffer = audioBuffer
        self.pendingResponseId = pendingResponseId
        self.conversation = conversation
        self.responses = responses
        self.toolCalls = toolCalls
        self.metadata = metadata
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        provider = try container.decode(String.self, forKey: .provider)
        mode = try container.decode(String.self, forKey: .mode)
        endpoint = try container.decode(String.self, forKey: .endpoint)
        model = try container.decode(String.self, forKey: .model)
        createdAt = try container.decode(String.self, forKey: .createdAt)
        updatedAt = try container.decode(String.self, forKey: .updatedAt)
        config = try container.decode(IOSRealtimeRelaySessionConfig.self, forKey: .config)
        audioBuffer = try container.decode(IOSRealtimeRelayAudioBufferState.self, forKey: .audioBuffer)
        pendingResponseId = try container.decodeIfPresent(String.self, forKey: .pendingResponseId)
        conversation = try container.decodeIfPresent([IOSRealtimeRelayConversationTurn].self, forKey: .conversation) ?? []
        responses = try container.decodeIfPresent([IOSRealtimeRelayResponse].self, forKey: .responses) ?? []
        toolCalls = try container.decodeIfPresent([IOSRealtimeRelayToolCallResult].self, forKey: .toolCalls) ?? []
        metadata = try container.decodeIfPresent([String: IOSBackendJSONValue].self, forKey: .metadata) ?? [:]
    }
}

public struct IOSRealtimeRelayServerEvent: Decodable, Equatable {
    public let eventId: String
    public let type: String
    public let sessionId: String
    public let emittedAt: String
    public let responseId: String?
    public let details: [String: IOSBackendJSONValue]
}

public struct IOSRealtimeRelaySessionCreateResponse: Decodable, Equatable {
    public let session: IOSRealtimeRelaySession
    public let emittedEvents: [IOSRealtimeRelayServerEvent]
}

public struct IOSRealtimeRelaySessionReadResponse: Decodable, Equatable {
    public let session: IOSRealtimeRelaySession
}

public struct IOSRealtimeRelaySessionEventResponse: Decodable, Equatable {
    public let session: IOSRealtimeRelaySession
    public let acceptedEvent: IOSRealtimeRelayClientEvent
    public let emittedEvents: [IOSRealtimeRelayServerEvent]
}

public enum IOSRealtimeRelayInterruptionAction: String, Codable, Equatable {
    case cancelPendingResponse = "cancel_pending_response"
    case clearAudioBuffer = "clear_audio_buffer"
    case cancelAndClear = "cancel_and_clear"
}

public struct IOSRealtimeRelayInterruptionRequest: Encodable, Equatable {
    public let action: IOSRealtimeRelayInterruptionAction
    public let responseId: String?

    public init(
        action: IOSRealtimeRelayInterruptionAction = .cancelAndClear,
        responseId: String? = nil
    ) {
        self.action = action
        self.responseId = responseId
    }
}

public struct IOSRealtimeRelayInterruptionResponse: Decodable, Equatable {
    public let session: IOSRealtimeRelaySession
    public let action: IOSRealtimeRelayInterruptionAction
    public let interruptedResponseId: String?
    public let clearedAudioBuffer: Bool
    public let emittedEvents: [IOSRealtimeRelayServerEvent]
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

public struct IOSArticleExtractionResult: Decodable, Equatable {
    public struct CurationItem: Decodable, Equatable {
        public let id: String
        public let provider: String
        public let kind: String
        public let title: String
        public let canonicalUrl: String
        public let readingMinutes: Double
        public let wordCount: Int
        public let tags: [String]
    }

    public struct Narration: Decodable, Equatable {
        public struct Chunk: Decodable, Equatable {
            public let id: String
            public let index: Int
            public let text: String
            public let charCount: Int
            public let wordCount: Int
        }

        public let fullText: String
        public let charCount: Int
        public let wordCount: Int
        public let chunkTargetChars: Int
        public let chunks: [Chunk]
    }

    public let sourceUrl: String
    public let resolvedUrl: String
    public let sourceDomain: String
    public let fetchedAt: String
    public let title: String
    public let excerpt: String?
    public let curationItem: CurationItem
    public let narration: Narration
}

public struct IOSCommuteSessionTransitionRequest: Encodable, Equatable {
    public let targetState: String
    public let endReason: String?

    public init(targetState: String, endReason: String? = nil) {
        self.targetState = targetState
        self.endReason = endReason
    }
}

public struct IOSTodayQueueResponse: Decodable, Equatable {
    public struct QueueItem: Decodable, Equatable {
        public let id: String
        public let provider: String
        public let kind: String
        public let title: String
    }

    public struct Session: Decodable, Equatable {
        public let id: String
        public let userId: String
        public let state: String
        public let currentItemId: String?
        public let createdAt: String
        public let updatedAt: String
        public let startedAt: String?
        public let pausedAt: String?
        public let endedAt: String?
        public let endReason: String?
    }

    public struct SourceSummary: Decodable, Equatable {
        public let status: String
        public let count: Int
        public let reason: String?
        public let message: String?
    }

    public struct Sources: Decodable, Equatable {
        public let spotify: SourceSummary
        public let youtube: SourceSummary
        public let articles: SourceSummary
    }

    public let dateKey: String
    public let builtAt: String
    public let queue: [QueueItem]
    public let session: Session
    public let sources: Sources
}

public struct IOSCommuteSessionTransitionResponse: Decodable, Equatable {
    public let transitionedAt: String
    public let previousState: String
    public let session: IOSTodayQueueResponse.Session
}

public struct IOSMediaIntentRouteRequest: Encodable, Equatable {
    public let type: String
    public let intentId: String
    public let utterance: String
    public let locale: String
    public let requestedAt: String
    public let action: String
    public let targetContentId: String?
    public let targetProvider: String?
    public let seekToSeconds: Int?
    public let playbackRate: Double?

    public init(
        intentId: String,
        utterance: String,
        locale: String = "en-US",
        requestedAt: String,
        action: String,
        targetContentId: String? = nil,
        targetProvider: String? = nil,
        seekToSeconds: Int? = nil,
        playbackRate: Double? = nil
    ) {
        self.type = "media"
        self.intentId = intentId
        self.utterance = utterance
        self.locale = locale
        self.requestedAt = requestedAt
        self.action = action
        self.targetContentId = targetContentId
        self.targetProvider = targetProvider
        self.seekToSeconds = seekToSeconds
        self.playbackRate = playbackRate
    }
}

public struct IOSRoutedIntentResponse: Decodable, Equatable {
    public let intentId: String
    public let handledAt: String
    public let route: String
    public let action: String
    public let adapter: String
}

public extension IOSArticleExtractionResult {
    func toCurationNarrationItem() -> IOSCurationArticleNarrationItem {
        IOSCurationArticleNarrationItem(
            curationItem: IOSCurationArticleNarrationItem.CurationItem(
                id: curationItem.id,
                provider: curationItem.provider,
                kind: curationItem.kind,
                title: curationItem.title,
                canonicalUrl: curationItem.canonicalUrl,
                readingMinutes: curationItem.readingMinutes,
                wordCount: curationItem.wordCount,
                tags: curationItem.tags
            ),
            narration: IOSCurationArticleNarrationItem.Narration(
                fullText: narration.fullText,
                charCount: narration.charCount,
                wordCount: narration.wordCount,
                chunkTargetChars: narration.chunkTargetChars,
                chunks: narration.chunks.map { chunk in
                    IOSCurationArticleNarrationItem.Narration.Chunk(
                        id: chunk.id,
                        index: chunk.index,
                        text: chunk.text,
                        charCount: chunk.charCount,
                        wordCount: chunk.wordCount
                    )
                }
            )
        )
    }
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

    public func createRealtimeRelaySession(
        request: IOSRealtimeRelaySessionCreateRequest
    ) async throws -> IOSRealtimeRelaySessionCreateResponse {
        try await self.request(path: "/realtime/relay/sessions", method: "POST", queryItems: [], body: request)
    }

    public func readRealtimeRelaySession(
        sessionId: String
    ) async throws -> IOSRealtimeRelaySessionReadResponse {
        try await self.request(
            path: "/realtime/relay/sessions/\(sessionId)",
            method: "GET",
            queryItems: [],
            body: Optional<NoRequestBody>.none
        )
    }

    public func sendRealtimeRelayEvent(
        sessionId: String,
        event: IOSRealtimeRelayClientEvent
    ) async throws -> IOSRealtimeRelaySessionEventResponse {
        struct EventRequest: Encodable {
            let event: IOSRealtimeRelayClientEvent
        }

        return try await self.request(
            path: "/realtime/relay/sessions/\(sessionId)/events",
            method: "POST",
            queryItems: [],
            body: EventRequest(event: event)
        )
    }

    public func interruptRealtimeRelaySession(
        sessionId: String,
        request: IOSRealtimeRelayInterruptionRequest
    ) async throws -> IOSRealtimeRelayInterruptionResponse {
        try await self.request(
            path: "/realtime/relay/sessions/\(sessionId)/interruption",
            method: "POST",
            queryItems: [],
            body: request
        )
    }

    public func buildTodayQueue(request: IOSTodayQueueBuildRequest) async throws -> IOSTodayQueueResponse {
        try await self.request(path: "/curation/queue/today/build", method: "POST", queryItems: [], body: request)
    }

    public func extractArticle(url: String) async throws -> IOSArticleExtractionResult {
        struct ExtractArticleRequest: Encodable {
            let url: String
        }

        return try await self.request(
            path: "/articles/extract",
            method: "POST",
            queryItems: [],
            body: ExtractArticleRequest(url: url)
        )
    }

    public func readTodayQueue(userId: String, dateKey: String? = nil) async throws -> IOSTodayQueueResponse {
        var queryItems: [URLQueryItem] = [URLQueryItem(name: "userId", value: userId)]
        if let dateKey {
            queryItems.append(URLQueryItem(name: "dateKey", value: dateKey))
        }

        return try await request(path: "/curation/queue/today", method: "GET", queryItems: queryItems, body: Optional<NoRequestBody>.none)
    }

    public func transitionSession(
        sessionId: String,
        request: IOSCommuteSessionTransitionRequest
    ) async throws -> IOSCommuteSessionTransitionResponse {
        try await self.request(
            path: "/curation/sessions/\(sessionId)/transition",
            method: "POST",
            queryItems: [],
            body: request
        )
    }

    public func routeMediaIntent(request: IOSMediaIntentRouteRequest) async throws -> IOSRoutedIntentResponse {
        try await self.request(path: "/intents/route", method: "POST", queryItems: [], body: request)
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
