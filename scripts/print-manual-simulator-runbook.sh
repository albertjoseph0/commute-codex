#!/usr/bin/env bash
set -euo pipefail

cat <<'EOF'
Commute Codex: manual iOS simulator + live device runbook (macOS)
==================================================================

[ ] 0) Optional: run the automated button-click loop first
    npm run check:maestro-loop
    - This boots one simulator, launches the app host, clicks through shell UI,
      uses a test-only OAuth mock for Connect YouTube, and verifies "Now Playing".
    - Artifacts are written to: /tmp/commute-codex-maestro-output

[ ] 0.5) Recommended for live OAuth click-testing
    npm run launch:ios:live
    - Builds and installs a proper simulator .app bundle with OAuth callback scheme.
    - Use this when Connect Spotify/YouTube from Xcode run doesn’t launch auth reliably.

[ ] 1) Configure live OAuth environment
    - Ensure repo root .env exists (copy from .env.example if needed).
    - Required live settings:
      SIMULATOR_MODE=false
      BACKEND_HOST=127.0.0.1
      BACKEND_PORT=8787
      BACKEND_BASE_URL=http://127.0.0.1:8787
      JWT_SIGNING_SECRET=<min-16-char-secret>
      OAUTH_STATE_SECRET=<min-16-char-secret>
      SPOTIFY_CLIENT_ID=<spotify-client-id>
      SPOTIFY_CLIENT_SECRET=<spotify-client-secret>
      SPOTIFY_REDIRECT_URI=<registered-spotify-redirect-uri>
      GOOGLE_CLIENT_ID=<ios-google-client-id ending with .apps.googleusercontent.com>
      GOOGLE_CLIENT_SECRET=<leave empty for iOS OAuth client; set only for legacy web redirect>
      GOOGLE_REDIRECT_URI=com.googleusercontent.apps.<ios-client-id-prefix>:/oauth2redirect/google
      YOUTUBE_API_KEY=<youtube-data-api-key>
    - OAuth provider registration:
      commutecodex://oauth/callback/spotify
      com.googleusercontent.apps.<ios-client-id-prefix>:/oauth2redirect/google
    - Google Cloud checklist:
      * OAuth consent screen required fields completed
      * App publishing status set to Testing or Production
      * While in Testing, your Google account added under "Test users"
      * YouTube Data API v3 enabled in the same project

[ ] 2) Start backend (Terminal A)
    npm run build
    npm run dev:backend
    Success signal:
      curl --silent --show-error --fail http://127.0.0.1:8787/health
      -> JSON containing "status":"ok"

[ ] 3) Launch app host in iOS Simulator (Terminal B + Xcode)
    open -a Simulator
    open -a Xcode apps/ios/Package.swift
    In Xcode:
      - Scheme: CommuteCodexIOSAppHost
      - Device: any iOS 16+ simulator (example: iPhone 16)
      - Edit Scheme > Run > Environment Variables (optional overrides; defaults are already local-dev safe):
          COMMUTE_CODEX_BACKEND_BASE_URL=http://127.0.0.1:8787
          COMMUTE_CODEX_BACKEND_AUTH_TOKEN=dev-local-auth-token
      - Run (Cmd+R)

[ ] 4) Manual click-through in simulator
    - Tap "Get Started"
    - Tap "Connect Spotify"
      Expected callback behavior:
        - auth sheet opens (Spotify login/consent)
        - callback returns to commutecodex://oauth/callback/spotify?... (in-app)
        - Spotify status: Not linked -> In progress -> Linked
    - Tap "Connect YouTube"
      Expected callback behavior:
        - auth sheet opens (Google login/consent)
        - callback returns to com.googleusercontent.apps.<ios-client-id-prefix>:/oauth2redirect/google?... (in-app)
        - YouTube status: Not linked -> In progress -> Linked
    - Continue core flow:
      1) Add link (title + https URL) -> "Capture Link"
      2) Start commute (name) -> "Start"
      3) Verify "Now Playing" screen appears

[ ] 5) Strict verification commands (new terminal, backend still running)
    export BASE_URL="http://127.0.0.1:8787"
    export AUTH_TOKEN="${BACKEND_AUTH_TOKEN:-$JWT_SIGNING_SECRET}"

    # API health + OAuth URL wiring
    curl --silent --show-error --fail "$BASE_URL/health"
    curl --silent --show-error --fail -H "authorization: Bearer $AUTH_TOKEN" "$BASE_URL/spotify/auth/url"
    curl --silent --show-error --fail -H "authorization: Bearer $AUTH_TOKEN" "$BASE_URL/youtube/auth/url"

    # strict backend smoke gates
    npm run check:spotify-smoke:strict
    npm run check:youtube-smoke
    npm run check:curation-smoke
    npm run check:controls-smoke

    Success looks like:
      - "Spotify smoke check passed (mode=strict)."
      - "YouTube smoke check passed."
      - "Curation smoke check passed."
      - "Controls smoke check passed."
    If Spotify returns BLOCKED for missing refresh token or no active device,
    complete live Spotify auth/device activation, then rerun the strict checks.

[ ] 6) Physical iPhone + Tesla fallback verification (promotion requirement)
    - Install/run CommuteCodexIOSAppHost on iPhone 16 Pro (non-simulator build).
    - Connect iPhone to Tesla media controls and verify:
      * center command toggles play/pause
      * right command triggers next/skip
      * Albert invoke fallback works when left remap is unavailable
    - Confirm in-app interrupt path remains usable while driving-safe fallback is active.
    - After checklist completion, rerun promotion gate with acknowledgement:
      LIVE_DEVICE_PROMOTION_CONFIRMED=true npm run check:live-device-promotion
EOF
