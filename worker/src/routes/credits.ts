import { Hono } from 'hono';
import { MAX_SPENDING_LIMIT, type LedgerEntry, type UsageEntry } from '../../../shared/credits';
import type { AppContext } from '../env';
import { estimate, getRates, getWallet, setSpendingLimit } from '../lib/credits';
import { ApiError, readJson } from '../lib/http';
import { requireUser } from '../lib/session';

// Deliberately no reserve, capture, release or grant endpoints: a user must never be
// able to refund their own job or add Credits. Only server code calls those.
export const creditRoutes = new Hono<AppContext>();
creditRoutes.use('*', requireUser);

const PAGE = 30;

/** History is paged newest first; `before` is the last seq already shown. */
function cursor(value: string | undefined): number {
  const before = Number(value ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(before) || before < 1) {
    throw new ApiError(400, 'invalid_cursor', 'That page does not exist.');
  }
  return before;
}

function page<T extends { seq: number }>(rows: T[]) {
  const entries = rows.slice(0, PAGE);
  return { entries, next: rows.length > PAGE ? entries[PAGE - 1]!.seq : null };
}

creditRoutes.get('/', async (c) =>
  c.json({ wallet: await getWallet(c.env.DB, c.get('user').id) }),
);

creditRoutes.get('/rates', async (c) => c.json({ rates: await getRates(c.env.DB) }));

creditRoutes.post('/estimate', async (c) => {
  const { items } = await readJson(c);
  const valid =
    Array.isArray(items) &&
    items.length >= 1 &&
    items.length <= 20 &&
    items.every(
      (item) =>
        typeof item?.operation === 'string' &&
        (item.quantity === undefined || typeof item.quantity === 'number'),
    );
  if (!valid) throw new ApiError(400, 'invalid_items', 'Send between 1 and 20 operations.');
  return c.json({ estimate: await estimate(c.env.DB, c.get('user').id, items) });
});

creditRoutes.patch('/limit', async (c) => {
  const { limit } = await readJson(c);
  const valid =
    limit === null ||
    (typeof limit === 'number' &&
      Number.isInteger(limit) &&
      limit >= 0 &&
      limit <= MAX_SPENDING_LIMIT);
  if (!valid) {
    throw new ApiError(400, 'invalid_limit', 'Enter a whole number of Credits, or remove the limit.');
  }
  const userId = c.get('user').id;
  await setSpendingLimit(c.env.DB, userId, limit);
  return c.json({ wallet: await getWallet(c.env.DB, userId) });
});

creditRoutes.get('/history', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT rowid AS seq, bucket, amount, balance_after AS balanceAfter, entry_type AS type,
       created_at AS createdAt
     FROM credit_ledger WHERE user_id = ?1 AND rowid < ?2 ORDER BY rowid DESC LIMIT ?3`,
  )
    .bind(c.get('user').id, cursor(c.req.query('before')), PAGE + 1)
    .all<LedgerEntry>();
  return c.json(page(results));
});

creditRoutes.get('/usage', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.rowid AS seq,
       COALESCE(r.label, CASE u.action WHEN 'storage_addon' THEN 'Extra storage' ELSE u.action END)
         AS label, u.source, u.credits,
       u.created_at AS createdAt
     FROM usage_logs u LEFT JOIN credit_rates r ON r.operation = u.action
     WHERE u.user_id = ?1 AND u.rowid < ?2 ORDER BY u.rowid DESC LIMIT ?3`,
  )
    .bind(c.get('user').id, cursor(c.req.query('before')), PAGE + 1)
    .all<UsageEntry>();
  return c.json(page(results));
});
