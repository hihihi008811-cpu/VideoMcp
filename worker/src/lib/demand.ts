// Demand for rendering while there is no render server. It costs the person nothing.
import { DEMAND_MAX_MINUTES, DEMAND_RESOLUTIONS } from '../../../shared/vps';
import { ApiError, now } from './http';
import { vietnamDay } from './vietnamTime';

/** One entry per person, day and resolution: asking again replaces it. */
export async function recordRenderDemand(
  db: D1Database,
  userId: string,
  input: { resolution: unknown; minutes: unknown },
  source: 'web' | 'mcp',
  at = now(),
): Promise<void> {
  const { resolution, minutes } = input;
  if (!(DEMAND_RESOLUTIONS as readonly unknown[]).includes(resolution)) {
    throw new ApiError(400, 'invalid_resolution', 'Choose 720p or 1080p.');
  }
  if (
    typeof minutes !== 'number' ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > DEMAND_MAX_MINUTES
  ) {
    throw new ApiError(400, 'invalid_minutes', `Enter 1 to ${DEMAND_MAX_MINUTES} whole minutes.`);
  }
  await db
    .prepare(
      `INSERT INTO render_demand (user_id, day, resolution, minutes, source, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (user_id, day, resolution) DO UPDATE SET
         minutes = excluded.minutes, source = excluded.source, created_at = excluded.created_at`,
    )
    .bind(userId, vietnamDay(at), resolution, minutes, source, at)
    .run();
}
