#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR"

SIMULATOR_MODE=true npm run check:e2e-staged:strict
SIMULATOR_MODE=true swift test --package-path apps/ios --filter IOSBackendClientTests >/dev/null
SIMULATOR_MODE=true bash ./scripts/check-ios-simulator.sh >/dev/null

echo "Autonomous simulator E2E gate passed."
