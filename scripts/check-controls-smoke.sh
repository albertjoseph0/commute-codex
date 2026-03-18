#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

swift test --package-path apps/ios --filter IOSVehicleControlsTests >/dev/null
bash ./scripts/check-ios-simulator.sh >/dev/null

node scripts/validate-controls-smoke.cjs

echo "Controls smoke check passed."
