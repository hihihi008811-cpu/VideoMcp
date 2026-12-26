import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { app } from '../worker/src/app';
import { getWallet, reserve } from '../worker/src/lib/credits';
import { createTestDb, enableRendering } from './d1';

const ORIGIN = 'https://videomcp.test';
const SECRET = 'whsec_test_secret';
const ACCOUNT = '0123456789';

function setup(extra: Record<string, string> = {}) {
  const { sqlite, d1 } = createTestDb();
  enableRendering(sqlite);
  const env = {
    DB: d1,
    AUTH_PEPPER: 'p'.repeat(40),
    SEPAY_WEBHOOK_SECRET: SECRET,
    SEPAY_ACCOUNT: ACCOUNT,
    SEPAY_BANK: 'Vietcombank',
    SEPAY_AUTO_CREDIT: 'on',
    ...extra,
  };

  async function call(method: string, path: string, init: { body?: string; headers?: any } = {}) {
    const headers = { origin: ORIGIN, 'content-type': 'application/json', ...init.headers };
    const response = await app.request(ORIGIN + path, { method, headers, body: init.body }, env);
    return {
      status: response.status,
      data: (await response.json()) as any,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
    };
  }

  async function register(email = 'a@example.com', ip = '203.0.113.1') {
    const body = JSON.stringify({ email, clientKey: 'a'.repeat(43), displayName: 'Lan' });
    const result = await call('POST', '/api/auth/register', {
      body,
      headers: { 'cf-connecting-ip': ip },
    });
    assert.equal(result.status, 201);
    return { cookie: result.cookie, id: result.data.user.id as string };
  }

  async function order(cookie: string, packageId = 'p30') {
    return call('POST', '/api/payments/orders', {
      body: JSON.stringify({ packageId }),
      headers: { cookie },
    });
  }

  /** A delivery as SePay sends it: server to server, so no Origin header. */
  function webhook(
    payload: Record<string, unknown>,
    options: { secret?: string; age?: number; tamper?: boolean } = {},
  ) {
    const body = JSON.stringify({
      id: 1,
      transferType: 'in',
      transferAmount: 30000,
      accountNumber: ACCOUNT,
      content: '',
      referenceCode: 'FT1',
      ...payload,
    });
    const timestamp = String(Math.floor(Date.now() / 1000) - (options.age ?? 0));
    const signature = createHmac('sha256', options.secret ?? SECRET)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    return call('POST', '/api/webhooks/sepay', {
      body: options.tamper ? body.replace('30000', '90000') : body,
      headers: {
        origin: '',
        'x-sepay-signature': `sha256=${signature}`,
        'x-sepay-timestamp': timestamp,
      },
    });
  }

  const purchased = async (id: string) => (await getWallet(d1, id)).purchased;
  const outcomes = () =>
    sqlite
      .prepare('SELECT outcome FROM bank_transactions ORDER BY sepay_id')
      .all()
      .map((row) => row.outcome);

  return { sqlite, d1, env, call, register, order, webhook, purchased, outcomes };
}

test('an order gives transfer details with a unique payment code', async () => {
  const { register, order } = setup();
  const { cookie } = await register();
  const result = await order(cookie);
  assert.equal(result.status, 201);
  const { transfer, amountVnd, credits, status } = result.data.order;
  assert.deepEqual([amountVnd, credits, status], [30000, 3500, 'pending']);
  assert.match(transfer.content, /^VMC\d{10}$/);
  assert.ok(transfer.qrUrl.startsWith('https://vietqr.app/img?acc=0123456789&bank=Vietcombank'));
  assert.ok(transfer.qrUrl.includes(`amount=30000&des=${transfer.content}`));
  assert.equal((await order(cookie, 'p999')).status, 400);
});

test('VietinBank transfers carry the SEVQR marker', async () => {
  const { register, order } = setup({ SEPAY_BANK: 'VietinBank' });
  const { cookie } = await register();
  assert.match((await order(cookie)).data.order.transfer.content, /^SEVQR VMC\d{10}$/);
});

test('top-up is refused until a receiving account is configured', async () => {
  const { register, order, webhook } = setup({ SEPAY_ACCOUNT: '' });
  const { cookie } = await register();
  assert.equal((await order(cookie)).status, 503);
  assert.equal((await webhook({})).status, 503);
});

test('a signed transfer adds Credits exactly once', async () => {
  const { register, order, webhook, purchased, outcomes, call } = setup();
  const user = await register();
  const created = (await order(user.cookie)).data.order;
  // Banks often wrap the code in their own text.
  const payload = { id: 77, content: `MBVCB.123.${created.transfer.content.toLowerCase()} CT` };
  const first = await webhook(payload);
  assert.deepEqual([first.status, first.data], [200, { success: true }]);
  await webhook(payload);
  await Promise.all([webhook(payload), webhook(payload)]);
  assert.equal(await purchased(user.id), 3500);
  assert.deepEqual(outcomes(), ['credited']);
  const after = await call('GET', `/api/payments/orders/${created.id}`, {
    headers: { cookie: user.cookie },
  });
  assert.equal(after.data.order.status, 'paid');
  assert.equal(after.data.order.transfer, null);
});

test('forged, altered and old deliveries are rejected', async () => {
  const { register, order, webhook, purchased, outcomes } = setup();
  const user = await register();
  const content = (await order(user.cookie)).data.order.transfer.content;
  assert.equal((await webhook({ content }, { secret: 'guess' })).status, 401);
  assert.equal((await webhook({ content }, { tamper: true })).status, 401);
  assert.equal((await webhook({ content }, { age: 600 })).status, 401);
  assert.equal(await purchased(user.id), 0);
  assert.deepEqual(outcomes(), []);
});

test('transfers that cannot be matched are recorded, not credited', async () => {
  const { register, order, webhook, purchased, outcomes } = setup();
  const user = await register();
  const content = (await order(user.cookie)).data.order.transfer.content;
  await webhook({ id: 1, content: 'tien an trua' });
  await webhook({ id: 2, content, transferAmount: 29999 });
  await webhook({ id: 3, content, transferType: 'out' });
  await webhook({ id: 4, content, accountNumber: '999' });
  assert.equal(await purchased(user.id), 0);
  await webhook({ id: 5, content, transferAmount: 40000 });
  await webhook({ id: 6, content });
  assert.equal(await purchased(user.id), 3500);
  assert.deepEqual(outcomes(), ['no_order', 'wrong_amount', 'overpaid', 'already_paid']);
});

test('a retry finishes a payment that failed half way', async () => {
  const { register, order, webhook, purchased, sqlite } = setup();
  const user = await register();
  const content = (await order(user.cookie)).data.order.transfer.content;
  sqlite.exec(`CREATE TRIGGER fail_once BEFORE INSERT ON credit_ledger
    WHEN NEW.entry_type = 'purchase' BEGIN SELECT RAISE(ABORT, 'simulated outage'); END`);
  const log = console.error;
  console.error = () => {};
  assert.equal((await webhook({ content })).status, 500);
  console.error = log;
  sqlite.exec('DROP TRIGGER fail_once');
  assert.equal((await webhook({ content })).status, 200);
  assert.equal(await purchased(user.id), 3500);
});

test('orders are private and limited', async () => {
  const { register, order, call } = setup();
  const lan = await register();
  const minh = await register('m@example.com');
  const id = (await order(lan.cookie)).data.order.id;
  const peek = await call('GET', `/api/payments/orders/${id}`, {
    headers: { cookie: minh.cookie },
  });
  assert.equal(peek.status, 404);
  for (let i = 0; i < 4; i++) assert.equal((await order(lan.cookie)).status, 201);
  assert.equal((await order(lan.cookie)).status, 409);
});

test('only three accounts per network get Daily Credits until they pay', async () => {
  const { register, order, webhook, d1 } = setup();
  const users = [];
  for (let i = 0; i < 4; i++) users.push(await register(`u${i}@example.com`));
  const daily = async (id: string, at?: number) => (await getWallet(d1, id, at)).daily;
  assert.equal(await daily(users[2]!.id), 100);
  assert.equal(await daily(users[3]!.id), 0);
  assert.equal(await daily((await register('other@example.com', '198.51.100.7')).id), 100);

  const content = (await order(users[3]!.cookie)).data.order.transfer.content;
  await webhook({ content });
  assert.equal(await daily(users[3]!.id, Math.floor(Date.now() / 1000) + 86_400), 100);
});

test('the daily free budget caps what all users can spend for free', async () => {
  const { register, d1, sqlite } = setup();
  sqlite.exec("UPDATE app_settings SET value = 50 WHERE key = 'daily_free_budget'");
  const a = await register('a@example.com');
  const b = await register('b@example.com');
  const hold = (userId: string, credits: number, key: string) =>
    reserve(d1, { userId, operation: 'render_720p', credits, idempotencyKey: key, source: 'web' });

  assert.equal((await hold(a.id, 30, '1')).reservation.dailyAmount, 30);
  await assert.rejects(hold(b.id, 30, '2'), (error: any) => error.code === 'insufficient_credits');
  assert.equal((await hold(b.id, 20, '3')).reservation.dailyAmount, 20);
  assert.equal((await getWallet(d1, b.id)).freeLeft, 0);
});

test('commercial voices cannot be paid with free Credits', async () => {
  const { register, order, webhook, d1 } = setup();
  const user = await register();
  const hold = (key: string) =>
    reserve(d1, {
      userId: user.id,
      operation: 'tts_premium',
      credits: 45,
      idempotencyKey: key,
      source: 'web',
    });
  await assert.rejects(hold('1'), (error: any) => error.code === 'insufficient_credits');
  await webhook({ content: (await order(user.cookie)).data.order.transfer.content });
  const { reservation } = await hold('2');
  assert.deepEqual([reservation.dailyAmount, reservation.purchasedAmount], [0, 45]);
});
