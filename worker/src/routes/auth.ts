import { Hono } from 'hono';
import type { User } from '../../../shared/api';
import { cleanName, isClientKey, isEmail, normalizeEmail } from '../../../shared/validation';
import type { AppContext } from '../env';
import { resetEmail, consumeResetLink } from '../lib/admin';
import { constantTimeEqual, hmac, sha256 } from '../lib/crypto';
import { ApiError, now, readJson } from '../lib/http';
import { hashClientKey, identityHash, requirePepper, verifyClientKey } from '../lib/password';
import { ipKey, rateLimit } from '../lib/rateLimit';
import { createSession, destroySession, requireUser } from '../lib/session';
import { vietnamDay } from '../lib/vietnamTime';

export const authRoutes = new Hono<AppContext>();

function readCredentials(body: Record<string, unknown>) {
  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
  if (!isEmail(email)) throw new ApiError(400, 'invalid_email', 'Enter a valid email address.');
  if (!isClientKey(body.clientKey)) {
    throw new ApiError(400, 'invalid_key', 'The password could not be processed. Reload the page.');
  }
  return { email, clientKey: body.clientKey };
}

authRoutes.post('/register', async (c) => {
  const pepper = requirePepper(c.env);
  const body = await readJson(c);
  await rateLimit(c.env.DB, `register:${await ipKey(c, pepper)}`, 5, 3600);

  if (c.env.INVITE_CODE) {
    const given = typeof body.inviteCode === 'string' ? body.inviteCode : '';
    // Compare digests so the check does not reveal the code's length.
    if (!constantTimeEqual(await sha256(given), await sha256(c.env.INVITE_CODE))) {
      throw new ApiError(403, 'invalid_invite', 'That invite code is not correct.');
    }
  }

  const { email, clientKey } = readCredentials(body);
  const displayName = cleanName(body.displayName);
  if (!displayName) throw new ApiError(400, 'invalid_name', 'Enter a name of 1 to 80 characters.');

  const { salt, hash } = await hashClientKey(pepper, clientKey);
  const id = crypto.randomUUID();
  const created = now();
  // Only a few new accounts per network get Daily Credits; others qualify by topping up.
  const inserted = await c.env.DB.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, password_salt, created_at,
       updated_at, signup_ip_hash, daily_eligible)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7,
       (SELECT COUNT(*) FROM users WHERE signup_ip_hash = ?7 AND daily_eligible = 1
          AND created_at > ?6 - 2592000)
       < (SELECT value FROM app_settings WHERE key = 'eligible_signups_per_ip'))
     ON CONFLICT (email) DO NOTHING
     RETURNING id`,
  )
    .bind(id, email, displayName, hash, salt, created, await ipKey(c, pepper))
    .first();
  if (!inserted) {
    throw new ApiError(409, 'email_taken', 'An account with this email already exists.');
  }

  // If this email's account was deleted today, today's Daily Credits were already given.
  await c.env.DB.prepare(
    `INSERT INTO credit_wallets (user_id, daily_balance, daily_date, purchased_balance, updated_at)
     SELECT ?1, 0, day, 0, ?2 FROM retired_identities WHERE email_hash = ?3 AND day = ?4`,
  )
    .bind(id, created, await identityHash(pepper, email), vietnamDay(created))
    .run();

  await createSession(c, id);
  const user: User = { id, email, displayName, role: 'user' };
  return c.json({ user }, 201);
});

authRoutes.post('/login', async (c) => {
  const pepper = requirePepper(c.env);
  const { email, clientKey } = readCredentials(await readJson(c));
  const ip = await ipKey(c, pepper);
  const who = await hmac(pepper, `email:${email}`);
  await rateLimit(c.env.DB, `login-ip:${ip}`, 20, 900);
  // Per network first: one network stops at 10 tries, so it cannot use up the count for
  // an email and lock its owner out.
  await rateLimit(c.env.DB, `login-pair:${ip}:${who}`, 10, 900);
  await rateLimit(c.env.DB, `login-email:${who}`, 30, 900);

  const row = await c.env.DB.prepare(
    `SELECT id, email, display_name AS displayName, role, password_hash AS hash, password_salt AS salt
     FROM users WHERE email = ? AND status = 'active'`,
  )
    .bind(email)
    .first<User & { hash: string; salt: string }>();

  // Run the same work for unknown emails so both failures look alike.
  const valid = await verifyClientKey(pepper, clientKey, row?.salt ?? 'none', row?.hash ?? '');
  if (!row || !valid) {
    throw new ApiError(401, 'bad_credentials', 'Email or password is incorrect.');
  }

  await createSession(c, row.id);
  const user: User = {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
  };
  return c.json({ user });
});

// A link an admin made for someone who forgot their password.
authRoutes.post('/reset/check', async (c) => {
  const pepper = requirePepper(c.env);
  const body = await readJson(c);
  await rateLimit(c.env.DB, `reset:${await ipKey(c, pepper)}`, 20, 900);
  return c.json({ email: await resetEmail(c.env.DB, body.token) });
});

authRoutes.post('/reset', async (c) => {
  const pepper = requirePepper(c.env);
  const body = await readJson(c);
  await rateLimit(c.env.DB, `reset:${await ipKey(c, pepper)}`, 20, 900);
  if (!isClientKey(body.clientKey)) {
    throw new ApiError(400, 'invalid_key', 'The password could not be processed. Reload the page.');
  }
  // No session is made: this browser may be signed in as someone else.
  await consumeResetLink(c.env.DB, body.token, await hashClientKey(pepper, body.clientKey));
  return c.json({ ok: true });
});

authRoutes.post('/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', requireUser, (c) => c.json({ user: c.get('user') }));
