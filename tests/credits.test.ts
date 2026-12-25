import assert from 'node:assert/strict';
import { test } from 'node:test';
import { priceFor } from '../shared/credits';
import {
  capture,
  estimate,
  getRates,
  getWallet,
  grantPurchased,
  release,
  reserve,
  setSpendingLimit,
} from '../worker/src/lib/credits';
import { secondsUntilReset, vietnamDay } from '../worker/src/lib/vietnamTime';
import { createTestDb, enableRendering } from './d1';

/** 2026-12-23 10:00 in Vietnam. */
const MORNING = Date.UTC(2026, 11, 23, 3, 0, 0) / 1000;
/** One second before and exactly at the next midnight in Vietnam. */
const LAST_SECOND = Date.UTC(2026, 11, 23, 16, 59, 59) / 1000;
const MIDNIGHT = LAST_SECOND + 1;

function setup() {
  const { sqlite, d1 } = createTestDb();
  enableRendering(sqlite);
  for (const id of ['u', 'v']) {
    sqlite.exec(`INSERT INTO users (id, email, display_name, password_hash, password_salt,
      created_at, updated_at) VALUES ('${id}', '${id}@example.com', 'U', 'h', 's', 1, 1)`);
  }
  let keys = 0;
  const hold = (credits: number, at = MORNING, key = `key-${++keys}`, userId = 'u') =>
    reserve(d1, { userId, operation: 'cut', credits, idempotencyKey: key, source: 'web' }, at);

  /** The ledger must always add up to the balances. */
  function checkBooks(userId = 'u') {
    const wallet = sqlite.prepare('SELECT * FROM credit_wallets WHERE user_id = ?').get(userId)!;
    for (const bucket of ['daily', 'purchased']) {
      const { total } = sqlite
        .prepare(
          'SELECT COALESCE(SUM(amount), 0) AS total FROM credit_ledger WHERE user_id = ? AND bucket = ?',
        )
        .get(userId, bucket)!;
      assert.equal(total, wallet[`${bucket}_balance`], `${bucket} ledger does not match balance`);
      assert.ok((total as number) >= 0);
    }
  }
  return { sqlite, d1, hold, checkBooks };
}

const balances = async (d1: D1Database, at = MORNING) => {
  const { daily, purchased } = await getWallet(d1, 'u', at);
  return [daily, purchased];
};

const rejects = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: any) => error.code === code);

test('the day changes at midnight in Vietnam', () => {
  assert.equal(vietnamDay(LAST_SECOND), '2026-12-23');
  assert.equal(vietnamDay(MIDNIGHT), '2026-12-24');
  assert.equal(secondsUntilReset(LAST_SECOND), 1);
  assert.equal(secondsUntilReset(MIDNIGHT), 86_400);
});

test('prices are proportional and rounded up per operation', async () => {
  const { d1 } = setup();
  const rates = new Map((await getRates(d1)).map((rate) => [rate.operation, rate]));
  const price = (operation: string, quantity?: number) => priceFor(rates.get(operation)!, quantity);
  assert.equal(price('metadata'), 0);
  assert.equal(price('keyframes', 60), 2);
  assert.equal(price('transcription', 60), 6);
  assert.equal(price('transcription', 90), 9);
  assert.equal(price('transcription', 1), 1);
  assert.equal(price('tts', 1000), 15);
  assert.equal(price('tts', 1001), 16);
  assert.equal(price('render_1080p', 61), 61);
  assert.throws(() => price('tts', 0), RangeError);
  assert.throws(() => price('tts', 2.5), RangeError);
});

test('100 Daily Credits are granted once a day and never accumulate', async () => {
  const { d1, sqlite, hold, checkBooks } = setup();
  assert.deepEqual(await balances(d1), [100, 0]);
  assert.deepEqual(await balances(d1), [100, 0]);
  await hold(30);
  assert.deepEqual(await balances(d1, LAST_SECOND), [70, 0]);
  assert.deepEqual(await balances(d1, MIDNIGHT), [100, 0]);
  assert.deepEqual(await balances(d1, MIDNIGHT + 5 * 86_400), [100, 0]);
  const resets = sqlite
    .prepare("SELECT amount FROM credit_ledger WHERE entry_type = 'daily_reset' ORDER BY rowid")
    .all()
    .map((row) => row.amount);
  // The last day had nothing to top up, so it writes no entry.
  assert.deepEqual(resets, [100, 30]);
  checkBooks();
});

test('Daily Credits are used before purchased Credits', async () => {
  const { d1, hold, checkBooks } = setup();
  await grantPurchased(d1, 'u', 500, 'order-1', MORNING);
  const { reservation } = await hold(130);
  assert.equal(reservation.dailyAmount, 100);
  assert.equal(reservation.purchasedAmount, 30);
  assert.deepEqual(await balances(d1), [0, 470]);
  assert.deepEqual(await balances(d1, MIDNIGHT), [100, 470]);
  checkBooks();
});

test('a payment reference adds Credits only once', async () => {
  const { d1, checkBooks } = setup();
  assert.equal((await grantPurchased(d1, 'u', 1000, 'order-7', MORNING)).added, true);
  assert.equal((await grantPurchased(d1, 'u', 1000, 'order-7', MORNING)).added, false);
  assert.deepEqual(await balances(d1), [100, 1000]);
  checkBooks();
});

test('too few Credits changes nothing', async () => {
  const { d1, sqlite, hold, checkBooks } = setup();
  await rejects(hold(101), 'insufficient_credits');
  assert.deepEqual(await balances(d1), [100, 0]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM credit_reservations').get()!.n, 0);
  checkBooks();
});

test('the same key charges once and cannot be reused for something else', async () => {
  const { d1, hold, checkBooks } = setup();
  const first = await hold(10, MORNING, 'job-1');
  const second = await hold(10, MORNING, 'job-1');
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.reservation.id, first.reservation.id);
  assert.deepEqual(await balances(d1), [90, 0]);
  await rejects(hold(20, MORNING, 'job-1'), 'idempotency_conflict');
  await release(d1, 'u', first.reservation.id, MORNING);
  // A refunded key must not quietly allow a free run.
  await rejects(hold(10, MORNING, 'job-1'), 'reservation_released');
  // Keys belong to one user.
  assert.equal((await hold(10, MORNING, 'job-1', 'v')).created, true);
  checkBooks();
  checkBooks('v');
});

test('parallel requests cannot overspend', async () => {
  const { d1, hold, checkBooks } = setup();
  const results = await Promise.allSettled(Array.from({ length: 25 }, () => hold(9)));
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 11);
  assert.deepEqual(await balances(d1), [1, 0]);
  checkBooks();
});

test('release refunds once; a charge and a refund cannot both happen', async () => {
  const { d1, sqlite, hold, checkBooks } = setup();
  await grantPurchased(d1, 'u', 50, 'o', MORNING);
  const failed = (await hold(120)).reservation;
  await release(d1, 'u', failed.id, MORNING);
  await release(d1, 'u', failed.id, MORNING);
  assert.deepEqual(await balances(d1), [100, 50]);
  await rejects(capture(d1, 'u', failed.id, MORNING), 'already_released');

  const done = (await hold(5)).reservation;
  await capture(d1, 'u', done.id, MORNING);
  await capture(d1, 'u', done.id, MORNING);
  await rejects(release(d1, 'u', done.id, MORNING), 'already_captured');
  assert.deepEqual(await balances(d1), [95, 50]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM usage_logs').get()!.n, 1);
  checkBooks();
});

test('one user cannot settle another user’s reservation', async () => {
  const { d1, hold, checkBooks } = setup();
  const { reservation } = await hold(10);
  await rejects(release(d1, 'v', reservation.id, MORNING), 'not_found');
  await rejects(capture(d1, 'v', reservation.id, MORNING), 'not_found');
  assert.deepEqual(await balances(d1), [90, 0]);
  checkBooks();
});

test('a refund after midnight returns purchased Credits but not old Daily Credits', async () => {
  const { d1, hold, checkBooks } = setup();
  await grantPurchased(d1, 'u', 50, 'o', MORNING);
  const { reservation } = await hold(120, LAST_SECOND);
  await release(d1, 'u', reservation.id, MIDNIGHT);
  assert.deepEqual(await balances(d1, MIDNIGHT), [100, 50]);
  checkBooks();
});

test('the spending limit counts today only and ignores refunds', async () => {
  const { d1, hold, checkBooks } = setup();
  await setSpendingLimit(d1, 'u', 20, MORNING);
  const first = (await hold(15)).reservation;
  await rejects(hold(6), 'spending_limit');
  await release(d1, 'u', first.id, MORNING);
  await hold(20);
  assert.equal((await hold(0)).created, true);
  await rejects(hold(1), 'spending_limit');
  await hold(20, MIDNIGHT);
  await setSpendingLimit(d1, 'u', null, MIDNIGHT);
  await hold(60, MIDNIGHT);
  checkBooks();
});

test('estimates show the split and why a job is blocked', async () => {
  const { d1 } = setup();
  await grantPurchased(d1, 'u', 10, 'o', MORNING);
  const render = (seconds: number) =>
    estimate(d1, 'u', [{ operation: 'render_1080p', quantity: seconds }], MORNING);
  assert.equal((await render(60)).total, 60);
  const big = await render(105);
  assert.deepEqual([big.fromDaily, big.fromPurchased, big.blockedBy], [100, 5, null]);
  assert.equal((await render(120)).blockedBy, 'insufficient_credits');
  const paid = await estimate(d1, 'u', [{ operation: 'tts_premium', quantity: 1000 }], MORNING);
  assert.deepEqual([paid.fromDaily, paid.blockedBy], [0, 'needs_purchased']);
  await setSpendingLimit(d1, 'u', 3, MORNING);
  assert.equal((await render(60)).blockedBy, 'spending_limit');
  await rejects(estimate(d1, 'u', [{ operation: 'render_4k' }], MORNING), 'unknown_operation');
  await rejects(estimate(d1, 'u', [{ operation: 'tts' }], MORNING), 'invalid_quantity');
});

test('books stay balanced through thousands of random operations', async () => {
  const { d1, hold, checkBooks } = setup();
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const open: string[] = [];
  let at = MORNING;
  for (let step = 0; step < 3000; step++) {
    const choice = random(12);
    if (choice < 5) {
      const result = await hold(random(80), at).catch((error) => {
        assert.ok(['insufficient_credits', 'spending_limit'].includes(error.code), error.message);
        return null;
      });
      if (result) open.push(result.reservation.id);
    } else if (choice < 7 && open.length) {
      // Repeats and late settlements are deliberate.
      await release(d1, 'u', open[random(open.length)]!, at).catch((error) =>
        assert.equal(error.code, 'already_captured'),
      );
    } else if (choice < 9 && open.length) {
      await capture(d1, 'u', open[random(open.length)]!, at).catch((error) =>
        assert.equal(error.code, 'already_released'),
      );
    } else if (choice === 9) {
      await grantPurchased(d1, 'u', 1 + random(100), `r${random(200)}`, at);
    } else if (choice === 10) {
      await setSpendingLimit(d1, 'u', random(3) ? null : random(150), at);
    } else {
      at += random(20_000);
    }
    if (step % 100 === 0) checkBooks();
  }
  checkBooks();
});
