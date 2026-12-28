// Video upload and analysis: real SQL and routes, an in-memory bucket and model.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { base64 } from '../shared/encoding';
import {
  looksLikeVideo,
  PART_BYTES,
  pickFrames,
  readSpeech,
  SAMPLE_RATE,
  splitAtQuiet,
  videoType,
  wavBytes,
  wavTextMs,
} from '../shared/media';
import { app } from '../worker/src/app';
import { getWallet, grantPurchased } from '../worker/src/lib/credits';
import { cleanupMedia } from '../worker/src/lib/cleanup';
import { byteRange } from '../worker/src/lib/media';
import { createTestDb } from './d1';
import { fakeBucket, fakeSpeech } from './media-fixtures';
import { byteRangeCases, MP4, seconds } from './media-helpers';

const ORIGIN = 'https://videomcp.test';

let log: typeof console.error;
beforeEach(() => {
  // Failures are logged on purpose; keep the test output readable.
  log = console.error;
  console.error = () => {};
});
afterEach(() => {
  console.error = log;
});

async function setup(options: { storage?: boolean; speech?: boolean } = {}) {
  const { sqlite, d1 } = createTestDb();
  const r2 = fakeBucket();
  const speech = fakeSpeech();
  const env: any = {
    DB: d1,
    AUTH_PEPPER: 'p'.repeat(40),
    ...(options.storage === false ? {} : { MEDIA: r2.bucket }),
    ...(options.speech === false ? {} : { AI: speech.ai }),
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

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

test('a video is uploaded in parts, listed and played through a signed link', async () => {
  const t = await setup();
  const { id, file } = await t.upload({ size: PART_BYTES + 500 });

  const list = await t.call('GET', '/api/media', t.user.cookie);
  assert.equal(list.data.media.length, 1);
  assert.equal(list.data.media[0].status, 'ready');
  assert.equal(list.data.storage.usedBytes, PART_BYTES + 500);
  assert.equal(list.data.storage.quotaBytes, 1_000_000_000);
  assert.equal(list.data.media[0].key, undefined, 'the storage key is not shown');

  const { media } = (await t.detail(id)).data;
  const days = (media.expiresAt - media.createdAt) / 86_400;
  assert.ok(days >= 7 && days < 7.01);

  // No cookie: the link is the permission.
  const all = await t.send(media.videoUrl);
  assert.equal(all.status, 200);
  assert.equal(all.headers.get('content-type'), 'video/mp4');
  assert.equal(all.headers.get('accept-ranges'), 'bytes');
  assert.equal((await all.arrayBuffer()).byteLength, file.length);

  const some = await t.send(media.videoUrl, { headers: { range: 'bytes=4-7' } });
  assert.equal(some.status, 206);
  assert.equal(some.headers.get('content-range'), `bytes 4-7/${file.length}`);
  assert.equal(await some.text(), 'ftyp');

  const download = await t.send(`${media.videoUrl}&download=1`);
  assert.match(download.headers.get('content-disposition')!, /^attachment; .*Ch%E1%BB%A3/);
  await download.arrayBuffer();

  assert.equal((await t.send(media.videoUrl.replace(/sig=./, 'sig=_'))).status, 404);
  assert.equal((await t.send(media.videoUrl.replace(/exp=\d+/, 'exp=1'))).status, 404);
  assert.equal((await t.send(media.videoUrl.replace('/video?', '/frame-0?'))).status, 404);

  // Deleting ends the link and frees the file.
  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).status, 200);
  assert.equal((await t.send(media.videoUrl)).status, 404);
  assert.equal(t.r2.objects.size, 0);
  assert.equal(t.count('assets'), 0);
});

test('upload rules are enforced by the server', async () => {
  const t = await setup();
  const refused = async (changes: Record<string, unknown>, code: string) => {
    const result = await t.start(changes);
    assert.equal(result.data.error?.code, code, JSON.stringify(changes));
  };
  await refused({ type: 'image/png', filename: 'a.png' }, 'unsupported_type');
  await refused({ size: 300_000_001 }, 'too_large');
  await refused({ durationMs: 901_000 }, 'too_long');
  await refused({ rightsConfirmed: false }, 'rights_required');
  await refused({ width: -1 }, 'invalid_size');

  const { data } = await t.start({ size: PART_BYTES + 10 });
  assert.equal(data.parts, 2);
  assert.equal((await t.part(data.id, 1, MP4(100))).data.error.code, 'bad_part');
  assert.equal((await t.part(data.id, 3, MP4(10))).data.error.code, 'bad_part');
  assert.equal((await t.part(data.id, 2, MP4(11))).data.error.code, 'bad_part');
  const early = await t.call('POST', `/api/media/${data.id}/complete`, t.user.cookie, {});
  assert.equal(early.data.error.code, 'incomplete');
  assert.equal((await t.detail(data.id)).data.error.code, 'not_uploaded');

  // Another person sees nothing and can change nothing.
  assert.equal((await t.part(data.id, 2, MP4(10), t.admin.cookie)).status, 404);
  assert.equal((await t.detail(data.id, t.admin.cookie)).status, 404);
  assert.equal((await t.call('DELETE', `/api/media/${data.id}`, t.admin.cookie)).status, 404);
});

test('a file that is not a video is thrown away', async () => {
  const t = await setup();
  const { data } = await t.start();
  await t.part(data.id, 1, new Uint8Array(1000));
  const done = await t.call('POST', `/api/media/${data.id}/complete`, t.user.cookie, {});
  assert.equal(done.data.error.code, 'not_a_video');
  assert.equal(t.r2.objects.size, 0);
  assert.equal(t.count('assets'), 0);
});

test('without R2 the site works and uploading is off', async () => {
  const t = await setup({ storage: false });
  const list = await t.call('GET', '/api/media', t.user.cookie);
  assert.equal(list.data.storageReady, false);
  assert.equal((await t.start()).data.error.code, 'storage_off');
});

test('storage limits hold per person and for the whole studio', async () => {
  const t = await setup();
  t.sqlite.exec(`UPDATE app_settings SET value = 1500 WHERE key = 'storage_free_bytes'`);
  await t.upload();
  assert.equal((await t.start()).data.error.code, 'storage_full');

  t.sqlite.exec(`UPDATE app_settings SET value = 1500 WHERE key = 'storage_total_bytes'`);
  assert.equal((await t.start({}, t.admin.cookie)).data.error.code, 'studio_full');
});

test('extra storage is off until an admin sells it, and only Purchased Credits pay', async () => {
  const t = await setup();
  const buy = (requestId = 'request-0001', planId = 'plus1', expectedCredits = 150) =>
    t.call('POST', '/api/media/storage', t.user.cookie, { planId, requestId, expectedCredits });
  assert.equal((await buy()).data.error.code, 'addons_off');
  assert.equal((await t.call('GET', '/api/media', t.user.cookie)).data.storage.plans.length, 0);

  const asUser = await t.call('PATCH', '/api/admin/storage', t.user.cookie, { addonsEnabled: true });
  assert.equal(asUser.status, 404);
  await t.call('PATCH', '/api/admin/storage', t.admin.cookie, { addonsEnabled: true });
  // 100 Daily Credits are not enough, and would not count anyway.
  assert.equal((await buy()).data.error.code, 'insufficient_credits');

  await grantPurchased(t.d1, t.user.id, 1000, 'pay-1');
  assert.equal((await buy('request-0002', 'plus1', 10)).data.error.code, 'price_changed');
  const bought = await buy('request-0003');
  assert.equal(bought.data.storage.quotaBytes, 2_000_000_000);
  await buy('request-0003');
  assert.equal(t.count('storage_purchases'), 1);
  const wallet = await t.wallet();
  assert.equal(wallet.purchased, 850);
  assert.equal(wallet.daily, 100);
  const usage = await t.call('GET', '/api/credits/usage', t.user.cookie);
  assert.equal(usage.data.entries[0].label, 'Extra storage');

  // At most half the studio is sold: 4.5 of 9 GB.
  assert.equal((await buy('request-0004', 'plus3', 400)).status, 200);
  const soldOut = await buy('request-0005', 'plus1');
  assert.equal(soldOut.data.error.code, 'sold_out');
  assert.equal((await t.wallet()).purchased, 450);

  const report = await t.call('GET', '/api/admin/storage', t.admin.cookie);
  assert.equal(report.data.report.soldBytes, 4_000_000_000);
});

test('a transcript is paid for once, when all of it is there', async () => {
  const t = await setup();
  const { id } = await t.upload();
  assert.equal((await t.transcribe(id, { expectedCredits: 5 })).data.error.code, 'price_changed');
  assert.equal((await t.wallet()).daily, 100);

  assert.deepEqual((await t.transcribe(id)).data, { done: [] });
  assert.equal((await t.wallet()).daily, 94);
  const sound = seconds(20);
  assert.deepEqual((await t.chunk(id, 0, 0, sound)).data, { complete: false });
  // Sending a chunk again does not run the model again.
  await t.chunk(id, 0, 0, sound);
  assert.equal(t.speech.calls.length, 1);
  assert.equal(t.speech.calls[0]!.language, undefined);
  assert.equal((await t.detail(id)).data.media.segments.length, 0, 'hidden until paid');

  await t.chunk(id, 1, 20_000, sound);
  assert.equal(t.speech.calls[1]!.language, 'vi', 'the language heard first is kept');
  assert.deepEqual((await t.chunk(id, 2, 40_000, sound)).data, { complete: true });

  const { media } = (await t.detail(id)).data;
  assert.equal(media.transcript, 'done');
  assert.equal(media.language, 'vi');
  assert.deepEqual(
    media.segments.map((line: any) => [line.start, line.end, line.text]),
    [
      [0.5, 2, 'xin chào các bạn'],
      [20.5, 22, 'xin chào các bạn'],
      [40.5, 42, 'xin chào các bạn'],
    ],
  );
  assert.equal((await t.wallet()).daily, 94);
  assert.equal((await t.transcribe(id)).data.error.code, 'already_done');
  const usage = await t.call('GET', '/api/credits/usage', t.user.cookie);
  assert.equal(usage.data.entries[0].label, 'Transcription');
});

test('no more sound is transcribed than was paid for', async () => {
  const t = await setup();
  const { id } = await t.upload();
  await t.transcribe(id, { durationMs: 20_000, parts: 3, expectedCredits: 2 });
  await t.chunk(id, 0, 0, seconds(19));
  const extra = await t.chunk(id, 1, 19_000, seconds(19));
  assert.equal(extra.data.error.code, 'invalid_audio');
  assert.equal((await t.chunk(id, 1, 19_000, 'AAAA'.repeat(40))).data.error.code, 'invalid_audio');
  assert.equal((await t.chunk(id, 3, 0, seconds(1))).data.error.code, 'invalid_audio');
  assert.equal(t.speech.calls.length, 1);

  // Longer than the video says it is.
  const second = await t.upload();
  const long = await t.transcribe(second.id, { durationMs: 70_000, parts: 4 });
  assert.equal(long.data.error.code, 'invalid_audio');
});

test('chunks sent at the same moment cannot pass the paid total', async () => {
  const t = await setup();
  const { id } = await t.upload();
  await t.transcribe(id, { durationMs: 20_000, parts: 3, expectedCredits: 2 });
  const sound = seconds(19);
  const results = await Promise.all([0, 1, 2].map((n) => t.chunk(id, n, n * 100, sound)));
  assert.equal(results.filter((result) => result.status === 200).length, 1);
  assert.equal(t.speech.calls.length, 1);
  assert.equal((await t.detail(id)).data.media.transcript, 'running');
});

test('key frames stay inside the studio limit', async () => {
  const t = await setup();
  const { id } = await t.upload();
  t.sqlite.exec(`UPDATE app_settings SET value = 1004 WHERE key = 'storage_total_bytes'`);
  assert.equal((await t.frames(id, [JPEG])).data.error.code, 'storage_full');
  assert.equal(t.count('media_frames'), 0);
});

test('one person keeps at most 50 videos, and deleting the account removes them all', async () => {
  const t = await setup();
  for (let n = 0; n < 50; n++) {
    if (n % 15 === 0) t.sqlite.exec("DELETE FROM rate_limits");
    assert.equal((await t.start()).status, 201);
  }
  t.sqlite.exec('DELETE FROM rate_limits');
  assert.equal((await t.start()).data.error.code, 'too_many');
  const removed = await t.call('DELETE', '/api/account', t.user.cookie, {
    confirm: 'DELETE',
    clientKey: 'a'.repeat(43),
  });
  assert.equal(removed.status, 200);
  assert.equal(t.count('assets'), 0);
  assert.equal(t.r2.uploads.size, 0);
});

test('a failed, stopped or abandoned transcript is refunded', async () => {
  const t = await setup();
  const { id } = await t.upload();
  const sound = seconds(20);

  // One bad answer: the job stays open for another try.
  await t.transcribe(id);
  t.speech.state.error = 'upstream timeout';
  assert.equal((await t.chunk(id, 0, 0, sound)).data.error.code, 'transcription_failed');
  assert.equal((await t.wallet()).daily, 94);

  // The free allowance is gone: refunded at once.
  t.speech.state.error = '4006: you have used up your daily free allocation of 10,000 neurons';
  assert.equal((await t.chunk(id, 0, 0, sound)).data.error.code, 'transcription_used_up');
  assert.equal((await t.wallet()).daily, 100);
  assert.equal((await t.chunk(id, 0, 0, sound)).data.error.code, 'no_job');

  // Stopped by the person.
  t.speech.state.error = null;
  await t.transcribe(id);
  await t.chunk(id, 0, 0, sound);
  await t.call('DELETE', `/api/media/${id}/transcript`, t.user.cookie);
  assert.equal((await t.wallet()).daily, 100);

  // Trying again keeps the chunk already done, and charges once more.
  const calls = t.speech.calls.length;
  assert.deepEqual((await t.transcribe(id)).data, { done: [0] });
  await t.chunk(id, 1, 20_000, sound);
  assert.equal(t.speech.calls.length, calls + 1);

  // Left alone for an hour: the cleanup refunds it.
  t.sqlite.exec('UPDATE transcripts SET updated_at = updated_at - 3600');
  await cleanupMedia(t.env);
  assert.equal((await t.wallet()).daily, 100);
  assert.equal((await t.detail(id)).data.media.transcript, 'failed');
});

test('one person cannot use up the free transcription of everyone', async () => {
  const t = await setup();
  const { id } = await t.upload();
  t.sqlite.exec(`UPDATE app_settings SET value = 30 WHERE key = 'transcribe_user_daily_seconds'`);
  await t.transcribe(id);
  await t.chunk(id, 0, 0, seconds(20));
  const over = await t.chunk(id, 1, 20_000, seconds(20));
  assert.equal(over.data.error.code, 'daily_limit');
  assert.equal((await t.wallet()).daily, 100);
});

test('transcription needs the speech model and enough Credits', async () => {
  const off = await setup({ speech: false });
  const first = await off.upload();
  assert.equal((await off.transcribe(first.id)).data.error.code, 'transcription_off');

  const t = await setup();
  const { id } = await t.upload({ durationMs: 900_000 });
  t.sqlite.exec(`UPDATE app_settings SET value = 0 WHERE key = 'daily_credits'`);
  t.sqlite.exec('DELETE FROM credit_wallets');
  const result = await t.transcribe(id, { durationMs: 900_000, parts: 60, expectedCredits: 90 });
  assert.equal(result.data.error.code, 'insufficient_credits');
  assert.equal(t.count('transcripts'), 0);
});

test('key frames are saved once, cost nothing and are served as pictures', async () => {
  const t = await setup();
  const { id } = await t.upload();
  assert.equal((await t.frames(id, [new Uint8Array(10)])).data.error.code, 'invalid_frames');
  assert.equal((await t.frames(id, [])).data.error.code, 'invalid_frames');

  t.r2.failures.put = true;
  assert.equal((await t.frames(id, [JPEG, JPEG])).status, 500);
  t.r2.failures.put = false;

  assert.equal((await t.frames(id, [JPEG, JPEG])).status, 200);
  assert.equal((await t.wallet()).daily, 100);
  assert.equal((await t.frames(id, [JPEG])).data.error.code, 'already_done');

  const { media } = (await t.detail(id)).data;
  assert.deepEqual(media.keyframes.map((frame: any) => frame.atMs), [0, 1000]);
  const picture = await t.send(media.keyframes[1].url);
  assert.equal(picture.headers.get('content-type'), 'image/jpeg');
  assert.equal((await picture.arrayBuffer()).byteLength, JPEG.length);
  const list = await t.call('GET', '/api/media', t.user.cookie);
  assert.equal(list.data.storage.usedBytes, 1000 + 2 * JPEG.length);
});

test('expired videos and deleted accounts leave no files behind', async () => {
  const t = await setup();
  const old = await t.upload();
  await t.frames(old.id, [JPEG]);
  const kept = await t.upload();
  const unfinished = (await t.start()).data.id;
  await t.part(unfinished, 1, MP4(1000));

  t.sqlite.prepare('UPDATE assets SET expires_at = 1 WHERE id IN (?, ?)').run(old.id, unfinished);
  assert.equal((await t.detail(old.id)).status, 404, 'gone before the cleanup runs');
  await cleanupMedia(t.env);
  assert.equal(t.count('assets'), 1);
  assert.equal(t.count('media_frames'), 0);
  assert.equal(t.r2.uploads.size, 0);
  assert.deepEqual([...t.r2.objects.keys()], [`media/${t.user.id}/${kept.id}/video`]);

  await t.transcribe(kept.id);
  const removed = await t.call('DELETE', '/api/account', t.user.cookie, {
    confirm: 'DELETE',
    clientKey: 'a'.repeat(43),
  });
  assert.equal(removed.status, 200);
  assert.equal(t.r2.objects.size, 0);
  assert.equal(t.count('assets'), 0);
  const held = t.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_reservations WHERE status = 'held'");
  assert.equal(held.get()!.n, 0);
});

test('large bodies are refused except where video data is expected', async () => {
  const t = await setup();
  const big = 'x'.repeat(20_000);
  const result = await t.call('POST', '/api/media', t.user.cookie, { filename: big });
  assert.equal(result.status, 413);
});

// --- The shared rules ----------------------------------------------------------

test('video types and their first bytes are checked', () => {
  assert.equal(videoType('video/webm', 'a'), 'video/webm');
  assert.equal(videoType('', 'Clip.MOV'), 'video/quicktime');
  assert.equal(videoType('image/png', 'a.mp4'), null);
  assert.ok(looksLikeVideo(MP4(20), 'video/mp4'));
  assert.ok(looksLikeVideo(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]), 'video/webm'));
  assert.ok(!looksLikeVideo(MP4(20), 'video/webm'));
  assert.ok(!looksLikeVideo(new Uint8Array(20), 'video/mp4'));
});

test('sound is cut into chunks at quiet moments', () => {
  const samples = new Float32Array(65 * SAMPLE_RATE).fill(0.5);
  samples.fill(0, 17 * SAMPLE_RATE, 18 * SAMPLE_RATE);
  const chunks = splitAtQuiet(samples);
  assert.ok(chunks[0]!.to > 17 * SAMPLE_RATE && chunks[0]!.to < 18 * SAMPLE_RATE);
  chunks.forEach((chunk, index) => {
    assert.equal(chunk.from, index ? chunks[index - 1]!.to : 0);
    const length = (chunk.to - chunk.from) / SAMPLE_RATE;
    assert.ok(length <= 20 && length >= 1, `chunk of ${length} s`);
  });
  assert.equal(chunks.at(-1)!.to, samples.length);
  // Never a last chunk too short to hear.
  const tight = splitAtQuiet(new Float32Array(20 * SAMPLE_RATE + 10));
  assert.ok(tight.at(-1)!.to - tight.at(-1)!.from >= SAMPLE_RATE);
});

test('the server measures a chunk itself and refuses other formats', () => {
  const text = seconds(20);
  assert.equal(wavTextMs(text), 20_000);
  assert.equal(wavTextMs(base64(wavBytes(new Float32Array(SAMPLE_RATE + 1)))), 1000);
  // A header that claims less sound than follows it.
  const lie = wavBytes(new Float32Array(SAMPLE_RATE));
  new DataView(lie.buffer).setUint32(40, 320, true);
  assert.equal(wavTextMs(base64(lie)), null);
  const stereo = wavBytes(new Float32Array(SAMPLE_RATE));
  stereo[22] = 2;
  assert.equal(wavTextMs(base64(stereo)), null);
  assert.equal(wavTextMs(seconds(21)), null);
});

test('speech answers in any of the three shapes become timed lines', () => {
  assert.deepEqual(readSpeech({ segments: [{ start: 1, end: 99, text: 'a' }] }, 10_000, 5000), [
    { start: 11, end: 15, text: 'a' },
  ]);
  const vtt = 'WEBVTT\n\n00:00.500 --> 00:02.000\nxin chào\n';
  assert.deepEqual(readSpeech({ segments: [{ vtt: 'x' }], vtt }, 0, 5000), [
    { start: 0.5, end: 2, text: 'xin chào' },
  ]);
  assert.deepEqual(readSpeech({ text: ' hi ' }, 2000, 3000), [{ start: 2, end: 5, text: 'hi' }]);
  assert.deepEqual(readSpeech({ text: '  ' }, 0, 3000), []);
  assert.deepEqual(readSpeech(null, 0, 3000), []);
});

test('frames are kept where the picture changes', () => {
  const still = pickFrames(Array(30).fill(0));
  assert.equal(still.length, 6);
  assert.equal(still[0], 0);
  const changes = Array(30).fill(0);
  changes[10] = 90;
  changes[20] = 60;
  const picked = pickFrames(changes);
  assert.ok(picked.includes(10) && picked.includes(20));
  assert.ok(pickFrames(Array(60).fill(100)).length <= 20);
  assert.deepEqual(pickFrames([0, 0]), [0, 1]);
});

test('byte ranges are read as browsers send them', () => {
  for (const [header, size, expected] of byteRangeCases) {
    if (expected === 'refused') assert.throws(() => byteRange(header, size));
    else assert.deepEqual(byteRange(header, size), expected, String(header));
  }
});
