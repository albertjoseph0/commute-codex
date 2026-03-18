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
LOG_FILE="$(mktemp -t commute-realtime-backend-log.XXXXXX)"
RESP_FILE="$(mktemp -t commute-realtime-response.XXXXXX)"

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

if ! curl --silent --show-error --fail \
  -X POST "$BASE_URL/realtime/client-secret" \
  -H "authorization: Bearer ${AUTH_TOKEN}" \
  -H 'content-type: application/json' \
  -d '{}' >"$RESP_FILE"; then
  echo "Realtime smoke check failed while requesting client secret. Backend log:"
  cat "$LOG_FILE"
  exit 1
fi

node scripts/validate-realtime-client-secret.cjs "$RESP_FILE"
echo "Realtime smoke check passed."
