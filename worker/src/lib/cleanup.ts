import { now } from './http';

export async function cleanup(db: D1Database): Promise<void> {
  await db.batch([
    db
      .prepare('UPDATE users SET signup_ip_hash = NULL WHERE signup_ip_hash IS NOT NULL AND created_at < ?')
      .bind(now() - 30 * 86_400),
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now()),
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now() - 86_400),
    db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').bind(now()),
    db.prepare('DELETE FROM retired_identities WHERE created_at < ?').bind(now() - 2 * 86_400),
  ]);
}
