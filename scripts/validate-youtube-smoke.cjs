const fs = require('node:fs');
const path = require('node:path');
const { YouTubeContentResponseSchema, YouTubeVideoContentItemSchema } = require(path.resolve(
  __dirname,
  '../packages/contracts/dist/index.js'
));

const [statusRaw, responseFile] = process.argv.slice(2);
if (!statusRaw || !responseFile) {
  console.error('Usage: node scripts/validate-youtube-smoke.cjs <status-code> <response-file>');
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

const statusCode = Number(statusRaw);
if (!Number.isInteger(statusCode) || statusCode <= 0) {
  fail(`YouTube smoke check returned an invalid HTTP status: ${statusRaw}`);
}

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

const payload = readJsonFile(responseFile);
if (statusCode === 503 && payload.reason === 'youtube-not-configured') {
  blocked('YOUTUBE_API_KEY is not configured on the backend.');
}

if (statusCode !== 200) {
  fail(`YouTube smoke check expected HTTP 200 but received ${statusCode}.`);
}

const parsed = YouTubeContentResponseSchema.parse(payload);
if (parsed.items.length === 0) {
  fail('Expected at least one normalized YouTube item.');
}

for (const rawItem of parsed.items) {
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

console.log(`Validated YouTube smoke response with ${parsed.items.length} normalized item(s).`);
