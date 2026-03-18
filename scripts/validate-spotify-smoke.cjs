const fs = require('node:fs');
const path = require('node:path');
const {
  SpotifyAuthUrlResponseSchema,
  SpotifyClientCredentialsResponseSchema,
  SpotifyPlaybackResponseSchema,
  SpotifyTokenRefreshResponseSchema
} = require(path.resolve(__dirname, '../packages/contracts/dist/index.js'));

const args = process.argv.slice(2);
if (args.length !== 12) {
  console.error(
    'Usage: node scripts/validate-spotify-smoke.cjs <client-status> <client-file> <auth-status> <auth-file> <refresh-status> <refresh-file> <pause-status> <pause-file> <play-status> <play-file> <next-status> <next-file>'
  );
  process.exit(1);
}

const [
  clientStatusRaw,
  clientFile,
  authStatusRaw,
  authFile,
  refreshStatusRaw,
  refreshFile,
  pauseStatusRaw,
  pauseFile,
  playStatusRaw,
  playFile,
  nextStatusRaw,
  nextFile
] = args;

const toStatus = (rawValue, label) => {
  const status = Number(rawValue);
  if (!Number.isInteger(status) || status <= 0) {
    console.error(`${label} returned invalid HTTP status: ${rawValue}`);
    process.exit(1);
  }
  return status;
};

const readJsonFile = (filePath) => {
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
};

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const blocked = (message) => {
  console.log(`SPOTIFY_SMOKE_BLOCKED: ${message}`);
  process.exit(2);
};

const mode = process.env.SPOTIFY_SMOKE_MODE ?? 'noninteractive';
if (mode !== 'noninteractive' && mode !== 'strict') {
  fail(
    `Invalid SPOTIFY_SMOKE_MODE="${mode}". Supported values: noninteractive, strict.`
  );
}

const clientStatus = toStatus(clientStatusRaw, 'Client credentials check');
const authStatus = toStatus(authStatusRaw, 'Auth URL check');
const refreshStatus = toStatus(refreshStatusRaw, 'Refresh token check');
const pauseStatus = toStatus(pauseStatusRaw, 'Playback pause check');
const playStatus = toStatus(playStatusRaw, 'Playback play check');
const nextStatus = toStatus(nextStatusRaw, 'Playback next check');

if (clientStatus !== 200) {
  fail(`Client credentials check expected HTTP 200 but received ${clientStatus}.`);
}
const clientPayload = SpotifyClientCredentialsResponseSchema.parse(readJsonFile(clientFile));

if (authStatus !== 200) {
  fail(`Spotify auth URL check expected HTTP 200 but received ${authStatus}.`);
}
const authPayload = SpotifyAuthUrlResponseSchema.parse(readJsonFile(authFile));
const authUrl = new URL(authPayload.authUrl);
if (authUrl.origin !== 'https://accounts.spotify.com' || authUrl.pathname !== '/authorize') {
  fail(`Unexpected Spotify auth URL origin/path: ${authPayload.authUrl}`);
}
if (authUrl.searchParams.get('state') !== authPayload.state) {
  fail('Spotify auth URL state parameter does not match response payload state.');
}
if (authUrl.searchParams.get('redirect_uri') !== authPayload.redirectUri) {
  fail('Spotify auth URL redirect_uri parameter does not match configured redirect URI.');
}
if (authUrl.searchParams.get('code_challenge_method') !== 'S256') {
  fail('Spotify auth URL is missing code_challenge_method=S256.');
}
if (!authUrl.searchParams.get('code_challenge')) {
  fail('Spotify auth URL is missing a PKCE code_challenge value.');
}

if (refreshStatus !== 200) {
  fail(`Spotify refresh check expected HTTP 200 but received ${refreshStatus}.`);
}
const refreshPayload = SpotifyTokenRefreshResponseSchema.parse(readJsonFile(refreshFile));

const parsePlaybackResult = (action, status, filePath) => {
  const payload = readJsonFile(filePath);
  if (status === 200) {
    const parsed = SpotifyPlaybackResponseSchema.parse(payload);
    if (parsed.action !== action) {
      fail(`Expected playback action "${action}" but received "${parsed.action}".`);
    }
    return { kind: 'ok' };
  }

  if (status === 428) {
    if (payload.reason !== 'missing-user-token') {
      fail(`Playback ${action} returned HTTP 428 without reason=missing-user-token.`);
    }
    return { kind: 'missing-user-token', message: payload.error };
  }

  if (status === 409) {
    if (payload.reason !== 'no-active-device') {
      fail(`Playback ${action} returned HTTP 409 without reason=no-active-device.`);
    }
    return { kind: 'no-active-device', message: payload.error };
  }

  fail(`Playback ${action} returned unexpected HTTP status ${status}.`);
};

const playbackResults = [
  parsePlaybackResult('pause', pauseStatus, pauseFile),
  parsePlaybackResult('play', playStatus, playFile),
  parsePlaybackResult('next', nextStatus, nextFile)
];

const allPlaybackOk = playbackResults.every((result) => result.kind === 'ok');
const allPlaybackMissingToken = playbackResults.every((result) => result.kind === 'missing-user-token');
const allPlaybackNoActiveDevice = playbackResults.every((result) => result.kind === 'no-active-device');

if (refreshPayload.status === 'refreshed' && allPlaybackOk) {
  console.log(
    `Validated Spotify smoke checks with live user token refresh and playback commands (tokenType=${clientPayload.tokenType}).`
  );
  process.exit(0);
}

if (refreshPayload.status === 'skipped' && refreshPayload.reason === 'missing-refresh-token' && allPlaybackMissingToken) {
  if (mode === 'strict') {
    blocked('No Spotify refresh token is stored. Manual user authorization callback is required before smoke gate can pass.');
  }
  console.log(
    'SPOTIFY_SMOKE_DEFERRED: Missing refresh token; non-interactive mode validated auth URL, PKCE wiring, and client credentials only.'
  );
  process.exit(0);
}

if (refreshPayload.status === 'refreshed' && allPlaybackNoActiveDevice) {
  if (mode === 'strict') {
    blocked('Spotify user token refresh succeeded, but no active Spotify playback device is available for command verification.');
  }
  console.log(
    'SPOTIFY_SMOKE_DEFERRED: User token refresh succeeded but no active playback device is available in non-interactive mode.'
  );
  process.exit(0);
}

fail(
  `Spotify smoke results were inconsistent (refresh=${refreshPayload.status}, playback=${playbackResults
    .map((result) => result.kind)
    .join(',')}).`
);
