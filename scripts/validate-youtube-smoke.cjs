const fs = require('node:fs');
const path = require('node:path');
const {
  YouTubeAuthUrlResponseSchema,
  YouTubeContentResponseSchema,
  YouTubeVideoContentItemSchema
} = require(path.resolve(__dirname, '../packages/contracts/dist/index.js'));

const [contentStatusRaw, contentResponseFile, authStatusRaw, authResponseFile] = process.argv.slice(2);
if (!contentStatusRaw || !contentResponseFile || !authStatusRaw || !authResponseFile) {
  console.error(
    'Usage: node scripts/validate-youtube-smoke.cjs <content-status-code> <content-response-file> <auth-status-code> <auth-response-file>'
  );
  process.exit(1);
}

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const blocked = (message) => {
  console.log(`YOUTUBE_SMOKE_BLOCKED: ${message}`);
  process.exit(2);
};

const parseStatusCode = (rawStatus, label) => {
  const statusCode = Number(rawStatus);
  if (!Number.isInteger(statusCode) || statusCode <= 0) {
    fail(`${label} returned an invalid HTTP status: ${rawStatus}`);
  }

  return statusCode;
};

const contentStatusCode = parseStatusCode(contentStatusRaw, 'YouTube content smoke check');
const authStatusCode = parseStatusCode(authStatusRaw, 'YouTube auth URL smoke check');

const contentPayload = readJsonFile(contentResponseFile);
const authPayload = readJsonFile(authResponseFile);

if (contentStatusCode === 503 && contentPayload.reason === 'youtube-not-configured') {
  blocked('YOUTUBE_API_KEY is not configured on the backend.');
}

if (authStatusCode === 503 && authPayload.reason === 'youtube-not-configured') {
  blocked('Google OAuth credentials are not fully configured on the backend.');
}

if (contentStatusCode !== 200) {
  fail(`YouTube content smoke check expected HTTP 200 but received ${contentStatusCode}.`);
}

if (authStatusCode !== 200) {
  fail(`YouTube auth URL smoke check expected HTTP 200 but received ${authStatusCode}.`);
}

const parsedContent = YouTubeContentResponseSchema.parse(contentPayload);
if (parsedContent.items.length === 0) {
  fail('Expected at least one normalized YouTube item.');
}

for (const rawItem of parsedContent.items) {
  const item = YouTubeVideoContentItemSchema.parse(rawItem);
  if (item.id !== `youtube:${item.externalId}`) {
    fail(`Expected item id "${item.id}" to follow youtube:<externalId> format.`);
  }

  const videoUrl = new URL(item.videoUrl);
  if (videoUrl.origin !== 'https://www.youtube.com' || videoUrl.pathname !== '/watch') {
    fail(`Expected YouTube watch URL format for ${item.videoUrl}.`);
  }
  if (videoUrl.searchParams.get('v') !== item.externalId) {
    fail(`Expected watch URL query parameter v=${item.externalId}.`);
  }
  if (item.canonicalUrl !== item.videoUrl) {
    fail('Expected canonicalUrl to match videoUrl for normalized YouTube items.');
  }
}

const parsedAuthUrl = YouTubeAuthUrlResponseSchema.parse(authPayload);
const authUrl = new URL(parsedAuthUrl.authUrl);
if (authUrl.origin !== 'https://accounts.google.com' || authUrl.pathname !== '/o/oauth2/v2/auth') {
  fail(`Unexpected YouTube OAuth URL origin/path: ${parsedAuthUrl.authUrl}`);
}
if (authUrl.searchParams.get('state') !== parsedAuthUrl.state) {
  fail('YouTube OAuth URL state parameter does not match response payload state.');
}
if (authUrl.searchParams.get('redirect_uri') !== parsedAuthUrl.redirectUri) {
  fail('YouTube OAuth URL redirect_uri parameter does not match configured redirect URI.');
}
if (authUrl.searchParams.get('response_type') !== 'code') {
  fail('YouTube OAuth URL is missing response_type=code.');
}
const configuredRedirectURI = new URL(parsedAuthUrl.redirectUri);
const isHTTPRedirect =
  configuredRedirectURI.protocol === 'http:' || configuredRedirectURI.protocol === 'https:';
if (!isHTTPRedirect && parsedAuthUrl.state !== 'simulator-state') {
  if (authUrl.searchParams.get('code_challenge_method') !== 'S256') {
    fail('YouTube OAuth URL is missing code_challenge_method=S256 for iOS PKCE flow.');
  }
  if (!authUrl.searchParams.get('code_challenge')) {
    fail('YouTube OAuth URL is missing code_challenge for iOS PKCE flow.');
  }
}
const scopeParam = authUrl.searchParams.get('scope');
if (!scopeParam) {
  fail('YouTube OAuth URL is missing scope parameter.');
}

const scopeSet = new Set(scopeParam.split(' ').map((value) => value.trim()).filter(Boolean));
for (const scope of parsedAuthUrl.scopes) {
  if (!scopeSet.has(scope)) {
    fail(`YouTube OAuth URL scope parameter is missing required scope "${scope}".`);
  }
}

console.log(
  `Validated YouTube smoke response with ${parsedContent.items.length} normalized item(s) and OAuth URL wiring.`
);

function readJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    console.error(`Expected JSON payload in ${filePath}, received invalid JSON.`);
    throw error;
  }
}
