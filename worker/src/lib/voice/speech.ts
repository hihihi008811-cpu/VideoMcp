// Making audio with server voices: estimate, confirm, reserve, then capture or refund.
import { priceFor } from '../../../../shared/credits';
import { billedText, stripTags } from '../../../../shared/emotions';
import { cleanText, countCharacters, type Clip, type ClipInfo } from '../../../../shared/voices';
import type { Env } from '../../env';
import { capture, release, reserve } from '../credits';
import { sha256 } from '../crypto';
import { ApiError, now } from '../http';
import { rateLimit } from '../rateLimit';
import { findVoice, markRecent } from './catalog';
import { PROVIDERS, type Audio } from './providers';

/** Providers limit requests by bytes; Vietnamese letters take up to three each. */
const MAX_BYTES = 5000;
const MIN_CHARACTERS = 3;
/** A hold older than this belongs to a request that died. */
const STALE_SECONDS = 15 * 60;
const KEY = /^[A-Za-z0-9_-]{8,80}$/;

const PREVIEW_TEXT: Record<string, string> = {
  mul: 'Xin chào, đây là giọng đọc thử của tôi. Hello, this is my voice.',
  vi: 'Xin chào, đây là giọng đọc thử của tôi.',
  en: 'Hello, this is a short sample of my voice.',
  zh: '你好，这是我的声音示例。',
  cmn: '你好，这是我的声音示例。',
  ja: 'こんにちは、これは私の声のサンプルです。',
  ko: '안녕하세요, 제 목소리 샘플입니다.',
  fr: 'Bonjour, voici un court exemple de ma voix.',
  de: 'Hallo, das ist eine kurze Probe meiner Stimme.',
  es: 'Hola, esta es una breve muestra de mi voz.',
  th: 'สวัสดี นี่คือตัวอย่างเสียงของฉัน',
  id: 'Halo, ini contoh singkat suara saya.',
};
/** Digits are read in the voice's own language, so they suit any language. */
const previewText = (language: string) =>
  PREVIEW_TEXT[language.split('-')[0]!] ?? '1, 2, 3, 4, 5.';

const synthesizer = (provider: keyof typeof PROVIDERS) => {
  const synthesize = PROVIDERS[provider].synthesize;
  if (!synthesize) {
    throw new ApiError(400, 'device_voice', 'This voice is made on your own device.');
  }
  return synthesize;
};

/** Calls the provider and turns any failure into one message. */
async function speak(action: () => Promise<Audio>): Promise<Audio> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error(error);
    throw new ApiError(502, 'provider_failed', 'The voice provider did not answer.');
  }
}

/** A short free sample. It is generated once per voice and then reused for everyone. */
export async function preview(env: Env, userId: string, voiceId: unknown): Promise<Audio> {
  const { voice, external } = await findVoice(env, userId, voiceId);
  const synthesize = synthesizer(voice.provider);
  const saved = () =>
    env.DB.prepare(
      `SELECT content_type AS contentType, audio_base64 AS base64 FROM voice_previews
       WHERE voice_id = ?1`,
    )
      .bind(voice.id)
      .first<Audio>();
  const existing = await saved();
  if (existing) return existing;

  // New samples cost the owner money, so they are limited per person and in total.
  await rateLimit(env.DB, `preview:${userId}`, 20, 600);
  await rateLimit(env.DB, `preview-day:${userId}`, 50, 86_400);
  await rateLimit(env.DB, 'preview:all', 500, 86_400);
  const audio = await speak(() =>
    synthesize(env, {
      voice: external,
      language: voice.language,
      text: previewText(voice.language),
      speed: voice.speed?.default ?? 1,
      pitch: 0,
    }),
  );
  await env.DB.prepare(
    `INSERT INTO voice_previews (voice_id, content_type, audio_base64, created_at)
     VALUES (?1, ?2, ?3, ?4) ON CONFLICT (voice_id) DO NOTHING`,
  )
    .bind(voice.id, audio.contentType, audio.base64, now())
    .run();
  return audio;
}

const CLIP = `id, voice_name AS voiceName, characters, credits, created_at AS createdAt,
  expires_at AS expiresAt, content_type AS contentType, audio_base64 AS audio`;

// Audio can be read back only once its charge is final, so nobody gets it unpaid.
const PAID = `EXISTS (SELECT 1 FROM credit_reservations r
  WHERE r.id = voice_clips.reservation_id AND r.status = 'captured')`;

export async function getClip(db: D1Database, userId: string, id: string, at = now()) {
  const clip = await db
    .prepare(
      `SELECT ${CLIP} FROM voice_clips
       WHERE id = ?1 AND user_id = ?2 AND expires_at > ?3 AND ${PAID}`,
    )
    .bind(id, userId, at)
    .first<Clip>();
  if (!clip) throw new ApiError(404, 'clip_expired', 'That audio is no longer kept.');
  return clip;
}

export async function listClips(db: D1Database, userId: string, at = now()) {
  const { results } = await db
    .prepare(
      `SELECT id, voice_name AS voiceName, characters, credits, created_at AS createdAt,
         expires_at AS expiresAt
       FROM voice_clips WHERE user_id = ?1 AND expires_at > ?2 AND ${PAID}
       ORDER BY rowid DESC LIMIT 20`,
    )
    .bind(userId, at)
    .all<ClipInfo>();
  return results;
}

export interface SpeechInput {
  voiceId: unknown;
  text: unknown;
  speed?: unknown;
  pitch?: unknown;
  /** The price the person agreed to. */
  expectedCredits: unknown;
  /** The same key never charges twice. */
  requestId: unknown;
}

/** Checks a request and prices it. Nothing is charged here. */
export async function quote(
  env: Env,
  userId: string,
  input: Pick<SpeechInput, 'voiceId' | 'text' | 'speed' | 'pitch'>,
) {
  const { voice, external } = await findVoice(env, userId, input.voiceId);
  synthesizer(voice.provider);
  const text = typeof input.text === 'string' ? cleanText(input.text) : '';
  const limit = await env.DB.prepare(
    `SELECT value FROM app_settings WHERE key = 'voice_max_characters'`,
  ).first<{ value: number }>();
  const max = Math.min(limit?.value ?? 2000, voice.maxCharacters ?? Infinity);
  // Tags alone are nothing to say.
  if (countCharacters(stripTags(text)) < MIN_CHARACTERS || countCharacters(text) > max) {
    throw new ApiError(400, 'invalid_text', `Write ${MIN_CHARACTERS} to ${max} characters.`);
  }
  // Emotion tags change what is sent, and the price follows what is sent.
  const billed = billedText(voice.provider, text);
  const characters = countCharacters(billed);
  if (new TextEncoder().encode(billed).length > MAX_BYTES) {
    throw new ApiError(400, 'invalid_text', 'This text is too long for one request. Split it.');
  }
  const pick = (value: unknown, range: typeof voice.speed, name: string, fallback: number) => {
    if (value === undefined || value === null) return range?.default ?? fallback;
    if (!range) {
      if (value === fallback) return fallback;
      throw new ApiError(400, `invalid_${name}`, `This voice cannot change ${name}.`);
    }
    if (typeof value !== 'number' || !(value >= range.min && value <= range.max)) {
      throw new ApiError(400, `invalid_${name}`, `Choose ${name} from ${range.min} to ${range.max}.`);
    }
    // Whole steps only: some providers accept nothing else.
    return Math.round(Math.round(value / range.step) * range.step * 100) / 100;
  };
  const speed = pick(input.speed, voice.speed, 'speed', 1);
  const pitch = pick(input.pitch, voice.pitch, 'pitch', 0);
  const credits = priceFor({ credits: voice.creditsPer1000, unit: '1000_chars' }, characters);
  return { voice, external, text, characters, speed, pitch, credits };
}

export async function generate(
  env: Env,
  userId: string,
  input: SpeechInput,
  source: 'web' | 'mcp',
  at = now(),
): Promise<{ clip: Clip; charged: number }> {
  const key = input.requestId;
  if (typeof key !== 'string' || !KEY.test(key)) {
    throw new ApiError(400, 'invalid_request_id', 'Send a request id of 8 to 80 characters.');
  }
  const request = await quote(env, userId, input);
  if (input.expectedCredits !== request.credits) {
    throw new ApiError(
      409,
      'price_changed',
      `This costs ${request.credits} Credits. Confirm that price.`,
    );
  }
  const { voice, external, text, speed, pitch, credits, characters } = request;
  const synthesize = synthesizer(voice.provider);
  await rateLimit(env.DB, `speech:${userId}`, 10, 60);

  const fingerprint = await sha256(JSON.stringify([voice.id, text, speed, pitch]));
  const { reservation, created } = await reserve(
    env.DB,
    {
      userId,
      operation: voice.operation,
      credits,
      idempotencyKey: `voice:${key}`,
      source,
      jobId: fingerprint,
    },
    at,
  );
  const clipFor = () =>
    env.DB.prepare(`SELECT ${CLIP} FROM voice_clips WHERE reservation_id = ?1 AND expires_at > ?2`)
      .bind(reservation.id, at)
      .first<Clip>();

  if (!created) {
    // A repeat of an earlier request: hand back the same audio, never charge or call again.
    const clip = await clipFor();
    if (clip) {
      await capture(env.DB, userId, reservation.id, at);
      return { clip, charged: 0 };
    }
    if (reservation.status === 'captured') {
      throw new ApiError(410, 'clip_expired', 'That audio is no longer kept. Generate it again.');
    }
    throw new ApiError(409, 'in_progress', 'This audio is still being made. Wait a moment.');
  }

  let audio: Audio;
  try {
    audio = await speak(() =>
      synthesize(env, { voice: external, language: voice.language, text, speed, pitch }),
    );
    const settings = await env.DB.prepare(
      `SELECT value FROM app_settings WHERE key = 'voice_clip_ttl_seconds'`,
    ).first<{ value: number }>();
    // The audio is saved before the charge becomes final.
    await env.DB.prepare(
      `INSERT INTO voice_clips (id, user_id, voice_id, voice_name, reservation_id,
         idempotency_key, characters, credits, content_type, audio_base64, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    )
      .bind(
        crypto.randomUUID(),
        userId,
        voice.id,
        voice.name,
        reservation.id,
        key,
        characters,
        credits,
        audio.contentType,
        audio.base64,
        at,
        // Never so short that the audio is gone before it can be handed over.
        at + Math.max(60, settings?.value ?? 3600),
      )
      .run();
  } catch (error) {
    await release(env.DB, userId, reservation.id, at);
    if (error instanceof ApiError) {
      throw new ApiError(error.status, error.code, `${error.message} Your Credits were returned.`);
    }
    console.error(error);
    throw new ApiError(500, 'server_error', 'The audio could not be saved. Your Credits were returned.');
  }

  try {
    await capture(env.DB, userId, reservation.id, at);
  } catch (error) {
    console.error(error);
    // The same request id finishes the job. The web page keeps it for this code.
    throw new ApiError(
      503,
      'in_progress',
      'The audio is made but the charge is not confirmed. Send the same request again.',
    );
  }
  // Only a convenience: it must not fail a request that was already charged.
  await markRecent(env.DB, userId, voice.id, at).catch((error) => console.error(error));
  return { clip: (await clipFor())!, charged: credits };
}

/**
 * Run by the hourly job: returns the Credits of requests that stopped half way (their audio
 * was never handed over) and removes old audio.
 */
export async function tidyVoices(db: D1Database, at = now()): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id AS userId FROM credit_reservations
       WHERE status = 'held' AND idempotency_key LIKE 'voice:%' AND created_at < ?1
       LIMIT 20`,
    )
    .bind(at - STALE_SECONDS)
    .all<{ id: string; userId: string }>();
  for (const hold of results) await release(db, hold.userId, hold.id, at);
  await db.prepare('DELETE FROM voice_clips WHERE expires_at <= ?1').bind(at).run();
}
