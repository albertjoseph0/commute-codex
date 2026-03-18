const fs = require('node:fs');
const path = require('node:path');
const { HealthResponseSchema } = require(path.resolve(__dirname, '../packages/contracts/dist/index.js'));

const responseFile = process.argv[2];
if (!responseFile) {
  console.error('Usage: node scripts/validate-health.cjs <response-file>');
  process.exit(1);
}

const raw = fs.readFileSync(responseFile, 'utf8');
const payload = JSON.parse(raw);
HealthResponseSchema.parse(payload);
console.log('Validated backend health response against shared contracts.');
