#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PORT="${BACKEND_PORT:-8787}"
BASE_URL="${BACKEND_BASE_URL:-http://127.0.0.1:${PORT}}"
LOG_FILE="$(mktemp -t commute-backend-log.XXXXXX)"
RESP_FILE="$(mktemp -t commute-health-response.XXXXXX)"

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
  if curl --silent --fail "$BASE_URL/health" >"$RESP_FILE"; then
    break
  fi
  sleep 1
done

if [[ ! -s "$RESP_FILE" ]]; then
  echo "Health endpoint check failed. Backend log:"
  cat "$LOG_FILE"
  exit 1
fi

node scripts/validate-health.cjs "$RESP_FILE"
echo "Backend health endpoint is reachable at $BASE_URL/health"
