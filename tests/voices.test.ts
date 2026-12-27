// The voice library and generator: real SQL and routes, stand-in providers.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { app } from '../worker/src/app';
import { toSsml } from '../shared/emotions';
import { getWallet, grantPurchased, reserve } from '../worker/src/lib/credits';
import { makeFpt } from '../worker/src/lib/voice/providers';
import { tidyVoices } from '../worker/src/lib/voice/speech';
import { createTestDb } from './d1';
import { fakeProviders, type FakeProviders } from './voice-fixtures';

const ORIGIN = 'https://videomcp.test';
const TEXT = 'Xin chào các bạn, hôm nay trời đẹp quá.';

let providers: FakeProviders;
let log: typeof console.error;
beforeEach(() => {
  providers = fakeProviders();
  // Provider failures are logged on purpose; keep the test output readable.
  log = console.error;
  console.error = () => {};
});
afterEach(() => {
  providers.restore();
  console.error = log;
});

async function setup(extra: Record<string, string> = { GOOGLE_TTS_API_KEY: 'key' }) {
  const { sqlite, d1 } = createTestDb();
  const env = { DB: d1, AUTH_PEPPER: 'p'.repeat(40), ...extra };

  async function call(method: string, path: string, cookie = '', body?: unknown) {
    const response = await app.request(
      ORIGIN + path,
      {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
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

  const sync = (provider: string) =>
    call('POST', '/api/admin/voices/sync', admin.cookie, { provider });
  const list = async (query = '', cookie = user.cookie) =>
    (await call('GET', `/api/voices?${query}`, cookie)).data;
  const say = (changes: Record<string, unknown> = {}, cookie = user.cookie) =>
    call('POST', '/api/voices/speech', cookie, {
      voiceId: 'google:Standard:vi-VN-Standard-A',
      text: TEXT,
      // 40 characters at 45 Credits per 1,000, rounded up.
      expectedCredits: 2,
      requestId: 'request-0001',
      ...changes,
    });
  const wallet = () => getWallet(d1, user.id);
  const count = (table: string) =>
    sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n as number;

  return { sqlite, d1, env, call, register, admin, user, sync, list, say, wallet, count };
}

test('the library starts empty and only an admin can fill it', async () => {
  const t = await setup({});
  assert.deepEqual((await t.list()).voices, []);
  assert.equal(
    (await t.call('POST', '/api/admin/voices/sync', t.user.cookie, { provider: 'piper' })).status,
    404,
  );
  assert.equal((await t.sync('google')).data.error.code, 'not_configured');
  assert.equal((await t.sync('constructor')).status, 404);
  const facets = (await t.call('GET', '/api/voices/facets', t.user.cookie)).data.facets;
  assert.deepEqual(
    facets.providers.map((item: any) => [item.id, item.configured]),
    [
      ['piper', true],
      ['google', false],
      ['fpt', false],
      ['gemini', false],
    ],
  );
});

test('Google voices with a known price are listed, Vietnamese first', async () => {
  const t = await setup();
  assert.equal((await t.sync('google')).data.found, 5);
  // A second sync must not duplicate anything.
  await t.sync('google');
  assert.equal(t.count('voice_profiles'), 5);
  const { voices } = await t.list();
  assert.deepEqual(
    voices.map((voice: any) => [voice.language, voice.operation, voice.creditsPer1000]),
    [
      ['vi-VN', 'tts_premium', 45],
      ['vi-VN', 'tts_hd', 330],
      ['vi-VN', 'tts_premium', 45],
      ['en-US', 'tts_premium', 45],
      ['de-DE', 'tts_hd', 330],
    ],
  );
  assert.equal((await t.list('gender=male')).voices.length, 2);
  assert.equal((await t.list('language=en-US')).voices.length, 1);
  assert.equal((await t.list('q=tieng+viet')).voices.length, 3);
  assert.equal((await t.list('q=wavenet')).voices.length, 1);
  assert.equal((await t.list('q=%25')).voices.length, 0);
});

test('a voice the provider drops is hidden, and returns as a favorite', async () => {
  const t = await setup();
  await t.sync('google');
  const id = 'google:Standard:vi-VN-Standard-A';
  await t.call('PUT', '/api/voices/favorite', t.user.cookie, { voiceId: id, favorite: true });
  assert.equal((await t.list('list=favorites')).voices[0].id, id);

  const all = providers.google;
  providers.google = all.slice(1);
  // Sync times are whole seconds; make the next one differ.
  t.sqlite.exec('UPDATE voice_profiles SET last_checked_at = last_checked_at - 10');
  await t.sync('google');
  assert.equal((await t.list()).voices.length, 4);
  assert.equal((await t.list('list=favorites')).voices.length, 0);
  assert.equal((await t.say()).data.error.code, 'voice_unavailable');

  providers.google = all;
  t.sqlite.exec('UPDATE voice_profiles SET last_checked_at = last_checked_at - 10');
  await t.sync('google');
  assert.equal((await t.list('list=favorites')).voices[0].id, id);

  providers.google = [];
  assert.equal((await t.sync('google')).data.error.code, 'provider_failed');
  assert.equal((await t.list()).voices.length, 5);
});

test('Piper voices stay hidden until an admin accepts the licence', async () => {
  const t = await setup({});
  // 1 Vietnamese, 40 LibriTTS speakers, 1 German, 1 Danish and 1 Norwegian voice.
  // Research-only ones are left out.
  assert.equal((await t.sync('piper')).data.found, 44);
  assert.equal((await t.list()).voices.length, 0);

  const ids = ['piper:vi_VN-vais1000-medium', 'piper:en_US-libritts_r-medium'];
  const enable = (accepted: boolean) =>
    t.call('POST', '/api/admin/voices/enable', t.admin.cookie, { ids, enabled: true, accepted });
  assert.equal((await enable(false)).data.error.code, 'not_confirmed');
  assert.equal((await enable(true)).status, 200);

  const first = await t.list();
  assert.equal(first.voices.length, 30);
  assert.equal(first.voices[0].language, 'vi-VN');
  assert.equal(first.voices[0].engine, 'device');
  assert.equal(first.voices[0].creditsPer1000, 0);
  assert.match(first.voices[0].device.modelUrl, /^https:\/\/huggingface\.co\/.*vais1000.*\.onnx$/);
  const second = await t.list(`cursor=${encodeURIComponent(first.next)}`);
  assert.equal(second.voices.length, 11);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.voices, ...second.voices].map((v: any) => v.id)).size, 41);

  // The server never speaks for a device voice.
  const refused = await t.say({ voiceId: first.voices[0].id, expectedCredits: 0 });
  assert.equal(refused.data.error.code, 'device_voice');
  await t.call('POST', '/api/voices/used', t.user.cookie, { voiceId: first.voices[0].id });
  assert.equal((await t.list('list=recent')).voices[0].id, first.voices[0].id);
  assert.equal(providers.spoken.length, 0);
});

test('paid speech needs Purchased Credits', async () => {
  const t = await setup();
  await t.sync('google');
  const result = await t.say();
  assert.equal(result.status, 402);
  assert.equal((await t.wallet()).daily, 100);
  assert.equal(providers.spoken.length, 0);
});

test('speech is charged once, at the confirmed price', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');

  const wrong = await t.say({ expectedCredits: 1 });
  assert.equal(wrong.data.error.code, 'price_changed');
  assert.equal(providers.spoken.length, 0);

  const first = await t.say();
  assert.equal(first.status, 200);
  assert.equal(first.data.charged, 2);
  assert.equal(first.data.clip.audio, 'SUQzBAAAAAAA');
  const again = await t.say();
  assert.deepEqual([again.data.charged, again.data.clip.id], [0, first.data.clip.id]);
  assert.equal(providers.spoken.length, 1);
  assert.equal((await t.wallet()).purchased, 98);
  assert.equal((await t.wallet()).daily, 100);

  const other = await t.say({ text: 'Một câu khác hẳn so với câu đầu tiên.' });
  assert.equal(other.data.error.code, 'idempotency_conflict');
  assert.equal((await t.list('list=recent')).voices.length, 1);
});

test('the same request sent twice at once calls the provider once', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  const results = await Promise.all([t.say(), t.say()]);
  assert.equal(providers.spoken.length, 1);
  assert.equal((await t.wallet()).purchased, 98);
  assert.ok(results.some((result) => result.status === 200));
  assert.equal(t.count('voice_clips'), 1);
});

test('a provider failure returns the Credits', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  providers.failing = true;
  const failed = await t.say();
  assert.equal(failed.status, 502);
  assert.match(failed.data.error.message, /Credits were returned/);
  assert.equal((await t.wallet()).purchased, 100);
  assert.equal(t.count('voice_clips'), 0);

  providers.failing = false;
  assert.equal((await t.say()).data.error.code, 'reservation_released');
  assert.equal((await t.say({ requestId: 'request-0002' })).status, 200);
  assert.equal((await t.wallet()).purchased, 98);
});

test('a failure while saving the audio returns the Credits', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  t.sqlite.exec(`CREATE TRIGGER full BEFORE INSERT ON voice_clips
    BEGIN SELECT RAISE(ABORT, 'database full'); END`);
  assert.equal((await t.say()).status, 500);
  assert.equal((await t.wallet()).purchased, 100);
});

test('bad input is refused before anything is charged', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 1000, 'test');
  for (const [changes, code] of [
    [{ text: 'a' }, 'invalid_text'],
    [{ text: 'a'.repeat(2001) }, 'invalid_text'],
    [{ text: 'ế'.repeat(1900) }, 'invalid_text'],
    [{ speed: 9 }, 'invalid_speed'],
    [{ speed: 'fast' }, 'invalid_speed'],
    [{ pitch: 99 }, 'invalid_pitch'],
    [{ requestId: 'x' }, 'invalid_request_id'],
    [{ voiceId: 'google:Studio:en-US-Studio-O' }, 'voice_unavailable'],
  ] as const) {
    assert.equal((await t.say(changes)).data.error.code, code, JSON.stringify(changes));
  }
  assert.equal(providers.spoken.length, 0);
  assert.equal(t.count('credit_reservations'), 0);

  await t.say({ speed: 1.5, pitch: -2 });
  assert.deepEqual(providers.spoken[0].audioConfig, {
    audioEncoding: 'MP3',
    speakingRate: 1.5,
    pitch: -2,
  });
});

test('audio is private and is removed after an hour', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  const { clip } = (await t.say()).data;
  assert.equal(clip.expiresAt - clip.createdAt, 3600);
  assert.equal(
    (await t.call('GET', `/api/voices/clips/${clip.id}`, t.user.cookie)).data.clip.id,
    clip.id,
  );
  assert.equal((await t.call('GET', `/api/voices/clips/${clip.id}`, t.admin.cookie)).status, 404);
  assert.equal((await t.call('GET', '/api/voices/clips', t.admin.cookie)).data.clips.length, 0);

  await tidyVoices(t.d1, clip.expiresAt + 1);
  assert.equal(t.count('voice_clips'), 0);
  assert.equal((await t.say()).data.error.code, 'clip_expired');
  assert.equal((await t.wallet()).purchased, 98);
});

test('the hourly job refunds holds left by requests that stopped half way', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  const at = Math.floor(Date.now() / 1000);
  const id = (
    await reserve(
      t.d1,
      {
        userId: t.user.id,
        operation: 'tts_premium',
        credits: 10,
        idempotencyKey: 'voice:lost-request',
        source: 'web',
      },
      at,
    )
  ).reservation.id;
  const status = () =>
    t.sqlite.prepare('SELECT status FROM credit_reservations WHERE id = ?').get(id)!.status;
  await tidyVoices(t.d1, at + 60);
  assert.equal(status(), 'held');
  await tidyVoices(t.d1, at + 7200);
  assert.equal(status(), 'released');
  assert.equal((await t.wallet()).purchased, 100);
});

test('audio whose charge failed stays hidden until the same request finishes it', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  const breakCharging = () =>
    t.sqlite.exec(`CREATE TRIGGER broken BEFORE INSERT ON usage_logs
      BEGIN SELECT RAISE(ABORT, 'database busy'); END`);
  const clips = async () =>
    (await t.call('GET', '/api/voices/clips', t.user.cookie)).data.clips as { id: string }[];

  breakCharging();
  const failed = await t.say();
  assert.deepEqual([failed.status, failed.data.error.code], [503, 'in_progress']);
  assert.deepEqual(await clips(), []);
  const hidden = t.sqlite.prepare('SELECT id FROM voice_clips').get()!.id as string;
  assert.equal((await t.call('GET', `/api/voices/clips/${hidden}`, t.user.cookie)).status, 404);

  t.sqlite.exec('DROP TRIGGER broken');
  const finished = await t.say();
  assert.deepEqual([finished.status, finished.data.clip.id], [200, hidden]);
  assert.equal(providers.spoken.length, 1);
  assert.equal((await t.wallet()).purchased, 98);

  // Left unfinished, it is refunded and can never be read.
  breakCharging();
  await t.say({ requestId: 'request-0002' });
  t.sqlite.exec('DROP TRIGGER broken');
  await tidyVoices(t.d1, Math.floor(Date.now() / 1000) + 1800);
  assert.equal((await t.wallet()).purchased, 98);
  assert.equal((await clips()).length, 1);
});

test('a lifetime set too short still hands the audio over', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  t.sqlite.exec("UPDATE app_settings SET value = 0 WHERE key = 'voice_clip_ttl_seconds'");
  assert.equal((await t.say()).data.clip.audio, 'SUQzBAAAAAAA');
});

test('a server voice sample is made once and shared', async () => {
  const t = await setup();
  await t.sync('google');
  const listen = (cookie: string) =>
    t.call('POST', '/api/voices/preview', cookie, { voiceId: 'google:Standard:vi-VN-Standard-A' });
  assert.equal((await listen(t.user.cookie)).data.audio, 'SUQzBAAAAAAA');
  assert.equal((await listen(t.admin.cookie)).status, 200);
  assert.equal(providers.spoken.length, 1);
  assert.equal(t.count('credit_reservations'), 0);
});

test('deleting an account removes its audio, favorites and recent voices', async () => {
  const t = await setup();
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 100, 'test');
  await t.say();
  await t.call('PUT', '/api/voices/favorite', t.user.cookie, {
    voiceId: 'google:Standard:vi-VN-Standard-A',
    favorite: true,
  });
  const gone = await t.call('DELETE', '/api/account', t.user.cookie, {
    confirm: 'DELETE',
    clientKey: 'a'.repeat(43),
  });
  assert.equal(gone.status, 200);
  for (const table of ['voice_clips', 'voice_favorites', 'voice_recent']) {
    assert.equal(t.count(table), 0, table);
  }
});

test('the voice pages need a signed-in person', async () => {
  const t = await setup();
  for (const path of ['', '/facets', '/clips', '/one?id=x']) {
    assert.equal((await t.call('GET', `/api/voices${path}`)).status, 401, path);
  }
  assert.equal((await t.say({}, '')).status, 401);
});

test('FPT: the finished file is fetched only from FPT', async () => {
  const env = { FPT_TTS_API_KEY: 'key' } as any;
  const request = { voice: 'banmai', language: 'vi-VN', text: 'Xin chào', speed: 0, pitch: 0 };
  const fpt = makeFpt(async () => {});
  let address = 'https://file01.fpt.ai/audio.mp3';
  let tries = 0;
  const asked: string[] = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    // Workers at this compatibility date reject 'error'.
    assert.notEqual(init?.redirect, 'error');
    if (url.endsWith('.mp3')) assert.equal(init?.redirect, 'manual');
    asked.push(url);
    if (url === 'https://api.fpt.ai/hmi/tts/v5') return Response.json({ error: 0, async: address });
    return ++tries < 3 ? new Response('', { status: 404 }) : new Response(new Uint8Array([1, 2]));
  }) as typeof fetch;

  assert.deepEqual(await fpt.synthesize!(env, request), {
    contentType: 'audio/mpeg',
    base64: 'AQI=',
  });
  assert.equal(tries, 3);
  for (address of [
    'http://file01.fpt.ai/a.mp3',
    'https://fpt.ai.evil.example/a.mp3',
    'https://169.254.169.254/latest',
  ]) {
    asked.length = 0;
    await assert.rejects(fpt.synthesize!(env, request), /unexpected answer/);
    assert.equal(asked.length, 1, address);
  }
});

const GEMINI_KEY = { GEMINI_API_KEY: 'key' };

test('Gemini voices are listed once and found under any language', async () => {
  const t = await setup(GEMINI_KEY);
  assert.equal((await t.sync('gemini')).data.found, 30);
  await t.sync('gemini');
  assert.equal(t.count('voice_profiles'), 30);
  const { voices } = await t.list('language=vi-VN');
  assert.equal(voices.length, 30);
  assert.deepEqual(
    [voices[0].language, voices[0].engine, voices[0].creditsPer1000, voices[0].maxCharacters],
    ['mul', 'server', 330, 400],
  );
  assert.equal((await t.list('gender=female')).voices.length, 14);
  assert.equal((await t.list('q=tieng+viet+kore')).voices.length, 1);
});

test('Gemini speech sends directions for each mood and charges the typed text', async () => {
  const t = await setup(GEMINI_KEY);
  await t.sync('gemini');
  await grantPurchased(t.d1, t.user.id, 1000, 'test');
  const text = '[vui] Xin chào các bạn. [buồn] Tạm biệt.';
  // 40 characters, tags included, at 330 Credits per 1,000.
  const say = (changes: Record<string, unknown> = {}) =>
    t.say({ voiceId: 'gemini:flash-lite:Kore', text, expectedCredits: 14, ...changes });

  const made = await say();
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.clip.contentType, 'audio/wav');
  assert.equal(made.data.charged, 14);
  const sent = providers.spoken[0];
  assert.equal(sent.model, 'gemini-3.8-flash-lite-tts');
  assert.deepEqual(sent.generation_config.speech_config, [{ voice: 'Kore' }]);
  assert.deepEqual(
    sent.input[0].content.map((part: any) => [part.text, part.annotations[0].style]),
    [
      ['Xin chào các bạn.', 'happy, warm and smiling'],
      ['Tạm biệt.', 'sad and subdued'],
    ],
  );

  const long = await say({ text: 'a'.repeat(401), requestId: 'request-long' });
  assert.equal(long.data.error.code, 'invalid_text');
  const empty = await say({ text: '[vui] [nghỉ]', requestId: 'request-tags' });
  assert.equal(empty.data.error.code, 'invalid_text');

  providers.failing = true;
  const refused = await say({ requestId: 'request-fail' });
  assert.match(refused.data.error.message, /limit.*Your Credits were returned/);
  assert.equal((await t.wallet()).purchased, 986);
});

test('tags become SSML for Google and are removed for FPT', async () => {
  const t = await setup({ GOOGLE_TTS_API_KEY: 'key' });
  await t.sync('google');
  await grantPurchased(t.d1, t.user.id, 1000, 'test');
  const text = '[sad] Xin chào.';
  const price = Math.ceil((toSsml(text).length * 45) / 1000);
  // The typed text alone would cost 1 Credit.
  assert.equal((await t.say({ text, expectedCredits: 1 })).data.error.code, 'price_changed');
  const made = await t.say({ text, expectedCredits: price });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(providers.spoken[0].input.ssml, toSsml(text));
  assert.equal(made.data.clip.characters, toSsml(text).length);

  let body = '';
  const fpt = makeFpt(async () => {});
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    if (String(input).endsWith('.mp3')) return new Response('ID3');
    body = String(init?.body);
    return Response.json({ error: 0, async: 'https://file01.fpt.ai/a.mp3' });
  }) as typeof fetch;
  await fpt.synthesize!({ FPT_TTS_API_KEY: 'k' } as any, {
    voice: 'banmai',
    language: 'vi-VN',
    text: '[vui] Xin chào [nghỉ] bạn',
    speed: 0,
    pitch: 0,
  });
  assert.equal(body, 'Xin chào bạn');
});

test('device voice files come through this site, only for voices in use', async () => {
  const t = await setup({ GOOGLE_TTS_API_KEY: 'key' });
  await t.sync('piper');
  await t.sync('google');
  const id = 'piper:vi_VN-vais1000-medium:0';
  const file = (kind: string, voice = id, headers: Record<string, string> = {}) =>
    app.request(
      `${ORIGIN}/api/voices/file/${kind}?voice=${encodeURIComponent(voice)}`,
      { headers: { cookie: t.user.cookie, ...headers } },
      t.env,
    );

  // Not switched on yet.
  assert.equal((await file('model')).status, 404);
  t.sqlite.exec("UPDATE voice_models SET enabled = 1 WHERE id = 'piper:vi_VN-vais1000-medium'");

  const model = await file('model');
  assert.equal(model.status, 200);
  assert.equal(await model.text(), 'data');
  assert.equal(model.headers.get('content-type'), 'application/octet-stream');
  assert.match(providers.files[0]!.url, /^https:\/\/huggingface\.co\/rhasspy\/.*medium\.onnx$/);
  await file('config');
  assert.match(providers.files[1]!.url, /\.onnx\.json$/);
  const sample = await file('sample', id, { range: 'bytes=0-1' });
  assert.equal(sample.status, 206);
  assert.equal(sample.headers.get('content-range'), 'bytes 0-1/4');
  assert.equal(providers.files[2]!.range, 'bytes=0-1');

  assert.equal((await file('other')).status, 404);
  assert.equal((await file('model', 'google:Standard:vi-VN-Standard-A')).status, 404);
  assert.equal((await file('model', 'https://example.com/x')).status, 404);
  assert.equal(
    (await app.request(`${ORIGIN}/api/voices/file/model?voice=${id}`, {}, t.env)).status,
    401,
  );

  providers.fileStatus = 403;
  const refused = await file('config');
  assert.equal(refused.status, 502);
  assert.match(((await refused.json()) as any).error.message, /Hugging Face.*403/);
});
