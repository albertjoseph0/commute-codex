#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IOS_DIR="$ROOT_DIR/apps/ios"
FLOW_PATH="$ROOT_DIR/maestro/ios/commute-smoke.yaml"
APP_NAME="CommuteCodexIOSAppHost"
APP_BUNDLE_ID="ios.CommuteCodexIOSAppHost"
DERIVED_DATA_PATH="/tmp/commute-codex-maestro-dd"
APP_PATH="$DERIVED_DATA_PATH/Build/Products/Debug-iphonesimulator/${APP_NAME}.app"
BIN_PATH="$DERIVED_DATA_PATH/Build/Products/Debug-iphonesimulator/${APP_NAME}"
MAESTRO_OUTPUT_DIR="/tmp/commute-codex-maestro-output"
XCODEBUILD_LOG="/tmp/commute-codex-maestro-xcodebuild.log"
APP_LOG="$MAESTRO_OUTPUT_DIR/app.log"

source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR" "$ROOT_DIR/.env"

SIMULATOR_UDID="${SIMULATOR_UDID:-}"
if [[ -z "$SIMULATOR_UDID" ]]; then
  echo "SIMULATOR_UDID is required in .env."
  exit 1
fi

if ! command -v maestro >/dev/null 2>&1; then
  echo "Maestro CLI is required. Install with:"
  echo "  brew tap mobile-dev-inc/tap"
  echo "  brew install mobile-dev-inc/tap/maestro"
  echo "  brew link --overwrite --force maestro"
  exit 1
fi

if ! command -v java >/dev/null 2>&1; then
  echo "Java runtime is required by Maestro. Install with:"
  echo "  brew install openjdk@21"
  exit 1
fi

SIMULATOR_UDIDS="$(xcrun simctl list devices booted | awk -F'[()]' '/\(Booted\)/ { print $2 }')"
if [[ -n "$SIMULATOR_UDIDS" ]]; then
  while IFS= read -r booted_udid; do
    if [[ "$booted_udid" != "$SIMULATOR_UDID" ]]; then
      xcrun simctl shutdown "$booted_udid" >/dev/null 2>&1 || true
    fi
  done <<<"$SIMULATOR_UDIDS"
fi

xcrun simctl boot "$SIMULATOR_UDID" >/dev/null 2>&1 || true
xcrun simctl bootstatus "$SIMULATOR_UDID" -b >/dev/null

cd "$IOS_DIR"
xcodebuild \
  -scheme "$APP_NAME" \
  -destination "id=${SIMULATOR_UDID}" \
  -derivedDataPath "$DERIVED_DATA_PATH" \
  build >"$XCODEBUILD_LOG" 2>&1

rm -rf "$APP_PATH"
mkdir -p "$APP_PATH"
cp "$BIN_PATH" "$APP_PATH/$APP_NAME"
cat >"$APP_PATH/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>CommuteCodexIOSAppHost</string>
  <key>CFBundleIdentifier</key><string>ios.CommuteCodexIOSAppHost</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>CommuteCodexIOSAppHost</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>commutecodex-oauth</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>commutecodex</string>
      </array>
    </dict>
  </array>
  <key>LSRequiresIPhoneOS</key><true/>
  <key>UILaunchScreen</key><dict/>
  <key>UISupportedInterfaceOrientations</key>
  <array>
    <string>UIInterfaceOrientationPortrait</string>
    <string>UIInterfaceOrientationLandscapeLeft</string>
    <string>UIInterfaceOrientationLandscapeRight</string>
  </array>
</dict>
</plist>
PLIST

/usr/bin/codesign --force --sign - --timestamp=none "$APP_PATH" >/dev/null
xcrun simctl install "$SIMULATOR_UDID" "$APP_PATH" >/dev/null

xcrun simctl terminate "$SIMULATOR_UDID" "$APP_BUNDLE_ID" >/dev/null 2>&1 || true
SIMCTL_CHILD_COMMUTE_CODEX_MAESTRO_OAUTH_MOCK=true \
xcrun simctl launch "$SIMULATOR_UDID" "$APP_BUNDLE_ID" >/dev/null

rm -rf "$MAESTRO_OUTPUT_DIR"
mkdir -p "$MAESTRO_OUTPUT_DIR"

set +e
MAESTRO_CLI_NO_ANALYTICS=1 \
MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true \
maestro test \
  --udid "$SIMULATOR_UDID" \
  --format junit \
  --output "$MAESTRO_OUTPUT_DIR/junit.xml" \
  --test-output-dir "$MAESTRO_OUTPUT_DIR" \
  "$FLOW_PATH"
MAESTRO_EXIT_CODE=$?
set -e

xcrun simctl spawn "$SIMULATOR_UDID" log show --last 5m --style compact \
  --predicate 'process == "CommuteCodexIOSAppHost"' >"$APP_LOG" || true

xcrun simctl io "$SIMULATOR_UDID" screenshot "$MAESTRO_OUTPUT_DIR/final-screen.png" >/dev/null
if [[ "$MAESTRO_EXIT_CODE" -ne 0 ]]; then
  echo "Maestro loop failed. Artifacts: $MAESTRO_OUTPUT_DIR"
  exit "$MAESTRO_EXIT_CODE"
fi
echo "Maestro loop passed. Artifacts: $MAESTRO_OUTPUT_DIR"
