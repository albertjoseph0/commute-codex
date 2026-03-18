#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR"

npm run build --workspace @commute/contracts >/dev/null
npm run build --workspace @commute/backend >/dev/null

ARTICLE_FETCH_TIMEOUT_MS="${ARTICLE_FETCH_TIMEOUT_MS:-4000}" \
ARTICLE_MAX_CHARS="${ARTICLE_MAX_CHARS:-1200}" \
ARTICLE_CHUNK_TARGET_CHARS="${ARTICLE_CHUNK_TARGET_CHARS:-280}" \
ARTICLE_MAX_CHUNKS="${ARTICLE_MAX_CHUNKS:-8}" \
ARTICLE_ALLOW_PRIVATE_NETWORK="${ARTICLE_ALLOW_PRIVATE_NETWORK:-true}" \
node scripts/validate-article-tts-smoke.cjs

swift test --package-path apps/ios >/dev/null
bash ./scripts/check-ios-simulator.sh >/dev/null

echo "Article extraction + iOS TTS smoke check passed."
