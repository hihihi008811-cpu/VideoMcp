// Applies database migrations, then deploys. Used as the Cloudflare deploy command.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const PLACEHOLDER = '00000000-0000-0000-0000-000000000000';
const id = process.env.D1_DATABASE_ID?.trim();

if (!id || id === PLACEHOLDER || !/^[0-9a-f-]{36}$/i.test(id)) {
  console.error('Set the D1_DATABASE_ID build variable to your D1 database ID.');
  process.exit(1);
}

const config = readFileSync('wrangler.jsonc', 'utf8').replace(PLACEHOLDER, id);
writeFileSync('wrangler.deploy.jsonc', config);

const wrangler = (...args) =>
  execFileSync('npx', ['wrangler', ...args, '--config', 'wrangler.deploy.jsonc'], {
    stdio: 'inherit',
  });

wrangler('d1', 'migrations', 'apply', 'DB', '--remote');
wrangler('deploy');
