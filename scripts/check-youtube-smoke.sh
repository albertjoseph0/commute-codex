#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR"

PORT="${BACKEND_PORT:-8787}"
BASE_URL="${BACKEND_BASE_URL:-http://127.0.0.1:${PORT}}"
AUTH_TOKEN="${BACKEND_AUTH_TOKEN:-${JWT_SIGNING_SECRET:-dev-jwt-signing-secret}}"
LOG_FILE="$(mktemp -t commute-youtube-backend-log.XXXXXX)"
RESP_FILE="$(mktemp -t commute-youtube-response.XXXXXX)"

cleanup() {
  if [[ -n "${BACKEND_PID:-}" ]] && kill -0 "$BACKEND_PID" >/dev/null 2>&1; then
    kill "$BACKEND_PID" >/dev/null 2>&1 || true
    wait "$BACKEND_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$LOG_FILE" "$RESP_FILE"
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
  echo "YouTube smoke check failed because backend health endpoint was unreachable. Backend log:"
  cat "$LOG_FILE"
  exit 1
fi

request_status() {
  local method="$1"
  local response_file="$2"
  local status
  if status=$(
    curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
      -X "$method" \
      -H "authorization: Bearer ${AUTH_TOKEN}" \
      --get \
      --data-urlencode 'q=commute podcast' \
      --data-urlencode 'maxResults=5' \
      "$BASE_URL/youtube/content"
  ); then
    echo "$status"
  else
    echo "000"
  fi
}

YOUTUBE_STATUS="$(request_status GET "$RESP_FILE")"

set +e
node scripts/validate-youtube-smoke.cjs "$YOUTUBE_STATUS" "$RESP_FILE"
VALIDATION_EXIT=$?
set -e

if [[ "$VALIDATION_EXIT" -eq 0 ]]; then
  echo "YouTube smoke check passed."
  exit 0
fi

if [[ "$VALIDATION_EXIT" -eq 2 ]]; then
  echo "YouTube smoke check is blocked pending YouTube credential setup."
  exit 2
fi

echo "YouTube smoke check failed. Backend log:"
cat "$LOG_FILE"
echo "YouTube response payload:"
cat "$RESP_FILE"
exit 1
