// A studio with an admin and one person, for the video tests.
import assert from 'node:assert/strict';
import { PART_BYTES } from '../shared/media';
import { app } from '../worker/src/app';
import { getWallet } from '../worker/src/lib/credits';
import { createTestDb } from './d1';
import { fakeBucket, fakeSpeech } from './media-fixtures';
import { MP4 } from './media-helpers';

export const ORIGIN = 'https://videomcp.test';

export async function setup(
  options: { storage?: boolean; speech?: boolean; env?: Record<string, string> } = {},
) {
  const { sqlite, d1 } = createTestDb();
  const r2 = fakeBucket();
  const speech = fakeSpeech();
  const env: any = {
    DB: d1,
    AUTH_PEPPER: 'p'.repeat(40),
    ...(options.storage === false ? {} : { MEDIA: r2.bucket }),
    ...(options.speech === false ? {} : { AI: speech.ai }),
    ...options.env,
  };

  async function send(path: string, init: RequestInit = {}) {
    return app.request(ORIGIN + path, init, env);
  }

  async function call(method: string, path: string, cookie = '', body?: unknown) {
    const response = await send(path, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      data: (await response.json()) as any,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
    };
  }

  async function register(email: string) {
    const result = await call('POST', '/api/auth/register', '', {
      email,
      clientKey: 'a'.repeat(43),
      displayName: 'Lan',
    });
    assert.equal(result.status, 201);
    return { cookie: result.cookie, id: result.data.user.id as string };
  }

  const admin = await register('admin@example.com');
  sqlite.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.id);
  const user = await register('user@example.com');

  const start = (changes: Record<string, unknown> = {}, cookie = user.cookie) =>
    call('POST', '/api/media', cookie, {
      filename: 'Chợ Tết.mp4',
      type: 'video/mp4',
      size: 1000,
      durationMs: 60_000,
      width: 1080,
      height: 1920,
      rightsConfirmed: true,
      ...changes,
    });

  async function part(id: string, number: number, bytes: Uint8Array, cookie = user.cookie) {
    const response = await send(`/api/media/${id}/parts/${number}`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie,
        'content-type': 'application/octet-stream',
        'content-length': String(bytes.length),
      },
      body: bytes,
    });
    return { status: response.status, data: (await response.json()) as any };
  }

  /** A finished upload of a small MP4. */
  async function upload(changes: Record<string, unknown> = {}, cookie = user.cookie) {
    const size = (changes.size as number) ?? 1000;
    const created = await start(changes, cookie);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const file = MP4(size);
    for (let n = 1; n <= created.data.parts; n++) {
      const sent = await part(
        created.data.id,
        n,
        file.subarray((n - 1) * PART_BYTES, n * PART_BYTES),
        cookie,
      );
      assert.equal(sent.status, 200, JSON.stringify(sent.data));
    }
    const done = await call('POST', `/api/media/${created.data.id}/complete`, cookie, {});
    assert.equal(done.status, 200, JSON.stringify(done.data));
    return { id: created.data.id as string, file };
  }

  const detail = (id: string, cookie = user.cookie) => call('GET', `/api/media/${id}`, cookie);

  /** Sends one chunk of sound, `length` seconds of silence. */
  async function chunk(id: string, index: number, startMs: number, text: string) {
    const response = await send(`/api/media/${id}/transcript/parts/${index}?start=${startMs}`, {
      method: 'PUT',
      headers: { origin: ORIGIN, cookie: user.cookie, 'content-type': 'text/plain' },
      body: text,
    });
    return { status: response.status, data: (await response.json()) as any };
  }

  const transcribe = (id: string, changes: Record<string, unknown> = {}) =>
    call('POST', `/api/media/${id}/transcript`, user.cookie, {
      durationMs: 60_000,
      parts: 3,
      language: null,
      expectedCredits: 6,
      ...changes,
    });

  async function frames(id: string, pictures: Uint8Array[]) {
    const form = new FormData();
    form.append('at', JSON.stringify(pictures.map((_, i) => i * 1000)));
    for (const picture of pictures) form.append('frame', new Blob([picture]), 'frame.jpg');
    const response = await send(`/api/media/${id}/frames`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: user.cookie },
      body: form,
    });
    return { status: response.status, data: (await response.json()) as any };
  }

  const wallet = () => getWallet(d1, user.id);
  const count = (table: string) =>
    sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n as number;

  return {
    sqlite, d1, env, r2, speech, send, call, register, admin, user, start, part, upload, detail,
    chunk, transcribe, frames, wallet, count,
  };
}
