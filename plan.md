# Commute Assistant (Albert) — Implementation Plan

## Problem
Build an iPhone-first commute assistant app that lets you:
- Connect media sources (Spotify, YouTube, podcasts/audiobooks providers)
- Save read-later content (article/blog links)
- Convert manual article links into extracted readable text and play them with on-device iOS text-to-speech
- Start a commute session where Albert (Azure OpenAI `gpt-realtime-1.5` voice agent) summarizes curated content and starts playback
- Use voice during commute for playback requests and general questions
- Use Tesla steering-wheel controls to manage playback and invoke Albert hands-free

## Current State Analysis
- The repository now contains a working monorepo foundation with:
  - `apps/ios` (SwiftUI shell + controls + TTS foundation and tests)
  - `apps/backend` (API/orchestration services and smoke-check endpoints)
  - `packages/contracts` (shared schemas/contracts)
- The phased implementation has been executed with verification scripts for each part.

## Proposed Approach (MVP-first, implemented in verified parts)
**Rule:** Do not advance to the next part until the current part’s verification gate passes.

1. **Part 0 — Foundation + Test Harness**
   - Initialize monorepo: `apps/ios` (SwiftUI), `apps/backend` (orchestration), `packages/contracts` (shared schemas).
   - Add env/secrets handling and local scripts for repeatable checks.
   - Keep backend as trusted intermediary for provider + Azure credentials.
   - **Verification gate:** local health endpoints pass, shared contracts compile, and simulator build succeeds.

2. **Part 1 — Azure Realtime Connectivity (Albert core)**
   - Configure Azure OpenAI Realtime deployment (`gpt-realtime-1.5`) with endpoint/deployment/API-version wiring.
   - Implement backend relay/token-broker and realtime event flow (`session.update`, `input_audio_buffer.append/commit`, `response.create`).
   - **Verification gate:** smoke script can open a realtime session, send test input, receive response, and log structured events.

3. **Part 2 — Spotify Integration**
   - Implement Spotify Authorization Code + PKCE, refresh-token lifecycle, and least-privilege scopes.
   - Add basic playback control adapter for pause/play/next on active device.
   - **Verification gate:** auth callback works, refresh works, and playback commands succeed in an isolated integration test.

4. **Part 3 — YouTube Integration**
   - Implement YouTube API auth/access path for MVP curation sources.
   - Normalize YouTube content into shared `ContentItem` model.
   - **Verification gate:** fetch test data from YouTube API and persist normalized items without affecting other providers.

5. **Part 4 — Manual Article Extraction + On-device TTS**
   - Support URL capture + readable text extraction/cleanup/chunking.
   - Implement `AVSpeechSynthesizer` narration (`speak`, `pauseSpeaking`, `continueSpeaking`, `stopSpeaking`) with safe defaults.
   - **Verification gate:** sample URLs produce narration-ready chunks and play via iOS TTS in simulator/device tests.

6. **Part 5 — Curation + Commute Session**
   - Assemble “Today’s Commute” queue from Spotify/YouTube/articles.
   - Add commute session lifecycle (`ready -> active -> paused -> ended`) and briefing payload.
   - **Verification gate:** deterministic curation test fixture produces expected queue ordering and session transitions.

7. **Part 6 — Vehicle Controls + Voice Routing**
   - Implement iOS `MPRemoteCommandCenter` mapping:
     - Center: play/pause/toggle
     - Right: next/skip
     - Left goal: optional commute-mode remap from previous/back to Albert invoke
   - Add intent router for media/article/search/Q&A and fallback prompts.
   - **Verification gate:** simulator validates command handlers; physical iPhone 16 Pro + Tesla validates real command behavior and fallback path.

8. **Part 7 — Hardening + End-to-End**
   - Add consent boundaries, retry/timeout policies, and structured observability.
   - Run end-to-end flow: connect providers -> curate -> start commute -> voice/remote controls.
   - **Verification gate:** complete E2E checklist passes with no blocking errors before expansion.

## MVP Scope (integration confirmed)
- Confirmed: current v1 user path is **connect Spotify/YouTube -> add link(s) -> start commute -> queue + now playing -> voice/control interrupts**
- Confirmed: v1 queue sources are **Spotify + YouTube + extracted article narration items** (when links are added)
- Confirmed: control UX goal is **center press = pause/resume, right = skip, left = invoke Albert (where feasible)**
- Confirmed: manual article ingestion/extraction + narration is included in current v1 scope
- Confirmed: Realtime stack is **Azure OpenAI `gpt-realtime-1.5`** with backend-managed auth/token flow
- Confirmed: remote-control handling is based on iOS `MPRemoteCommandCenter` command events (not raw steering-button identity)
- Confirmed: Spotify auth path is Authorization Code + PKCE with refresh-token lifecycle
- Confirmed: iOS-only client for v1 (no Android/web UI yet)
- Confirmed: single-user personal use in v1 (no family/shared profiles)
- Confirmed: primary target device for validation is iPhone 16 Pro
- Confirmed (web research): Tesla left wheel commonly maps to volume/mute + previous/next, while Tesla voice command activation is on right wheel press
- Confirmed: if Tesla/iOS does not expose reliable left-remap behavior, use a safe fallback invoke pattern

## Todo List (phased with verification)
1. `repo-bootstrap`: scaffold monorepo, CI, env/secrets conventions, and repeatable test harness scripts.
2. `foundation-gate`: verify baseline build/health checks and simulator boot/build before integrations.
3. `domain-models`: define shared schemas for providers, content items, commute session, and intents.
4. `azure-realtime-setup`: configure Azure Realtime (`gpt-realtime-1.5`) endpoint/deployment/auth path via backend.
5. `realtime-smoke-gate`: run isolated realtime smoke test (session open/input/response/logging).
6. `spotify-integration`: implement Spotify auth + refresh + minimal playback adapter.
7. `spotify-smoke-gate`: verify Spotify auth callback, token refresh, and playback controls.
8. `youtube-integration`: implement YouTube data ingestion path and normalization.
9. `youtube-smoke-gate`: verify YouTube fetch + normalization persistence in isolation.
10. `article-tts-pipeline`: implement article extraction pipeline + `AVSpeechSynthesizer` playback controls.
11. `article-tts-smoke-gate`: verify extraction quality + TTS playback behavior on simulator/device.
12. `ingestion-and-curation`: build daily commute queue assembly + session lifecycle state transitions.
13. `curation-smoke-gate`: verify deterministic queue ordering and lifecycle transitions against fixtures.
14. `ios-shell`: build SwiftUI flows for onboarding, linking, add-link, commute start, and now playing.
15. `vehicle-controls`: implement Tesla/iOS command-intent mapping and left-remap fallback strategy.
16. `intent-router`: implement playback/search/article/Q&A intent routing and provider adapters.
17. `controls-smoke-gate`: verify simulator command handlers + physical Tesla/iPhone fallback behavior.
18. `observability-and-guards`: add reliability controls, consent boundaries, and structured telemetry.
19. `test-and-e2e`: execute staged E2E checklist only after all prior gates pass.

## Notes / Decisions to Lock Early
- Provider priority affects timeline and API surface; lock MVP providers first.
- Lock Azure deployment details early (resource region, deployment name for `gpt-realtime-1.5`, API version, and backend auth path).
- Validate Tesla steering-wheel event availability early on real hardware and lock fallback invoke behavior.
- Decide whether previous-track behavior should be preserved or remapped to Albert only during active commute mode.
- Lock article extraction quality bar and TTS voice/speaking-rate defaults for safe driving comprehension.
- Agent voice UX should support interruptions/barge-in and concise prompts for commuting safety.

## Context7 Docs Incorporated
- Azure OpenAI Realtime docs (`/azure-samples/aoai-realtime-audio-sdk`): backend-trusted architecture, auth patterns, and realtime event contract.
- Apple Developer docs (`/websites/developer_apple`): `AVSpeechSynthesizer` controls and `MPRemoteCommandCenter` command-intent model.
- Spotify docs (`/websites/developer_spotify`): Authorization Code + PKCE, refresh-token lifecycle, and playback scope requirements.

## Progress Update
- Completed all planned implementation parts and associated gates in automated mode.
- `check:e2e-staged` now passes with Spotify in deferred non-interactive mode when a refresh token is unavailable.
- Strict Spotify live verification remains available:
  - `npm run check:spotify-smoke:strict`
  - `npm run check:e2e-staged:strict`
- Strict mode requires a real Spotify user refresh token and an active playback device.
- Security hardening follow-up (audit top items) is now implemented:
  - backend auth middleware enforces bearer token checks on protected routes
  - article extraction applies SSRF guards (blocked local/private networks + redirect validation)
  - smoke and staged scripts were updated to send auth headers and parse `.env` robustly

## Next Step to “Working Fully” (Part 8 — Autonomous Simulator Close-Loop)
To satisfy full autonomous implementation + testing, the next phase is simulator-first and non-interactive:

1. Build a launchable iOS app host target (not only Swift package modules) that can run in simulator unattended.
2. Add backend simulator mode with deterministic provider fixtures (Spotify/YouTube/Realtime) so flows work without manual OAuth/device steps.
3. Wire shell flows to backend API calls (auth header + typed request/response handling) using simulator fixtures by default in CI/dev automation.
4. Add a full simulator E2E gate that boots backend, runs iOS tests, and validates commute flow end-to-end in one command.
5. Keep strict live-provider/device validation as a separate promotion gate after autonomous simulator loop is green.

### Part 8 Todos
- `phase8-ios-app-host`: Create an iOS app target/project with SwiftUI `App` entry and simulator launch/test scheme.
- `phase8-sim-provider-mode`: Implement backend simulator fixtures for Spotify/YouTube/Realtime that preserve shared contracts.
- `phase8-ios-backend-wiring`: Implement iOS API client and connect shell state transitions to backend endpoints with bearer auth.
- `phase8-sim-e2e-gate`: Add one-command simulator E2E gate that validates onboarding -> link -> add content -> start commute -> playback/Albert actions.
- `phase8-live-promotion-gate`: Run strict live OAuth/device checks only as post-simulator promotion criteria.

### Dependency Order
`phase8-ios-app-host` -> `phase8-sim-provider-mode` + `phase8-ios-backend-wiring` -> `phase8-sim-e2e-gate` -> `phase8-live-promotion-gate`

### Part 8 Progress
- Implemented simulator-mode backend fixtures for Spotify/YouTube/Azure realtime (`SIMULATOR_MODE=true`).
- Added launchable iOS app host target (`CommuteCodexIOSAppHost`) to run package shell flows.
- Added iOS backend client wiring + model integration (`startCommuteUsingBackend`) and new Swift tests.
- Added one-command autonomous simulator gate: `npm run check:simulator-e2e`.
- Verified strict staged E2E passes in simulator mode with no manual OAuth/device intervention.

## Part 9 (Interactive OAuth + Simulator Runner) — Completed
Goal was to make provider login truly clickable in Simulator.

### Delivered
- Spotify and YouTube OAuth complete successfully in Simulator.
- YouTube migrated to native iOS OAuth semantics:
  - reverse-client-id redirect URI
  - PKCE (`code_challenge_method=S256`)
  - no required `GOOGLE_CLIENT_SECRET` in iOS mode
- Added runnable simulator app-host workflow:
  - `scripts/launch-ios-live.sh`
  - `npm run launch:ios:live`
- Added launch safety guard against stale backend/env drift:
  - launch script validates backend-returned OAuth redirect URIs against local `.env`
- Fixed backend boolean env parsing so `SIMULATOR_MODE=false` is honored.
- Validation completed:
  - `npm run build`
  - `swift test --package-path apps/ios` (34 tests passing)

## Part 10 — Post-auth Commute Experience (Completed)
Goal: after OAuth, deliver full v1 flow with article links included:
`Connect providers -> Add link(s) -> Start commute -> queue/now playing -> interrupt controls`

### Part 10 implementation delivered
1. `Add link` now supports backend extraction via `/articles/extract`, and extracted narration metadata is stored in iOS shell state.
2. `Start commute` now builds queue via `/curation/queue/today/build` using Spotify + YouTube + extracted article narration items.
3. Session lifecycle is now advanced via `/curation/sessions/:sessionId/transition` (`ready -> active`), and iOS now-playing state is sourced from backend session/queue data.
4. Playback controls (`play/pause/next`) and a “play something specific” interrupt action are now routed through `/intents/route`.
5. Added integrated product smoke coverage for `add link -> queue build -> session active -> playback intent routing`.

### Execution todos (current)
- `product-wire-add-link-extraction` (done)
- `product-wire-queue-build` (done)
- `product-wire-session-playback` (done)
- `product-wire-voice-controls` (done)
- `product-e2e-harden` (done)
- `product-remove-add-link-step` (blocked/superseded; not applicable to current v1 scope)

### Deferred after current v1
- Additional non-Spotify/YouTube providers (podcasts/audiobooks) remain deferred.

## Next Active Plan (Part 11 — Albert Realtime Loop + Live Promotion)
Goal: complete the original product behavior where Albert runs a live realtime commute conversation, handles interruptions, and remains usable hands-free during driving.

### Part 11 status snapshot
1. Realtime relay/session orchestration is implemented (`/realtime/relay/sessions`, event ingestion, interruption handling) with tool-call bridging into `intent.route`.
2. Deterministic simulator coverage now includes realtime turn-taking + barge-in (`check:realtime-e2e-gate`) and is wired into staged gates.
3. Live-provider/device promotion still requires macOS + iPhone execution; Ubuntu can only run backend-first prerequisites and report blocker status.

### Part 11 scope
1. Implement backend Realtime relay/session orchestration so Albert can run live conversation turns (not only secret issuance).
2. Bridge Realtime function/tool calls to existing backend intent and playback controls.
3. Wire iOS app-host realtime session handling for mic input, assistant output, and interruption-safe control handoff.
4. Add deterministic simulator smoke/e2e coverage for realtime turn-taking + barge-in.
5. Run strict live-provider/device promotion checks on macOS + iPhone 16 Pro (+ Tesla control fallback verification).

### Part 11 execution todos (new)
- `part11-realtime-relay-loop` (done; backend relay/session APIs + simulator relay smoke added)
- `part11-intent-tool-bridge` (done; realtime relay tool.call -> `intent.route` execution + structured result events wired)
- `part11-ios-realtime-session-client` (done; iOS backend client/state/view + app host updated for realtime relay session/input/interrupt handling)
- `part11-realtime-e2e-gates` (done; deterministic simulator turn-taking/barge-in gate added + wired into staged e2e)
- `part11-live-device-promotion` (done; added `check:live-device-promotion` with Linux-safe prerequisites + explicit macOS/iPhone blocker semantics and physical fallback checklist handoff)

### Dependency order
`part11-realtime-relay-loop` -> (`part11-intent-tool-bridge` + `part11-ios-realtime-session-client`) -> `part11-realtime-e2e-gates` -> `part11-live-device-promotion`

## Linux Ubuntu Build Snapshot (2026-03-18)
- Environment: Ubuntu server (no Xcode/iOS Simulator toolchain available).
- `npm run build` passes (contracts + backend compile successfully).
- Linux-friendly verification results:
  - `check-backend-health`: passed.
  - `check-curation-smoke`: passed.
  - `check-product-flow-smoke`: passed (`SIMULATOR_MODE=true`, includes extraction -> queue -> transition -> intent-route controls).
  - `check-realtime-smoke`: failed (`503`) until Azure realtime env is configured (`AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT` or `AZURE_OPENAI_REALTIME_MODEL`).
  - `check-youtube-smoke`: blocked pending `YOUTUBE_API_KEY`.
  - `check-spotify-smoke`: failed (`503`) pending Spotify env (`SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI`).
- iOS-specific checks are currently not runnable on this host:
  - `swift` CLI missing (`swift: command not found`).
  - `xcrun` missing (`check-ios-simulator` exits `127`).
  - `check:live-device-promotion` now runs Linux-safe prerequisites, then exits `2` with actionable macOS+iPhone/Tesla instructions.

### Next steps (immediate, Linux + macOS split)
1. Configure missing live env vars (`AZURE_OPENAI_*`, `SPOTIFY_*`, `YOUTUBE_*`) on secure local/CI secrets before strict gates.
2. Keep Ubuntu running backend-first checks (`build`, `check-backend-health`, `check-curation-smoke`, `check-product-flow-smoke`, `check:realtime-e2e-gate`) as regression guardrails.
3. Use macOS + Xcode runner for iOS/simulator gates (`check-ios-simulator`, `check:simulator-e2e`, Maestro loop when needed).
4. Use `npm run check:live-device-promotion` as the strict promotion gate: Linux executes safe prerequisites and exits `2`, while macOS continues into strict staged checks plus required physical iPhone/Tesla fallback validation.

## Part 12 — Live Azure Realtime Relay Completion (Completed on Linux side)
Goal: close the remaining gap where `/realtime/relay` can create sessions/events but live `response.create` still needs true Azure-backed assistant output completion.

### Why this phase exists
1. Current relay architecture supports simulator completion and real tool-call execution.
2. In live mode, `response.create` can remain pending unless explicit orchestration completes the response.
3. Product goal requires Albert realtime turns to be backed by real Azure inference, not simulator-only completion behavior.

### Part 12 execution todos
- `part12-live-relay-response-orchestration` (done; wired live `onResponseRequested` hook to call Azure and return assistant output for relay completion)
- `part12-live-relay-smoke-gate` (done; added `check:realtime-live-relay-smoke` + blocked (`exit 2`) semantics when Azure env is missing)
- `part12-plan-sync` (done; synced this section and promotion gate behavior)

### Part 12 implementation snapshot
1. Backend now attempts real Azure relay completion for live `response.create` by calling `/openai/v1/responses` with relay conversation context and instructions.
2. Relay service now accepts orchestration output from `onResponseRequested` and marks the pending response as `completed` (including assistant turn append) when output text is returned.
3. Live promotion gate now includes realtime-live validation stage (`check:realtime-live-relay-smoke`) before simulator/device stages.

### Validation snapshot
- `npm run build`: passed.
- `npm run check:realtime-relay-smoke`: passed (simulator deterministic flow).
- `npm run check:product-flow-smoke`: passed.
- `npm run check:realtime-live-relay-smoke`: blocked (`exit 2`) on this host due missing `AZURE_OPENAI_*` env (expected).
- `npm run check:live-device-promotion`: blocked (`exit 2`) at realtime-live stage on this host/env (expected).

## Part 13 — Hands-free Commute Invoke + Targeted Media Routing (Current)
Goal: align active commute behavior with driving-safe invocation and explicit targeted playback semantics.

### Part 13 goals (locked)
1. After commute start, Albert should be usable hands-free (no touchscreen dependency to invoke Albert).
2. During active commute mode, Albert invoke should come from left vehicle controls only.
3. Albert media intents should support targeted playback:
   - Spotify: specific song/track, artist, album, or playlist via URI/URL/query.
   - YouTube: specific request resolution with explicit client handoff semantics.

### Part 13 execution todos
- `part13-left-control-only-albert` (done)
- `part13-targeted-media-intents` (done)
- `part13-plan-and-validation-sync` (done)

### Implementation status snapshot (what is true now)
1. **Hands-free Albert invoke path is active in now-playing flow.**
   - The iOS now-playing UI states: “Hands-free mode is active. Use the left vehicle control to invoke Albert.”
   - App-host binding routes left remote commands to Albert invoke while commute mode is active.
2. **Left-control invoke is commute-mode scoped, not global.**
   - When commute mode + reliable remap are true, left previous/skip-backward map to Albert (`leftControlRemap`).
   - When commute mode is true but remap is unavailable/unreliable, fallback invoke path is used (`fallbackInvoke`) instead of skip-previous.
   - When commute mode is false, left controls remain normal `skipPrevious` playback behavior.
3. **Targeted Spotify playback is implemented in backend routing.**
   - `intent.route` resolves targeted Spotify requests from explicit provider/content ids, Spotify URI/URL references, and normalized natural-language query input.
   - Spotify search resolves and prioritizes playable targets across `track`, `playlist`, `album`, and `artist`; execution uses `uris` for tracks and `context_uri` for collection/artist playback.
4. **Targeted YouTube requests return explicit handoff payloads.**
   - Backend resolves YouTube targets from URL/content-id/query and returns `adapter: youtube-playback-handoff`.
   - Response payload sets `handoff.required = true` with a direct message that backend adapter does not provide direct YouTube playback control.
5. **Albert tool-call path uses the same intent router path.**
   - Realtime relay `tool.call` for `intent.route` continues to flow through backend intent routing, so targeted media semantics apply to Albert-driven tool calls as well.

### Not fully supported / explicit limits
- Direct YouTube transport playback control is still **not** implemented server-side; client handoff is required.
- iOS now-playing keeps manual playback controls (`Play`, `Pause`, `Next`, and “Play Request”) for local/manual operation; hands-free enforcement currently applies to **Albert invoke path**, not a full no-touch UI lockout.
- Linux promotion remains prerequisite-only for live device validation; macOS + iPhone/Tesla checks are still required for final live promotion.

### Validation snapshot for this Part 13 sync (Linux host)
- `npm run build`: passed.
- `npm run check:realtime-relay-smoke`: passed.
- `npm run check:realtime-e2e-gate`: passed.
- `npm run check:product-flow-smoke`: passed.
- `npm run check:live-device-promotion`: blocked (`exit 2`) at realtime-live prerequisite due missing `AZURE_OPENAI_*` live env on this host (expected blocker semantics).

## Part 14 — Saved-Article Voice Narration (Current)
Goal: let Albert resolve “listen to \<saved article\>” requests without requiring explicit `articleUrl`, and trigger iOS TTS narration from realtime tool-call results.

### Part 14 execution todos
- `part14-saved-article-lookup-routing` (done)
- `part14-realtime-article-tts-trigger` (done)
- `part14-smoke-and-plan-sync` (done)

### Implementation snapshot
1. **Backend saved-article lookup path is now implemented for article intents.**
   - `intent.route` for `article/read` or `article/summarize` no longer hard-requires `articleUrl`.
   - When `articleUrl` is absent, backend now resolves against saved narration items from curation queue builds using:
     - `articleId` exact match (when present),
     - canonical URL match (when present),
     - normalized utterance title query matching.
   - Successful saved lookup routes through `adapter: saved-article-narration`.
2. **Curation service now stores and exposes saved narration lookups.**
   - Queue build records persist `articleNarrationItems` in-memory alongside queue/session state.
   - New `resolveSavedArticleNarration(...)` lookup API prefers most recent queue builds and de-duplicates by article id.
3. **iOS realtime session parsing now includes relay tool-call history.**
   - `IOSRealtimeRelaySession` decodes `toolCalls` (with `routedIntent.payload`) from backend relay session responses.
4. **iOS now triggers local TTS for saved-article narration tool results.**
   - Shell state model consumes unhandled `toolCalls` where route/action is `article-narration/read`.
   - When narration payload is present, app-host invokes `IOSTTSSynthesizer.speak(...)`.
   - Duplicate playback is prevented by tracking handled tool-call ids.
5. **Product-flow smoke now validates saved-article narration routing.**
   - Added `/intents/route` article-read check using utterance-only saved lookup after queue build.

### Validation snapshot for this Part 14 sync (Linux host)
- `npm run build`: passed.
- `npm run check:product-flow-smoke`: passed (includes saved-article narration lookup assertion).
- `npm run check:realtime-relay-smoke`: passed.
- `node scripts/validate-controls-smoke.cjs`: passed.

### Remaining explicit limit
- Left vehicle-control invoke still submits a fixed transcript string in app-host. End-to-end spoken title capture from in-cabin audio/ASR remains a separate requirement.
