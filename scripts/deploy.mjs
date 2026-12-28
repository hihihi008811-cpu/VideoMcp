// Applies database migrations, then deploys. Used as the Cloudflare deploy command.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const PLACEHOLDER = '00000000-0000-0000-0000-000000000000';
const id = process.env.D1_DATABASE_ID?.trim();

if (!id || id === PLACEHOLDER || !/^[0-9a-f-]{36}$/i.test(id)) {
  console.error('Set the D1_DATABASE_ID build variable to your D1 database ID.');
  process.exit(1);
}

// Optional: the R2 bucket for uploaded videos. Without it the site runs, uploads are off.
const bucket = process.env.R2_BUCKET?.trim();
if (bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
  console.error('R2_BUCKET must be a bucket name: small letters, digits and hyphens.');
  process.exit(1);
}
const template = readFileSync('wrangler.jsonc', 'utf8');
if (!template.includes('// R2_BINDING')) {
  console.error('wrangler.jsonc has lost its R2_BINDING line.');
  process.exit(1);
}
const config = template
  .replace(PLACEHOLDER, id)
  .replace(
    '// R2_BINDING',
    bucket ? `"r2_buckets": [{ "binding": "MEDIA", "bucket_name": "${bucket}" }],` : '',
  );
if (!bucket) console.log('R2_BUCKET is not set: video upload stays off.');
writeFileSync('wrangler.deploy.jsonc', config);

const wrangler = (...args) =>
  execFileSync('npx', ['wrangler', ...args, '--config', 'wrangler.deploy.jsonc'], {
    stdio: 'inherit',
  });

wrangler('d1', 'migrations', 'apply', 'DB', '--remote');
wrangler('deploy');
