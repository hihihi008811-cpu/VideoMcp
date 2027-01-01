import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import type { User } from '../../../shared/api';
import type { AppContext } from '../env';
import { randomToken, sha256 } from './crypto';
import { ApiError, now } from './http';
import { rateLimit } from './rateLimit';

const COOKIE = 'vm_session';
const TTL_SECONDS = 60 * 60 * 24 * 30;

export async function createSession(c: Context<AppContext>, userId: string): Promise<void> {
  const token = randomToken();
  const created = now();
  await c.env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(await sha256(token), userId, created, created + TTL_SECONDS)
    .run();
  setCookie(c, COOKIE, token, {
    prefix: 'host',
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: TTL_SECONDS,
  });
}

export function clearSessionCookie(c: Context<AppContext>): void {
  deleteCookie(c, COOKIE, { prefix: 'host', path: '/', secure: true });
}

export async function destroySession(c: Context<AppContext>): Promise<void> {
  const token = getCookie(c, COOKIE, 'host');
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(await sha256(token))
      .run();
  }
  clearSessionCookie(c);
}

/** Signs a person out of every browser and disconnects Claude. */
export function endAccess(db: D1Database, userId: string): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM oauth_codes WHERE user_id = ?').bind(userId),
    db
      .prepare('UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .bind(now(), userId),
  ];
}

/** Signed-in routes. Changes are counted per person in `bucket`, so uploads have room of their own. */
export const signedIn = (bucket: string, writesPerMinute: number) =>
  createMiddleware<AppContext>(async (c, next) => {
    const token = getCookie(c, COOKIE, 'host');
    const user = token
      ? await c.env.DB.prepare(
          `SELECT u.id, u.email, u.display_name AS displayName, u.role
           FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
        )
          .bind(await sha256(token), now())
          .first<User>()
      : null;
    if (!user) throw new ApiError(401, 'signed_out', 'Sign in to continue.');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      await rateLimit(c.env.DB, `${bucket}:${user.id}`, writesPerMinute, 60);
    }
    c.set('user', user);
    await next();
  });

export const requireUser = signedIn('write', 60);
