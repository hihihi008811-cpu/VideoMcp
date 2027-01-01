// Admin tools: who can use them, what they change, and what they record.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './media-setup';

const NEW_KEY = 'n'.repeat(43);
const uuid = () => crypto.randomUUID();

async function studio() {
  const t = await setup();
  const login = (clientKey: string) =>
    t.call('POST', '/api/auth/login', '', { email: 'user@example.com', clientKey });
  const act = (path: string, body: unknown = {}, id = t.user.id, cookie = t.admin.cookie) =>
    t.call('POST', `/api/admin/users/${id}/${path}`, cookie, body);
  const people = async (q = '') =>
    (await t.call('GET', `/api/admin/users?q=${encodeURIComponent(q)}`, t.admin.cookie)).data;
  const balance = () =>
    (t.sqlite.prepare('SELECT purchased_balance AS n FROM credit_wallets WHERE user_id = ?').get(t.user.id) as any)
      ?.n ?? 0;
  return { ...t, login, act, people, balance };
}

test('the user tools do not exist for anyone but an admin', async () => {
  const t = await studio();
  assert.equal((await t.call('GET', '/api/admin/users', t.user.cookie)).status, 404);
  for (const path of ['status', 'reset-link', 'credits']) {
    assert.equal((await t.act(path, {}, t.admin.id, t.user.cookie)).status, 404, path);
  }
  assert.equal((await t.call('GET', '/api/admin/users')).status, 401);
});

test('the list shows accounts and totals, and search finds by email', async () => {
  const t = await studio();
  const all = await t.people();
  assert.equal(all.overview.active, 2);
  assert.equal(all.users.length, 2);
  assert.deepEqual((await t.people('USER@')).users.map((u: any) => u.email), ['user@example.com']);
  assert.equal((await t.people('%')).users.length, 0);
});

test('Credits are changed through the ledger, once per request, never below zero', async () => {
  const t = await studio();
  const requestId = uuid();
  const add = { amount: 500, reason: 'wrong transfer refunded', requestId };
  assert.equal((await t.act('credits', add)).status, 200);
  assert.equal((await t.act('credits', add)).status, 200);
  assert.equal(t.balance(), 500);
  assert.equal((await t.act('credits', { ...add, amount: 5 })).data.error.code, 'reused');
  assert.equal((await t.act('credits', { amount: -501, reason: 'too much', requestId: uuid() })).data.error.code, 'low_balance');
  assert.equal((await t.act('credits', { amount: -200, reason: 'correction', requestId: uuid() })).status, 200);
  assert.equal(t.balance(), 300);

  const sum = t.sqlite
    .prepare("SELECT SUM(amount) AS n FROM credit_ledger WHERE user_id = ? AND bucket = 'purchased'")
    .get(t.user.id) as any;
  assert.equal(sum.n, 300);
  const { actions } = await t.people();
  assert.deepEqual(actions.map((a: any) => a.detail), ['-200: correction', '+500: wrong transfer refunded']);

  for (const bad of [{ amount: 0 }, { amount: 1.5 }, { amount: '5' }, { amount: 2_000_000 }, { reason: ' ' }, { requestId: 'x' }]) {
    const result = await t.act('credits', { amount: 1, reason: 'test', requestId: uuid(), ...bad });
    assert.equal(result.status, 400, JSON.stringify(bad));
  }
  assert.equal(t.balance(), 300);
});

test('a suspended person is signed out and cannot sign in until restored', async () => {
  const t = await studio();
  assert.equal((await t.act('status', { status: 'suspended', reason: 'abuse' })).status, 200);
  assert.equal((await t.call('GET', '/api/auth/me', t.user.cookie)).status, 401);
  assert.equal((await t.login('a'.repeat(43))).status, 401);
  assert.equal((await t.people()).overview.suspended, 1);
  assert.equal((await t.act('reset-link')).data.error.code, 'suspended');

  assert.equal((await t.act('status', { status: 'active', reason: 'resolved' })).status, 200);
  assert.equal((await t.call('GET', '/api/auth/me', t.user.cookie)).status, 401, 'old sessions stay ended');
  assert.equal((await t.login('a'.repeat(43))).status, 200);
  assert.deepEqual((await t.people()).actions.map((a: any) => a.action), ['restore', 'suspend']);
});

test('an admin account cannot be suspended or reset', async () => {
  const t = await studio();
  assert.equal((await t.act('status', { status: 'suspended', reason: 'oops' }, t.admin.id)).status, 403);
  assert.equal((await t.act('reset-link', {}, t.admin.id)).status, 403);
  assert.equal((await t.act('reset-link', {}, 'nobody')).status, 404);
});

test('a reset link sets a new password once', async () => {
  const t = await studio();
  const { data } = await t.act('reset-link');
  const token = data.url.split('#')[1];
  assert.match(data.url, /^https:\/\/videomcp\.test\/reset#/);
  const stored = t.sqlite.prepare('SELECT token_hash FROM password_resets').get() as any;
  assert.notEqual(stored.token_hash, token, 'only a hash is kept');

  const check = await t.call('POST', '/api/auth/reset/check', '', { token });
  assert.equal(check.data.email, 'user@example.com');
  const set = await t.call('POST', '/api/auth/reset', '', { token, clientKey: NEW_KEY });
  assert.equal(set.status, 200);
  assert.equal(set.cookie, '', 'no session is started');
  assert.equal((await t.call('GET', '/api/auth/me', t.user.cookie)).status, 401);
  assert.equal((await t.login('a'.repeat(43))).status, 401);
  assert.equal((await t.login(NEW_KEY)).status, 200);
  assert.deepEqual((await t.people()).actions.map((a: any) => a.action), ['reset_used', 'reset_link']);
  assert.equal((await t.call('POST', '/api/auth/reset', '', { token, clientKey: NEW_KEY })).status, 410);
  assert.equal((await t.call('POST', '/api/auth/reset/check', '', { token })).status, 410);
});

test('an old, replaced or expired reset link does not work', async () => {
  const t = await studio();
  const link = async () => (await t.act('reset-link')).data.url.split('#')[1] as string;
  const first = await link();
  const second = await link();
  const use = (token: string) => t.call('POST', '/api/auth/reset', '', { token, clientKey: NEW_KEY });
  assert.equal((await use(first)).status, 410);
  t.sqlite.exec('UPDATE password_resets SET expires_at = 1');
  assert.equal((await use(second)).status, 410);
  assert.equal((await use('short')).status, 410);
  assert.equal((await t.login('a'.repeat(43))).status, 200);
});
