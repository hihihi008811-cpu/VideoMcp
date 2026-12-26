// Talks to the sandboxed speech engine in /engine/piper. Model files are downloaded and
// kept here, then handed to the engine, which has no storage of its own.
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

async function download(url: string, progress?: (bytes: number) => void): Promise<ArrayBuffer> {
  // Storage can be missing or full. Then the file is simply downloaded again next time.
  const cache = await caches.open(CACHE).catch(() => null);
  const kept = await cache?.match(url).catch(() => undefined);
  if (kept) return kept.arrayBuffer();

  const response = await fetch(url).catch(() => null);
  if (!response?.ok || !response.body) {
    throw new Error('The voice model could not be downloaded. Check your connection.');
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    progress?.(size);
  }
  const file = new Blob(parts);
  await cache?.put(url, new Response(file)).catch(() => {});
  return file.arrayBuffer();
}

async function run(
  model: DeviceModel,
  text: string,
  speed: number,
  status: (message: string) => void,
): Promise<Blob> {
  status('Starting the speech engine…');
  const engine = await start();
  const config = JSON.parse(new TextDecoder().decode(await download(model.configUrl)));
  const id = crypto.randomUUID();
  const request = { id, key: model.modelUrl, config, text, speed, speaker: model.speaker };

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
          const file = await download(model.modelUrl, (bytes) =>
            status(`Downloading the voice: ${Math.round(bytes / 1e6)} of ${total} MB`),
          );
          status('Making speech…');
          engine.postMessage({ ...request, model: file }, '*', [file]);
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
