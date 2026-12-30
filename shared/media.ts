// Rules for uploaded videos and their analysis, shared by the website and the Worker.
// Sizes are decimal (1 MB = 1,000,000 bytes), as phones show them.

export const MAX_VIDEO_BYTES = 300_000_000;
export const MAX_VIDEO_SECONDS = 15 * 60;
/** Videos one person can keep at once, however small they are. */
export const MAX_VIDEOS = 50;
/** Upload parts are all this size except the last one. R2 needs at least 5 MiB. */
export const PART_BYTES = 8 * 1024 * 1024;

export const VIDEO_TYPES = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
} as const;
export type VideoType = keyof typeof VIDEO_TYPES;

/** Phones sometimes send no type, so the file name is the fallback. */
export function videoType(type: unknown, filename: unknown): VideoType | null {
  if (typeof type === 'string' && type in VIDEO_TYPES) return type as VideoType;
  if (type !== '' || typeof filename !== 'string') return null;
  const extension = filename.toLowerCase().split('.').pop();
  const match = Object.entries(VIDEO_TYPES).find(([, ending]) => ending === extension);
  return match ? (match[0] as VideoType) : null;
}

/** Whether the first bytes are those of the container the file claims to be. */
export function looksLikeVideo(head: Uint8Array, type: VideoType): boolean {
  if (head.length < 12) return false;
  if (type === 'video/webm') {
    return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  }
  // MP4 and MOV start with a box: four bytes of length, then its four-letter name.
  const box = String.fromCharCode(...head.subarray(4, 8));
  return ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box);
}

export function partCount(size: number): number {
  return Math.ceil(size / PART_BYTES);
}

/** The exact length part `number` (from 1) of a file must have. */
export function partLength(size: number, number: number): number {
  return number < partCount(size) ? PART_BYTES : size - PART_BYTES * (partCount(size) - 1);
}

export type JobStatus = 'running' | 'done' | 'failed';

export interface MediaInfo {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  durationMs: number;
  width: number;
  height: number;
  status: 'pending' | 'ready';
  createdAt: number;
  expiresAt: number;
  transcript: JobStatus | null;
  /** How many key frames are saved. */
  frames: number;
}

export interface Segment {
  /** Seconds from the start of the video. */
  start: number;
  end: number;
  text: string;
}

export interface MediaDetail extends MediaInfo {
  videoUrl: string;
  language: string | null;
  segments: Segment[];
  keyframes: { atMs: number; url: string }[];
}

export interface StoragePlan {
  id: string;
  label: string;
  bytes: number;
  credits: number;
  days: number;
}

export interface Storage {
  usedBytes: number;
  quotaBytes: number;
  addonBytes: number;
  retentionDays: number;
  /** Empty while the owner has not switched add-ons on. */
  plans: StoragePlan[];
}

/** One step of the admin's storage test. */
export interface StorageCheck {
  name: string;
  ok: boolean;
  /** Why it failed, or nothing. */
  detail: string;
}

export interface StorageReport {
  storageReady: boolean;
  /** Where new uploads go; null when STORAGE_PROVIDER holds an unknown name. */
  provider: 'r2' | 'b2' | null;
  /** What keeps that store from working: setting names, never their values. */
  problems: string[];
  videos: number;
  usedBytes: number;
  totalBytes: number;
  soldBytes: number;
  addonsEnabled: boolean;
  plans: StoragePlan[];
}

export interface MediaList {
  /** False while the site owner has not set up file storage. */
  storageReady: boolean;
  transcriptionReady: boolean;
  media: MediaInfo[];
  storage: Storage;
}

// --- Sound ---------------------------------------------------------------------

/** What the speech-to-text model is given: 16 kHz mono 16-bit WAV. */
export const SAMPLE_RATE = 16_000;
export const CHUNK_MIN_SECONDS = 12;
export const CHUNK_MAX_SECONDS = 20;
/** Enough for the longest video, cut as short as chunks get. */
export const MAX_CHUNKS = Math.ceil(MAX_VIDEO_SECONDS / CHUNK_MIN_SECONDS) + 1;
const WAV_HEADER = 44;
/** The longest chunk as Base64 text, which is how it is sent. */
export const MAX_CHUNK_TEXT = Math.ceil((WAV_HEADER + CHUNK_MAX_SECONDS * SAMPLE_RATE * 2) / 3) * 4;

export const chunkMs = (samples: number): number => Math.floor((samples * 1000) / SAMPLE_RATE);

/**
 * Cuts sound into chunks of 12 to 20 seconds, each cut at the quietest moment in
 * that window so words are not split.
 */
export function splitAtQuiet(samples: Float32Array): { from: number; to: number }[] {
  const window = SAMPLE_RATE / 5;
  const step = SAMPLE_RATE / 20;
  const chunks: { from: number; to: number }[] = [];
  let from = 0;
  while (samples.length - from > CHUNK_MAX_SECONDS * SAMPLE_RATE) {
    // Always leave at least a second for the chunk that follows.
    const limit = Math.min(from + CHUNK_MAX_SECONDS * SAMPLE_RATE, samples.length - SAMPLE_RATE);
    let best = limit;
    let quietest = Infinity;
    for (let at = from + CHUNK_MIN_SECONDS * SAMPLE_RATE; at + window <= limit; at += step) {
      let energy = 0;
      for (let i = at; i < at + window; i++) energy += samples[i]! * samples[i]!;
      if (energy < quietest) {
        quietest = energy;
        best = at + window / 2;
      }
    }
    chunks.push({ from, to: best });
    from = best;
  }
  if (samples.length > from) chunks.push({ from, to: samples.length });
  return chunks;
}

export function wavBytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(WAV_HEADER + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const word = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  word(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  word(8, 'WAVE');
  word(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(WAV_HEADER + i * 2, Math.round(value * 32767), true);
  }
  return bytes;
}

/**
 * The length in milliseconds of a Base64 WAV in exactly the format above, or null.
 * Measured from the text's own length, so a false header cannot shorten the sound.
 */
export function wavTextMs(text: string): number | null {
  if (text.length < 64 || text.length > MAX_CHUNK_TEXT || text.length % 4 !== 0) return null;
  let head: string;
  try {
    head = atob(text.slice(0, 60));
  } catch {
    return null;
  }
  const size = (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
  const number = (at: number, length: number) => {
    let value = 0;
    for (let i = length - 1; i >= 0; i--) value = value * 256 + head.charCodeAt(at + i);
    return value;
  };
  const valid =
    head.slice(0, 4) === 'RIFF' &&
    head.slice(8, 16) === 'WAVEfmt ' &&
    number(16, 4) === 16 &&
    number(20, 2) === 1 &&
    number(22, 2) === 1 &&
    number(24, 4) === SAMPLE_RATE &&
    number(34, 2) === 16 &&
    head.slice(36, 40) === 'data' &&
    number(40, 4) === size - WAV_HEADER;
  return valid ? Math.floor((size - WAV_HEADER) / (SAMPLE_RATE / 500)) : null;
}

// --- Frames --------------------------------------------------------------------

export const MAX_FRAMES = 20;
export const MAX_FRAME_BYTES = 150_000;
export const FRAME_WIDTH = 320;

/**
 * Which sampled pictures to keep. `changes[i]` is how much picture i differs from
 * the one before (0 to 255). Keeps the first, then the biggest scene changes, and
 * spreads extra ones out when a video barely changes. Returns indexes in order.
 */
export function pickFrames(changes: number[], most = MAX_FRAMES, least = 6): number[] {
  if (!changes.length) return [];
  const kept = new Set([0]);
  const gap = Math.max(1, Math.floor(changes.length / most / 2));
  const free = (index: number) => [...kept].every((other) => Math.abs(other - index) > gap);
  changes
    .map((change, index) => ({ change, index }))
    .filter(({ change }) => change >= 18)
    .sort((a, b) => b.change - a.change)
    .forEach(({ index }) => {
      if (kept.size < most && free(index)) kept.add(index);
    });
  const wanted = Math.min(least, changes.length, most);
  for (let slot = 1; kept.size < wanted && slot <= changes.length; slot++) {
    // The points furthest from what is already kept, one at a time.
    let best = -1;
    let distance = 0;
    for (let index = 0; index < changes.length; index++) {
      const nearest = Math.min(...[...kept].map((other) => Math.abs(other - index)));
      if (nearest > distance) [best, distance] = [index, nearest];
    }
    if (best < 0) break;
    kept.add(best);
  }
  return [...kept].sort((a, b) => a - b);
}

// --- Speech-to-text answers ------------------------------------------------------

const clockSeconds = (text: string) =>
  text.split(':').reduce((total, part) => total * 60 + Number(part.replace(',', '.')), 0);

function fromVtt(vtt: string): Segment[] {
  const segments: Segment[] = [];
  for (const block of vtt.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((line) => line.includes('-->'));
    if (at < 0) continue;
    const [start, end] = lines[at]!.split('-->').map((time) => clockSeconds(time.trim().split(' ')[0]!));
    segments.push({ start: start!, end: end!, text: lines.slice(at + 1).join(' ') });
  }
  return segments;
}

/**
 * Turns the model's answer for one chunk into timed lines on the video's clock.
 * The answer may carry timed segments, subtitle text or only plain text.
 */
export function readSpeech(answer: unknown, startMs: number, lengthMs: number): Segment[] {
  const data = (typeof answer === 'object' && answer ? answer : {}) as Record<string, unknown>;
  const timed = Array.isArray(data.segments)
    ? (data.segments as Record<string, unknown>[]).flatMap((item) =>
        typeof item?.start === 'number' && typeof item.end === 'number' && typeof item.text === 'string'
          ? [{ start: item.start, end: item.end, text: item.text }]
          : [],
      )
    : [];
  let lines = timed.length ? timed : typeof data.vtt === 'string' ? fromVtt(data.vtt) : [];
  if (!lines.length && typeof data.text === 'string') {
    lines = [{ start: 0, end: lengthMs / 1000, text: data.text }];
  }
  const length = lengthMs / 1000;
  const inside = (value: number) => (Number.isFinite(value) ? Math.min(length, Math.max(0, value)) : 0);
  const round = (value: number) => Math.round(value * 100) / 100;
  return lines.flatMap((line) => {
    const text = line.text.replace(/\s+/g, ' ').trim();
    return text
      ? [
          {
            start: round(startMs / 1000 + inside(line.start)),
            end: round(startMs / 1000 + Math.max(inside(line.start), inside(line.end))),
            text,
          },
        ]
      : [];
  });
}

/** 75.4 becomes "1:15". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function sizeText(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return bytes >= 1e9
    ? `${Math.round(bytes / 1e8) / 10} GB`
    : `${Math.max(0.1, Math.round(bytes / 1e5) / 10)} MB`;
}
