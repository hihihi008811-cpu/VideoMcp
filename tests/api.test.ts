import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app } from '../worker/src/app';
import { cleanup } from '../worker/src/lib/cleanup';
import { createTestDb } from './d1';

const ORIGIN = 'https://videomcp.test';
const PEPPER = 'p'.repeat(40);
const KEY = 'a'.repeat(43);
const OTHER_KEY = 'b'.repeat(43);

function setup(extra: Record<string, string> = {}) {
  const db = createTestDb();
  const env = { DB: db.d1, AUTH_PEPPER: PEPPER, ...extra };

  async function call(
    method: string,
    path: string,
    options: { body?: unknown; cookie?: string; origin?: string; ip?: string } = {},
  ) {
    const headers: Record<string, string> = { 'cf-connecting-ip': options.ip ?? '203.0.113.1' };
    if (method !== 'GET') headers.origin = options.origin ?? ORIGIN;
    if (options.cookie) headers.cookie = options.cookie;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const response = await app.request(
      `${ORIGIN}${path}`,
      {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      },
      env,
    );
    const data: any = await response.json();
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    return { status: response.status, data, cookie, response };
  }

  async function register(email: string, ip?: string) {
    const result = await call('POST', '/api/auth/register', {
      body: { email, clientKey: KEY, displayName: 'Lan' },
      ip,
    });
    assert.equal(result.status, 201);
    return result.cookie;
  }

  return { ...db, call, register };
}

test('health reports database and secret configuration', async () => {
  const { call } = setup();
  assert.deepEqual((await call('GET', '/api/health')).data, {
    ok: true,
    database: true,
    authConfigured: true,
  });
});

test('registration is refused until AUTH_PEPPER is set', async () => {
  const { call } = setup({ AUTH_PEPPER: 'short' });
  const result = await call('POST', '/api/auth/register', {
    body: { email: 'a@example.com', clientKey: KEY, displayName: 'A' },
  });
  assert.equal(result.status, 503);
});

test('register sets a protected cookie and stores no raw secrets', async () => {
  const { call, sqlite } = setup();
  const result = await call('POST', '/api/auth/register', {
    body: { email: '  Lan@Example.com ', clientKey: KEY, displayName: 'Lan' },
  });
  assert.equal(result.status, 201);
  assert.equal(result.data.user.email, 'lan@example.com');
  const header = result.response.headers.get('set-cookie')!;
  for (const part of ['__Host-vm_session=', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
    assert.ok(header.includes(part), `cookie lacks ${part}`);
  }
  const stored = JSON.stringify([
    sqlite.prepare('SELECT * FROM users').all(),
    sqlite.prepare('SELECT * FROM sessions').all(),
  ]);
  assert.ok(!stored.includes(KEY));
  assert.ok(!stored.includes(result.cookie.split('=')[1]!));
  assert.equal((await call('GET', '/api/auth/me', { cookie: result.cookie })).status, 200);
});

test('duplicate email is rejected', async () => {
  const { call, register } = setup();
  await register('a@example.com');
  const again = await call('POST', '/api/auth/register', {
    body: { email: 'A@example.com', clientKey: KEY, displayName: 'B' },
  });
  assert.equal(again.status, 409);
});

test('invite code is enforced when configured', async () => {
  const { call } = setup({ INVITE_CODE: 'mango-42' });
  const body = { email: 'a@example.com', clientKey: KEY, displayName: 'A' };
  assert.equal((await call('POST', '/api/auth/register', { body })).status, 403);
  const ok = await call('POST', '/api/auth/register', {
    body: { ...body, inviteCode: 'mango-42' },
  });
  assert.equal(ok.status, 201);
});

test('requests from another origin are blocked', async () => {
  const { call } = setup();
  const result = await call('POST', '/api/auth/register', {
    body: { email: 'a@example.com', clientKey: KEY, displayName: 'A' },
    origin: 'https://evil.example',
  });
  assert.equal(result.status, 403);
});

test('oversized bodies are rejected', async () => {
  const { call } = setup();
  const result = await call('POST', '/api/auth/login', { body: { pad: 'x'.repeat(20_000) } });
  assert.equal(result.status, 413);
});

test('login checks the key, hides which part failed, and is rate limited', async () => {
  const { call, register } = setup();
  await register('a@example.com');
  const login = (email: string, clientKey: string) =>
    call('POST', '/api/auth/login', { body: { email, clientKey } });

  assert.equal((await login('a@example.com', KEY)).status, 200);
  const wrong = await login('a@example.com', OTHER_KEY);
  const unknown = await login('nobody@example.com', KEY);
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.data, unknown.data);

  let last = 0;
  for (let i = 0; i < 10; i++) last = (await login('a@example.com', OTHER_KEY)).status;
  assert.equal(last, 429);
});

test('logout and expiry both end a session', async () => {
  const { call, register, sqlite, d1 } = setup();
  const first = await register('a@example.com');
  await call('POST', '/api/auth/logout', { cookie: first });
  assert.equal((await call('GET', '/api/auth/me', { cookie: first })).status, 401);

  const second = await register('b@example.com');
  sqlite.exec('UPDATE sessions SET expires_at = 1');
  assert.equal((await call('GET', '/api/auth/me', { cookie: second })).status, 401);
  await cleanup(d1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n, 0);
});

test('projects: create, rename, delete, and isolation between users', async () => {
  const { call, register } = setup();
  const lan = await register('lan@example.com');
  const minh = await register('minh@example.com', '203.0.113.2');

  const created = await call('POST', '/api/projects', {
    cookie: lan,
    body: { name: 'Tết video', aspectRatio: '9:16' },
  });
  assert.equal(created.status, 201);
  const id = created.data.project.id;

  assert.equal((await call('GET', '/api/projects', { cookie: minh })).data.projects.length, 0);
  assert.equal((await call('GET', `/api/projects/${id}`, { cookie: minh })).status, 404);
  const theft = await call('PATCH', `/api/projects/${id}`, { cookie: minh, body: { name: 'x' } });
  assert.equal(theft.status, 404);
  assert.equal((await call('DELETE', `/api/projects/${id}`, { cookie: minh })).status, 404);

  const renamed = await call('PATCH', `/api/projects/${id}`, {
    cookie: lan,
    body: { name: 'Tết 2027' },
  });
  assert.equal(renamed.data.project.name, 'Tết 2027');
  assert.equal(renamed.data.project.version, 2);

  const bad = await call('POST', '/api/projects', {
    cookie: lan,
    body: { name: 'x', aspectRatio: '2:1' },
  });
  assert.equal(bad.status, 400);
  assert.equal((await call('DELETE', `/api/projects/${id}`, { cookie: lan })).status, 200);
  assert.equal((await call('GET', '/api/projects')).status, 401);
});

test('changing the password signs out other sessions', async () => {
  const { call, register } = setup();
  const first = await register('a@example.com');
  const second = (
    await call('POST', '/api/auth/login', { body: { email: 'a@example.com', clientKey: KEY } })
  ).cookie;

  const wrong = await call('POST', '/api/account/password', {
    cookie: first,
    body: { currentClientKey: OTHER_KEY, newClientKey: OTHER_KEY },
  });
  assert.equal(wrong.status, 403);

  const changed = await call('POST', '/api/account/password', {
    cookie: first,
    body: { currentClientKey: KEY, newClientKey: OTHER_KEY },
  });
  assert.equal(changed.status, 200);
  assert.equal((await call('GET', '/api/auth/me', { cookie: second })).status, 401);
  assert.equal((await call('GET', '/api/auth/me', { cookie: changed.cookie })).status, 200);
});

test('account deletion removes personal data but keeps the credit ledger', async () => {
  const { call, register, sqlite } = setup();
  const cookie = await register('a@example.com');
  await call('POST', '/api/projects', { cookie, body: { name: 'P', aspectRatio: '1:1' } });
  const userId = sqlite.prepare('SELECT id FROM users').get()!.id as string;
  sqlite
    .prepare(
      `INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
         idempotency_key, created_at) VALUES ('l1', ?, 'purchased', 5, 5, 'purchase', 'k1', 1)`,
    )
    .run(userId);

  const result = await call('DELETE', '/api/account', {
    cookie,
    body: { clientKey: KEY, confirm: 'DELETE' },
  });
  assert.equal(result.status, 200);
  const user = sqlite.prepare('SELECT * FROM users').get()!;
  assert.equal(user.status, 'deleted');
  assert.ok(!JSON.stringify(user).includes('a@example.com'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM projects').get()!.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM credit_ledger').get()!.n, 1);
  const login = await call('POST', '/api/auth/login', {
    body: { email: 'a@example.com', clientKey: KEY },
  });
  assert.equal(login.status, 401);
});

test('the wallet API shows balances, estimates, limits and history', async () => {
  const { call, register, sqlite } = setup();
  assert.equal((await call('GET', '/api/credits')).status, 401);
  const cookie = await register('a@example.com');

  const { wallet } = (await call('GET', '/api/credits', { cookie })).data;
  assert.equal(wallet.daily, 100);
  assert.equal(wallet.purchased, 0);
  assert.ok(wallet.resetsInSeconds >= 1 && wallet.resetsInSeconds <= 86_400);
  assert.equal((await call('GET', '/api/credits/rates', { cookie })).data.rates.length, 13);

  const quote = await call('POST', '/api/credits/estimate', {
    cookie,
    body: { items: [{ operation: 'tts', quantity: 2000 }, { operation: 'cut' }] },
  });
  assert.equal(quote.data.estimate.total, 40);
  for (const items of [[], [null], [{ operation: 'tts', quantity: '9' }], 'x']) {
    const bad = await call('POST', '/api/credits/estimate', { cookie, body: { items } });
    assert.equal(bad.status, 400);
  }

  const set = await call('PATCH', '/api/credits/limit', { cookie, body: { limit: 40 } });
  assert.equal(set.data.wallet.spendingLimit, 40);
  for (const limit of [-1, 1.5, '5', undefined]) {
    const bad = await call('PATCH', '/api/credits/limit', { cookie, body: { limit } });
    assert.equal(bad.status, 400);
  }

  const history = (await call('GET', '/api/credits/history', { cookie })).data;
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].type, 'daily_reset');
  assert.equal(history.next, null);
  assert.equal((await call('GET', '/api/credits/history?before=x', { cookie })).status, 400);
  assert.deepEqual((await call('GET', '/api/credits/usage', { cookie })).data.entries, []);

  // History is private and paged.
  const userId = sqlite.prepare('SELECT id FROM users').get()!.id as string;
  for (let i = 0; i < 35; i++) {
    sqlite
      .prepare(
        `INSERT INTO usage_logs (id, user_id, source, action, credits, created_at)
         VALUES (?, ?, 'web', 'cut', 1, 1)`,
      )
      .run(`log-${i}`, userId);
  }
  const first = (await call('GET', '/api/credits/usage', { cookie })).data;
  assert.equal(first.entries.length, 30);
  assert.equal(first.entries[0].label, 'Fast cut, no re-encoding');
  const rest = (await call('GET', `/api/credits/usage?before=${first.next}`, { cookie })).data;
  assert.equal(rest.entries.length, 5);
  assert.equal(rest.next, null);
  const other = await register('b@example.com', '203.0.113.9');
  assert.equal((await call('GET', '/api/credits/usage', { cookie: other })).data.entries.length, 0);
});

test('there is no endpoint for users to add or refund Credits', async () => {
  const { call, register } = setup();
  const cookie = await register('a@example.com');
  for (const path of ['reserve', 'capture', 'release', 'grant']) {
    const result = await call('POST', `/api/credits/${path}`, { cookie, body: { credits: 100 } });
    assert.equal(result.status, 404);
  }
});

test('deleting and registering again does not refill today’s Credits', async () => {
  const { call, register } = setup();
  const cookie = await register('a@example.com');
  await call('GET', '/api/credits', { cookie });
  await call('DELETE', '/api/account', { cookie, body: { clientKey: KEY, confirm: 'DELETE' } });

  const again = await register('a@example.com');
  assert.equal((await call('GET', '/api/credits', { cookie: again })).data.wallet.daily, 0);
  const other = await register('b@example.com', '203.0.113.9');
  assert.equal((await call('GET', '/api/credits', { cookie: other })).data.wallet.daily, 100);
});

test('one network cannot lock another person out of signing in', async () => {
  const t = setup();
  await t.register('a@example.com');
  const login = (clientKey: string, ip: string) =>
    t.call('POST', '/api/auth/login', { body: { email: 'a@example.com', clientKey }, ip });
  let last = 0;
  for (let i = 0; i < 15; i++) last = (await login(OTHER_KEY, '198.51.100.9')).status;
  assert.equal(last, 429);
  assert.equal((await login(KEY, '203.0.113.50')).status, 200);
});
