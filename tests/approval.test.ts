// Manual top-ups: the buyer pays by QR, an admin checks the money and decides.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { app } from '../worker/src/app';
import { getWallet } from '../worker/src/lib/credits';
import { createTestDb } from './d1';

const ORIGIN = 'https://videomcp.test';
const SECRET = 'whsec_test_secret';
const ACCOUNT = '0123456789';

function setup(extra: Record<string, string> = {}) {
  const { sqlite, d1 } = createTestDb();
  const env = {
    DB: d1,
    AUTH_PEPPER: 'p'.repeat(40),
    PAY_ACCOUNT: ACCOUNT,
    PAY_BANK: 'Vietcombank',
    PAY_ACCOUNT_NAME: 'NGUYEN VAN A',
    ...extra,
  };

  async function call(method: string, path: string, cookie = '', body?: unknown, headers = {}) {
    const response = await app.request(
      ORIGIN + path,
      {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    );
    return {
      status: response.status,
      data: (await response.json()) as any,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
    };
  }

  async function register(email: string) {
    const result = await call('POST', '/api/auth/register', '', {
      email,
      clientKey: 'a'.repeat(43),
      displayName: 'Lan',
    });
    assert.equal(result.status, 201);
    return { cookie: result.cookie, id: result.data.user.id as string };
  }

  async function people() {
    const admin = await register('admin@example.com');
    sqlite.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.id);
    const buyer = await register('buyer@example.com');
    return { admin, buyer };
  }

  const order = async (cookie: string) =>
    (await call('POST', '/api/payments/orders', cookie, { packageId: 'p30' })).data.order;

  const approve = (cookie: string, id: string, changes: Record<string, unknown> = {}) =>
    call('POST', `/api/admin/payments/${id}/approve`, cookie, {
      confirm: true,
      receivedVnd: 30000,
      bankReference: 'FT26001',
      ...changes,
    });
  const reject = (cookie: string, id: string, reason: unknown) =>
    call('POST', `/api/admin/payments/${id}/reject`, cookie, { reason });

  const purchased = async (id: string) => (await getWallet(d1, id)).purchased;
  const reviews = () =>
    sqlite.prepare('SELECT order_id, decision, source FROM payment_reviews ORDER BY rowid').all();

  function webhook(payload: Record<string, unknown>) {
    const body = JSON.stringify({
      id: 1,
      transferType: 'in',
      transferAmount: 30000,
      accountNumber: ACCOUNT,
      content: '',
      referenceCode: 'FT26001',
      ...payload,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
    return call('POST', '/api/webhooks/sepay', '', body, {
      origin: '',
      'x-sepay-signature': `sha256=${signature}`,
      'x-sepay-timestamp': timestamp,
    });
  }

  return { sqlite, d1, call, register, people, order, approve, reject, purchased, reviews, webhook };
}

const AUTO = { SEPAY_AUTO_CREDIT: 'on', SEPAY_WEBHOOK_SECRET: SECRET };

test('saying "I have transferred" adds nothing and only marks the order for review', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  const first = await t.order(buyer.cookie);
  const second = await t.order(buyer.cookie);
  assert.match(first.code, /^VMC\d{10}$/);
  assert.notEqual(first.code, second.code);
  assert.equal(first.transfer.accountName, 'NGUYEN VAN A');

  const claimed = await t.call('POST', `/api/payments/orders/${second.id}/claim`, buyer.cookie, {});
  assert.equal(claimed.data.order.status, 'review');
  assert.equal(await t.purchased(buyer.id), 0);
  // Somebody else cannot claim it, or even see it.
  assert.equal(
    (await t.call('POST', `/api/payments/orders/${first.id}/claim`, admin.cookie, {})).status,
    404,
  );

  const queue = (await t.call('GET', '/api/admin/payments', admin.cookie)).data;
  assert.deepEqual(
    queue.orders.map((item: any) => item.code),
    [second.code, first.code],
  );
  const found = await t.call('GET', `/api/admin/payments?code=${first.code}`, admin.cookie);
  assert.equal(found.data.orders.length, 1);
});

test('only an admin can see or decide top-ups', async () => {
  const t = setup();
  const { buyer } = await t.people();
  const order = await t.order(buyer.cookie);
  for (const cookie of [buyer.cookie, '']) {
    const expected = cookie ? 404 : 401;
    assert.equal((await t.call('GET', '/api/admin/payments', cookie)).status, expected);
    assert.equal((await t.approve(cookie, order.id)).status, expected);
    assert.equal((await t.reject(cookie, order.id, 'no')).status, expected);
  }
  assert.equal(await t.purchased(buyer.id), 0);
});

test('approval needs a tick, a bank code and enough money, and adds Credits once', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  const order = await t.order(buyer.cookie);

  for (const [changes, code] of [
    [{ confirm: false }, 'not_confirmed'],
    [{ bankReference: ' ' }, 'invalid_reference'],
    [{ receivedVnd: '30000' }, 'invalid_amount'],
    [{ receivedVnd: 30000.5 }, 'invalid_amount'],
    [{ receivedVnd: 29999 }, 'amount_too_low'],
  ] as const) {
    assert.equal((await t.approve(admin.cookie, order.id, changes)).data.error.code, code);
  }
  assert.equal(await t.purchased(buyer.id), 0);

  const done = await t.approve(admin.cookie, order.id);
  assert.equal(done.status, 200);
  assert.equal(done.data.orders.length, 0);
  assert.equal(done.data.reviews[0].decision, 'approved');
  assert.equal(done.data.reviews[0].adminEmail, 'admin@example.com');
  assert.equal(done.data.reviews[0].bankReference, 'FT26001');
  assert.equal(await t.purchased(buyer.id), 3500);

  const again = await t.approve(admin.cookie, order.id, { bankReference: 'FT26002' });
  assert.equal(again.data.error.code, 'already_paid');
  assert.equal((await t.reject(admin.cookie, order.id, 'late')).status, 409);
  assert.equal(await t.purchased(buyer.id), 3500);
  assert.equal(t.reviews().length, 1);
});

test('one bank transaction code pays one order only', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  const first = await t.order(buyer.cookie);
  const second = await t.order(buyer.cookie);
  assert.equal((await t.approve(admin.cookie, first.id)).status, 200);
  for (const bankReference of ['FT26001', ' ft 26001 ']) {
    const copy = await t.approve(admin.cookie, second.id, { bankReference });
    assert.equal(copy.data.error.code, 'duplicate_reference');
  }
  assert.equal(await t.purchased(buyer.id), 3500);
  assert.equal(t.reviews().length, 1);
});

test('two approvals at the same moment add Credits once', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  const order = await t.order(buyer.cookie);
  const results = await Promise.all([
    t.approve(admin.cookie, order.id, { bankReference: 'FT1AAA' }),
    t.approve(admin.cookie, order.id, { bankReference: 'FT2BBB' }),
    t.approve(admin.cookie, order.id, { bankReference: 'FT1AAA' }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409, 409]);
  assert.equal(await t.purchased(buyer.id), 3500);
  assert.equal(t.reviews().length, 1);
});

test('a rejection needs a reason, adds nothing and can be corrected later', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  const order = await t.order(buyer.cookie);
  assert.equal((await t.reject(admin.cookie, order.id, '  ')).data.error.code, 'reason_required');
  assert.equal((await t.reject(admin.cookie, order.id, 'No money arrived')).status, 200);
  const seen = (await t.call('GET', `/api/payments/orders/${order.id}`, buyer.cookie)).data.order;
  assert.deepEqual(
    [seen.status, seen.rejectReason, seen.transfer],
    ['rejected', 'No money arrived', null],
  );
  assert.equal((await t.reject(admin.cookie, order.id, 'again')).data.error.code, 'not_pending');
  assert.equal(await t.purchased(buyer.id), 0);

  assert.equal((await t.approve(admin.cookie, order.id)).status, 200);
  assert.equal(await t.purchased(buyer.id), 3500);
  assert.deepEqual(
    t.reviews().map((row: any) => row.decision),
    ['rejected', 'approved'],
  );
});

test('the decision history cannot be changed or removed', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  await t.reject(admin.cookie, (await t.order(buyer.cookie)).id, 'test');
  assert.throws(() => t.sqlite.exec("UPDATE payment_reviews SET note = 'x'"), /append only/);
  assert.throws(() => t.sqlite.exec('DELETE FROM payment_reviews'), /append only/);
});

test('a closed account is not credited', async () => {
  const t = setup();
  const { admin, buyer } = await t.people();
  const order = await t.order(buyer.cookie);
  t.sqlite.prepare("UPDATE users SET status = 'deleted' WHERE id = ?").run(buyer.id);
  assert.equal((await t.approve(admin.cookie, order.id)).data.error.code, 'account_closed');
  assert.equal(t.reviews().length, 0);
});

test('the SePay webhook stays off until it is switched on', async () => {
  for (const extra of [{}, { SEPAY_WEBHOOK_SECRET: SECRET }, { SEPAY_AUTO_CREDIT: 'on' }]) {
    const t = setup(extra as Record<string, string>);
    const { buyer } = await t.people();
    const order = await t.order(buyer.cookie);
    assert.equal((await t.webhook({ content: order.code })).status, 503);
    assert.equal(await t.purchased(buyer.id), 0);
  }
});

test('the webhook and an admin cannot both pay the same order or transfer', async () => {
  const t = setup(AUTO);
  const { admin, buyer } = await t.people();
  const first = await t.order(buyer.cookie);
  const second = await t.order(buyer.cookie);

  assert.equal((await t.approve(admin.cookie, first.id)).status, 200);
  assert.equal((await t.webhook({ id: 1, content: first.code })).status, 200);
  // The same bank code arriving for another order.
  assert.equal((await t.webhook({ id: 2, content: second.code })).status, 200);
  assert.equal(await t.purchased(buyer.id), 3500);
  assert.deepEqual(
    t.sqlite
      .prepare('SELECT outcome FROM bank_transactions ORDER BY sepay_id')
      .all()
      .map((row) => row.outcome),
    ['already_paid', 'already_paid'],
  );

  assert.equal((await t.webhook({ id: 3, content: second.code, referenceCode: 'FT99' })).status, 200);
  const late = await t.approve(admin.cookie, second.id, { bankReference: 'FT99' });
  assert.equal(late.data.error.code, 'already_paid');
  assert.equal(await t.purchased(buyer.id), 7000);
  assert.deepEqual(
    t.reviews().map((row: any) => row.source),
    ['admin', 'sepay'],
  );
});

test('the webhook does not overrule a rejection', async () => {
  const t = setup(AUTO);
  const { admin, buyer } = await t.people();
  const order = await t.order(buyer.cookie);
  await t.reject(admin.cookie, order.id, 'Please send your receipt');
  assert.equal((await t.webhook({ content: order.code })).status, 200);
  assert.equal(await t.purchased(buyer.id), 0);
  const kept = t.sqlite.prepare('SELECT order_id, outcome FROM bank_transactions').get()!;
  assert.deepEqual([kept.order_id, kept.outcome], [order.id, 'no_order']);
  assert.equal((await t.approve(admin.cookie, order.id)).status, 200);
  assert.equal(await t.purchased(buyer.id), 3500);
});

test('the upgrade keeps existing orders', () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  const folder = new URL('../migrations/', import.meta.url);
  const run = (files: string[]) =>
    files.forEach((file) => sqlite.exec(readFileSync(new URL(file, folder), 'utf8')));
  const files = readdirSync(folder).sort();
  run(files.filter((file) => file < '0008'));
  sqlite.exec(`
    INSERT INTO users (id, email, display_name, password_hash, password_salt, created_at, updated_at)
      VALUES ('u', 'u@x.test', 'U', '', '', 1, 1);
    INSERT INTO payment_orders (id, user_id, payment_code, amount_vnd, credits, status,
      bank_transaction_id, created_at, expires_at, paid_at)
    VALUES ('a', 'u', 'VMC1', 30000, 3500, 'paid', 55, 1, 2, 3),
           ('b', 'u', 'VMC2', 10000, 1000, 'pending', NULL, 4, 5, NULL);
  `);
  run(files.filter((file) => file >= '0008'));
  const rows = sqlite
    .prepare(
      `SELECT id, status, bank_transaction_id AS tx, paid_at AS paidAt FROM payment_orders
       ORDER BY id`,
    )
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { id: 'a', status: 'paid', tx: 55, paidAt: 3 },
    { id: 'b', status: 'pending', tx: null, paidAt: null },
  ]);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
