import type { Context } from 'hono';
import type { AppContext } from '../env';
import { hmac } from './crypto';
import { ApiError, now } from './http';

/** A keyed hash of the caller's address, so raw IPs are never stored. */
export function ipKey(c: Context<AppContext>, pepper: string): Promise<string> {
  return hmac(pepper, `ip:${c.req.header('cf-connecting-ip') ?? 'unknown'}`);
}

/** Fixed-window counter. The single upsert makes counting atomic in D1. */
export async function rateLimit(
  db: D1Database,
  bucket: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  const windowStart = now() - (now() % windowSeconds);
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (bucket, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(bucket, windowStart)
    .first<{ count: number }>();
  if (!row || row.count > limit) {
    throw new ApiError(429, 'rate_limited', 'Too many attempts. Wait a while and try again.');
  }
}
