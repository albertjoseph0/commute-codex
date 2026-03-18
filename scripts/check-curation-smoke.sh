#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

node scripts/validate-curation-smoke.cjs

echo "Curation smoke check passed."
