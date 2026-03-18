#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IOS_DIR="$ROOT_DIR/apps/ios"
APP_NAME="CommuteCodexIOSAppHost"
APP_BUNDLE_ID="ios.CommuteCodexIOSAppHost"
DERIVED_DATA_PATH="/tmp/commute-codex-ios-live-dd"
APP_PATH="$DERIVED_DATA_PATH/Build/Products/Debug-iphonesimulator/${APP_NAME}.app"
BIN_PATH="$DERIVED_DATA_PATH/Build/Products/Debug-iphonesimulator/${APP_NAME}"

source "$ROOT_DIR/scripts/lib/load-dotenv.sh"
load_dotenv "$ROOT_DIR" "$ROOT_DIR/.env"

SIMULATOR_UDID="${SIMULATOR_UDID:-}"
if [[ -z "$SIMULATOR_UDID" ]]; then
  echo "SIMULATOR_UDID is required in .env."
  exit 1
fi

BACKEND_BASE_URL="${BACKEND_BASE_URL:-http://127.0.0.1:8787}"
BACKEND_AUTH_TOKEN_VALUE="${BACKEND_AUTH_TOKEN:-${JWT_SIGNING_SECRET:-dev-local-auth-token}}"
SPOTIFY_REDIRECT_URI_VALUE="${SPOTIFY_REDIRECT_URI:-}"
GOOGLE_REDIRECT_URI_VALUE="${GOOGLE_REDIRECT_URI:-}"
GOOGLE_REDIRECT_SCHEME="$(
  node -e "try { const uri = process.argv[1]; if (!uri) process.exit(0); const parsed = new URL(uri); const scheme = parsed.protocol.replace(/:$/u, ''); if (scheme) console.log(scheme); } catch (_error) {}" \
    "$GOOGLE_REDIRECT_URI_VALUE" 2>/dev/null || true
)"
EXTRA_URL_SCHEME_XML=""
if [[ -n "$GOOGLE_REDIRECT_SCHEME" && "$GOOGLE_REDIRECT_SCHEME" != "commutecodex" ]]; then
  EXTRA_URL_SCHEME_XML="
        <string>${GOOGLE_REDIRECT_SCHEME}</string>"
fi

verify_auth_url_endpoint() {
  local provider="$1"
  local endpoint="$2"
  local expected_redirect_uri="$3"
  local payload

  if ! payload=$(
    curl --silent --show-error --fail \
      -H "authorization: Bearer ${BACKEND_AUTH_TOKEN_VALUE}" \
      "${BACKEND_BASE_URL}/${endpoint}"
  ); then
    echo "${provider} auth URL check failed. Ensure backend is running and reachable at ${BACKEND_BASE_URL}."
    exit 1
  fi

  if ! node -e '
const provider = process.argv[1];
const expectedRedirectURI = process.argv[2];
let rawPayload = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  rawPayload += chunk;
});
process.stdin.on("end", () => {
  let payload;
  try {
    payload = JSON.parse(rawPayload);
  } catch (_error) {
    console.error(`${provider} auth URL endpoint returned invalid JSON.`);
    process.exit(1);
  }

  if (!payload || typeof payload.authUrl !== "string" || payload.authUrl.trim().length === 0) {
    console.error(`${provider} auth URL endpoint response is missing authUrl.`);
    process.exit(1);
  }

  if (expectedRedirectURI.trim().length > 0 && payload.redirectUri !== expectedRedirectURI) {
    console.error(
      `${provider} redirect URI mismatch. Backend returned "${payload.redirectUri}", but .env expects "${expectedRedirectURI}". Restart backend so it reloads .env.`
    );
    process.exit(1);
  }
});
' "$provider" "$expected_redirect_uri" <<<"$payload"; then
    exit 1
  fi
}

xcrun simctl boot "$SIMULATOR_UDID" >/dev/null 2>&1 || true
xcrun simctl bootstatus "$SIMULATOR_UDID" -b >/dev/null

curl --silent --show-error --fail "${BACKEND_BASE_URL}/health" >/dev/null
verify_auth_url_endpoint "Spotify" "spotify/auth/url" "$SPOTIFY_REDIRECT_URI_VALUE"
verify_auth_url_endpoint "YouTube" "youtube/auth/url" "$GOOGLE_REDIRECT_URI_VALUE"

cd "$IOS_DIR"
xcodebuild \
  -scheme "$APP_NAME" \
  -destination "id=${SIMULATOR_UDID}" \
  -derivedDataPath "$DERIVED_DATA_PATH" \
  build >/tmp/commute-codex-ios-live-xcodebuild.log 2>&1

rm -rf "$APP_PATH"
mkdir -p "$APP_PATH"
cp "$BIN_PATH" "$APP_PATH/$APP_NAME"
cat >"$APP_PATH/Info.plist" <<PLIST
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
${EXTRA_URL_SCHEME_XML}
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

SIMCTL_CHILD_COMMUTE_CODEX_BACKEND_BASE_URL="$BACKEND_BASE_URL" \
SIMCTL_CHILD_COMMUTE_CODEX_BACKEND_AUTH_TOKEN="$BACKEND_AUTH_TOKEN_VALUE" \
xcrun simctl launch "$SIMULATOR_UDID" "$APP_BUNDLE_ID" >/tmp/commute-codex-ios-live-launch.log

open -a Simulator

echo "Commute Codex iOS app launched on simulator."
echo "Backend: $BACKEND_BASE_URL"
echo "Bundle: $APP_BUNDLE_ID"
echo
echo "If OAuth fails, stream app OAuth logs with:"
echo "xcrun simctl spawn \"$SIMULATOR_UDID\" log stream --level debug --predicate 'process == \"CommuteCodexIOSAppHost\" AND eventMessage CONTAINS \"CommuteCodexOAuth\"'"
