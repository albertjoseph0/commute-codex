#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SIMULATOR_SDK_PATH="$(xcrun --sdk iphonesimulator --show-sdk-path)"

swift build \
  --package-path apps/ios \
  --sdk "$SIMULATOR_SDK_PATH" \
  --triple arm64-apple-ios16.0-simulator

echo "iOS simulator validation passed via SwiftPM simulator build."
