#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR"

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

set +e
SIMULATOR_MODE=false node scripts/validate-realtime-live-relay-smoke.cjs
VALIDATION_EXIT=$?
set -e

if [[ "$VALIDATION_EXIT" -eq 0 ]]; then
  echo "Realtime live relay smoke check passed."
  exit 0
fi

if [[ "$VALIDATION_EXIT" -eq 2 ]]; then
  echo "Realtime live relay smoke check is blocked pending Azure realtime configuration."
  exit 2
fi

echo "Realtime live relay smoke check failed."
exit 1
