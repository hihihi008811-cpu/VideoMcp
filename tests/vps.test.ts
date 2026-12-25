// The VPS acquisition policy: advice only, manual approval, rendering stays off.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app } from '../worker/src/app';
import { grantPurchased, reserve } from '../worker/src/lib/credits';
import { approveVps, recordExpense, recordReserve, revokeVps, vpsReport } from '../worker/src/lib/vps';
import { createTestDb } from './d1';

const unix = (date: string) => Date.parse(`${date}+07:00`) / 1000;
const NOW = unix('2026-12-24T12:00:00');
const WINDOW = ['2026-08', '2026-09', '2026-10', '2026-11'];

function setup() {
  const { sqlite, d1 } = createTestDb();
  const addUser = sqlite.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, password_salt, role, created_at,
       updated_at) VALUES (?, ?, 'x', '', '', ?, 1, 1)`,
  );
  const user = (id: string, role = 'user') => addUser.run(id, `${id}@x.test`, role);
  user('admin', 'admin');
  for (let i = 0; i < 40; i++) user(`c${i}`);

  let order = 0;
  function sale(userId: string, at: number, amount = 100_000) {
    order++;
    sqlite
      .prepare(
        `INSERT INTO payment_orders (id, user_id, payment_code, amount_vnd, credits, status,
           bank_transaction_id, created_at, expires_at, paid_at)
         VALUES (?, ?, ?, ?, 1, 'paid', ?, ?, ?, ?)`,
      )
      .run(`o${order}`, userId, `VMC${order}`, amount, `b${order}`, at, at, at);
  }
  const demand = (userId: string, day: string, minutes: number) =>
    sqlite
      .prepare(`INSERT INTO render_demand VALUES (?, ?, '720p', ?, 'web', 1)`)
      .run(userId, day, minutes);

  /** Four steady months with 25 customers, demand, expenses and a reserve. */
  async function healthy() {
    for (const month of WINDOW) {
      for (let i = 0; i < 25; i++) sale(`c${i}`, unix(`${month}-10T09:00:00`));
      for (let i = 0; i < 5; i++) demand(`c${i}`, `${month}-11`, 30);
      await recordExpense(d1, 'admin', { month, amountVnd: 300_000, note: '' }, NOW);
    }
    await recordReserve(d1, 'admin', 3_600_000, NOW);
  }

  const failing = async (at = NOW) =>
    (await vpsReport(d1, at)).checks.filter((check) => !check.passed).map((check) => check.id);

  return { sqlite, d1, sale, demand, healthy, failing };
}

test('one month with 40 customers is not enough', async () => {
  const t = setup();
  for (let i = 0; i < 40; i++) t.sale(`c${i}`, unix('2026-11-05T10:00:00'), 500_000);
  const report = await vpsReport(t.d1, NOW);
  assert.deepEqual(report.months.map((m) => m.month), WINDOW);
  assert.equal(report.current.month, '2026-12');
  assert.equal(report.recommended, false);
  assert.ok((await t.failing()).includes('average'));
  assert.ok((await t.failing()).includes('stable'));
  await assert.rejects(approveVps(t.d1, 'admin', '', NOW), { code: 'not_ready' });
});

test('steady demand only recommends; approval is manual and rendering stays off', async () => {
  const t = setup();
  await t.healthy();
  const report = await vpsReport(t.d1, NOW);
  assert.deepEqual(await t.failing(), []);
  assert.equal(report.recommended, true);
  assert.equal(report.months[0]!.revenueVnd, 2_500_000);
  assert.equal(report.months[1]!.returningCustomers, 25);
  assert.equal(report.decision, null);
  assert.equal(report.renderingEnabled, false);

  await approveVps(t.d1, 'admin', 'Checked the bank balance', NOW);
  const after = await vpsReport(t.d1, NOW);
  assert.equal(after.decision?.decision, 'approved');
  // Approving buys nothing, so there is still nothing to render on.
  assert.equal(after.renderingEnabled, false);
  await assert.rejects(approveVps(t.d1, 'admin', '', NOW), { code: 'already_approved' });
  await revokeVps(t.d1, 'admin', '', NOW + 1);
  assert.equal((await vpsReport(t.d1, NOW + 1)).decision?.decision, 'revoked');
});

test('each condition is checked on its own', async () => {
  const t = setup();
  await t.healthy();
  // Admin purchases and demand never count.
  t.sale('admin', unix('2026-11-20T10:00:00'), 9_000_000);
  t.demand('admin', '2026-11-20', 60);
  let report = await vpsReport(t.d1, NOW);
  assert.equal(report.months[3]!.payingCustomers, 25);
  assert.equal(report.months[3]!.renderMinutes, 150);

  await recordReserve(t.d1, 'admin', 3_599_999, NOW + 1);
  assert.deepEqual(await t.failing(NOW + 2), ['reserve']);
  // A figure older than 45 days no longer counts.
  t.sqlite.exec('DELETE FROM cash_reserves');
  await recordReserve(t.d1, 'admin', 3_600_000, NOW - 46 * 86_400);
  assert.deepEqual(await t.failing(), ['reserve']);
  await recordReserve(t.d1, 'admin', 3_600_000, NOW);

  await recordExpense(t.d1, 'admin', { month: '2026-10', amountVnd: 9_000_000, note: '' }, NOW);
  assert.deepEqual(await t.failing(), ['costs']);
  t.sqlite.exec(`DELETE FROM monthly_expenses WHERE month = '2026-10'`);
  report = await vpsReport(t.d1, NOW);
  assert.match(report.checks.find((c) => c.id === 'costs')!.detail, /2026-10/);
  await recordExpense(t.d1, 'admin', { month: '2026-10', amountVnd: 0, note: '' }, NOW);

  t.sqlite.exec(`DELETE FROM render_demand WHERE day LIKE '2026-09%'`);
  assert.deepEqual(await t.failing(), ['demand']);
});

test('the month boundary follows Vietnam time', async () => {
  const t = setup();
  t.sale('c1', unix('2026-10-31T23:59:59'));
  t.sale('c2', unix('2026-11-01T00:00:00'));
  const { months } = await vpsReport(t.d1, NOW);
  assert.equal(months[2]!.payingCustomers, 1);
  assert.equal(months[3]!.payingCustomers, 1);
});

test('nothing can switch rendering on or hold Credits for it without approval', async () => {
  const t = setup();
  assert.throws(
    () => t.sqlite.exec(`UPDATE app_settings SET value = 1 WHERE key = 'rendering_enabled'`),
    /recorded VPS approval/,
  );
  assert.throws(
    () => t.sqlite.exec(`INSERT OR REPLACE INTO app_settings VALUES ('rendering_enabled', 1)`),
    /recorded VPS approval/,
  );
  await grantPurchased(t.d1, 'c1', 500, 'ref-1', NOW);
  const request = { userId: 'c1', operation: 'render_720p', credits: 30, source: 'web' } as const;
  await assert.rejects(reserve(t.d1, { ...request, idempotencyKey: 'k1' }, NOW), {
    code: 'rendering_disabled',
  });
  assert.throws(
    () =>
      t.sqlite.exec(
        `INSERT INTO credit_reservations (id, user_id, daily_amount, purchased_amount, daily_date,
           status, idempotency_key, created_at, operation, source)
         VALUES ('r', 'c1', 0, 30, '2026-12-24', 'held', 'k2', 1, 'render_720p', 'web')`,
      ),
    /rendering_disabled/,
  );
  await revokeVps(t.d1, 'admin', '', NOW);
  assert.throws(() => t.sqlite.exec('DELETE FROM vps_decisions'), /append only/);
});

test('the dashboard exists only for admins', async () => {
  const { sqlite, d1 } = createTestDb();
  const env = { DB: d1, AUTH_PEPPER: 'p'.repeat(40) };
  const origin = 'https://videomcp.test';
  const send = (method: string, path: string, cookie = '', body?: unknown) =>
    app.request(
      `${origin}${path}`,
      {
        method,
        headers: { cookie, origin, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
  const registered = await send('POST', '/api/auth/register', '', {
    email: 'boss@example.com',
    clientKey: 'a'.repeat(43),
    displayName: 'Boss',
  });
  const cookie = registered.headers.get('set-cookie')!.split(';')[0]!;

  assert.equal((await send('GET', '/api/admin/vps')).status, 401);
  assert.equal((await send('GET', '/api/admin/vps', cookie)).status, 404);
  assert.equal((await send('POST', '/api/admin/vps/approve', cookie, { confirm: true })).status, 404);
  sqlite.exec(`UPDATE users SET role = 'admin'`);
  assert.equal((await send('GET', '/api/admin/vps', cookie)).status, 200);
  assert.equal((await send('PUT', '/api/admin/vps/cost', cookie, { amountVnd: 5 })).status, 400);
  assert.equal(
    (await send('PUT', '/api/admin/vps/expense', cookie, { month: '2999-01', amountVnd: 1 })).status,
    400,
  );
  assert.equal(
    (await send('POST', '/api/admin/vps/approve', cookie, { confirm: true })).status,
    409,
  );
});

test('a render request is recorded once per day and costs nothing', async () => {
  const { sqlite, d1 } = createTestDb();
  const env = { DB: d1, AUTH_PEPPER: 'p'.repeat(40) };
  const origin = 'https://videomcp.test';
  const send = (path: string, cookie: string, body: unknown) =>
    app.request(
      `${origin}${path}`,
      {
        method: 'POST',
        headers: { cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
  const registered = await send('/api/auth/register', '', {
    email: 'lan@example.com',
    clientKey: 'a'.repeat(43),
    displayName: 'Lan',
  });
  const cookie = registered.headers.get('set-cookie')!.split(';')[0]!;
  for (const minutes of [5, 9]) {
    const response = await send('/api/render-requests', cookie, { resolution: '720p', minutes });
    assert.equal(response.status, 200);
  }
  const tooLong = await send('/api/render-requests', cookie, { resolution: '720p', minutes: 61 });
  assert.equal(tooLong.status, 400);
  const rows = sqlite.prepare('SELECT minutes FROM render_demand').all();
  assert.deepEqual(rows.map((row) => row.minutes), [9]);
  const ledger = sqlite.prepare(`SELECT COUNT(*) AS n FROM credit_ledger WHERE entry_type = 'reserve'`);
  assert.equal(ledger.get()!.n, 0);
});
