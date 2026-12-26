// Top-up orders and the one place that turns a paid order into Credits.
//
// Today an admin decides (approveOrder / rejectOrder). The SePay webhook calls the same
// approveOrder, so switching it on later needs no change to billing.
import type { AdminOrder, Order, Review } from '../../../shared/payments';
import type { Env } from '../env';
import { purchaseStatements } from './credits';
import { ApiError, now } from './http';
import { PAYMENT_PREFIX, qrUrl, transferContent, type Transaction } from './sepay';

const ORDER_MINUTES = 30;
const MAX_OPEN_ORDERS = 5;
const MAX_AMOUNT = 1_000_000_000;

export function paymentConfig(env: Env) {
  const account = env.PAY_ACCOUNT || env.SEPAY_ACCOUNT;
  const bank = env.PAY_BANK || env.SEPAY_BANK;
  if (!account || !bank) return null;
  return { account, bank, accountName: env.PAY_ACCOUNT_NAME || env.SEPAY_ACCOUNT_NAME || '' };
}

/** Automatic crediting is off unless it is switched on explicitly. */
export function webhookConfig(env: Env) {
  const config = paymentConfig(env);
  const secret = env.SEPAY_WEBHOOK_SECRET;
  if (!config || !secret || env.SEPAY_AUTO_CREDIT !== 'on') return null;
  return { ...config, secret };
}

interface OrderRow {
  id: string;
  code: string;
  amountVnd: number;
  credits: number;
  status: 'pending' | 'paid' | 'rejected';
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  rejectReason: string | null;
}

const ORDER = `id, payment_code AS code, amount_vnd AS amountVnd, credits, status,
  created_at AS createdAt, expires_at AS expiresAt, claimed_at AS claimedAt,
  (SELECT note FROM payment_reviews r WHERE r.id = review_id AND r.decision = 'rejected')
    AS rejectReason`;

function toOrder(env: Env, row: OrderRow, at: number): Order {
  const config = paymentConfig(env);
  const content = config ? transferContent(config.bank, row.code) : '';
  const status =
    row.status !== 'pending'
      ? row.status
      : row.claimedAt !== null
        ? 'review'
        : row.expiresAt <= at
          ? 'expired'
          : 'pending';
  return {
    id: row.id,
    code: row.code,
    amountVnd: row.amountVnd,
    credits: row.credits,
    createdAt: row.createdAt,
    status,
    rejectReason: row.rejectReason,
    transfer:
      config && row.status === 'pending'
        ? {
            bank: config.bank,
            account: config.account,
            accountName: config.accountName,
            content,
            qrUrl: qrUrl(config.bank, config.account, row.amountVnd, content),
          }
        : null,
  };
}

function paymentCode(): string {
  const digits = crypto.getRandomValues(new Uint8Array(10));
  return PAYMENT_PREFIX + Array.from(digits, (byte) => byte % 10).join('');
}

export async function createOrder(env: Env, userId: string, packageId: unknown, at = now()) {
  if (!paymentConfig(env)) {
    throw new ApiError(503, 'not_configured', 'Top-up is not set up on this site yet.');
  }
  const pack = await env.DB.prepare(
    'SELECT amount_vnd AS amountVnd, credits FROM credit_packages WHERE id = ?1 AND active = 1',
  )
    .bind(typeof packageId === 'string' ? packageId : '')
    .first<{ amountVnd: number; credits: number }>();
  if (!pack) throw new ApiError(400, 'unknown_package', 'Choose one of the listed packages.');

  // The open-order limit is inside the insert so parallel requests cannot exceed it.
  const row = await env.DB.prepare(
    `INSERT INTO payment_orders (id, user_id, payment_code, amount_vnd, credits, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
     WHERE (SELECT COUNT(*) FROM payment_orders
              WHERE user_id = ?2 AND status = 'pending'
                AND (expires_at > ?6 OR claimed_at IS NOT NULL)) < ?8
     RETURNING ${ORDER}`,
  )
    .bind(
      crypto.randomUUID(),
      userId,
      paymentCode(),
      pack.amountVnd,
      pack.credits,
      at,
      at + ORDER_MINUTES * 60,
      MAX_OPEN_ORDERS,
    )
    .first<OrderRow>();
  if (!row) {
    throw new ApiError(
      409,
      'too_many_orders',
      'You have 5 open top-ups. Wait for them to be checked, or 30 minutes.',
    );
  }
  return toOrder(env, row, at);
}

export async function listOrders(env: Env, userId: string, at = now()): Promise<Order[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${ORDER} FROM payment_orders WHERE user_id = ?1 ORDER BY rowid DESC LIMIT 50`,
  )
    .bind(userId)
    .all<OrderRow>();
  return results.map((row) => toOrder(env, row, at));
}

export async function getOrder(env: Env, userId: string, id: string, at = now()): Promise<Order> {
  const row = await env.DB.prepare(
    `SELECT ${ORDER} FROM payment_orders WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(id, userId)
    .first<OrderRow>();
  if (!row) throw new ApiError(404, 'not_found', 'Order not found.');
  return toOrder(env, row, at);
}

/** The buyer says they have paid. It only moves the order up the admin's list. */
export async function claimOrder(env: Env, userId: string, id: string, at = now()) {
  await env.DB.prepare(
    `UPDATE payment_orders SET claimed_at = ?1
     WHERE id = ?2 AND user_id = ?3 AND status = 'pending' AND claimed_at IS NULL`,
  )
    .bind(at, id, userId)
    .run();
  return getOrder(env, userId, id, at);
}

/** Bank transaction codes are compared without spaces or case. */
export function cleanReference(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const reference = value.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9._\-/]{4,64}$/.test(reference) ? reference : null;
}

const cleanNote = (value: unknown) =>
  typeof value === 'string' ? value.trim().slice(0, 300) : '';

export interface Approval {
  orderId: string;
  source: 'admin' | 'sepay';
  adminId: string | null;
  receivedVnd: unknown;
  bankReference: unknown;
  bankTransactionId?: number;
  note?: unknown;
}

/**
 * Marks an order paid and adds its Credits, all in one transaction. An order can be paid
 * once, and a bank transaction code can pay once.
 */
export async function approveOrder(db: D1Database, input: Approval, at = now()): Promise<void> {
  const reference = cleanReference(input.bankReference);
  if (!reference) {
    throw new ApiError(
      400,
      'invalid_reference',
      'Enter the bank transaction code (4 to 64 letters or digits).',
    );
  }
  const received = input.receivedVnd;
  if (
    typeof received !== 'number' ||
    !Number.isInteger(received) ||
    received < 1 ||
    received > MAX_AMOUNT
  ) {
    throw new ApiError(400, 'invalid_amount', 'Enter the amount received, in whole VND.');
  }

  const order = await db
    .prepare(
      `SELECT o.user_id AS userId, o.amount_vnd AS amountVnd, o.credits, o.status,
         u.status AS account
       FROM payment_orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?1`,
    )
    .bind(input.orderId)
    .first<{
      userId: string;
      amountVnd: number;
      credits: number;
      status: string;
      account: string;
    }>();
  if (!order) throw new ApiError(404, 'not_found', 'Order not found.');
  if (order.status === 'paid') {
    throw new ApiError(409, 'already_paid', 'This order was already approved.');
  }
  if (order.account !== 'active') {
    throw new ApiError(409, 'account_closed', 'The account that made this order is closed.');
  }
  if (received < order.amountVnd) {
    throw new ApiError(
      409,
      'amount_too_low',
      'Less money arrived than the order asks for. Reject it instead.',
    );
  }

  const reviewId = crypto.randomUUID();
  const grant = purchaseStatements(
    db,
    order.userId,
    order.credits,
    `order:${input.orderId}`,
    at,
    reviewId,
  );
  try {
    await db.batch([
      // The only statement that makes an order paid.
      db
        .prepare(
          `UPDATE payment_orders SET status = 'paid', paid_at = ?1, bank_reference = ?2,
             received_vnd = ?3, bank_transaction_id = ?4, review_id = ?5
           WHERE id = ?6 AND status <> 'paid' AND (?7 = 'admin' OR status = 'pending')
             AND EXISTS (SELECT 1 FROM users u WHERE u.id = user_id AND u.status = 'active')`,
        )
        .bind(
          at,
          reference,
          received,
          input.bankTransactionId ?? null,
          reviewId,
          input.orderId,
          input.source,
        ),
      db
        .prepare(
          `INSERT INTO payment_reviews (id, order_id, decision, source, admin_id, received_vnd,
             bank_reference, note, created_at)
           SELECT ?1, id, 'approved', ?2, ?3, ?4, ?5, ?6, ?7
           FROM payment_orders WHERE id = ?8 AND review_id = ?1`,
        )
        .bind(
          reviewId,
          input.source,
          input.adminId,
          received,
          reference,
          cleanNote(input.note),
          at,
          input.orderId,
        ),
      ...grant.statements,
      // A paying account also qualifies for Daily Credits from its next daily reset.
      db
        .prepare(
          `UPDATE users SET daily_eligible = 1
           WHERE id = ?1 AND EXISTS (SELECT 1 FROM payment_reviews WHERE id = ?2)`,
        )
        .bind(order.userId, reviewId),
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed: payment_orders\.bank_/.test(String(error))) {
      throw new ApiError(
        409,
        'duplicate_reference',
        'That bank transaction already paid for another order.',
      );
    }
    throw error;
  }
  const done = await db
    .prepare('SELECT 1 FROM payment_reviews WHERE id = ?1')
    .bind(reviewId)
    .first();
  if (!done) throw new ApiError(409, 'already_paid', 'This order was already approved.');
}

export async function rejectOrder(
  db: D1Database,
  orderId: string,
  adminId: string,
  reason: unknown,
  at = now(),
): Promise<void> {
  const note = cleanNote(reason);
  if (!note) throw new ApiError(400, 'reason_required', 'Say why. The buyer sees this.');
  const reviewId = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `UPDATE payment_orders SET status = 'rejected', review_id = ?1
         WHERE id = ?2 AND status = 'pending'`,
      )
      .bind(reviewId, orderId),
    db
      .prepare(
        `INSERT INTO payment_reviews (id, order_id, decision, source, admin_id, note, created_at)
         SELECT ?1, id, 'rejected', 'admin', ?2, ?3, ?4
         FROM payment_orders WHERE id = ?5 AND review_id = ?1`,
      )
      .bind(reviewId, adminId, note, at, orderId),
  ]);
  const done = await db
    .prepare('SELECT 1 FROM payment_reviews WHERE id = ?1')
    .bind(reviewId)
    .first();
  if (!done) throw new ApiError(409, 'not_pending', 'Only a waiting order can be rejected.');
}

const ADMIN_ORDER = `o.id, o.payment_code AS code, o.amount_vnd AS amountVnd, o.credits, o.status,
  o.created_at AS createdAt, o.claimed_at AS claimedAt, u.email,
  u.status = 'active' AS accountActive`;

/**
 * Orders waiting for a decision, those the buyer marked as paid first. With a code, any
 * order with that code, whatever its status.
 */
export async function adminOrders(db: D1Database, code?: string): Promise<AdminOrder[]> {
  const wanted = code?.replace(/\s+/g, '').toUpperCase().slice(0, 30) ?? '';
  const statement = wanted
    ? db
        .prepare(
          `SELECT ${ADMIN_ORDER} FROM payment_orders o JOIN users u ON u.id = o.user_id
           WHERE instr(o.payment_code, ?1) > 0 ORDER BY o.created_at DESC LIMIT 20`,
        )
        .bind(wanted)
    : db.prepare(
        `SELECT ${ADMIN_ORDER} FROM payment_orders o JOIN users u ON u.id = o.user_id
         WHERE o.status = 'pending'
         ORDER BY o.claimed_at IS NULL, o.claimed_at, o.created_at DESC LIMIT 100`,
      );
  return (await statement.all<AdminOrder>()).results;
}

export async function reviewHistory(db: D1Database): Promise<Review[]> {
  const { results } = await db
    .prepare(
      `SELECT r.id, o.payment_code AS code, u.email, r.decision, r.source, a.email AS adminEmail,
         o.amount_vnd AS amountVnd, r.received_vnd AS receivedVnd,
         r.bank_reference AS bankReference, r.note, r.created_at AS createdAt
       FROM payment_reviews r
       JOIN payment_orders o ON o.id = r.order_id
       JOIN users u ON u.id = o.user_id
       LEFT JOIN users a ON a.id = r.admin_id
       ORDER BY r.rowid DESC LIMIT 100`,
    )
    .all<Review>();
  return results;
}

/**
 * Applies one verified incoming transfer from the webhook. Every step is safe to repeat,
 * so when anything fails SePay's retry finishes the job without crediting twice.
 */
export async function applyTransfer(db: D1Database, tx: Transaction, at = now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bank_transactions (sepay_id, amount_vnd, content, reference, outcome, received_at)
       VALUES (?1, ?2, ?3, ?4, 'no_order', ?5) ON CONFLICT (sepay_id) DO NOTHING`,
    )
    .bind(tx.id, tx.amount, tx.content, tx.reference, at)
    .run();
  if (!tx.code) return;

  const find = () =>
    db
      .prepare(
        `SELECT id, amount_vnd AS amountVnd, bank_transaction_id AS paidBy, status
         FROM payment_orders WHERE payment_code = ?1`,
      )
      .bind(tx.code)
      .first<{ id: string; amountVnd: number; paidBy: number | null; status: string }>();

  const order = await find();
  if (!order) return;

  let outcome = tx.amount > order.amountVnd ? 'overpaid' : 'credited';
  // An admin's rejection stands: money for a rejected order waits for that admin.
  if (order.status === 'rejected') outcome = 'no_order';
  // paidBy === tx.id: an earlier delivery of this same transfer already did the work.
  else if (order.paidBy !== tx.id) {
    try {
      await approveOrder(
        db,
        {
          orderId: order.id,
          source: 'sepay',
          adminId: null,
          receivedVnd: tx.amount,
          bankReference: cleanReference(tx.reference) ?? `SEPAY-${tx.id}`,
          bankTransactionId: tx.id,
        },
        at,
      );
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // A parallel delivery of this transfer may have won the race.
      if ((await find())?.paidBy !== tx.id) {
        outcome =
          error.code === 'account_closed'
            ? 'account_closed'
            : error.code === 'already_paid' || error.code === 'duplicate_reference'
              ? 'already_paid'
              : 'wrong_amount';
      }
    }
  }
  await db
    .prepare('UPDATE bank_transactions SET order_id = ?1, outcome = ?2 WHERE sepay_id = ?3')
    .bind(order.id, outcome, tx.id)
    .run();
}
