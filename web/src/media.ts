// What the phone does with a video: reads its facts, uploads it in parts, cuts out
// the sound for the transcript and takes pictures at scene changes.

import { base64 } from '../../shared/encoding';
import {
  chunkMs,
  FRAME_WIDTH,
  partLength,
  pickFrames,
  SAMPLE_RATE,
  splitAtQuiet,
  videoType,
  wavBytes,
} from '../../shared/media';
import { api, RequestError, send } from './api';

/** Files chosen in this visit, so analysing a fresh upload needs no download. */
export const pickedFiles = new Map<string, Blob>();

export interface VideoFacts {
  durationMs: number;
  width: number;
  height: number;
}

const unreadable = () =>
  new Error('This phone cannot read that video. Try an MP4 recorded with the camera app.');

/** Resolves on the video's next `event`, or fails on an error or after a while. */
function next(video: HTMLVideoElement, event: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (failure?: Error) => {
      clearTimeout(timer);
      video.removeEventListener(event, good);
      video.removeEventListener('error', bad);
      signal?.removeEventListener('abort', stopped);
      if (failure) reject(failure);
      else resolve();
    };
    const good = () => done();
    const bad = () => done(unreadable());
    const stopped = () => done(new RequestError(0, 'stopped', 'Stopped.'));
    const timer = setTimeout(bad, 20_000);
    video.addEventListener(event, good);
    video.addEventListener('error', bad);
    signal?.addEventListener('abort', stopped);
  });
}

async function withVideo<T>(source: Blob, work: (video: HTMLVideoElement) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(source);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const loaded = next(video, 'loadedmetadata');
    video.src = url;
    await loaded;
    return await work(video);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export function videoFacts(file: Blob): Promise<VideoFacts> {
  return withVideo(file, async (video) => {
    // Some recordings do not say how long they are until the end is looked for.
    if (!Number.isFinite(video.duration)) {
      const found = next(video, 'durationchange');
      video.currentTime = 1e9;
      await found;
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw unreadable();
    return {
      durationMs: Math.max(1, Math.round(video.duration * 1000)),
      width: video.videoWidth,
      height: video.videoHeight,
    };
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tries again after a lost connection or a busy server; other refusals are final. */
async function retry<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (signal.aborted) throw new RequestError(0, 'stopped', 'Stopped.');
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof RequestError) || attempt >= 4) throw error;
      const busy = error.code === 'rate_limited';
      const passing = error.code === 'network' || error.code === 'unknown' || error.status === 502;
      if (!busy && !passing) throw error;
      await pause(busy ? 20_000 : attempt * 2000);
    }
  }
}

export async function uploadVideo(
  file: File,
  facts: VideoFacts,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<string> {
  const { id, partBytes, parts } = await api<{ id: string; partBytes: number; parts: number }>(
    '/media',
    'POST',
    {
      filename: file.name,
      type: videoType(file.type, file.name) ?? file.type,
      size: file.size,
      ...facts,
      rightsConfirmed: true,
    },
  );
  try {
    for (let number = 1; number <= parts; number++) {
      const from = (number - 1) * partBytes;
      const piece = file.slice(from, from + partLength(file.size, number));
      await retry(
        () =>
          send(`/media/${id}/parts/${number}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            body: piece,
            signal,
          }),
        signal,
      );
      onProgress(number, parts);
    }
    await retry(() => api(`/media/${id}/complete`, 'POST', {}), signal);
  } catch (error) {
    // Frees the space an unfinished upload would hold. If this fails too, it expires.
    await api(`/media/${id}`, 'DELETE').catch(() => {});
    throw error;
  }
  pickedFiles.set(id, file);
  return id;
}

/** The video's sound as 16 kHz mono. */
export async function extractSound(video: Blob): Promise<Float32Array> {
  let audio: AudioBuffer;
  try {
    const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    audio = await context.decodeAudioData(await video.arrayBuffer());
  } catch {
    throw new Error(
      'No sound could be read from this video. It may have none, or this phone cannot decode it.',
    );
  }
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i]! += data[i]! / audio.numberOfChannels;
  }
  return mono;
}

export async function transcribe(
  id: string,
  samples: Float32Array,
  options: { language: string | null; expectedCredits: number },
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const chunks = splitAtQuiet(samples);
  const durationMs = chunks.reduce((sum, chunk) => sum + chunkMs(chunk.to - chunk.from), 0);
  const { done } = await api<{ done: number[] }>(`/media/${id}/transcript`, 'POST', {
    durationMs,
    parts: chunks.length,
    ...options,
  });
  const have = new Set(done);
  onProgress(have.size, chunks.length);
  for (const [index, { from, to }] of chunks.entries()) {
    // The last one is sent even if it is there already: it is what finishes the job.
    if (have.has(index) && index < chunks.length - 1) continue;
    const sound = base64(wavBytes(samples.subarray(from, to)));
    await retry(
      () =>
        send(`/media/${id}/transcript/parts/${index}?start=${chunkMs(from)}`, {
          method: 'PUT',
          headers: { 'content-type': 'text/plain' },
          body: sound,
          signal,
        }),
      signal,
    );
    have.add(index);
    onProgress(have.size, chunks.length);
  }
}

const jpeg = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(unreadable())), 'image/jpeg', 0.7),
  );

/** Looks at up to 60 moments and keeps the ones where the picture changes. */
export function grabFrames(
  source: Blob,
  durationMs: number,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<{ atMs: number; picture: Blob }[]> {
  return withVideo(source, async (video) => {
    const total = Math.min(60, Math.max(8, Math.round(durationMs / 3000)));
    const large = document.createElement('canvas');
    large.width = Math.min(FRAME_WIDTH, video.videoWidth || FRAME_WIDTH);
    large.height = Math.round((large.width * video.videoHeight) / video.videoWidth) || large.width;
    const small = document.createElement('canvas');
    small.width = small.height = 16;
    const draw = large.getContext('2d')!;
    const glance = small.getContext('2d', { willReadFrequently: true })!;
    const shots: { atMs: number; picture: Blob }[] = [];
    const changes: number[] = [];
    let before: Uint8ClampedArray | null = null;
    for (let index = 0; index < total; index++) {
      const atMs = Math.floor(((index + 0.5) * durationMs) / total);
      const arrived = next(video, 'seeked', signal);
      video.currentTime = atMs / 1000;
      await arrived;
      draw.drawImage(video, 0, 0, large.width, large.height);
      glance.drawImage(large, 0, 0, small.width, small.height);
      const now = glance.getImageData(0, 0, small.width, small.height).data;
      let difference = 0;
      for (let i = 0; before && i < now.length; i++) difference += Math.abs(now[i]! - before[i]!);
      changes.push(before ? difference / (small.width * small.height * 3) : 0);
      before = now;
      shots.push({ atMs, picture: await jpeg(large) });
      onProgress(index + 1, total);
    }
    return pickFrames(changes).map((index) => shots[index]!);
  });
}

export function saveFrames(
  id: string,
  frames: { atMs: number; picture: Blob }[],
): Promise<unknown> {
  const form = new FormData();
  form.append('at', JSON.stringify(frames.map((frame) => frame.atMs)));
  frames.forEach((frame, index) => form.append('frame', frame.picture, `frame-${index}.jpg`));
  // The browser writes the multipart content type itself.
  return send(`/media/${id}/frames`, { method: 'POST', body: form });
}
