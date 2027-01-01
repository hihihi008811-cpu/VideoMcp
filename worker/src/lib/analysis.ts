// Transcripts and key frames. The phone does the heavy part (cutting out the sound,
// taking the pictures); the Worker checks it and keeps the result.
//
// Transcript Credits: held when the job starts, taken when the whole result is saved,
// returned if it fails or is left unfinished. No line shows before it is paid.
// Key frames cost nothing: the person's own device makes them.

import { priceFor } from '../../../shared/credits';
import {
  CHUNK_MAX_SECONDS,
  MAX_CHUNKS,
  MAX_FRAME_BYTES,
  MAX_FRAMES,
  MAX_VIDEO_SECONDS,
  readSpeech,
  wavTextMs,
} from '../../../shared/media';
import type { Env } from '../env';
import { capture, getRates, release, reserve } from './credits';
import { ApiError, now } from './http';
import {
  findAsset,
  frameKey,
  readyAsset,
  setting,
  storageOf,
  type Asset,
} from './media';
import { rateLimit } from './rateLimit';
import { requireStorage } from './storage';

export const SPEECH_MODEL = '@cf/openai/whisper-large-v3-turbo';
/** A transcript with no progress for this long is given up and refunded. */
const STALE_SECONDS = 30 * 60;

interface Job {
  assetId: string;
  status: 'running' | 'done' | 'failed';
  attempt: number;
  reservationId: string | null;
  totalMs: number;
  partCount: number;
  language: string | null;
  updatedAt: number;
}

const JOB = `t.asset_id AS assetId, t.status, t.attempt, t.reservation_id AS reservationId,
  t.total_ms AS totalMs, t.part_count AS partCount, t.language, t.updated_at AS updatedAt`;

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const findJob = (db: D1Database, assetId: string) =>
  db.prepare(`SELECT ${JOB} FROM transcripts t WHERE t.asset_id = ?`).bind(assetId).first<Job>();

/** Credits for a transcript of this much sound, at the current price. */
async function transcriptPrice(db: D1Database, ms: number): Promise<number> {
  const rate = (await getRates(db)).find((item) => item.operation === 'transcription');
  if (!rate) throw new Error('no transcription rate');
  return priceFor(rate, Math.max(1, Math.ceil(ms / 1000)));
}

/** Gives the held Credits back and closes the job. */
async function failJob(db: D1Database, userId: string, job: Job): Promise<void> {
  if (job.reservationId) {
    try {
      await release(db, userId, job.reservationId);
    } catch (error) {
      // It was charged, so the result was delivered: leave the job as it is.
      if (error instanceof ApiError && error.code === 'already_captured') return;
      throw error;
    }
  }
  await db
    .prepare(
      `UPDATE transcripts SET status = 'failed', updated_at = ?2
       WHERE asset_id = ?1 AND attempt = ?3 AND status = 'running'`,
    )
    .bind(job.assetId, now(), job.attempt)
    .run();
}

/** Holds the price and marks the transcript running. A failed one can be tried again. */
async function openJob(
  db: D1Database,
  userId: string,
  asset: Asset,
  details: { totalMs: number; partCount: number; language: string | null; credits: number },
): Promise<Job> {
  const previous = await findJob(db, asset.id);
  // Another request just opened it: hold nothing more.
  if (previous && previous.status !== 'failed') return previous;
  const attempt = previous ? previous.attempt + 1 : 1;
  const { reservation } = await reserve(db, {
    userId,
    operation: 'transcription',
    credits: details.credits,
    idempotencyKey: `transcript:${asset.id}:${attempt}`,
    source: 'web',
    jobId: asset.id,
  });
  const insert = db
    .prepare(
      `INSERT INTO transcripts (asset_id, status, attempt, reservation_id, total_ms,
         part_count, language, updated_at)
       VALUES (?1, 'running', ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (asset_id) DO UPDATE SET status = 'running', attempt = excluded.attempt,
         reservation_id = excluded.reservation_id, total_ms = excluded.total_ms,
         part_count = excluded.part_count, language = excluded.language,
         updated_at = excluded.updated_at
       WHERE transcripts.status = 'failed'`,
    )
    .bind(
      asset.id,
      attempt,
      reservation.id,
      details.totalMs,
      details.partCount,
      details.language,
      now(),
    );
  try {
    await insert.run();
  } catch (error) {
    // Without its row nothing would ever refund this hold.
    await release(db, userId, reservation.id);
    throw error;
  }
  return (await findJob(db, asset.id))!;
}

// --- Transcript ----------------------------------------------------------------

function requireSpeech(env: Env) {
  if (!env.AI) {
    throw new ApiError(503, 'transcription_off', 'Transcription is not set up on this site yet.');
  }
  return env.AI;
}

const utcDay = () => new Date().toISOString().slice(0, 10);

const speechCap = async (db: D1Database) =>
  (await setting(db, 'transcribe_user_daily_seconds')) * 1000;

/** Counts sound against this person's share of the free daily speech allowance. */
async function useSpeechTime(db: D1Database, userId: string, ms: number): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO transcribe_usage (user_id, day, ms) SELECT ?1, ?2, ?3 WHERE ?3 <= ?4
       ON CONFLICT (user_id, day) DO UPDATE SET ms = ms + ?3 WHERE ms + ?3 <= ?4
       RETURNING ms`,
    )
    .bind(userId, utcDay(), ms, await speechCap(db))
    .first();
  return Boolean(row);
}

const dailyLimit = () =>
  new ApiError(
    429,
    'daily_limit',
    'You have transcribed as much as one person can today. Try again after 07:00 Vietnam time.',
  );

export async function startTranscript(
  env: Env,
  userId: string,
  assetId: string,
  input: Record<string, unknown>,
) {
  requireSpeech(env);
  const db = env.DB;
  const asset = await readyAsset(db, userId, assetId);
  const { durationMs, parts, language = null, expectedCredits } = input;
  if (
    !whole(durationMs, 1, Math.min(MAX_VIDEO_SECONDS * 1000 + 999, asset.durationMs + 2000)) ||
    !whole(parts, 1, MAX_CHUNKS) ||
    durationMs > parts * CHUNK_MAX_SECONDS * 1000 ||
    !(language === null || (typeof language === 'string' && /^[a-z]{2,3}$/.test(language)))
  ) {
    throw new ApiError(400, 'invalid_audio', 'The sound of this video could not be prepared.');
  }

  const job = await findJob(db, assetId);
  if (job?.status === 'done') {
    throw new ApiError(409, 'already_done', 'This video already has a transcript.');
  }
  const sameCut = job?.totalMs === durationMs && job.partCount === parts;

  if (!(job?.status === 'running' && sameCut)) {
    await rateLimit(db, `transcribe:${userId}`, 10, 3600);
    const used = await db
      .prepare('SELECT ms FROM transcribe_usage WHERE user_id = ? AND day = ?')
      .bind(userId, utcDay())
      .first<{ ms: number }>();
    if ((used?.ms ?? 0) >= (await speechCap(db))) throw dailyLimit();
    // A different cut of the sound cannot continue the old job or reuse its lines.
    if (job && !sameCut) {
      if (job.status === 'running') await failJob(db, userId, job);
      await db.prepare('DELETE FROM transcript_parts WHERE asset_id = ?').bind(assetId).run();
    }
    // Sound that runs a moment past the picture is not charged for.
    const credits = await transcriptPrice(db, Math.min(durationMs, asset.durationMs));
    // Nothing is held unless the person saw at least this price.
    if (typeof expectedCredits !== 'number' || credits > expectedCredits) {
      throw new ApiError(409, 'price_changed', 'The price changed. Reload the page and check it.');
    }
    await openJob(db, userId, asset, {
      totalMs: durationMs,
      partCount: parts,
      language,
      credits,
    });
  }
  const { results } = await db
    .prepare(
      `SELECT idx FROM transcript_parts WHERE asset_id = ? AND segments_json <> '' ORDER BY idx`,
    )
    .bind(assetId)
    .all<{ idx: number }>();
  return { done: results.map((row) => row.idx) };
}

/** Transcribes one chunk of sound. Sending a chunk again reuses its result. */
export async function transcribePart(
  env: Env,
  userId: string,
  assetId: string,
  index: number,
  startMs: number,
  audio: string,
): Promise<{ complete: boolean }> {
  const ai = requireSpeech(env);
  const db = env.DB;
  await findAsset(db, userId, assetId);
  const job = await findJob(db, assetId);
  if (job?.status !== 'running') {
    throw new ApiError(409, 'no_job', 'This transcription was stopped. Start it again.');
  }
  const ms = wavTextMs(audio);
  if (ms === null || !whole(index, 0, job.partCount - 1) || !whole(startMs, 0, job.totalMs)) {
    throw new ApiError(400, 'invalid_audio', 'The sound of this video could not be read.');
  }

  const have = await db
    .prepare(
      `SELECT start_ms AS startMs, duration_ms AS ms, segments_json <> '' AS heard
       FROM transcript_parts WHERE asset_id = ? AND idx = ?`,
    )
    .bind(assetId, index)
    .first<{ startMs: number; ms: number; heard: number }>();
  if (!(have?.heard && have.startMs === startMs && have.ms === ms)) {
    // A failed call gives its time back, so the calls themselves are counted too.
    await rateLimit(db, `speech-calls:${userId}`, 500, 86_400);
    // What was paid for is the most sound that can be transcribed. The chunk takes its
    // place before the model is asked, so chunks sent together cannot pass the total.
    const claimed = await db
      .prepare(
        `INSERT INTO transcript_parts (asset_id, idx, start_ms, duration_ms, segments_json)
         SELECT ?1, ?2, ?3, ?4, ''
         WHERE (SELECT COALESCE(SUM(duration_ms), 0) FROM transcript_parts
                  WHERE asset_id = ?1 AND idx <> ?2) + ?4 <= ?5
         ON CONFLICT (asset_id, idx) DO UPDATE SET start_ms = excluded.start_ms,
           duration_ms = excluded.duration_ms, segments_json = ''
         RETURNING idx`,
      )
      .bind(assetId, index, startMs, ms, job.totalMs)
      .first();
    if (!claimed) {
      throw new ApiError(400, 'invalid_audio', 'That is more sound than this video has.');
    }
    if (!(await useSpeechTime(db, userId, ms))) {
      await failJob(db, userId, job);
      throw dailyLimit();
    }
    let answer: unknown;
    try {
      answer = await ai.run(SPEECH_MODEL, {
        audio,
        vad_filter: true,
        ...(job.language ? { language: job.language } : {}),
      });
    } catch (error) {
      console.error('speech to text', error);
      await db
        .prepare('UPDATE transcribe_usage SET ms = MAX(0, ms - ?3) WHERE user_id = ?1 AND day = ?2')
        .bind(userId, utcDay(), ms)
        .run();
      // The wording of Cloudflare's "allowance used up" error; not verified live.
      if (/neurons|daily free allocation|\b4006\b/i.test(String(error))) {
        await failJob(db, userId, job);
        throw new ApiError(
          429,
          'transcription_used_up',
          "Today's free transcription for the whole site is used up. You were not charged. Try again after 07:00 Vietnam time.",
        );
      }
      throw new ApiError(502, 'transcription_failed', 'Transcription did not answer. Try again.');
    }
    const detected = (answer as { transcription_info?: { language?: unknown } } | null)
      ?.transcription_info?.language;
    await db.batch([
      db
        .prepare('UPDATE transcript_parts SET segments_json = ?3 WHERE asset_id = ?1 AND idx = ?2')
        .bind(assetId, index, JSON.stringify(readSpeech(answer, startMs, ms))),
      // The language heard first keeps later chunks from being read as another one.
      db
        .prepare(
          `UPDATE transcripts SET updated_at = ?2, language = COALESCE(language, ?3)
           WHERE asset_id = ?1`,
        )
        .bind(
          assetId,
          now(),
          typeof detected === 'string' && /^[a-z]{2,3}$/.test(detected) ? detected : null,
        ),
    ]);
  }

  const count = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM transcript_parts WHERE asset_id = ? AND segments_json <> ''`,
    )
    .bind(assetId)
    .first<{ n: number }>();
  if (count!.n < job.partCount) return { complete: false };
  await capture(db, userId, job.reservationId!);
  await db
    .prepare(`UPDATE transcripts SET status = 'done', updated_at = ?2 WHERE asset_id = ?1`)
    .bind(assetId, now())
    .run();
  return { complete: true };
}

export async function cancelTranscript(env: Env, userId: string, assetId: string): Promise<void> {
  await findAsset(env.DB, userId, assetId);
  const job = await findJob(env.DB, assetId);
  if (job?.status === 'running') await failJob(env.DB, userId, job);
}

export async function refundStaleJobs(db: D1Database, limit = 20): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT ${JOB}, a.user_id AS userId FROM transcripts t JOIN assets a ON a.id = t.asset_id
       WHERE t.status = 'running' AND t.updated_at < ? LIMIT ?`,
    )
    .bind(now() - STALE_SECONDS, limit)
    .all<Job & { userId: string }>();
  for (const job of results) await failJob(db, job.userId, job);
}

// --- Key frames ----------------------------------------------------------------

/** All frames arrive in one request: `at` (milliseconds, as JSON) and one `frame` file each. */
export async function saveFrames(
  env: Env,
  userId: string,
  assetId: string,
  form: FormData,
): Promise<void> {
  const db = env.DB;
  const asset = await readyAsset(db, userId, assetId);
  // Pictures are kept in the same store as their video.
  const storage = requireStorage(env, asset.provider);
  const invalid = () => new ApiError(400, 'invalid_frames', 'The pictures could not be read.');

  let times: unknown;
  try {
    times = JSON.parse(String(form.get('at')));
  } catch {
    throw invalid();
  }
  const files = form.getAll('frame') as unknown as (Blob | string)[];
  if (
    !Array.isArray(times) ||
    !times.every((at) => whole(at, 0, asset.durationMs + 2000)) ||
    !whole(files.length, 1, MAX_FRAMES) ||
    times.length !== files.length
  ) {
    throw invalid();
  }
  const pictures: ArrayBuffer[] = [];
  for (const file of files) {
    if (typeof file === 'string' || file.size > MAX_FRAME_BYTES || file.size < 4) throw invalid();
    const bytes = await file.arrayBuffer();
    const head = new Uint8Array(bytes, 0, 3);
    if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) throw invalid();
    pictures.push(bytes);
  }
  const total = pictures.reduce((sum, picture) => sum + picture.byteLength, 0);

  const { quotaBytes } = await storageOf(db, userId);
  // One save per video: whoever sets the size first goes on. The person's limit and
  // the studio's are checked in the same statement.
  const claimed = await db
    .prepare(
      `UPDATE assets SET extra_bytes = ?2
       WHERE id = ?1 AND extra_bytes = 0
         AND (SELECT COALESCE(SUM(size_bytes + extra_bytes), 0) FROM assets WHERE user_id = ?3)
               + ?2 <= ?4
         AND (SELECT COALESCE(SUM(size_bytes + extra_bytes), 0) FROM assets) + ?2
               <= (SELECT value FROM app_settings WHERE key = 'storage_total_bytes')
       RETURNING id`,
    )
    .bind(assetId, total, userId, quotaBytes)
    .first();
  if (!claimed) {
    const saved = await db.prepare('SELECT extra_bytes AS n FROM assets WHERE id = ?')
      .bind(assetId)
      .first<{ n: number }>();
    if (saved?.n) throw new ApiError(409, 'already_done', 'This video already has key frames.');
    throw new ApiError(409, 'storage_full', 'There is no room for the pictures. Delete a video first.');
  }

  const keys = pictures.map((_, index) => frameKey(userId, assetId, index));
  try {
    await Promise.all(
      pictures.map((picture, index) => storage.put(keys[index]!, picture, 'image/jpeg')),
    );
    await db.batch(
      pictures.map((picture, index) =>
        db
          .prepare(
            'INSERT INTO media_frames (asset_id, idx, at_ms, size_bytes) VALUES (?1, ?2, ?3, ?4)',
          )
          .bind(assetId, index, (times as number[])[index], picture.byteLength),
      ),
    );
  } catch (error) {
    await storage.delete(keys).catch(() => {});
    await db.prepare('UPDATE assets SET extra_bytes = 0 WHERE id = ?').bind(assetId).run();
    throw error;
  }
}
