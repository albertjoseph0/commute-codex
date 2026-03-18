const fs = require('node:fs');
const path = require('node:path');
const { RealtimeClientSecretResponseSchema } = require(path.resolve(
  __dirname,
  '../packages/contracts/dist/index.js'
));

const responseFile = process.argv[2];
if (!responseFile) {
  console.error('Usage: node scripts/validate-realtime-client-secret.cjs <response-file>');
  process.exit(1);
}

const raw = fs.readFileSync(responseFile, 'utf8');
const payload = JSON.parse(raw);
const parsed = RealtimeClientSecretResponseSchema.parse(payload);

if (parsed.clientSecret.value.length < 8) {
  console.error('Expected a token-like client secret value.');
  process.exit(1);
}

const nowSeconds = Math.floor(Date.now() / 1000);
if (parsed.clientSecret.expiresAt <= nowSeconds) {
  console.error('Expected client secret expiry to be in the future.');
  process.exit(1);
}

console.log(`Validated realtime client secret response for model ${parsed.model}.`);
