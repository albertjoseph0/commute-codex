#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

SIMULATOR_MODE=true node scripts/validate-realtime-relay-smoke.cjs

echo "Realtime relay + tool-bridge smoke check passed."
