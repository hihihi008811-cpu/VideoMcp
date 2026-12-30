// Uploaded videos: storage limits, multipart upload, signed download links and deletion.
// Every file key is made here from the owner's and the video's id. Files are reached only
// through ./storage, and each video remembers which store holds it.

import {
  looksLikeVideo,
  MAX_FRAMES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MAX_VIDEOS,
  PART_BYTES,
  partCount,
  partLength,
  videoType,
  type MediaDetail,
  type MediaInfo,
  type Segment,
  type Storage,
  type StoragePlan,
  type VideoType,
} from '../../../shared/media';
import type { Env } from '../env';
import { release } from './credits';
import { constantTimeEqual, hmac } from './crypto';
import { ApiError, now } from './http';
import { requirePepper } from './password';
import { rateLimit } from './rateLimit';
import {
  configuredProviders,
  requireStorage,
  storageFor,
  uploadStorage,
  type ObjectStorage,
} from './storage';

const DAY = 86_400;
const LINK_SECONDS = 60 * 60;
/** An upload that is not finished by then is thrown away. */
const UPLOAD_SECONDS = DAY;

export async function setting(db: D1Database, key: string): Promise<number> {
  const row = await db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .bind(key)
    .first<{ value: number }>();
  return row?.value ?? 0;
}

const prefix = (userId: string, assetId: string) => `media/${userId}/${assetId}`;
export const videoKey = (userId: string, assetId: string) => `${prefix(userId, assetId)}/video`;
export const frameKey = (userId: string, assetId: string, index: number) =>
  `${prefix(userId, assetId)}/frame-${index}.jpg`;

// --- Reading -------------------------------------------------------------------

export interface Asset extends MediaInfo {
  key: string;
  uploadId: string | null;
  /** The store that holds this video's files. */
  provider: string;
}

const COLUMNS = `a.id, a.filename, a.content_type AS contentType, a.size_bytes AS sizeBytes,
  a.duration_ms AS durationMs, a.width, a.height, a.status, a.created_at AS createdAt,
  a.expires_at AS expiresAt, a.r2_key AS key, a.upload_id AS uploadId, a.storage AS provider,
  (SELECT status FROM transcripts t WHERE t.asset_id = a.id) AS transcript,
  (SELECT COUNT(*) FROM media_frames f WHERE f.asset_id = a.id) AS frames`;

const publicInfo = ({ key: _key, uploadId: _uploadId, provider: _provider, ...info }: Asset): MediaInfo =>
  info;

/** The video if it is this person's and still here; otherwise it does not exist. */
export async function findAsset(db: D1Database, userId: string, id: string): Promise<Asset> {
  const asset = await db
    .prepare(
      `SELECT ${COLUMNS} FROM assets a
       WHERE a.id = ?1 AND a.user_id = ?2 AND a.kind = 'video' AND a.expires_at > ?3`,
    )
    .bind(id, userId, now())
    .first<Asset>();
  if (!asset) throw new ApiError(404, 'not_found', 'That video is not here. It may have been deleted.');
  return asset;
}

export async function readyAsset(db: D1Database, userId: string, id: string): Promise<Asset> {
  const asset = await findAsset(db, userId, id);
  if (asset.status !== 'ready') {
    throw new ApiError(409, 'not_uploaded', 'The upload of this video did not finish.');
  }
  return asset;
}

export async function listMedia(db: D1Database, userId: string): Promise<MediaInfo[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM assets a
       WHERE a.user_id = ?1 AND a.kind = 'video' AND a.expires_at > ?2
       ORDER BY a.created_at DESC, a.id LIMIT 100`,
    )
    .bind(userId, now())
    .all<Asset>();
  return results.map(publicInfo);
}

export async function transcriptOf(db: D1Database, assetId: string): Promise<Segment[]> {
  const { results } = await db
    .prepare('SELECT segments_json AS json FROM transcript_parts WHERE asset_id = ? ORDER BY idx')
    .bind(assetId)
    .all<{ json: string }>();
  return results.flatMap((row) => JSON.parse(row.json) as Segment[]);
}

export async function framesOf(db: D1Database, assetId: string) {
  const { results } = await db
    .prepare(
      `SELECT idx, at_ms AS atMs, size_bytes AS sizeBytes FROM media_frames
       WHERE asset_id = ? ORDER BY idx`,
    )
    .bind(assetId)
    .all<{ idx: number; atMs: number; sizeBytes: number }>();
  return results;
}

/** Everything about one video. Results show only once their job is finished and paid. */
export async function mediaDetail(env: Env, userId: string, id: string): Promise<MediaDetail> {
  const asset = await readyAsset(env.DB, userId, id);
  const language = await env.DB.prepare(
    `SELECT language FROM transcripts WHERE asset_id = ? AND status = 'done'`,
  )
    .bind(id)
    .first<{ language: string | null }>();
  const keyframes = await framesOf(env.DB, id);
  return {
    ...publicInfo(asset),
    videoUrl: await fileUrl(env, id, 'video'),
    language: language?.language ?? null,
    segments: asset.transcript === 'done' ? await transcriptOf(env.DB, id) : [],
    keyframes: await Promise.all(
      keyframes.map(async (frame) => ({
        atMs: frame.atMs,
        url: await fileUrl(env, id, `frame-${frame.idx}`),
      })),
    ),
  };
}

export async function storageOf(db: D1Database, userId: string): Promise<Storage> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COALESCE(SUM(size_bytes + extra_bytes), 0) FROM assets WHERE user_id = ?1) AS used,
         (SELECT COALESCE(SUM(bytes), 0) FROM storage_purchases
            WHERE user_id = ?1 AND expires_at > ?2) AS addon,
         (SELECT value FROM app_settings WHERE key = 'storage_free_bytes') AS free,
         (SELECT value FROM app_settings WHERE key = 'media_retention_days') AS days,
         (SELECT value FROM app_settings WHERE key = 'storage_addons_enabled') AS addons`,
    )
    .bind(userId, now())
    .first<{ used: number; addon: number; free: number; days: number; addons: number }>();
  const plans = row?.addons
    ? (
        await db
          .prepare(
            `SELECT id, label, bytes, credits, days FROM storage_plans WHERE active = 1
             ORDER BY position`,
          )
          .all<StoragePlan>()
      ).results
    : [];
  return {
    usedBytes: row!.used,
    quotaBytes: row!.free + row!.addon,
    addonBytes: row!.addon,
    retentionDays: row!.days,
    plans,
  };
}

// --- Uploading -----------------------------------------------------------------

const cleanFileName = (value: unknown): string =>
  typeof value === 'string'
    ? value
        .replace(/[\p{Cc}\p{Cf}/\\]+/gu, ' ')
        .trim()
        .slice(0, 120)
    : '';

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

export async function createUpload(env: Env, userId: string, input: Record<string, unknown>) {
  const { provider, storage } = uploadStorage(env);
  const type = videoType(input.type, input.filename);
  if (!type) throw new ApiError(400, 'unsupported_type', 'Choose an MP4, MOV or WebM video.');
  const { size, durationMs, width, height } = input;
  if (!whole(size, 1, MAX_VIDEO_BYTES)) {
    throw new ApiError(413, 'too_large', 'A video can be 300 MB at most.');
  }
  if (!whole(durationMs, 1, MAX_VIDEO_SECONDS * 1000 + 999)) {
    throw new ApiError(400, 'too_long', 'A video can be 15 minutes long at most.');
  }
  if (!whole(width, 0, 20_000) || !whole(height, 0, 20_000)) {
    throw new ApiError(400, 'invalid_size', 'The picture size of this video could not be read.');
  }
  if (input.rightsConfirmed !== true) {
    throw new ApiError(400, 'rights_required', 'Confirm that you have the right to use this video.');
  }
  await rateLimit(env.DB, `upload:${userId}`, 20, 3600);

  const id = crypto.randomUUID();
  const key = videoKey(userId, id);
  const filename = cleanFileName(input.filename) || 'video';
  const created = now();
  // The limits sit inside the insert, so parallel uploads cannot pass them together.
  const row = await env.DB.prepare(
    `INSERT INTO assets (id, user_id, kind, r2_key, filename, content_type, size_bytes,
       duration_ms, width, height, status, rights_confirmed_at, created_at, expires_at, storage)
     SELECT ?1, ?2, 'video', ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?10, ?10 + ?11, ?13
     WHERE (SELECT COALESCE(SUM(size_bytes + extra_bytes), 0) FROM assets WHERE user_id = ?2) + ?6
         <= (SELECT value FROM app_settings WHERE key = 'storage_free_bytes')
          + (SELECT COALESCE(SUM(bytes), 0) FROM storage_purchases
               WHERE user_id = ?2 AND expires_at > ?10)
       AND (SELECT COALESCE(SUM(size_bytes + extra_bytes), 0) FROM assets) + ?6
         <= (SELECT value FROM app_settings WHERE key = 'storage_total_bytes')
       AND (SELECT COUNT(*) FROM assets WHERE user_id = ?2) < ?12
     RETURNING id`,
  )
    .bind(
      id, userId, key, filename, type, size, durationMs, width, height, created, UPLOAD_SECONDS,
      MAX_VIDEOS, provider,
    )
    .first();
  if (!row) {
    const usage = await storageOf(env.DB, userId);
    if (usage.usedBytes + size > usage.quotaBytes) {
      throw new ApiError(409, 'storage_full', 'Your storage is full. Delete a video first.');
    }
    const kept = await env.DB.prepare('SELECT COUNT(*) AS n FROM assets WHERE user_id = ?')
      .bind(userId)
      .first<{ n: number }>();
    if (kept!.n >= MAX_VIDEOS) {
      throw new ApiError(409, 'too_many', `You can keep ${MAX_VIDEOS} videos. Delete one first.`);
    }
    throw new ApiError(409, 'studio_full', 'The studio is out of storage for now. Try again later.');
  }
  try {
    const uploadId = await storage.createMultipart(key, type);
    await env.DB.prepare('UPDATE assets SET upload_id = ? WHERE id = ?').bind(uploadId, id).run();
  } catch (error) {
    await env.DB.prepare('DELETE FROM assets WHERE id = ?').bind(id).run();
    throw error;
  }
  return { id, partBytes: PART_BYTES, parts: partCount(size) };
}

export async function uploadPart(
  env: Env,
  userId: string,
  assetId: string,
  number: number,
  request: Request,
): Promise<void> {
  const asset = await findAsset(env.DB, userId, assetId);
  const storage = requireStorage(env, asset.provider);
  if (asset.status !== 'pending' || !asset.uploadId) {
    throw new ApiError(409, 'already_uploaded', 'This video is already uploaded.');
  }
  if (!whole(number, 1, partCount(asset.sizeBytes))) {
    throw new ApiError(400, 'bad_part', 'That part does not belong to this video.');
  }
  // Exact lengths mean the parts can never add up to more than the size that was allowed.
  const length = partLength(asset.sizeBytes, number);
  if (Number(request.headers.get('content-length')) !== length || !request.body) {
    throw new ApiError(400, 'bad_part', 'That part has the wrong size. Start the upload again.');
  }
  const part = await storage.uploadPart(asset.key, asset.uploadId, number, request.body, length);
  await env.DB.prepare(
    `INSERT INTO upload_parts (asset_id, part_number, etag) VALUES (?1, ?2, ?3)
     ON CONFLICT (asset_id, part_number) DO UPDATE SET etag = excluded.etag`,
  )
    .bind(assetId, number, part.etag)
    .run();
}

/** Joins the parts, checks the file really is a video, and starts its 7 days. */
export async function completeUpload(env: Env, userId: string, assetId: string) {
  const asset = await findAsset(env.DB, userId, assetId);
  if (asset.status === 'ready') return publicInfo(asset);
  const storage = requireStorage(env, asset.provider);

  const { results } = await env.DB.prepare(
    'SELECT part_number AS partNumber, etag FROM upload_parts WHERE asset_id = ? ORDER BY part_number',
  )
    .bind(assetId)
    .all<{ partNumber: number; etag: string }>();
  if (results.length !== partCount(asset.sizeBytes) || !asset.uploadId) {
    throw new ApiError(409, 'incomplete', 'Some parts are still missing. Upload them first.');
  }
  try {
    await storage.completeMultipart(asset.key, asset.uploadId, results);
  } catch (error) {
    // A repeat of a call whose answer was lost: the file is already whole.
    console.error('complete upload', error);
  }

  const head = await storage.get(asset.key, { offset: 0, length: 16 });
  // No file yet: keep the parts so that the same call can be tried again.
  if (!head) throw new ApiError(502, 'upload_failed', 'The upload could not be finished. Try again.');
  const valid =
    head.size === asset.sizeBytes &&
    looksLikeVideo(new Uint8Array(await head.arrayBuffer()), asset.contentType as VideoType);
  if (!valid) {
    await erase(env, [{ ...asset, userId }]);
    throw new ApiError(
      400,
      'not_a_video',
      'The file did not arrive as a video the studio can read. Upload it again.',
    );
  }
  const days = await setting(env.DB, 'media_retention_days');
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE assets SET status = 'ready', upload_id = NULL, expires_at = ?2
       WHERE id = ?1 AND status = 'pending'`,
    ).bind(assetId, now() + days * DAY),
    env.DB.prepare('DELETE FROM upload_parts WHERE asset_id = ?').bind(assetId),
  ]);
  return publicInfo(await findAsset(env.DB, userId, assetId));
}

// --- Deleting ------------------------------------------------------------------

/**
 * Unfinished B2 uploads cancelled one by one in a run, to stay inside the call limit; the
 * cleanup sweep cancels any others.
 */
const MOST_B2_ABORTS = 25;

interface Doomed {
  id: string;
  userId: string;
  key: string;
  status: string;
  uploadId: string | null;
  provider: string;
}

/** Removes videos with their files and results, and refunds work still in progress. */
export async function erase(env: Env, assets: Doomed[]): Promise<void> {
  if (!assets.length) return;
  const db = env.DB;
  // The rows are the only list of the files: without their store, both have to stay.
  const stores = new Map<string, { storage: ObjectStorage; keys: string[] }>();
  for (const { provider } of assets) {
    if (!stores.has(provider)) stores.set(provider, { storage: requireStorage(env, provider), keys: [] });
  }
  // One query for all of them: a Worker may only make so many calls.
  const { results: held } = await db
    .prepare(
      `SELECT t.reservation_id AS id, a.user_id AS userId
       FROM transcripts t JOIN assets a ON a.id = t.asset_id
       WHERE t.status = 'running' AND t.reservation_id IS NOT NULL
         AND t.asset_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(assets.map((asset) => asset.id)))
    .all<{ id: string; userId: string }>();
  for (const reservation of held) {
    // Already charged means the work was delivered; there is nothing to give back.
    await release(db, reservation.userId, reservation.id).catch((error) => {
      if (!(error instanceof ApiError)) throw error;
    });
  }
  let aborts = 0;
  for (const asset of assets) {
    const { storage, keys } = stores.get(asset.provider)!;
    if (
      asset.status === 'pending' &&
      asset.uploadId &&
      (asset.provider !== 'b2' || aborts++ < MOST_B2_ABORTS)
    ) {
      // An upload that the store already dropped or finished cannot be aborted; that is fine.
      await storage.abortMultipart(asset.key, asset.uploadId).catch(() => {});
    }
    keys.push(asset.key);
    // Every name a frame can have, so that a save that was cut short leaves nothing.
    for (let index = 0; index < MAX_FRAMES; index++) {
      keys.push(frameKey(asset.userId, asset.id, index));
    }
  }
  for (const { storage, keys } of stores.values()) await storage.delete(keys);
  // The other rows about each video go with it (ON DELETE CASCADE).
  await db.batch(assets.map((asset) => db.prepare('DELETE FROM assets WHERE id = ?').bind(asset.id)));
}

const DOOMED = `SELECT id, user_id AS userId, r2_key AS key, status, upload_id AS uploadId,
  storage AS provider FROM assets`;

export async function deleteMedia(env: Env, userId: string, id: string): Promise<void> {
  const asset = await env.DB.prepare(`${DOOMED} WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<Doomed>();
  if (!asset) throw new ApiError(404, 'not_found', 'That video is not here.');
  await erase(env, [asset]);
}

/** For account deletion. */
export async function eraseUserMedia(env: Env, userId: string): Promise<void> {
  const { results } = await env.DB.prepare(`${DOOMED} WHERE user_id = ?`).bind(userId).all<Doomed>();
  await erase(env, results);
}

/**
 * Videos past their keeping time, a few per hour. Each store is done on its own, so that
 * one that is down does not stop the other. Calls to B2 leave Cloudflare, where a run may
 * make only 50; hence the smaller batch.
 */
export async function eraseExpired(env: Env, limit?: number): Promise<void> {
  // Without its store a video's files cannot be removed, so its row stays.
  for (const provider of configuredProviders(env)) {
    const { results } = await env.DB.prepare(
      `${DOOMED} WHERE expires_at <= ? AND storage = ? ORDER BY expires_at LIMIT ?`,
    )
      .bind(now(), provider, limit ?? (provider === 'b2' ? 10 : 60))
      .all<Doomed>();
    // One B2 video at a time, so that a file B2 refuses to delete does not hold back the rest.
    const batches = provider === 'b2' ? results.map((asset) => [asset]) : [results];
    for (const batch of batches) {
      await erase(env, batch).catch((error) => console.error('expired videos', provider, error));
    }
  }
}

/**
 * B2 keeps the parts of uploads that never finished until told to drop them. After two days
 * an upload has no video left to belong to: unfinished ones are deleted after one.
 */
export async function sweepUploads(env: Env): Promise<void> {
  await storageFor(env, 'b2')?.abortUnfinished('media/', now() - 2 * UPLOAD_SECONDS);
}

// --- Download links ------------------------------------------------------------

async function linkSignature(env: Env, assetId: string, file: string, expires: number) {
  // A key of its own, so these signatures are no use anywhere else.
  const key = await hmac(requirePepper(env), 'videomcp/file-links/v1');
  return hmac(key, `${assetId}/${file}/${expires}`);
}

/** A link that works for an hour without signing in, for players and downloads. */
export async function fileUrl(env: Env, assetId: string, file: string): Promise<string> {
  const expires = now() + LINK_SECONDS;
  const signature = await linkSignature(env, assetId, file, expires);
  return `/api/files/${assetId}/${file}?exp=${expires}&sig=${signature}`;
}

/** One byte range as `bytes=a-b`, `bytes=a-` or `bytes=-n`. null: the whole file. */
export function byteRange(header: string | undefined, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  if (start >= size || start > end) {
    throw new ApiError(416, 'bad_range', 'That part of the file does not exist.');
  }
  return { start, end };
}

export async function serveFile(
  env: Env,
  request: { assetId: string; file: string; expires: string; signature: string; range?: string; download: boolean },
): Promise<Response> {
  const gone = () => new ApiError(404, 'link_expired', 'This link no longer works. Open the video again.');
  const { assetId, file } = request;
  const expires = Number(request.expires);
  if (!Number.isInteger(expires) || expires <= now()) throw gone();
  if (!constantTimeEqual(request.signature, await linkSignature(env, assetId, file, expires))) {
    throw gone();
  }
  // A deleted or expired video ends its links at once.
  const asset = await env.DB.prepare(
    `SELECT user_id AS userId, r2_key AS key, content_type AS type, size_bytes AS size, filename,
       storage AS provider
     FROM assets WHERE id = ? AND status = 'ready' AND expires_at > ?`,
  )
    .bind(assetId, now())
    .first<{ userId: string; key: string; type: string; size: number; filename: string; provider: string }>();
  if (!asset) throw gone();
  const storage = requireStorage(env, asset.provider);

  let { key, type, size, filename } = asset;
  const index = /^frame-(\d{1,2})$/.exec(file)?.[1];
  if (index !== undefined) {
    const frame = await env.DB.prepare(
      'SELECT size_bytes AS size FROM media_frames WHERE asset_id = ? AND idx = ?',
    )
      .bind(assetId, Number(index))
      .first<{ size: number }>();
    if (!frame) throw gone();
    [key, type, size, filename] = [
      frameKey(asset.userId, assetId, Number(index)),
      'image/jpeg',
      frame.size,
      `frame-${index}.jpg`,
    ];
  } else if (file !== 'video') {
    throw gone();
  }

  const range = byteRange(request.range, size);
  const object = await storage.get(
    key,
    range ? { offset: range.start, length: range.end - range.start + 1 } : undefined,
  );
  if (!object) throw gone();
  const headers = new Headers({
    'Content-Type': type,
    'Content-Length': String(range ? range.end - range.start + 1 : size),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `${request.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
  });
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  return new Response(object.body, { status: range ? 206 : 200, headers });
}
