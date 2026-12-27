// Talks to the sandboxed speech engine in /engine/piper. Model files are downloaded and
// kept here, then handed to the engine, which has no storage of its own.
import { deviceSegments } from '../../shared/emotions';
import type { DeviceModel } from '../../shared/voices';

const CACHE = 'piper-models-v1';
const START_TIMEOUT = 60_000;
const SPEAK_TIMEOUT = 5 * 60_000;

let started: Promise<Window> | null = null;
let frame: HTMLIFrameElement | null = null;
let queue: Promise<unknown> = Promise.resolve();

function stop() {
  frame?.remove();
  frame = null;
  started = null;
}

function start(): Promise<Window> {
  started ??= new Promise<Window>((resolve, reject) => {
    frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts');
    frame.src = '/engine/piper';
    frame.hidden = true;
    frame.title = 'Speech engine';
    const fail = () => {
      clearTimeout(timer);
      removeEventListener('message', listen);
      stop();
      reject(new Error('The speech engine could not start. Check your connection and try again.'));
    };
    const timer = setTimeout(fail, START_TIMEOUT);
    function listen(event: MessageEvent) {
      if (!frame || event.source !== frame.contentWindow) return;
      if (event.data?.failed) return fail();
      if (!event.data?.ready) return;
      clearTimeout(timer);
      removeEventListener('message', listen);
      resolve(frame.contentWindow!);
    }
    addEventListener('message', listen);
    document.body.append(frame);
  });
  return started;
}

/**
 * Through this site first: some networks and browsers cannot reach the model host. The host
 * itself is the fallback.
 */
async function fetchFile(own: string, source: string): Promise<Response> {
  const first = await fetch(own).catch(() => null);
  if (first?.ok && first.body) return first;
  const second = await fetch(source).catch(() => null);
  if (second?.ok && second.body) return second;
  const detail = await first?.json().catch(() => null);
  const reason = first ? `HTTP ${first.status}` : 'no connection';
  throw new Error(
    detail?.error?.message ?? `The voice model could not be downloaded (${reason}).`,
  );
}

/** Kept under the source address, so files downloaded earlier are still found. */
async function download(
  own: string,
  source: string,
  progress?: (bytes: number) => void,
  expected = 0,
): Promise<ArrayBuffer> {
  // Storage can be missing or full. Then the file is simply downloaded again next time.
  const cache = await caches.open(CACHE).catch(() => null);
  const kept = await cache?.match(source).catch(() => undefined);
  if (kept) return kept.arrayBuffer();

  const response = await fetchFile(own, source);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = response.body!.getReader();
  for (;;) {
    const next = await reader.read().catch(() => null);
    if (!next) throw new Error('The download was interrupted. Tap Generate again.');
    if (next.done) break;
    parts.push(next.value);
    size += next.value.length;
    progress?.(size);
  }
  // A half file must never be kept.
  if (size < expected * 0.99) throw new Error('The download was cut off. Tap Generate again.');
  const file = new Blob(parts);
  await cache?.put(source, new Response(file)).catch(() => {});
  return file.arrayBuffer();
}

async function run(
  voiceId: string,
  model: DeviceModel,
  text: string,
  speed: number,
  status: (message: string) => void,
): Promise<Blob> {
  status('Starting the speech engine…');
  const engine = await start();
  const file = (kind: 'model' | 'config') =>
    `/api/voices/file/${kind}?voice=${encodeURIComponent(voiceId)}`;
  const settings = await download(file('config'), model.configUrl);
  let config;
  try {
    config = JSON.parse(new TextDecoder().decode(settings));
  } catch {
    await caches.open(CACHE).then((cache) => cache.delete(model.configUrl)).catch(() => {});
    throw new Error('The voice settings were damaged. Tap Generate again.');
  }
  const id = crypto.randomUUID();
  const segments = deviceSegments(text, speed);
  const request = { id, key: model.modelUrl, config, segments, speaker: model.speaker };

  return new Promise<Blob>((resolve, reject) => {
    const finish = (error: string | null, audio?: Blob) => {
      clearTimeout(timer);
      removeEventListener('message', listen);
      if (audio) return resolve(audio);
      stop(); // A fresh engine next time: this one may be out of memory.
      reject(new Error(error ?? 'The speech engine stopped.'));
    };
    const timer = setTimeout(() => finish('This took too long. Try a shorter text.'), SPEAK_TIMEOUT);
    async function listen(event: MessageEvent) {
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data;
      if (data?.failed) return finish(null);
      if (data?.id !== id) return;
      if (data.error) return finish(data.error);
      if (data.wav) return finish(null, new Blob([data.wav], { type: 'audio/wav' }));
      if (data.needModel) {
        try {
          const total = Math.round(model.sizeBytes / 1e6);
          const weights = await download(
            file('model'),
            model.modelUrl,
            (bytes) => status(`Downloading the voice: ${Math.round(bytes / 1e6)} of ${total} MB`),
            model.sizeBytes,
          );
          status('Making speech…');
          engine.postMessage({ ...request, model: weights }, '*', [weights]);
        } catch (failure) {
          finish((failure as Error).message);
        }
      }
    }
    addEventListener('message', listen);
    status('Making speech…');
    engine.postMessage(request, '*');
  });
}

/** One request at a time: the engine holds a single model. */
export function speakOnDevice(...args: Parameters<typeof run>): Promise<Blob> {
  const next = queue.then(() => run(...args));
  queue = next.catch(() => {});
  return next;
}
