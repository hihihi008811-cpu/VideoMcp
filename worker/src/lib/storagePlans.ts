// Extra storage, paid with Purchased Credits only. Off until an admin switches it on,
// and never sold past half of the studio's room, so free users keep the other half.

import type { StoragePlan, StorageReport } from '../../../shared/media';
import type { Env } from '../env';
import { capture, release, reserve } from './credits';
import { ApiError, now } from './http';
import { setting } from './media';
import { chosenProvider, storageProblems, storageReady } from './storage';

export async function buyStorage(
  env: Env,
  userId: string,
  input: Record<string, unknown>,
): Promise<void> {
  const db = env.DB;
  const { planId, expectedCredits, requestId } = input;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(requestId)) {
    throw new ApiError(400, 'invalid_request', 'Reload the page and try again.');
  }
  if (!storageReady(env) || !(await setting(db, 'storage_addons_enabled'))) {
    throw new ApiError(409, 'addons_off', 'Extra storage is not on sale.');
  }
  const plan = await db
    .prepare('SELECT id, bytes, credits, days FROM storage_plans WHERE id = ? AND active = 1')
    .bind(String(planId))
    .first<{ id: string; bytes: number; credits: number; days: number }>();
  if (!plan) throw new ApiError(404, 'not_found', 'That storage plan is not on sale.');
  if (plan.credits !== expectedCredits) {
    throw new ApiError(409, 'price_changed', 'The price changed. Reload the page and check it.');
  }

  const { reservation } = await reserve(db, {
    userId,
    operation: 'storage_addon',
    credits: plan.credits,
    idempotencyKey: `storage:${requestId}`,
    source: 'web',
    jobId: plan.id,
  });
  const at = now();
  // The purchase takes the reservation's id, so a repeated request cannot add it twice.
  const insert = db
    .prepare(
      `INSERT INTO storage_purchases (id, user_id, plan_id, bytes, credits, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE (SELECT COALESCE(SUM(bytes), 0) FROM storage_purchases WHERE expires_at > ?6) + ?4
         <= (SELECT value FROM app_settings WHERE key = 'storage_total_bytes') / 2
       ON CONFLICT (id) DO NOTHING`,
    )
    .bind(reservation.id, userId, plan.id, plan.bytes, plan.credits, at, at + plan.days * 86_400);
  try {
    await insert.run();
  } catch (error) {
    // Nothing was bought, so nothing is kept.
    await release(db, userId, reservation.id);
    throw error;
  }
  const bought = await db
    .prepare('SELECT 1 FROM storage_purchases WHERE id = ?')
    .bind(reservation.id)
    .first();
  if (!bought) {
    await release(db, userId, reservation.id);
    throw new ApiError(409, 'sold_out', 'Extra storage is sold out for now. You were not charged.');
  }
  await capture(db, userId, reservation.id);
}

/** For the admin page: how full the studio is and what is on sale. */
export async function storageReport(env: Env): Promise<StorageReport> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM assets) AS videos,
       (SELECT COALESCE(SUM(size_bytes + extra_bytes), 0) FROM assets) AS usedBytes,
       (SELECT value FROM app_settings WHERE key = 'storage_total_bytes') AS totalBytes,
       (SELECT COALESCE(SUM(bytes), 0) FROM storage_purchases WHERE expires_at > ?) AS soldBytes,
       (SELECT value FROM app_settings WHERE key = 'storage_addons_enabled') AS addons`,
  )
    .bind(now())
    .first<{ videos: number; usedBytes: number; totalBytes: number; soldBytes: number; addons: number }>();
  const { results } = await env.DB.prepare(
    'SELECT id, label, bytes, credits, days FROM storage_plans WHERE active = 1 ORDER BY position',
  ).all<StoragePlan>();
  const { addons, ...totals } = row!;
  return {
    storageReady: storageReady(env),
    provider: chosenProvider(env),
    problems: storageProblems(env),
    ...totals,
    addonsEnabled: Boolean(addons),
    plans: results,
  };
}

export async function setAddonsEnabled(db: D1Database, enabled: unknown): Promise<void> {
  if (typeof enabled !== 'boolean') throw new ApiError(400, 'invalid_value', 'Choose on or off.');
  await db
    .prepare(`UPDATE app_settings SET value = ? WHERE key = 'storage_addons_enabled'`)
    .bind(enabled ? 1 : 0)
    .run();
}
