import { z } from 'zod';

const IsoDateStringSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
  message: 'must be an ISO date string'
});
const NonEmptyStringSchema = z.string().min(1);
const UrlStringSchema = z.string().url();

export const HealthResponseSchema = z
  .object({
    status: z.literal('ok'),
    service: z.literal('backend'),
    environment: NonEmptyStringSchema,
    timestamp: IsoDateStringSchema
  })
  .strict();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ProviderAccountStatusSchema = z.enum(['connected', 'expired', 'revoked', 'error']);
export type ProviderAccountStatus = z.infer<typeof ProviderAccountStatusSchema>;

export const ProviderAccountSchema = z
  .object({
    id: NonEmptyStringSchema,
    userId: NonEmptyStringSchema,
    provider: NonEmptyStringSchema,
    externalAccountId: NonEmptyStringSchema,
    displayName: NonEmptyStringSchema.optional(),
    status: ProviderAccountStatusSchema.default('connected'),
    scopes: z.array(NonEmptyStringSchema).default([]),
    connectedAt: IsoDateStringSchema,
    updatedAt: IsoDateStringSchema,
    expiresAt: IsoDateStringSchema.optional(),
    metadata: z.record(z.unknown()).default({})
  })
  .strict();

export type ProviderAccount = z.infer<typeof ProviderAccountSchema>;

const ContentItemBaseSchema = z.object({
  id: NonEmptyStringSchema,
  provider: NonEmptyStringSchema,
  providerAccountId: NonEmptyStringSchema.optional(),
  externalId: NonEmptyStringSchema.optional(),
  title: NonEmptyStringSchema,
  description: NonEmptyStringSchema.optional(),
  thumbnailUrl: UrlStringSchema.optional(),
  canonicalUrl: UrlStringSchema.optional(),
  publishedAt: IsoDateStringSchema.optional(),
  language: z.string().min(2).max(16).optional(),
  tags: z.array(NonEmptyStringSchema).default([])
});

export const AudioContentItemSchema = ContentItemBaseSchema.extend({
  kind: z.literal('audio'),
  durationSeconds: z.number().int().positive(),
  audioUrl: UrlStringSchema.optional(),
  artist: NonEmptyStringSchema.optional(),
  album: NonEmptyStringSchema.optional(),
  explicit: z.boolean().default(false)
}).strict();

export const VideoContentItemSchema = ContentItemBaseSchema.extend({
  kind: z.literal('video'),
  durationSeconds: z.number().int().positive(),
  videoUrl: UrlStringSchema.optional(),
  channelName: NonEmptyStringSchema.optional(),
  hasTranscript: z.boolean().default(false)
}).strict();

export const ArticleContentItemSchema = ContentItemBaseSchema.extend({
  kind: z.literal('article'),
  canonicalUrl: UrlStringSchema,
  readingMinutes: z.number().positive().optional(),
  wordCount: z.number().int().positive().optional()
}).strict();

export const ContentItemSchema = z.discriminatedUnion('kind', [
  AudioContentItemSchema,
  VideoContentItemSchema,
  ArticleContentItemSchema
]);

export type AudioContentItem = z.infer<typeof AudioContentItemSchema>;
export type VideoContentItem = z.infer<typeof VideoContentItemSchema>;
export type ArticleContentItem = z.infer<typeof ArticleContentItemSchema>;
export type ContentItem = z.infer<typeof ContentItemSchema>;

export const ArticleExtractionRequestSchema = z
  .object({
    url: UrlStringSchema
  })
  .strict();

export type ArticleExtractionRequest = z.infer<typeof ArticleExtractionRequestSchema>;

export const ExtractedArticleChunkSchema = z
  .object({
    id: NonEmptyStringSchema,
    index: z.number().int().nonnegative(),
    text: NonEmptyStringSchema,
    charCount: z.number().int().positive(),
    wordCount: z.number().int().positive()
  })
  .strict();

export type ExtractedArticleChunk = z.infer<typeof ExtractedArticleChunkSchema>;

export const ExtractedArticleNarrationSchema = z
  .object({
    fullText: NonEmptyStringSchema,
    charCount: z.number().int().positive(),
    wordCount: z.number().int().positive(),
    chunkTargetChars: z.number().int().positive(),
    chunks: z.array(ExtractedArticleChunkSchema).nonempty()
  })
  .strict();

export type ExtractedArticleNarration = z.infer<typeof ExtractedArticleNarrationSchema>;

export const ArticleCurationItemSchema = ArticleContentItemSchema.extend({
  readingMinutes: z.number().positive(),
  wordCount: z.number().int().positive()
}).strict();

export type ArticleCurationItem = z.infer<typeof ArticleCurationItemSchema>;

export const ArticleExtractionResultSchema = z
  .object({
    sourceUrl: UrlStringSchema,
    resolvedUrl: UrlStringSchema,
    sourceDomain: NonEmptyStringSchema,
    fetchedAt: IsoDateStringSchema,
    title: NonEmptyStringSchema,
    byline: NonEmptyStringSchema.optional(),
    excerpt: NonEmptyStringSchema.optional(),
    language: z.string().min(2).max(16).optional(),
    curationItem: ArticleCurationItemSchema,
    narration: ExtractedArticleNarrationSchema
  })
  .strict();

export type ArticleExtractionResult = z.infer<typeof ArticleExtractionResultSchema>;

export const YouTubeVideoContentItemSchema = VideoContentItemSchema.extend({
  provider: z.literal('youtube'),
  externalId: NonEmptyStringSchema,
  canonicalUrl: UrlStringSchema,
  videoUrl: UrlStringSchema
}).strict();

export type YouTubeVideoContentItem = z.infer<typeof YouTubeVideoContentItemSchema>;

export const YouTubeContentSourceSchema = z.enum(['search', 'most-popular']);
export type YouTubeContentSource = z.infer<typeof YouTubeContentSourceSchema>;

export const YouTubeContentQuerySchema = z
  .object({
    q: NonEmptyStringSchema.optional(),
    maxResults: z.coerce.number().int().positive().max(25).default(10)
  })
  .strict();

export type YouTubeContentQuery = z.infer<typeof YouTubeContentQuerySchema>;

export const YouTubeContentResponseSchema = z
  .object({
    provider: z.literal('youtube'),
    source: YouTubeContentSourceSchema,
    query: NonEmptyStringSchema.optional(),
    fetchedAt: IsoDateStringSchema,
    items: z.array(YouTubeVideoContentItemSchema)
  })
  .strict();

export type YouTubeContentResponse = z.infer<typeof YouTubeContentResponseSchema>;

export const YouTubeAuthUrlResponseSchema = z
  .object({
    authUrl: UrlStringSchema,
    state: NonEmptyStringSchema,
    redirectUri: UrlStringSchema,
    scopes: z.array(NonEmptyStringSchema),
    generatedAt: IsoDateStringSchema
  })
  .strict();

export type YouTubeAuthUrlResponse = z.infer<typeof YouTubeAuthUrlResponseSchema>;

export const YouTubeAuthCallbackQuerySchema = z
  .object({
    code: NonEmptyStringSchema.optional(),
    state: NonEmptyStringSchema.optional(),
    error: NonEmptyStringSchema.optional(),
    error_description: NonEmptyStringSchema.optional()
  })
  .strict();

export type YouTubeAuthCallbackQuery = z.infer<typeof YouTubeAuthCallbackQuerySchema>;

export const YouTubeAuthCallbackResponseSchema = z
  .object({
    status: z.literal('connected'),
    connectedAt: IsoDateStringSchema,
    expiresAt: IsoDateStringSchema,
    scopes: z.array(NonEmptyStringSchema)
  })
  .strict();

export type YouTubeAuthCallbackResponse = z.infer<typeof YouTubeAuthCallbackResponseSchema>;

export const YouTubeTokenExchangeResponseSchema = z
  .object({
    access_token: NonEmptyStringSchema,
    token_type: NonEmptyStringSchema,
    scope: z.string().optional(),
    expires_in: z.number().int().positive(),
    refresh_token: NonEmptyStringSchema.optional()
  })
  .passthrough();

export type YouTubeTokenExchangeResponse = z.infer<typeof YouTubeTokenExchangeResponseSchema>;

export const SpotifyAudioContentItemSchema = AudioContentItemSchema.extend({
  provider: z.literal('spotify'),
  externalId: NonEmptyStringSchema
}).strict();

export type SpotifyAudioContentItem = z.infer<typeof SpotifyAudioContentItemSchema>;

export const DateKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, {
  message: 'must match YYYY-MM-DD'
});

export type DateKey = z.infer<typeof DateKeySchema>;

export const CurationArticleNarrationItemSchema = z
  .object({
    curationItem: ArticleCurationItemSchema,
    narration: ExtractedArticleNarrationSchema
  })
  .strict();

export type CurationArticleNarrationItem = z.infer<typeof CurationArticleNarrationItemSchema>;

export const CurationSourceStatusSchema = z.enum(['included', 'skipped']);
export type CurationSourceStatus = z.infer<typeof CurationSourceStatusSchema>;

export const CurationSourceSummarySchema = z
  .object({
    status: CurationSourceStatusSchema,
    count: z.number().int().nonnegative(),
    reason: NonEmptyStringSchema.optional(),
    message: NonEmptyStringSchema.optional()
  })
  .strict();

export type CurationSourceSummary = z.infer<typeof CurationSourceSummarySchema>;

export const CommuteSessionStateSchema = z.enum(['ready', 'active', 'paused', 'ended']);
export type CommuteSessionState = z.infer<typeof CommuteSessionStateSchema>;

export const CommuteSessionEndReasonSchema = z.enum(['completed', 'cancelled', 'error']);
export type CommuteSessionEndReason = z.infer<typeof CommuteSessionEndReasonSchema>;

export const CommuteRouteSchema = z
  .object({
    originLabel: NonEmptyStringSchema,
    destinationLabel: NonEmptyStringSchema,
    estimatedMinutes: z.number().int().nonnegative().optional()
  })
  .strict();

export type CommuteRoute = z.infer<typeof CommuteRouteSchema>;

const CommuteSessionBaseSchema = z.object({
  id: NonEmptyStringSchema,
  userId: NonEmptyStringSchema,
  queue: z.array(ContentItemSchema).default([]),
  currentItemId: NonEmptyStringSchema.optional(),
  createdAt: IsoDateStringSchema,
  updatedAt: IsoDateStringSchema,
  route: CommuteRouteSchema.optional(),
  metadata: z.record(z.unknown()).default({})
});

export const ReadyCommuteSessionSchema = CommuteSessionBaseSchema.extend({
  state: z.literal('ready')
}).strict();

export const ActiveCommuteSessionSchema = CommuteSessionBaseSchema.extend({
  state: z.literal('active'),
  startedAt: IsoDateStringSchema
}).strict();

export const PausedCommuteSessionSchema = CommuteSessionBaseSchema.extend({
  state: z.literal('paused'),
  startedAt: IsoDateStringSchema,
  pausedAt: IsoDateStringSchema
}).strict();

export const EndedCommuteSessionSchema = CommuteSessionBaseSchema.extend({
  state: z.literal('ended'),
  startedAt: IsoDateStringSchema,
  endedAt: IsoDateStringSchema,
  endReason: CommuteSessionEndReasonSchema
}).strict();

export const CommuteSessionSchema = z.discriminatedUnion('state', [
  ReadyCommuteSessionSchema,
  ActiveCommuteSessionSchema,
  PausedCommuteSessionSchema,
  EndedCommuteSessionSchema
]);

export type ReadyCommuteSession = z.infer<typeof ReadyCommuteSessionSchema>;
export type ActiveCommuteSession = z.infer<typeof ActiveCommuteSessionSchema>;
export type PausedCommuteSession = z.infer<typeof PausedCommuteSessionSchema>;
export type EndedCommuteSession = z.infer<typeof EndedCommuteSessionSchema>;
export type CommuteSession = z.infer<typeof CommuteSessionSchema>;

export const TodayQueueBuildRequestSchema = z
  .object({
    userId: NonEmptyStringSchema,
    dateKey: DateKeySchema.optional(),
    spotifyMaxItems: z.coerce.number().int().positive().max(25).default(5),
    youtube: YouTubeContentQuerySchema.default({
      maxResults: 10
    }),
    articleNarrationItems: z.array(CurationArticleNarrationItemSchema).default([]),
    route: CommuteRouteSchema.optional()
  })
  .strict();

export type TodayQueueBuildRequest = z.infer<typeof TodayQueueBuildRequestSchema>;

export const TodayQueueReadQuerySchema = z
  .object({
    userId: NonEmptyStringSchema,
    dateKey: DateKeySchema.optional()
  })
  .strict();

export type TodayQueueReadQuery = z.infer<typeof TodayQueueReadQuerySchema>;

export const TodayQueueSourceSummarySchema = z
  .object({
    spotify: CurationSourceSummarySchema,
    youtube: CurationSourceSummarySchema,
    articles: CurationSourceSummarySchema
  })
  .strict();

export type TodayQueueSourceSummary = z.infer<typeof TodayQueueSourceSummarySchema>;

export const TodayQueueResponseSchema = z
  .object({
    dateKey: DateKeySchema,
    builtAt: IsoDateStringSchema,
    queue: z.array(ContentItemSchema),
    session: CommuteSessionSchema,
    sources: TodayQueueSourceSummarySchema
  })
  .strict();

export type TodayQueueResponse = z.infer<typeof TodayQueueResponseSchema>;

export const CommuteSessionTransitionTargetStateSchema = z.enum(['active', 'paused', 'ended']);
export type CommuteSessionTransitionTargetState = z.infer<typeof CommuteSessionTransitionTargetStateSchema>;

export const CommuteSessionTransitionRequestSchema = z
  .object({
    targetState: CommuteSessionTransitionTargetStateSchema,
    endReason: CommuteSessionEndReasonSchema.optional()
  })
  .strict();

export type CommuteSessionTransitionRequest = z.infer<typeof CommuteSessionTransitionRequestSchema>;

export const CommuteSessionTransitionResponseSchema = z
  .object({
    transitionedAt: IsoDateStringSchema,
    previousState: CommuteSessionStateSchema,
    session: CommuteSessionSchema
  })
  .strict();

export type CommuteSessionTransitionResponse = z.infer<typeof CommuteSessionTransitionResponseSchema>;

const VoiceIntentBaseSchema = z.object({
  intentId: NonEmptyStringSchema,
  utterance: NonEmptyStringSchema,
  locale: z.string().min(2).max(16).default('en-US'),
  confidence: z.number().min(0).max(1).optional(),
  requestedAt: IsoDateStringSchema
});

export const VoiceMediaIntentSchema = VoiceIntentBaseSchema.extend({
  type: z.literal('media'),
  action: z.enum(['play', 'pause', 'resume', 'skip_next', 'skip_previous', 'seek_to', 'set_speed']),
  targetContentId: NonEmptyStringSchema.optional(),
  targetProvider: NonEmptyStringSchema.optional(),
  seekToSeconds: z.number().int().nonnegative().optional(),
  playbackRate: z.number().positive().max(3).optional()
}).strict();

export const VoiceArticleIntentSchema = VoiceIntentBaseSchema.extend({
  type: z.literal('article'),
  action: z.enum(['open', 'read', 'summarize', 'save_for_later', 'next_section']),
  articleId: NonEmptyStringSchema.optional(),
  articleUrl: UrlStringSchema.optional()
}).strict();

export const VoiceSearchIntentSchema = VoiceIntentBaseSchema.extend({
  type: z.literal('search'),
  query: NonEmptyStringSchema,
  filters: z
    .object({
      providers: z.array(NonEmptyStringSchema).optional(),
      contentKinds: z.array(z.enum(['audio', 'video', 'article'])).optional(),
      maxResults: z.number().int().positive().max(50).optional()
    })
    .strict()
    .optional()
}).strict();

export const VoiceQaIntentSchema = VoiceIntentBaseSchema.extend({
  type: z.literal('qa'),
  question: NonEmptyStringSchema,
  contextContentId: NonEmptyStringSchema.optional(),
  responseStyle: z.enum(['brief', 'detailed']).default('brief')
}).strict();

export const VoiceIntentSchema = z.discriminatedUnion('type', [
  VoiceMediaIntentSchema,
  VoiceArticleIntentSchema,
  VoiceSearchIntentSchema,
  VoiceQaIntentSchema
]);

export type VoiceMediaIntent = z.infer<typeof VoiceMediaIntentSchema>;
export type VoiceArticleIntent = z.infer<typeof VoiceArticleIntentSchema>;
export type VoiceSearchIntent = z.infer<typeof VoiceSearchIntentSchema>;
export type VoiceQaIntent = z.infer<typeof VoiceQaIntentSchema>;
export type VoiceIntent = z.infer<typeof VoiceIntentSchema>;

export const IntentRouteSchema = z.enum(['playback', 'article-narration', 'search', 'qa']);
export type IntentRoute = z.infer<typeof IntentRouteSchema>;

export const RoutedIntentResponseSchema = z
  .object({
    intentId: NonEmptyStringSchema,
    handledAt: IsoDateStringSchema,
    route: IntentRouteSchema,
    action: NonEmptyStringSchema,
    adapter: NonEmptyStringSchema,
    payload: z.unknown()
  })
  .strict();

export type RoutedIntentResponse = z.infer<typeof RoutedIntentResponseSchema>;

export const RealtimeModalitySchema = z.enum(['text', 'audio']);
export type RealtimeModality = z.infer<typeof RealtimeModalitySchema>;

export const RealtimeTransportSchema = z.enum(['webrtc', 'websocket']);
export type RealtimeTransport = z.infer<typeof RealtimeTransportSchema>;

export const RealtimeClientSecretRequestSchema = z
  .object({
    transport: RealtimeTransportSchema.default('webrtc'),
    modalities: z.array(RealtimeModalitySchema).nonempty().default(['text', 'audio']),
    voice: NonEmptyStringSchema.optional(),
    instructions: z.string().min(1).max(4000).optional()
  })
  .strict();

export type RealtimeClientSecretRequest = z.infer<typeof RealtimeClientSecretRequestSchema>;

export const AzureRealtimeClientSecretRequestSchema = z
  .object({
    session: z
      .object({
        type: z.literal('realtime'),
        model: NonEmptyStringSchema,
        modalities: z.array(RealtimeModalitySchema).nonempty().optional(),
        voice: NonEmptyStringSchema.optional(),
        instructions: z.string().min(1).max(4000).optional()
      })
      .strict(),
    expires_after: z
      .object({
        anchor: z.literal('created_at'),
        seconds: z.number().int().positive()
      })
      .strict()
      .optional()
  })
  .strict();

export type AzureRealtimeClientSecretRequest = z.infer<typeof AzureRealtimeClientSecretRequestSchema>;

const RealtimeClientSecretValueSchema = z
  .object({
    value: NonEmptyStringSchema,
    expires_at: z.number().int().positive()
  })
  .strict();

export const AzureRealtimeClientSecretResponseSchema = z.union([
  RealtimeClientSecretValueSchema.passthrough(),
  z
    .object({
      client_secret: RealtimeClientSecretValueSchema
    })
    .passthrough()
]);

export type AzureRealtimeClientSecretResponse = z.infer<typeof AzureRealtimeClientSecretResponseSchema>;

export const RealtimeClientSecretSchema = z
  .object({
    value: NonEmptyStringSchema,
    expiresAt: z.number().int().positive()
  })
  .strict();

export type RealtimeClientSecret = z.infer<typeof RealtimeClientSecretSchema>;

export const RealtimeClientSecretResponseSchema = z
  .object({
    provider: z.literal('azure-openai'),
    endpoint: UrlStringSchema,
    model: NonEmptyStringSchema,
    issuedAt: IsoDateStringSchema,
    session: z
      .object({
        transport: RealtimeTransportSchema,
        modalities: z.array(RealtimeModalitySchema).nonempty(),
        voice: NonEmptyStringSchema.optional()
      })
      .strict(),
    clientSecret: RealtimeClientSecretSchema
  })
  .strict();

export type RealtimeClientSecretResponse = z.infer<typeof RealtimeClientSecretResponseSchema>;

export const RealtimeRelaySessionConfigSchema = z
  .object({
    transport: RealtimeTransportSchema.default('websocket'),
    modalities: z.array(RealtimeModalitySchema).nonempty().default(['text', 'audio']),
    voice: NonEmptyStringSchema.optional(),
    instructions: z.string().min(1).max(4000).optional()
  })
  .strict();

export type RealtimeRelaySessionConfig = z.infer<typeof RealtimeRelaySessionConfigSchema>;

export const RealtimeRelaySessionCreateRequestSchema = RealtimeRelaySessionConfigSchema.extend({
  metadata: z.record(z.unknown()).default({})
}).strict();

export type RealtimeRelaySessionCreateRequest = z.infer<typeof RealtimeRelaySessionCreateRequestSchema>;

export const RealtimeRelaySessionUpdateSchema = z
  .object({
    modalities: z.array(RealtimeModalitySchema).nonempty().optional(),
    voice: NonEmptyStringSchema.nullable().optional(),
    instructions: z.string().min(1).max(4000).nullable().optional()
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one session field must be provided.'
  });

export type RealtimeRelaySessionUpdate = z.infer<typeof RealtimeRelaySessionUpdateSchema>;

const RealtimeRelayConversationInputContentSchema = z
  .object({
    type: z.literal('input_text'),
    text: NonEmptyStringSchema
  })
  .strict();

export const RealtimeRelaySessionUpdateEventSchema = z
  .object({
    type: z.literal('session.update'),
    eventId: NonEmptyStringSchema.optional(),
    session: RealtimeRelaySessionUpdateSchema
  })
  .strict();

export type RealtimeRelaySessionUpdateEvent = z.infer<typeof RealtimeRelaySessionUpdateEventSchema>;

export const RealtimeRelayConversationItemCreateEventSchema = z
  .object({
    type: z.literal('conversation.item.create'),
    eventId: NonEmptyStringSchema.optional(),
    item: z
      .object({
        type: z.literal('message').default('message'),
        role: z.literal('user'),
        content: z.array(RealtimeRelayConversationInputContentSchema).nonempty()
      })
      .strict()
  })
  .strict();

export type RealtimeRelayConversationItemCreateEvent = z.infer<typeof RealtimeRelayConversationItemCreateEventSchema>;

export const RealtimeRelayInputAudioBufferAppendEventSchema = z
  .object({
    type: z.literal('input_audio_buffer.append'),
    eventId: NonEmptyStringSchema.optional(),
    audio: NonEmptyStringSchema
  })
  .strict();

export type RealtimeRelayInputAudioBufferAppendEvent = z.infer<typeof RealtimeRelayInputAudioBufferAppendEventSchema>;

export const RealtimeRelayInputAudioBufferCommitEventSchema = z
  .object({
    type: z.literal('input_audio_buffer.commit'),
    eventId: NonEmptyStringSchema.optional(),
    transcript: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayInputAudioBufferCommitEvent = z.infer<typeof RealtimeRelayInputAudioBufferCommitEventSchema>;

export const RealtimeRelayInputAudioBufferClearEventSchema = z
  .object({
    type: z.literal('input_audio_buffer.clear'),
    eventId: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayInputAudioBufferClearEvent = z.infer<typeof RealtimeRelayInputAudioBufferClearEventSchema>;

export const RealtimeRelayResponseCreatePayloadSchema = z
  .object({
    modalities: z.array(RealtimeModalitySchema).nonempty().optional(),
    instructions: z.string().min(1).max(4000).optional()
  })
  .strict();

export type RealtimeRelayResponseCreatePayload = z.infer<typeof RealtimeRelayResponseCreatePayloadSchema>;

export const RealtimeRelayResponseCreateEventSchema = z
  .object({
    type: z.literal('response.create'),
    eventId: NonEmptyStringSchema.optional(),
    response: RealtimeRelayResponseCreatePayloadSchema.optional()
  })
  .strict();

export type RealtimeRelayResponseCreateEvent = z.infer<typeof RealtimeRelayResponseCreateEventSchema>;

export const RealtimeRelayResponseCancelEventSchema = z
  .object({
    type: z.literal('response.cancel'),
    eventId: NonEmptyStringSchema.optional(),
    responseId: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayResponseCancelEvent = z.infer<typeof RealtimeRelayResponseCancelEventSchema>;

export const RealtimeRelayToolCallNameSchema = z.enum(['intent.route']);
export type RealtimeRelayToolCallName = z.infer<typeof RealtimeRelayToolCallNameSchema>;

export const RealtimeRelayIntentRouteToolCallSchema = z
  .object({
    name: z.literal('intent.route'),
    arguments: z
      .object({
        intent: VoiceIntentSchema
      })
      .strict()
  })
  .strict();

export type RealtimeRelayIntentRouteToolCall = z.infer<typeof RealtimeRelayIntentRouteToolCallSchema>;

export const RealtimeRelayToolCallSchema = z.discriminatedUnion('name', [RealtimeRelayIntentRouteToolCallSchema]);
export type RealtimeRelayToolCall = z.infer<typeof RealtimeRelayToolCallSchema>;

export const RealtimeRelayToolCallEventSchema = z
  .object({
    type: z.literal('tool.call'),
    eventId: NonEmptyStringSchema.optional(),
    responseId: NonEmptyStringSchema.optional(),
    toolCallId: NonEmptyStringSchema.optional(),
    toolCall: RealtimeRelayToolCallSchema
  })
  .strict();

export type RealtimeRelayToolCallEvent = z.infer<typeof RealtimeRelayToolCallEventSchema>;

export const RealtimeRelayToolCallErrorSchema = z
  .object({
    code: NonEmptyStringSchema,
    message: NonEmptyStringSchema
  })
  .strict();

export type RealtimeRelayToolCallError = z.infer<typeof RealtimeRelayToolCallErrorSchema>;

export const RealtimeRelayToolCallSuccessResultSchema = z
  .object({
    toolCallId: NonEmptyStringSchema,
    name: RealtimeRelayToolCallNameSchema,
    status: z.literal('succeeded'),
    completedAt: IsoDateStringSchema,
    output: z
      .object({
        routedIntent: RoutedIntentResponseSchema
      })
      .strict()
  })
  .strict();

export type RealtimeRelayToolCallSuccessResult = z.infer<typeof RealtimeRelayToolCallSuccessResultSchema>;

export const RealtimeRelayToolCallFailureResultSchema = z
  .object({
    toolCallId: NonEmptyStringSchema,
    name: RealtimeRelayToolCallNameSchema,
    status: z.literal('failed'),
    completedAt: IsoDateStringSchema,
    error: RealtimeRelayToolCallErrorSchema
  })
  .strict();

export type RealtimeRelayToolCallFailureResult = z.infer<typeof RealtimeRelayToolCallFailureResultSchema>;

export const RealtimeRelayToolCallResultSchema = z.discriminatedUnion('status', [
  RealtimeRelayToolCallSuccessResultSchema,
  RealtimeRelayToolCallFailureResultSchema
]);

export type RealtimeRelayToolCallResult = z.infer<typeof RealtimeRelayToolCallResultSchema>;

export const RealtimeRelayToolCallRequestedEventDetailsSchema = z
  .object({
    toolCallId: NonEmptyStringSchema,
    name: RealtimeRelayToolCallNameSchema,
    responseId: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayToolCallRequestedEventDetails = z.infer<typeof RealtimeRelayToolCallRequestedEventDetailsSchema>;

export const RealtimeRelayToolCallResultEventDetailsSchema = z
  .object({
    result: RealtimeRelayToolCallResultSchema
  })
  .strict();

export type RealtimeRelayToolCallResultEventDetails = z.infer<typeof RealtimeRelayToolCallResultEventDetailsSchema>;

export const RealtimeRelayClientEventSchema = z.discriminatedUnion('type', [
  RealtimeRelaySessionUpdateEventSchema,
  RealtimeRelayConversationItemCreateEventSchema,
  RealtimeRelayInputAudioBufferAppendEventSchema,
  RealtimeRelayInputAudioBufferCommitEventSchema,
  RealtimeRelayInputAudioBufferClearEventSchema,
  RealtimeRelayResponseCreateEventSchema,
  RealtimeRelayResponseCancelEventSchema,
  RealtimeRelayToolCallEventSchema
]);

export type RealtimeRelayClientEvent = z.infer<typeof RealtimeRelayClientEventSchema>;

export const RealtimeRelayModeSchema = z.enum(['simulator', 'live']);
export type RealtimeRelayMode = z.infer<typeof RealtimeRelayModeSchema>;

export const RealtimeRelayTurnRoleSchema = z.enum(['user', 'assistant']);
export type RealtimeRelayTurnRole = z.infer<typeof RealtimeRelayTurnRoleSchema>;

export const RealtimeRelayResponseStatusSchema = z.enum(['pending', 'completed', 'cancelled']);
export type RealtimeRelayResponseStatus = z.infer<typeof RealtimeRelayResponseStatusSchema>;

export const RealtimeRelayConversationTurnSchema = z
  .object({
    id: NonEmptyStringSchema,
    role: RealtimeRelayTurnRoleSchema,
    modality: RealtimeModalitySchema,
    text: NonEmptyStringSchema,
    createdAt: IsoDateStringSchema,
    sourceEventType: NonEmptyStringSchema,
    responseId: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayConversationTurn = z.infer<typeof RealtimeRelayConversationTurnSchema>;

export const RealtimeRelayResponseSchema = z
  .object({
    id: NonEmptyStringSchema,
    status: RealtimeRelayResponseStatusSchema,
    createdAt: IsoDateStringSchema,
    completedAt: IsoDateStringSchema.optional(),
    cancelledAt: IsoDateStringSchema.optional(),
    outputText: NonEmptyStringSchema.optional(),
    triggerEventId: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayResponse = z.infer<typeof RealtimeRelayResponseSchema>;

export const RealtimeRelayAudioBufferStateSchema = z
  .object({
    chunkCount: z.number().int().nonnegative(),
    byteCount: z.number().int().nonnegative(),
    lastCommittedAt: IsoDateStringSchema.optional()
  })
  .strict();

export type RealtimeRelayAudioBufferState = z.infer<typeof RealtimeRelayAudioBufferStateSchema>;

export const RealtimeRelaySessionSchema = z
  .object({
    id: NonEmptyStringSchema,
    provider: z.literal('azure-openai'),
    mode: RealtimeRelayModeSchema,
    endpoint: UrlStringSchema,
    model: NonEmptyStringSchema,
    createdAt: IsoDateStringSchema,
    updatedAt: IsoDateStringSchema,
    config: RealtimeRelaySessionConfigSchema,
    audioBuffer: RealtimeRelayAudioBufferStateSchema,
    pendingResponseId: NonEmptyStringSchema.optional(),
    conversation: z.array(RealtimeRelayConversationTurnSchema).default([]),
    responses: z.array(RealtimeRelayResponseSchema).default([]),
    toolCalls: z.array(RealtimeRelayToolCallResultSchema).default([]),
    metadata: z.record(z.unknown()).default({})
  })
  .strict();

export type RealtimeRelaySession = z.infer<typeof RealtimeRelaySessionSchema>;

export const RealtimeRelayServerEventTypeSchema = z.enum([
  'session.created',
  'session.updated',
  'conversation.turn.created',
  'input_audio_buffer.appended',
  'input_audio_buffer.committed',
  'input_audio_buffer.cleared',
  'response.created',
  'response.completed',
  'response.cancelled',
  'tool.call.requested',
  'tool.call.result',
  'relay.notice'
]);

export type RealtimeRelayServerEventType = z.infer<typeof RealtimeRelayServerEventTypeSchema>;

export const RealtimeRelayServerEventSchema = z
  .object({
    eventId: NonEmptyStringSchema,
    type: RealtimeRelayServerEventTypeSchema,
    sessionId: NonEmptyStringSchema,
    emittedAt: IsoDateStringSchema,
    responseId: NonEmptyStringSchema.optional(),
    details: z.record(z.unknown()).default({})
  })
  .strict();

export type RealtimeRelayServerEvent = z.infer<typeof RealtimeRelayServerEventSchema>;

export const RealtimeRelaySessionCreateResponseSchema = z
  .object({
    session: RealtimeRelaySessionSchema,
    emittedEvents: z.array(RealtimeRelayServerEventSchema)
  })
  .strict();

export type RealtimeRelaySessionCreateResponse = z.infer<typeof RealtimeRelaySessionCreateResponseSchema>;

export const RealtimeRelaySessionReadResponseSchema = z
  .object({
    session: RealtimeRelaySessionSchema
  })
  .strict();

export type RealtimeRelaySessionReadResponse = z.infer<typeof RealtimeRelaySessionReadResponseSchema>;

export const RealtimeRelaySessionEventRequestSchema = z
  .object({
    event: RealtimeRelayClientEventSchema
  })
  .strict();

export type RealtimeRelaySessionEventRequest = z.infer<typeof RealtimeRelaySessionEventRequestSchema>;

export const RealtimeRelaySessionEventResponseSchema = z
  .object({
    session: RealtimeRelaySessionSchema,
    acceptedEvent: RealtimeRelayClientEventSchema,
    emittedEvents: z.array(RealtimeRelayServerEventSchema),
    toolCallResult: RealtimeRelayToolCallResultSchema.optional()
  })
  .strict();

export type RealtimeRelaySessionEventResponse = z.infer<typeof RealtimeRelaySessionEventResponseSchema>;

export const RealtimeRelayInterruptionActionSchema = z.enum([
  'cancel_pending_response',
  'clear_audio_buffer',
  'cancel_and_clear'
]);

export type RealtimeRelayInterruptionAction = z.infer<typeof RealtimeRelayInterruptionActionSchema>;

export const RealtimeRelayInterruptionRequestSchema = z
  .object({
    action: RealtimeRelayInterruptionActionSchema.default('cancel_and_clear'),
    responseId: NonEmptyStringSchema.optional()
  })
  .strict();

export type RealtimeRelayInterruptionRequest = z.infer<typeof RealtimeRelayInterruptionRequestSchema>;

export const RealtimeRelayInterruptionResponseSchema = z
  .object({
    session: RealtimeRelaySessionSchema,
    action: RealtimeRelayInterruptionActionSchema,
    interruptedResponseId: NonEmptyStringSchema.optional(),
    clearedAudioBuffer: z.boolean(),
    emittedEvents: z.array(RealtimeRelayServerEventSchema)
  })
  .strict();

export type RealtimeRelayInterruptionResponse = z.infer<typeof RealtimeRelayInterruptionResponseSchema>;

export const SpotifyPlaybackActionSchema = z.enum(['pause', 'play', 'next']);
export type SpotifyPlaybackAction = z.infer<typeof SpotifyPlaybackActionSchema>;

export const SpotifyAuthUrlResponseSchema = z
  .object({
    authUrl: UrlStringSchema,
    state: NonEmptyStringSchema,
    redirectUri: UrlStringSchema,
    codeChallengeMethod: z.literal('S256'),
    scopes: z.array(NonEmptyStringSchema),
    generatedAt: IsoDateStringSchema
  })
  .strict();

export type SpotifyAuthUrlResponse = z.infer<typeof SpotifyAuthUrlResponseSchema>;

export const SpotifyAuthCallbackQuerySchema = z
  .object({
    code: NonEmptyStringSchema.optional(),
    state: NonEmptyStringSchema.optional(),
    error: NonEmptyStringSchema.optional(),
    error_description: NonEmptyStringSchema.optional()
  })
  .strict();

export type SpotifyAuthCallbackQuery = z.infer<typeof SpotifyAuthCallbackQuerySchema>;

export const SpotifyAuthCallbackResponseSchema = z
  .object({
    status: z.literal('connected'),
    connectedAt: IsoDateStringSchema,
    expiresAt: IsoDateStringSchema,
    scopes: z.array(NonEmptyStringSchema)
  })
  .strict();

export type SpotifyAuthCallbackResponse = z.infer<typeof SpotifyAuthCallbackResponseSchema>;

export const SpotifyTokenExchangeResponseSchema = z
  .object({
    access_token: NonEmptyStringSchema,
    token_type: NonEmptyStringSchema,
    scope: z.string().optional(),
    expires_in: z.number().int().positive(),
    refresh_token: NonEmptyStringSchema.optional()
  })
  .passthrough();

export type SpotifyTokenExchangeResponse = z.infer<typeof SpotifyTokenExchangeResponseSchema>;

export const SpotifyClientCredentialsResponseSchema = z
  .object({
    status: z.literal('ok'),
    tokenType: NonEmptyStringSchema,
    expiresIn: z.number().int().positive(),
    scope: NonEmptyStringSchema.optional(),
    checkedAt: IsoDateStringSchema
  })
  .strict();

export type SpotifyClientCredentialsResponse = z.infer<typeof SpotifyClientCredentialsResponseSchema>;

export const SpotifyTokenRefreshSkippedReasonSchema = z.enum(['missing-refresh-token']);
export type SpotifyTokenRefreshSkippedReason = z.infer<typeof SpotifyTokenRefreshSkippedReasonSchema>;

export const SpotifyTokenRefreshSuccessResponseSchema = z
  .object({
    status: z.literal('refreshed'),
    refreshedAt: IsoDateStringSchema,
    expiresAt: IsoDateStringSchema,
    scopes: z.array(NonEmptyStringSchema)
  })
  .strict();

export type SpotifyTokenRefreshSuccessResponse = z.infer<typeof SpotifyTokenRefreshSuccessResponseSchema>;

export const SpotifyTokenRefreshSkippedResponseSchema = z
  .object({
    status: z.literal('skipped'),
    reason: SpotifyTokenRefreshSkippedReasonSchema,
    message: NonEmptyStringSchema
  })
  .strict();

export type SpotifyTokenRefreshSkippedResponse = z.infer<typeof SpotifyTokenRefreshSkippedResponseSchema>;

export const SpotifyTokenRefreshResponseSchema = z.discriminatedUnion('status', [
  SpotifyTokenRefreshSuccessResponseSchema,
  SpotifyTokenRefreshSkippedResponseSchema
]);

export type SpotifyTokenRefreshResponse = z.infer<typeof SpotifyTokenRefreshResponseSchema>;

export const SpotifyPlaybackResponseSchema = z
  .object({
    status: z.literal('ok'),
    action: SpotifyPlaybackActionSchema,
    executedAt: IsoDateStringSchema
  })
  .strict();

export type SpotifyPlaybackResponse = z.infer<typeof SpotifyPlaybackResponseSchema>;
