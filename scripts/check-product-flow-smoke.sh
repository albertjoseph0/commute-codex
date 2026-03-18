#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR"

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

ARTICLE_ALLOW_PRIVATE_NETWORK=true \
SIMULATOR_MODE=true \
node scripts/validate-product-flow-smoke.cjs

echo "Product flow smoke check passed."
