import { now } from './http';
import { tidyVoices } from './voice/speech';

export async function cleanup(db: D1Database): Promise<void> {
  await tidyVoices(db);
  await db.batch([
    db
      .prepare('UPDATE users SET signup_ip_hash = NULL WHERE signup_ip_hash IS NOT NULL AND created_at < ?')
      .bind(now() - 30 * 86_400),
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now()),
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now() - 86_400),
    db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').bind(now()),
    db.prepare('DELETE FROM retired_identities WHERE created_at < ?').bind(now() - 2 * 86_400),
    // Rotated tokens are kept a week so that a stolen one is still recognised.
    db
      .prepare('DELETE FROM mcp_tokens WHERE refresh_expires_at <= ? OR revoked_at < ?')
      .bind(now(), now() - 7 * 86_400),
    // Claude registers a new client on each connection; drop the unused ones.
    db
      .prepare(
        `DELETE FROM oauth_clients WHERE created_at < ?
           AND client_id NOT IN (SELECT client_id FROM mcp_tokens)
           AND client_id NOT IN (SELECT client_id FROM oauth_codes)`,
      )
      .bind(now() - 30 * 86_400),
  ]);
}
