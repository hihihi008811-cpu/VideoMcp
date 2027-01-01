// What an admin can do to an account. Every change is written to admin_actions in the same
// batch as the change, so nothing happens without a record.

import {
  MAX_ADJUSTMENT,
  REASON_MAX,
  REASON_MIN,
  RESET_MINUTES,
  type AdminAction,
  type AdminOverview,
  type AdminPeople,
  type AdminUser,
} from '../../../shared/admin';
import { adjustStatements } from './credits';
import { randomToken, sha256 } from './crypto';
import { ApiError, now } from './http';
import { endAccess } from './session';
import { vietnamDay } from './vietnamTime';

async function overview(db: D1Database, at: number): Promise<AdminOverview> {
  const monthStart = Date.parse(`${vietnamDay(at).slice(0, 7)}-01T00:00:00+07:00`) / 1000;
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE status = 'active') AS active,
         (SELECT COUNT(*) FROM users WHERE status = 'suspended') AS suspended,
         (SELECT COUNT(*) FROM users WHERE status <> 'deleted' AND created_at > ?1) AS newThisWeek,
         (SELECT COALESCE(SUM(purchased_balance), 0) FROM credit_wallets) AS purchasedHeld,
         (SELECT COUNT(*) FROM payment_orders
            WHERE status = 'pending' AND claimed_at IS NOT NULL) AS paymentsWaiting,
         (SELECT COALESCE(SUM(COALESCE(received_vnd, amount_vnd)), 0) FROM payment_orders
            WHERE status = 'paid' AND paid_at >= ?2) AS vndThisMonth`,
    )
    .bind(at - 7 * 86_400, monthStart)
    .first<AdminOverview>();
  return row!;
}

/** The newest 50 accounts, or those whose email or name contains the search text. */
async function users(db: D1Database, query: string): Promise<AdminUser[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.email, u.display_name AS displayName, u.role, u.status,
         u.created_at AS createdAt, COALESCE(w.purchased_balance, 0) AS purchased,
         (SELECT COUNT(*) FROM assets a WHERE a.user_id = u.id AND a.kind = 'video') AS videos
       FROM users u LEFT JOIN credit_wallets w ON w.user_id = u.id
       WHERE u.status <> 'deleted'
         AND (?1 = '' OR instr(lower(u.email), ?1) > 0 OR instr(lower(u.display_name), ?1) > 0)
       ORDER BY u.created_at DESC LIMIT 50`,
    )
    .bind(query.trim().toLowerCase().slice(0, 100))
    .all<AdminUser>();
  return results;
}

async function actions(db: D1Database): Promise<AdminAction[]> {
  const { results } = await db
    .prepare(
      `SELECT x.id, x.action, x.detail, a.email AS adminEmail, u.email AS userEmail,
         x.created_at AS createdAt
       FROM admin_actions x JOIN users a ON a.id = x.admin_id JOIN users u ON u.id = x.user_id
       ORDER BY x.created_at DESC, x.rowid DESC LIMIT 30`,
    )
    .all<AdminAction>();
  return results;
}

export async function adminPeople(db: D1Database, query = '', at = now()): Promise<AdminPeople> {
  return {
    overview: await overview(db, at),
    users: await users(db, query),
    actions: await actions(db),
  };
}

function readReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new ApiError(400, 'invalid_reason', `Write a reason of ${REASON_MIN} to ${REASON_MAX} characters.`);
  }
  return reason;
}

async function findAccount(db: D1Database, userId: string) {
  const row = await db
    .prepare(`SELECT role, status FROM users WHERE id = ? AND status <> 'deleted'`)
    .bind(userId)
    .first<{ role: 'user' | 'admin'; status: 'active' | 'suspended' }>();
  if (!row) throw new ApiError(404, 'not_found', 'No such account.');
  return row;
}

/** Sign-in can be changed only for ordinary accounts, so an admin cannot take another over. */
async function findUser(db: D1Database, userId: string) {
  const row = await findAccount(db, userId);
  if (row.role !== 'user') {
    throw new ApiError(403, 'admin_account', 'Admin accounts cannot be changed here.');
  }
  return row;
}

function record(
  db: D1Database,
  adminId: string,
  userId: string,
  action: AdminAction['action'],
  detail: string,
  at: number,
) {
  return db
    .prepare(
      `INSERT INTO admin_actions (id, admin_id, user_id, action, detail, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(crypto.randomUUID(), adminId, userId, action, detail, at);
}

export async function setStatus(
  db: D1Database,
  adminId: string,
  userId: string,
  input: { status: unknown; reason: unknown },
): Promise<void> {
  const { status } = input;
  if (status !== 'active' && status !== 'suspended') {
    throw new ApiError(400, 'invalid_status', 'Choose suspend or restore.');
  }
  const reason = readReason(input.reason);
  if ((await findUser(db, userId)).status === status) return;
  const at = now();
  await db.batch([
    db
      .prepare('UPDATE users SET status = ?2, updated_at = ?3 WHERE id = ?1')
      .bind(userId, status, at),
    // Suspending ends every session and the Claude connection. Restoring does not bring them back.
    ...(status === 'suspended'
      ? [
          ...endAccess(db, userId),
          db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId),
        ]
      : []),
    record(db, adminId, userId, status === 'active' ? 'restore' : 'suspend', reason, at),
  ]);
}

/** A link the admin passes to the person. It works once, for an hour. */
export async function createResetLink(
  db: D1Database,
  adminId: string,
  userId: string,
  origin: string,
): Promise<{ url: string; expiresAt: number }> {
  if ((await findUser(db, userId)).status !== 'active') {
    throw new ApiError(409, 'suspended', 'Restore the account first.');
  }
  const token = randomToken();
  const at = now();
  const expiresAt = at + RESET_MINUTES * 60;
  await db.batch([
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId),
    db
      .prepare(
        `INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(await sha256(token), userId, adminId, at, expiresAt),
    record(db, adminId, userId, 'reset_link', '', at),
  ]);
  // After "#", so that the token is never sent to a server or written to a request log.
  return { url: `${origin}/reset#${token}`, expiresAt };
}

/** Adds or removes bought Credits. The same requestId is applied once. */
export async function adjustCredits(
  db: D1Database,
  adminId: string,
  userId: string,
  input: { amount: unknown; reason: unknown; requestId: unknown },
): Promise<void> {
  const { amount, requestId } = input;
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_ADJUSTMENT) {
    throw new ApiError(400, 'invalid_amount', 'Enter a whole number of Credits, not 0. Use a minus sign to remove.');
  }
  if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/.test(requestId)) {
    throw new ApiError(400, 'invalid_request', 'Reload the page and try again.');
  }
  const reason = readReason(input.reason);
  await findAccount(db, userId);

  const at = now();
  const { entryId, key, statements } = adjustStatements(db, userId, amount, requestId, at);
  await db.batch([
    ...statements,
    db
      .prepare(
        `INSERT INTO admin_actions (id, admin_id, user_id, action, detail, created_at)
         SELECT ?1, ?2, ?3, 'credits', ?4, ?5
         WHERE EXISTS (SELECT 1 FROM credit_ledger WHERE id = ?6)`,
      )
      .bind(crypto.randomUUID(), adminId, userId, `${amount > 0 ? '+' : ''}${amount}: ${reason}`, at, entryId),
  ]);
  const applied = await db
    .prepare('SELECT user_id AS userId, amount FROM credit_ledger WHERE idempotency_key = ?')
    .bind(key)
    .first<{ userId: string; amount: number }>();
  if (!applied) throw new ApiError(409, 'low_balance', 'The balance is too low to remove that much.');
  if (applied.userId !== userId || applied.amount !== amount) {
    throw new ApiError(409, 'reused', 'Reload the page and try again.');
  }
}

const GONE = () => new ApiError(410, 'reset_expired', 'This link has expired or was already used. Ask for a new one.');

const readToken = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw GONE();
  return value;
};

/** Whose password a link changes: the browser needs the email to derive the new key. */
export async function resetEmail(db: D1Database, token: unknown): Promise<string> {
  const row = await db
    .prepare(
      `SELECT u.email FROM password_resets r JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = ? AND r.expires_at > ? AND u.status = 'active' AND u.role = 'user'`,
    )
    .bind(await sha256(readToken(token)), now())
    .first<{ email: string }>();
  if (!row) throw GONE();
  return row.email;
}

export async function consumeResetLink(
  db: D1Database,
  token: unknown,
  password: { salt: string; hash: string },
): Promise<void> {
  // Taking the row is one statement, so a link cannot be used twice.
  const taken = await db
    .prepare(
      `DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ?
       RETURNING user_id AS id, created_by AS adminId`,
    )
    .bind(await sha256(readToken(token)), now())
    .first<{ id: string; adminId: string }>();
  if (!taken) throw GONE();
  await db.batch([
    db
      .prepare(
        `UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ?
         WHERE id = ? AND status = 'active' AND role = 'user'`,
      )
      .bind(password.hash, password.salt, now(), taken.id),
    ...endAccess(db, taken.id),
    record(db, taken.adminId, taken.id, 'reset_used', '', now()),
  ]);
}
