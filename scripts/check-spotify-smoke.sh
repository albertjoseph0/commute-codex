#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR"

PORT="${BACKEND_PORT:-8787}"
BASE_URL="${BACKEND_BASE_URL:-http://127.0.0.1:${PORT}}"
SPOTIFY_SMOKE_MODE="${SPOTIFY_SMOKE_MODE:-noninteractive}"
if [[ "$SPOTIFY_SMOKE_MODE" != "noninteractive" && "$SPOTIFY_SMOKE_MODE" != "strict" ]]; then
  echo "Invalid SPOTIFY_SMOKE_MODE=\"$SPOTIFY_SMOKE_MODE\". Supported values: noninteractive, strict."
  exit 1
fi
AUTH_TOKEN="${BACKEND_AUTH_TOKEN:-${JWT_SIGNING_SECRET:-dev-jwt-signing-secret}}"
LOG_FILE="$(mktemp -t commute-spotify-backend-log.XXXXXX)"
CLIENT_RESP="$(mktemp -t commute-spotify-client-credentials.XXXXXX)"
AUTH_RESP="$(mktemp -t commute-spotify-auth-url.XXXXXX)"
REFRESH_RESP="$(mktemp -t commute-spotify-refresh.XXXXXX)"
PAUSE_RESP="$(mktemp -t commute-spotify-pause.XXXXXX)"
PLAY_RESP="$(mktemp -t commute-spotify-play.XXXXXX)"
NEXT_RESP="$(mktemp -t commute-spotify-next.XXXXXX)"

cleanup() {
  if [[ -n "${BACKEND_PID:-}" ]] && kill -0 "$BACKEND_PID" >/dev/null 2>&1; then
    kill "$BACKEND_PID" >/dev/null 2>&1 || true
    wait "$BACKEND_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$LOG_FILE" "$CLIENT_RESP" "$AUTH_RESP" "$REFRESH_RESP" "$PAUSE_RESP" "$PLAY_RESP" "$NEXT_RESP"
}
trap cleanup EXIT

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

BACKEND_PORT="$PORT" node apps/backend/dist/index.js >"$LOG_FILE" 2>&1 &
BACKEND_PID=$!

for _ in {1..30}; do
  if curl --silent --fail "$BASE_URL/health" >/dev/null; then
    break
  fi
  sleep 1
done

if ! curl --silent --fail "$BASE_URL/health" >/dev/null; then
  echo "Spotify smoke check failed because backend health endpoint was unreachable. Backend log:"
  cat "$LOG_FILE"
  exit 1
fi

request_status() {
  local method="$1"
  local url="$2"
  local response_file="$3"
  local status
  if status=$(
    curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
      -X "$method" \
      -H "authorization: Bearer ${AUTH_TOKEN}" \
      "$url"
  ); then
    echo "$status"
  else
    echo "000"
  fi
}

CLIENT_STATUS="$(request_status POST "$BASE_URL/spotify/tokens/client-credentials" "$CLIENT_RESP")"
AUTH_STATUS="$(request_status GET "$BASE_URL/spotify/auth/url" "$AUTH_RESP")"
REFRESH_STATUS="$(request_status POST "$BASE_URL/spotify/tokens/refresh" "$REFRESH_RESP")"
PAUSE_STATUS="$(request_status POST "$BASE_URL/spotify/playback/pause" "$PAUSE_RESP")"
PLAY_STATUS="$(request_status POST "$BASE_URL/spotify/playback/play" "$PLAY_RESP")"
NEXT_STATUS="$(request_status POST "$BASE_URL/spotify/playback/next" "$NEXT_RESP")"

set +e
SPOTIFY_SMOKE_MODE="$SPOTIFY_SMOKE_MODE" node scripts/validate-spotify-smoke.cjs \
  "$CLIENT_STATUS" "$CLIENT_RESP" \
  "$AUTH_STATUS" "$AUTH_RESP" \
  "$REFRESH_STATUS" "$REFRESH_RESP" \
  "$PAUSE_STATUS" "$PAUSE_RESP" \
  "$PLAY_STATUS" "$PLAY_RESP" \
  "$NEXT_STATUS" "$NEXT_RESP"
VALIDATION_EXIT=$?
set -e

if [[ "$VALIDATION_EXIT" -eq 0 ]]; then
  echo "Spotify smoke check passed (mode=$SPOTIFY_SMOKE_MODE)."
  exit 0
fi

if [[ "$VALIDATION_EXIT" -eq 2 ]]; then
  echo "Spotify smoke check is blocked pending manual Spotify auth/device setup."
  exit 2
fi

echo "Spotify smoke check failed. Backend log:"
cat "$LOG_FILE"
exit 1
