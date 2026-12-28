import { Hono } from 'hono';
import { cleanName, isClientKey } from '../../../shared/validation';
import type { AppContext } from '../env';
import { ApiError, now, readJson } from '../lib/http';
import { eraseUserMedia } from '../lib/media';
import { hashClientKey, identityHash, requirePepper, verifyClientKey } from '../lib/password';
import { rateLimit } from '../lib/rateLimit';
import { clearSessionCookie, createSession, requireUser } from '../lib/session';
import { vietnamDay } from '../lib/vietnamTime';

export const accountRoutes = new Hono<AppContext>();
accountRoutes.use('*', requireUser);

async function confirmPassword(db: D1Database, pepper: string, userId: string, key: unknown) {
  await rateLimit(db, `verify:${userId}`, 10, 900);
  const row = await db
    .prepare('SELECT password_hash AS hash, password_salt AS salt FROM users WHERE id = ?')
    .bind(userId)
    .first<{ hash: string; salt: string }>();
  if (!row || !isClientKey(key) || !(await verifyClientKey(pepper, key, row.salt, row.hash))) {
    throw new ApiError(403, 'wrong_password', 'Current password is incorrect.');
  }
}

accountRoutes.patch('/profile', async (c) => {
  const displayName = cleanName((await readJson(c)).displayName);
  if (!displayName) throw new ApiError(400, 'invalid_name', 'Enter a name of 1 to 80 characters.');
  const user = c.get('user');
  await c.env.DB.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?')
    .bind(displayName, now(), user.id)
    .run();
  return c.json({ user: { ...user, displayName } });
});

accountRoutes.post('/password', async (c) => {
  const pepper = requirePepper(c.env);
  const body = await readJson(c);
  const userId = c.get('user').id;
  await confirmPassword(c.env.DB, pepper, userId, body.currentClientKey);
  if (!isClientKey(body.newClientKey)) {
    throw new ApiError(400, 'invalid_key', 'The new password could not be processed.');
  }
  const { salt, hash } = await hashClientKey(pepper, body.newClientKey);
  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?',
    ).bind(hash, salt, now(), userId),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    c.env.DB.prepare(
      'UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    ).bind(now(), userId),
  ]);
  await createSession(c, userId);
  return c.json({ ok: true });
});

// Whether Claude may spend Credits on voices without a tap on this site.
accountRoutes.get('/claude-spending', async (c) => {
  const row = await c.env.DB.prepare('SELECT mcp_can_spend AS allowed FROM users WHERE id = ?')
    .bind(c.get('user').id)
    .first<{ allowed: number }>();
  return c.json({ allowed: row?.allowed === 1 });
});

accountRoutes.patch('/claude-spending', async (c) => {
  const { allowed } = await readJson(c);
  if (typeof allowed !== 'boolean') {
    throw new ApiError(400, 'invalid_value', 'Choose on or off.');
  }
  await c.env.DB.prepare('UPDATE users SET mcp_can_spend = ?, updated_at = ? WHERE id = ?')
    .bind(allowed ? 1 : 0, now(), c.get('user').id)
    .run();
  return c.json({ allowed });
});

accountRoutes.post('/sign-out-all', async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(c.get('user').id).run();
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// Personal data is removed. The user row stays, anonymised, because the append-only
// credit ledger and payment records refer to it.
accountRoutes.delete('/', async (c) => {
  const pepper = requirePepper(c.env);
  const body = await readJson(c);
  const userId = c.get('user').id;
  if (body.confirm !== 'DELETE') {
    throw new ApiError(400, 'not_confirmed', 'Type DELETE to confirm.');
  }
  await confirmPassword(c.env.DB, pepper, userId, body.clientKey);

  const db = c.env.DB;
  // Files first: if removing them fails, the account stays and the person can retry.
  await eraseUserMedia(c.env, userId);
  const emailHash = await identityHash(pepper, c.get('user').email);
  const removals = [
    'sessions',
    'mcp_tokens',
    'oauth_codes',
    'render_demand',
    'voice_favorites',
    'voice_recent',
    'voice_clips',
    'video_jobs',
    'transcribe_usage',
    'assets',
    'projects',
  ].map((table) => db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId));

  await db.batch([
    ...removals,
    db
      .prepare(
        `INSERT INTO retired_identities (email_hash, day, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (email_hash) DO UPDATE SET day = excluded.day, created_at = excluded.created_at`,
      )
      .bind(emailHash, vietnamDay(now()), now()),
    db
      .prepare(
        `UPDATE users SET email = ?, display_name = 'Deleted user', password_hash = '',
           password_salt = '', status = 'deleted', deleted_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(`deleted+${userId}@invalid`, now(), now(), userId),
  ]);
  clearSessionCookie(c);
  return c.json({ ok: true });
});
