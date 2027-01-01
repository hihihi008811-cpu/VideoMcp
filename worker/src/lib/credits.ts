// The Credit engine. The website uses it now; MCP tools and render jobs will too.
//
// D1 has no interactive transactions, but batch() is one transaction. Every change
// below is a single batch whose statements check their own conditions, so there is
// no gap between "is there enough?" and "take it". The pattern is: write the record,
// then move balances only if that record is in the state this call expects.
//
// Invariant: for each user and bucket, the ledger amounts add up to the balance.

import { priceFor, type Estimate, type Rate, type Wallet } from '../../../shared/credits';
import { ApiError, now } from './http';
import { secondsUntilReset, vietnamDay } from './vietnamTime';

const NEW_ID = 'lower(hex(randomblob(16)))';

export interface Reservation {
  id: string;
  operation: string;
  jobId: string | null;
  dailyAmount: number;
  purchasedAmount: number;
  status: 'held' | 'captured' | 'released';
}

const RESERVATION = `id, operation, job_id AS jobId, daily_amount AS dailyAmount,
  purchased_amount AS purchasedAmount, status`;

/**
 * Creates the wallet if needed and applies the daily reset once per Vietnam day.
 * Put these first in every batch that reads or moves balances.
 */
function resetStatements(db: D1Database, userId: string, at: number): D1PreparedStatement[] {
  const day = vietnamDay(at);
  return [
    db
      .prepare(
        `INSERT INTO credit_wallets (user_id, daily_balance, daily_date, purchased_balance, updated_at)
         VALUES (?1, 0, '', 0, ?2) ON CONFLICT (user_id) DO NOTHING`,
      )
      .bind(userId, at),
    db
      .prepare(
        `INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
           reference_type, reference_id, idempotency_key, created_at)
         SELECT ${NEW_ID}, w.user_id, 'daily', s.value * u.daily_eligible - w.daily_balance,
           s.value * u.daily_eligible, 'daily_reset',
           'day', ?2, 'daily_reset:' || w.user_id || ':' || ?2, ?3
         FROM credit_wallets w JOIN users u ON u.id = w.user_id
           JOIN app_settings s ON s.key = 'daily_credits'
         WHERE w.user_id = ?1 AND w.daily_date < ?2
           AND w.daily_balance <> s.value * u.daily_eligible`,
      )
      .bind(userId, day, at),
    db
      .prepare(
        `UPDATE credit_wallets
         SET daily_balance = (SELECT value FROM app_settings WHERE key = 'daily_credits')
               * (SELECT daily_eligible FROM users WHERE id = ?1),
             daily_date = ?2, version = version + 1, updated_at = ?3
         WHERE user_id = ?1 AND daily_date < ?2`,
      )
      .bind(userId, day, at),
  ];
}

export async function getWallet(db: D1Database, userId: string, at = now()): Promise<Wallet> {
  await db.batch(resetStatements(db, userId, at));
  const row = await db
    .prepare(
      `SELECT w.daily_balance AS daily, w.purchased_balance AS purchased,
         w.spending_limit_daily AS spendingLimit,
         (SELECT value FROM app_settings WHERE key = 'daily_credits') AS dailyAllowance,
         (SELECT daily_eligible FROM users WHERE id = w.user_id) AS eligible,
         MAX(0, (SELECT value FROM app_settings WHERE key = 'daily_free_budget') -
           (SELECT COALESCE(SUM(daily_amount), 0) FROM credit_reservations
              WHERE daily_date = w.daily_date AND status <> 'released')) AS freeLeft,
         (SELECT COALESCE(SUM(r.daily_amount + r.purchased_amount), 0)
            FROM credit_reservations r
            WHERE r.user_id = w.user_id AND r.daily_date = w.daily_date
              AND r.status <> 'released') AS spentToday
       FROM credit_wallets w WHERE w.user_id = ?1`,
    )
    .bind(userId)
    .first<Omit<Wallet, 'resetsInSeconds'>>();
  if (!row) throw new Error('wallet missing after reset');
  return { ...row, resetsInSeconds: secondsUntilReset(at) };
}

export async function renderingEnabled(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare(`SELECT value FROM app_settings WHERE key = 'rendering_enabled'`)
    .first<{ value: number }>();
  return row?.value === 1;
}

export async function getRates(db: D1Database): Promise<Rate[]> {
  const { results } = await db
    .prepare(
      `SELECT operation, label, credits, unit, daily_allowed AS dailyAllowed,
              needs_server AS needsServer
       FROM credit_rates ORDER BY position`,
    )
    .all<Rate>();
  return results;
}

export async function estimate(
  db: D1Database,
  userId: string,
  items: { operation: string; quantity?: number }[],
  at = now(),
): Promise<Estimate> {
  const rates = new Map((await getRates(db)).map((rate) => [rate.operation, rate]));
  const lines = items.map(({ operation, quantity }) => {
    const rate = rates.get(operation);
    if (!rate) throw new ApiError(400, 'unknown_operation', `No price for "${operation}".`);
    if (rate.unit !== 'job' && quantity === undefined) {
      throw new ApiError(400, 'invalid_quantity', `${rate.label} needs a quantity.`);
    }
    try {
      return { operation, label: rate.label, credits: priceFor(rate, quantity) };
    } catch {
      throw new ApiError(400, 'invalid_quantity', `The quantity for ${rate.label} is not valid.`);
    }
  });
  const total = lines.reduce((sum, line) => sum + line.credits, 0);
  const wallet = await getWallet(db, userId, at);
  const dailyPayable = lines.reduce(
    (sum, line) => sum + (rates.get(line.operation)!.dailyAllowed ? line.credits : 0),
    0,
  );
  const fromDaily = Math.min(wallet.daily, wallet.freeLeft, dailyPayable);
  const serverMissing =
    lines.some((line) => rates.get(line.operation)!.needsServer) && !(await renderingEnabled(db));
  const overLimit =
    total > 0 && wallet.spendingLimit !== null && wallet.spentToday + total > wallet.spendingLimit;
  return {
    lines,
    total,
    fromDaily,
    fromPurchased: total - fromDaily,
    blockedBy: serverMissing
      ? 'rendering_disabled'
      : total > wallet.daily + wallet.purchased
        ? 'insufficient_credits'
        : total - fromDaily > wallet.purchased
          ? 'needs_purchased'
          : overLimit
          ? 'spending_limit'
          : null,
  };
}

export interface ReserveRequest {
  userId: string;
  operation: string;
  /** A price the server calculated. Never take this from the client. */
  credits: number;
  idempotencyKey: string;
  source: 'web' | 'mcp' | 'system';
  jobId?: string;
}

/**
 * Holds Credits for a job, Daily first where the operation allows it and the day's free
 * budget has room. Repeating a call with the same key returns
 * the first reservation with created=false: the caller must then not start the job again.
 */
export async function reserve(
  db: D1Database,
  request: ReserveRequest,
  at = now(),
): Promise<{ reservation: Reservation; created: boolean }> {
  const { userId, operation, credits, idempotencyKey, source, jobId = null } = request;
  if (!Number.isInteger(credits) || credits < 0) throw new RangeError('invalid credit amount');
  // The database enforces this too; checking first gives a clear message.
  const needsServer = await db
    .prepare('SELECT needs_server AS needsServer FROM credit_rates WHERE operation = ?1')
    .bind(operation)
    .first<{ needsServer: number }>();
  if (needsServer?.needsServer && !(await renderingEnabled(db))) {
    throw new ApiError(409, 'rendering_disabled', 'Video rendering is not available yet.');
  }
  const id = crypto.randomUUID();

  const takeFrom = (bucket: 'daily' | 'purchased') =>
    db
      .prepare(
        `INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
           reference_type, reference_id, idempotency_key, created_at)
         SELECT ${NEW_ID}, r.user_id, '${bucket}', -r.${bucket}_amount,
           w.${bucket}_balance - r.${bucket}_amount, 'reserve', 'reservation', r.id,
           'reserve:${bucket}:' || r.id, ?2
         FROM credit_reservations r JOIN credit_wallets w ON w.user_id = r.user_id
         WHERE r.id = ?1 AND r.${bucket}_amount > 0`,
      )
      .bind(id, at);

  await db.batch([
    ...resetStatements(db, userId, at),
    db
      .prepare(
        `INSERT INTO credit_reservations (id, user_id, job_id, daily_amount, purchased_amount,
           daily_date, status, idempotency_key, created_at, operation, source)
         SELECT ?1, w.user_id, ?2, d.daily, ?3 - d.daily, w.daily_date, 'held', ?4, ?5, ?6, ?7
         FROM credit_wallets w
         JOIN (SELECT MIN(
                 ?3,
                 (SELECT daily_balance FROM credit_wallets WHERE user_id = ?8)
                   * COALESCE((SELECT daily_allowed FROM credit_rates WHERE operation = ?6), 0),
                 MAX(0, (SELECT value FROM app_settings WHERE key = 'daily_free_budget') -
                   (SELECT COALESCE(SUM(daily_amount), 0) FROM credit_reservations
                      WHERE daily_date = (SELECT daily_date FROM credit_wallets WHERE user_id = ?8)
                        AND status <> 'released'))
               ) AS daily) d
         WHERE w.user_id = ?8
           AND w.purchased_balance >= ?3 - d.daily
           AND (?3 = 0 OR w.spending_limit_daily IS NULL OR ?3 + (
                 SELECT COALESCE(SUM(daily_amount + purchased_amount), 0) FROM credit_reservations
                 WHERE user_id = ?8 AND daily_date = w.daily_date AND status <> 'released'
               ) <= w.spending_limit_daily)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING`,
      )
      .bind(id, jobId, credits, idempotencyKey, at, operation, source, userId),
    takeFrom('daily'),
    takeFrom('purchased'),
    db
      .prepare(
        `UPDATE credit_wallets SET
           daily_balance = daily_balance -
             COALESCE((SELECT daily_amount FROM credit_reservations WHERE id = ?1), 0),
           purchased_balance = purchased_balance -
             COALESCE((SELECT purchased_amount FROM credit_reservations WHERE id = ?1), 0),
           version = version + 1, updated_at = ?2
         WHERE user_id = ?3`,
      )
      .bind(id, at, userId),
  ]);

  const reservation = await db
    .prepare(
      `SELECT ${RESERVATION} FROM credit_reservations WHERE user_id = ?1 AND idempotency_key = ?2`,
    )
    .bind(userId, idempotencyKey)
    .first<Reservation>();

  if (!reservation) {
    const wallet = await getWallet(db, userId, at);
    const allowed = (await getRates(db)).find((rate) => rate.operation === operation)?.dailyAllowed;
    const daily = allowed ? Math.min(wallet.daily, wallet.freeLeft) : 0;
    if (daily + wallet.purchased < credits) {
      throw new ApiError(402, 'insufficient_credits', 'Not enough Credits that can pay for this.');
    }
    throw new ApiError(409, 'spending_limit', 'This would pass your daily spending limit.');
  }

  const created = reservation.id === id;
  if (!created) {
    const sameRequest =
      reservation.operation === operation &&
      reservation.jobId === jobId &&
      reservation.dailyAmount + reservation.purchasedAmount === credits;
    if (!sameRequest) {
      throw new ApiError(409, 'idempotency_conflict', 'This key was used for a different request.');
    }
    if (reservation.status === 'released') {
      throw new ApiError(409, 'reservation_released', 'That attempt was refunded. Use a new key.');
    }
  }
  return { reservation, created };
}

async function reservationStatus(db: D1Database, userId: string, id: string) {
  const row = await db
    .prepare('SELECT status FROM credit_reservations WHERE id = ?1 AND user_id = ?2')
    .bind(id, userId)
    .first<{ status: Reservation['status'] }>();
  if (!row) throw new ApiError(404, 'not_found', 'Reservation not found.');
  return row.status;
}

/** Makes a hold final after the job succeeded. Safe to repeat. */
export async function capture(
  db: D1Database,
  userId: string,
  reservationId: string,
  at = now(),
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO usage_logs (id, user_id, source, action, job_id, credits, created_at)
         SELECT ${NEW_ID}, user_id, source, operation, job_id, daily_amount + purchased_amount, ?3
         FROM credit_reservations WHERE id = ?1 AND user_id = ?2 AND status = 'held'`,
      )
      .bind(reservationId, userId, at),
    db
      .prepare(
        `UPDATE credit_reservations SET status = 'captured', settled_at = ?3
         WHERE id = ?1 AND user_id = ?2 AND status = 'held'`,
      )
      .bind(reservationId, userId, at),
  ]);
  if ((await reservationStatus(db, userId, reservationId)) !== 'captured') {
    throw new ApiError(409, 'already_released', 'This reservation was already refunded.');
  }
}

/**
 * Refunds a hold after a failure or cancellation. Safe to repeat. Daily Credits
 * from an earlier day are not returned, because unused Daily Credits never carry over.
 */
export async function release(
  db: D1Database,
  userId: string,
  reservationId: string,
  at = now(),
): Promise<void> {
  const HELD = `r.id = ?1 AND r.user_id = ?2 AND r.status = 'held'`;

  const giveBack = (bucket: 'daily' | 'purchased') =>
    db
      .prepare(
        `INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
           reference_type, reference_id, idempotency_key, created_at)
         SELECT ${NEW_ID}, r.user_id, '${bucket}', r.${bucket}_amount,
           w.${bucket}_balance + r.${bucket}_amount, 'release', 'reservation', r.id,
           'release:${bucket}:' || r.id, ?3
         FROM credit_reservations r JOIN credit_wallets w ON w.user_id = r.user_id
         WHERE ${HELD} AND r.${bucket}_amount > 0
           ${bucket === 'daily' ? 'AND r.daily_date = w.daily_date' : ''}`,
      )
      .bind(reservationId, userId, at);

  await db.batch([
    ...resetStatements(db, userId, at),
    giveBack('daily'),
    giveBack('purchased'),
    db
      .prepare(
        `UPDATE credit_wallets SET
           daily_balance = daily_balance + COALESCE((SELECT r.daily_amount FROM credit_reservations r
             WHERE ${HELD} AND r.daily_date = credit_wallets.daily_date), 0),
           purchased_balance = purchased_balance + COALESCE((SELECT r.purchased_amount
             FROM credit_reservations r WHERE ${HELD}), 0),
           version = version + 1, updated_at = ?3
         WHERE user_id = ?2`,
      )
      .bind(reservationId, userId, at),
    db
      .prepare(
        `UPDATE credit_reservations SET status = 'released', settled_at = ?3
         WHERE id = ?1 AND user_id = ?2 AND status = 'held'`,
      )
      .bind(reservationId, userId, at),
  ]);
  if ((await reservationStatus(db, userId, reservationId)) !== 'released') {
    throw new ApiError(409, 'already_captured', 'This reservation was already charged.');
  }
}

/**
 * The batch statements that add bought Credits once per reference. `reviewId` ties them
 * to a payment decision made earlier in the same batch: without it, nothing is added.
 */
export function purchaseStatements(
  db: D1Database,
  userId: string,
  credits: number,
  reference: string,
  at: number,
  reviewId: string | null = null,
): { entryId: string; statements: D1PreparedStatement[] } {
  if (!Number.isInteger(credits) || credits <= 0) throw new RangeError('invalid credit amount');
  const entryId = crypto.randomUUID();
  const statements = [
    ...resetStatements(db, userId, at),
    db
      .prepare(
        `INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
           reference_type, reference_id, idempotency_key, created_at)
         SELECT ?1, user_id, 'purchased', ?3, purchased_balance + ?3, 'purchase', 'payment', ?4,
           'purchase:' || ?4, ?5
         FROM credit_wallets WHERE user_id = ?2
           AND (?6 IS NULL OR EXISTS (SELECT 1 FROM payment_reviews WHERE id = ?6))
         ON CONFLICT (idempotency_key) DO NOTHING`,
      )
      .bind(entryId, userId, credits, reference, at, reviewId),
    db
      .prepare(
        `UPDATE credit_wallets
         SET purchased_balance = purchased_balance + ?3, version = version + 1, updated_at = ?4
         WHERE user_id = ?2 AND EXISTS (SELECT 1 FROM credit_ledger WHERE id = ?1)`,
      )
      .bind(entryId, userId, credits, at),
  ];
  return { entryId, statements };
}

/** An admin's correction to bought Credits, once per request. It never goes below zero. */
export function adjustStatements(
  db: D1Database,
  userId: string,
  amount: number,
  requestId: string,
  at: number,
): { entryId: string; key: string; statements: D1PreparedStatement[] } {
  const entryId = crypto.randomUUID();
  const key = `adjust:${requestId}`;
  const statements = [
    ...resetStatements(db, userId, at),
    db
      .prepare(
        `INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
           reference_type, reference_id, idempotency_key, created_at)
         SELECT ?1, user_id, 'purchased', ?3, purchased_balance + ?3, 'adjustment', 'admin', ?4,
           ?5, ?6
         FROM credit_wallets WHERE user_id = ?2 AND purchased_balance + ?3 >= 0
         ON CONFLICT (idempotency_key) DO NOTHING`,
      )
      .bind(entryId, userId, amount, requestId, key, at),
    db
      .prepare(
        `UPDATE credit_wallets
         SET purchased_balance = purchased_balance + ?3, version = version + 1, updated_at = ?4
         WHERE user_id = ?2 AND EXISTS (SELECT 1 FROM credit_ledger WHERE id = ?1)`,
      )
      .bind(entryId, userId, amount, at),
  ];
  return { entryId, key, statements };
}

/** Adds bought Credits once per payment reference. Payments go through lib/payments.ts. */
export async function grantPurchased(
  db: D1Database,
  userId: string,
  credits: number,
  reference: string,
  at = now(),
): Promise<{ added: boolean }> {
  const { entryId, statements } = purchaseStatements(db, userId, credits, reference, at);
  await db.batch(statements);
  const added = await db.prepare('SELECT 1 FROM credit_ledger WHERE id = ?1').bind(entryId).first();
  return { added: Boolean(added) };
}

export async function setSpendingLimit(
  db: D1Database,
  userId: string,
  limit: number | null,
  at = now(),
): Promise<void> {
  await db.batch([
    ...resetStatements(db, userId, at),
    db
      .prepare(
        'UPDATE credit_wallets SET spending_limit_daily = ?2, updated_at = ?3 WHERE user_id = ?1',
      )
      .bind(userId, limit, at),
  ]);
}
