// Top-up orders and matching bank transfers to them.
import type { Order } from '../../../shared/payments';
import type { Env } from '../env';
import { grantPurchased } from './credits';
import { ApiError, now } from './http';
import { PAYMENT_PREFIX, qrUrl, transferContent, type Transaction } from './sepay';

const ORDER_MINUTES = 30;
const MAX_OPEN_ORDERS = 5;

export function paymentConfig(env: Env) {
  const { SEPAY_WEBHOOK_SECRET: secret, SEPAY_ACCOUNT: account, SEPAY_BANK: bank } = env;
  if (!secret || !account || !bank) return null;
  return { secret, account, bank, accountName: env.SEPAY_ACCOUNT_NAME ?? '' };
}

interface OrderRow {
  id: string;
  code: string;
  amountVnd: number;
  credits: number;
  status: 'pending' | 'paid';
  createdAt: number;
  expiresAt: number;
}

const ORDER = `id, payment_code AS code, amount_vnd AS amountVnd, credits, status,
  created_at AS createdAt, expires_at AS expiresAt`;

function toOrder(env: Env, row: OrderRow, at: number): Order {
  const config = paymentConfig(env);
  const content = config ? transferContent(config.bank, row.code) : '';
  return {
    id: row.id,
    amountVnd: row.amountVnd,
    credits: row.credits,
    createdAt: row.createdAt,
    status: row.status === 'pending' && row.expiresAt <= at ? 'expired' : row.status,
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
              WHERE user_id = ?2 AND status = 'pending' AND expires_at > ?6) < ?8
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
    throw new ApiError(409, 'too_many_orders', 'Finish an open top-up first, or wait 30 minutes.');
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

/**
 * Applies one verified incoming transfer. Every step is safe to repeat, so when
 * anything fails SePay's retry finishes the job without crediting twice.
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
        `SELECT o.id, o.user_id AS userId, o.amount_vnd AS amountVnd, o.credits, o.status,
           o.bank_transaction_id AS paidBy, u.status AS account
         FROM payment_orders o JOIN users u ON u.id = o.user_id WHERE o.payment_code = ?1`,
      )
      .bind(tx.code)
      .first<{
        id: string;
        userId: string;
        amountVnd: number;
        credits: number;
        status: string;
        paidBy: number | null;
        account: string;
      }>();

  const found = await find();
  if (!found) return;

  await db
    .prepare(
      `UPDATE payment_orders SET status = 'paid', bank_transaction_id = ?1, paid_at = ?2
       WHERE id = ?3 AND status = 'pending' AND amount_vnd <= ?4
         AND NOT EXISTS (SELECT 1 FROM payment_orders WHERE bank_transaction_id = ?1)
         AND EXISTS (SELECT 1 FROM users u WHERE u.id = user_id AND u.status = 'active')`,
    )
    .bind(tx.id, at, found.id, tx.amount)
    .run();

  const order = (await find())!;
  let outcome: string;
  if (order.paidBy === tx.id) {
    await grantPurchased(db, order.userId, order.credits, `sepay-order:${order.id}`, at);
    // A paying account also qualifies for Daily Credits from its next daily reset.
    await db.prepare('UPDATE users SET daily_eligible = 1 WHERE id = ?1').bind(order.userId).run();
    outcome = tx.amount > order.amountVnd ? 'overpaid' : 'credited';
  } else if (order.account !== 'active') {
    outcome = 'account_closed';
  } else if (order.status === 'paid') {
    outcome = 'already_paid';
  } else {
    outcome = 'wrong_amount';
  }
  await db
    .prepare('UPDATE bank_transactions SET order_id = ?1, outcome = ?2 WHERE sepay_id = ?3')
    .bind(order.id, outcome, tx.id)
    .run();
}
