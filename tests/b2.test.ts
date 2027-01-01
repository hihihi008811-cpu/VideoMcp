// Backblaze B2: the adapter and the whole video flow against an in-memory stand-in.
// Nothing here talks to Backblaze; the real check is Admin → Video storage → Test storage.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import { PART_BYTES, type StorageCheck } from '../shared/media';
import { cleanupMedia } from '../worker/src/lib/cleanup';
import { chosenProvider, storageProblems, storageReady } from '../worker/src/lib/storage';
import { md5Base64 } from '../worker/src/lib/storage/md5';
import { sign } from '../worker/src/lib/storage/sigv4';
import { B2_ENV, fakeB2 } from './fake-b2';
import { MP4 } from './media-helpers';
import { ORIGIN, setup } from './media-setup';

let b2: ReturnType<typeof fakeB2>;
let restore: () => void;
let log: typeof console.error;
let logged: string[];
beforeEach(() => {
  b2 = fakeB2();
  restore = b2.install();
  log = console.error;
  logged = [];
  console.error = (...args: unknown[]) => void logged.push(args.map((a) => String(a)).join(' '));
});
afterEach(() => {
  restore();
  console.error = log;
});

const onB2 = () => setup({ env: B2_ENV });
type Studio = Awaited<ReturnType<typeof setup>>;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const videoName = (t: Studio, id: string) => `media/${t.user.id}/${id}/video`;
const link = async (t: Studio, id: string): Promise<string> =>
  (await t.detail(id)).data.media.videoUrl;
const bytesOf = async (response: Response) => Buffer.from(await response.arrayBuffer());
const provider = (t: Studio, id: string) =>
  t.sqlite.prepare('SELECT storage FROM assets WHERE id = ?').get(id)!.storage;
const noSecrets = (text: string) => {
  assert.ok(!text.includes(B2_ENV.B2_APPLICATION_KEY), 'the application key leaked');
  assert.ok(!text.includes(B2_ENV.B2_KEY_ID), 'the key id leaked');
};

// --- Signing --------------------------------------------------------------------

/** The published examples in AWS's "Signature Calculations for the Authorization Header". */
test('requests are signed as in the AWS examples', async () => {
  const base = {
    host: 'examplebucket.s3.amazonaws.com',
    keyId: 'AKIAIOSFODNN7EXAMPLE',
    secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    at: new Date('2013-05-24T00:00:00Z'),
  };
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const signatureOf = async (input: Parameters<typeof sign>[0]) =>
    /Signature=([0-9a-f]+)$/.exec((await sign(input)).authorization!)![1];

  assert.equal(
    await signatureOf({
      ...base, method: 'GET', path: '/test.txt', query: [],
      headers: { range: 'bytes=0-9' }, payloadHash: empty,
    }),
    'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );
  assert.equal(
    await signatureOf({
      ...base, method: 'GET', path: '/', query: [['max-keys', '2'], ['prefix', 'J']],
      headers: {}, payloadHash: empty,
    }),
    '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
  );
  assert.equal(
    await signatureOf({
      ...base, method: 'GET', path: '/', query: [['lifecycle', '']], headers: {}, payloadHash: empty,
    }),
    'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543',
  );
  assert.equal(
    await signatureOf({
      ...base, method: 'PUT', path: '/test%24file.text', query: [],
      headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    }),
    '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
  );
});

test('the MD5 the delete request needs is right', () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 1000, 100_000]) {
    const data = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) % 256);
    assert.equal(md5Base64(data), createHash('md5').update(data).digest('base64'), `${length} bytes`);
  }
});

// --- Settings -------------------------------------------------------------------

test('R2 stays the store until STORAGE_PROVIDER says otherwise', () => {
  assert.equal(chosenProvider({} as any), 'r2');
  assert.equal(chosenProvider({ STORAGE_PROVIDER: ' B2 ' } as any), 'b2');
  assert.equal(chosenProvider({ STORAGE_PROVIDER: 'gcs' } as any), null);
  assert.equal(storageReady({ ...B2_ENV } as any), true);
  assert.equal(storageReady({ ...B2_ENV, B2_ENDPOINT: 's3.us-west-004.backblazeb2.com' } as any), true);
});

test('wrong B2 settings are named, never quoted', () => {
  const problems = (changes: Record<string, string>) =>
    storageProblems({ ...B2_ENV, ...changes } as any);
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({ B2_KEY_ID: '', B2_APPLICATION_KEY: '  ' }), [
    'B2_KEY_ID is missing.',
    'B2_APPLICATION_KEY is missing.',
  ]);
  assert.match(problems({ B2_ENDPOINT: 'http://s3.us-west-004.backblazeb2.com' }).join(), /B2_ENDPOINT/);
  assert.match(problems({ B2_REGION: 'eu-central-003' }).join(), /B2_REGION does not match/);
  assert.match(problems({ B2_BUCKET: 'b2://videomcp' }).join(), /B2_BUCKET/);
  // A secret pasted into the wrong setting must not come back in a message.
  const all = [
    ...problems({ B2_BUCKET: B2_ENV.B2_APPLICATION_KEY + '!' }),
    ...problems({ B2_ENDPOINT: B2_ENV.B2_APPLICATION_KEY + '/x' }),
    ...problems({ B2_REGION: B2_ENV.B2_APPLICATION_KEY }),
    ...problems({ STORAGE_PROVIDER: B2_ENV.B2_APPLICATION_KEY }),
  ].join();
  noSecrets(all);
});

test('B2 that is half set up keeps uploading off and does not fall back to R2', async () => {
  const t = await setup({ env: { ...B2_ENV, B2_APPLICATION_KEY: '' } });
  assert.equal((await t.call('GET', '/api/media', t.user.cookie)).data.storageReady, false);
  assert.equal((await t.start()).data.error.code, 'storage_off');
  assert.equal(t.r2.uploads.size, 0);
  assert.equal(t.count('assets'), 0);
  const report = (await t.call('GET', '/api/admin/storage', t.admin.cookie)).data.report;
  assert.equal(report.provider, 'b2');
  assert.deepEqual(report.problems, ['B2_APPLICATION_KEY is missing.']);
});

// --- Upload, download, delete ----------------------------------------------------

test('a video is uploaded to B2, keeps its Content-Type and plays through the signed link', async () => {
  const t = await onB2();
  const { id, file } = await t.upload();

  assert.equal(provider(t, id), 'b2');
  assert.equal(t.r2.objects.size, 0);
  assert.equal(b2.latest(videoName(t, id))!.type, 'video/mp4');
  assert.deepEqual(b2.latest(videoName(t, id))!.data, Buffer.from(file));

  const url = await link(t, id);
  assert.ok(url.startsWith(`/api/files/${id}/video?`), 'the link stays on this site');
  noSecrets(url);

  const whole = await t.send(url);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(whole.headers.get('content-length'), '1000');
  assert.deepEqual(await bytesOf(whole), Buffer.from(file));

  for (const [range, start, end] of [['bytes=4-11', 4, 11], ['bytes=-10', 990, 999]] as const) {
    const part = await t.send(url, { headers: { range } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes ${start}-${end}/1000`);
    assert.deepEqual(await bytesOf(part), Buffer.from(file.subarray(start, end + 1)));
  }
  assert.equal((await t.send(url.replace(/sig=(.)/, (_: string, c: string) => `sig=${c === '_' ? 'A' : '_'}`))).status, 404);
});

test('a range is still right when the whole file comes back', async () => {
  const t = await onB2();
  const { id, file } = await t.upload();
  b2.control.ignoreRange = true;
  const part = await t.send(await link(t, id), { headers: { range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.deepEqual(await bytesOf(part), Buffer.from(file.subarray(100, 200)));
});

test('a MOV keeps its own type', async () => {
  const t = await onB2();
  const { id } = await t.upload({ filename: 'clip.mov', type: 'video/quicktime' });
  assert.equal(b2.latest(videoName(t, id))!.type, 'video/quicktime');
  assert.equal((await t.send(await link(t, id))).headers.get('content-type'), 'video/quicktime');
});

test('a large video goes up in parts and comes back byte for byte', async () => {
  const t = await onB2();
  const size = 4 * PART_BYTES + 12_345; // five parts, about 34 MB
  const { id } = await t.upload({ size });
  assert.equal(b2.calls.filter((call) => call === 'UploadPart').length, 5);
  const stored = b2.latest(videoName(t, id))!.data!;
  assert.equal(stored.length, size);
  assert.ok(stored.equals(Buffer.from(MP4(size))));

  const across = await t.send(await link(t, id), {
    headers: { range: `bytes=${PART_BYTES - 2}-${PART_BYTES + 1}` },
  });
  assert.equal(across.headers.get('content-range'), `bytes ${PART_BYTES - 2}-${PART_BYTES + 1}/${size}`);
  assert.equal((await bytesOf(across)).length, 4);
});

test('a part that fails on B2 is reported as worth retrying, and the retry works', async () => {
  const t = await onB2();
  const { id } = (await t.start()).data;
  b2.control.failOnce.add('UploadPart');
  const failed = await t.part(id, 1, MP4(1000));
  assert.equal(failed.status, 502);
  assert.equal(failed.data.error.code, 'storage_error');
  assert.equal((await t.part(id, 1, MP4(1000))).status, 200);
  assert.equal((await t.call('POST', `/api/media/${id}/complete`, t.user.cookie, {})).status, 200);
});

test('a repeated finish call is harmless, and a file that is not a video is removed', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  const again = await t.call('POST', `/api/media/${id}/complete`, t.user.cookie, {});
  assert.equal(again.status, 200);

  const bad = (await t.start()).data.id;
  await t.part(bad, 1, new Uint8Array(1000));
  const refused = await t.call('POST', `/api/media/${bad}/complete`, t.user.cookie, {});
  assert.equal(refused.data.error.code, 'not_a_video');
  assert.equal(b2.versionCount(), 1, 'only the good video is left');
});

test('deleting removes every version, not just the newest', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  await t.frames(id, [JPEG, JPEG]);
  // An older copy and a hidden file, as an interrupted earlier attempt could leave.
  b2.add(videoName(t, id), Buffer.from('old'), 'video/mp4');
  b2.add(`media/${t.user.id}/${id}/frame-7.jpg`, null, '');
  const other = await t.upload();
  b2.control.pageSize = 2;

  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).status, 200);
  assert.deepEqual([...b2.files.keys()], [videoName(t, other.id)]);
  assert.equal(b2.versionCount(), 1);
  assert.equal(b2.calls.filter((call) => call === 'DeleteObject').length, 0, 'never only hidden');
});

test('frames are stored as JPEG, served, and removed again if a save fails', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  b2.control.failOnce.add('PutObject');
  assert.equal((await t.frames(id, [JPEG, JPEG])).status, 502);
  assert.equal(b2.versionCount(), 1);

  assert.equal((await t.frames(id, [JPEG, JPEG])).status, 200);
  assert.equal(b2.latest(`media/${t.user.id}/${id}/frame-1.jpg`)!.type, 'image/jpeg');
  const [first] = (await t.detail(id)).data.media.keyframes;
  const picture = await t.send(first.url);
  assert.equal(picture.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(await bytesOf(picture), Buffer.from(JPEG));
});

// --- Missing files and refused access -------------------------------------------

test('a file that is gone from the bucket gives a plain 404', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  const url = await link(t, id);
  b2.files.clear();
  const answer = await t.send(url);
  assert.equal(answer.status, 404);
  assert.equal(((await answer.json()) as any).error.code, 'link_expired');
  // Deleting it still works: a missing file is not an error.
  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).status, 200);
});

test('refused access is a clear error and no secret reaches the answer or the logs', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  const url = await link(t, id);
  b2.control.deny.add('GetObject');
  const answer = await t.send(url);
  assert.equal(answer.status, 503);
  const text = await answer.text();
  assert.match(text, /storage_denied/);
  noSecrets(text);
  assert.ok(logged.some((line) => line.includes('AccessDenied')));
  noSecrets(logged.join('\n'));
});

test('a wrong application key is refused by the store', async () => {
  const t = await setup({ env: { ...B2_ENV, B2_APPLICATION_KEY: 'K004-wrong' } });
  const refused = await t.start();
  assert.equal(refused.status, 503);
  assert.equal(refused.data.error.code, 'storage_denied');
  assert.equal(t.count('assets'), 0);
  assert.ok(logged.some((line) => line.includes('SignatureDoesNotMatch')));
  assert.ok(!logged.join('\n').includes('K004-wrong'));
});

test('when B2 cannot delete or cannot be reached, the video stays listed for a retry', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  b2.control.deny.add('DeleteObjects');
  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).status, 503);
  assert.equal(t.count('assets'), 1);
  b2.control.deny.clear();

  b2.control.down = true;
  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).status, 502);
  assert.equal(t.count('assets'), 1);
  b2.control.down = false;
  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).status, 200);
  assert.equal(b2.versionCount(), 0);
});

test('with B2 settings removed, its videos are not forgotten', async () => {
  const t = await onB2();
  const { id } = await t.upload();
  t.env.B2_APPLICATION_KEY = '';
  assert.equal((await t.call('DELETE', `/api/media/${id}`, t.user.cookie)).data.error.code, 'storage_off');
  t.sqlite.exec('UPDATE assets SET expires_at = 1');
  await cleanupMedia(t.env);
  assert.equal(t.count('assets'), 1);
  assert.equal(b2.versionCount(), 1);
});

// --- Old R2 files ----------------------------------------------------------------

test('after switching, R2 videos stay in R2, still play and are still cleaned up', async () => {
  const t = await setup();
  const old = await t.upload();
  Object.assign(t.env, B2_ENV);
  const fresh = await t.upload();

  assert.equal(provider(t, old.id), 'r2');
  assert.equal(provider(t, fresh.id), 'b2');
  assert.deepEqual([...t.r2.objects.keys()], [videoName(t, old.id)], 'nothing was moved');
  assert.deepEqual(b2.visible(), [videoName(t, fresh.id)], 'nothing was copied');
  assert.deepEqual(await bytesOf(await t.send(await link(t, old.id))), Buffer.from(old.file));
  assert.equal((await t.frames(old.id, [JPEG])).status, 200);
  assert.equal(b2.versionCount(), 1, 'frames of an R2 video go to R2');

  t.sqlite.exec('UPDATE assets SET expires_at = 1');
  await cleanupMedia(t.env);
  assert.equal(t.count('assets'), 0);
  assert.equal(t.r2.objects.size, 0);
  assert.equal(b2.versionCount(), 0);
});

test('a broken B2 does not stop R2 videos from expiring', async () => {
  const t = await setup();
  await t.upload();
  Object.assign(t.env, B2_ENV);
  await t.upload();
  t.sqlite.exec('UPDATE assets SET expires_at = 1');
  b2.control.down = true;
  await cleanupMedia(t.env);
  assert.equal(t.count('assets'), 1);
  assert.equal(t.r2.objects.size, 0);
});

// --- Retention and the call limit ------------------------------------------------

test('expired videos leave nothing behind, and running uploads are left alone', async () => {
  const t = await onB2();
  const old = await t.upload();
  await t.frames(old.id, [JPEG]);
  const kept = await t.upload();
  const unfinished = (await t.start()).data.id;
  await t.part(unfinished, 1, MP4(1000));
  const running = (await t.start()).data.id;
  await t.part(running, 1, MP4(1000));
  // Left behind by something that lost its row: one three days old, one new.
  b2.uploads.set('lost', { key: 'media/u/a/video', type: '', parts: new Map(), started: Date.now() - 3 * 86_400_000 });
  b2.uploads.set('young', { key: 'media/u/b/video', type: '', parts: new Map(), started: Date.now() });

  t.sqlite.prepare('UPDATE assets SET expires_at = 1 WHERE id IN (?, ?)').run(old.id, unfinished);
  await cleanupMedia(t.env);

  assert.equal(t.count('assets'), 2);
  assert.deepEqual(b2.visible(), [videoName(t, kept.id)]);
  assert.equal(b2.versionCount(), 1);
  assert.deepEqual(
    [...b2.uploads.values()].map((upload) => upload.key).sort(),
    ['media/u/b/video', videoName(t, running)].sort(),
  );
});

test('a cleanup run and an account deletion stay inside 50 calls', async () => {
  const t = await onB2();
  const make = async (count: number) => {
    for (let n = 0; n < count; n++) {
      t.sqlite.exec('DELETE FROM rate_limits');
      assert.equal((await t.start()).status, 201);
    }
  };
  await make(45);
  // The worst case: every expired video is an unfinished upload, and old ones are lying about.
  t.sqlite.exec('UPDATE assets SET expires_at = 1');
  for (const upload of b2.uploads.values()) upload.started = Date.now() - 3 * 86_400_000;
  b2.calls.length = 0;
  await cleanupMedia(t.env);
  assert.ok(b2.calls.length <= 50, `${b2.calls.length} calls`);
  assert.equal(t.count('assets'), 35, 'ten per run');

  await make(15); // back to the 50 one person may keep
  b2.calls.length = 0;
  const removed = await t.call('DELETE', '/api/account', t.user.cookie, {
    confirm: 'DELETE',
    clientKey: 'a'.repeat(43),
  });
  assert.equal(removed.status, 200);
  assert.ok(b2.calls.length <= 50, `${b2.calls.length} calls`);
  assert.equal(t.count('assets'), 0);
});

test('one file that B2 will not delete does not hold back the other expired videos', async () => {
  const t = await onB2();
  const stuck = await t.upload();
  const next = await t.upload();
  t.sqlite.prepare('UPDATE assets SET expires_at = 1 WHERE id = ?').run(stuck.id);
  t.sqlite.prepare('UPDATE assets SET expires_at = 2 WHERE id = ?').run(next.id);
  b2.control.locked.add(videoName(t, stuck.id));
  await cleanupMedia(t.env);
  assert.deepEqual(b2.visible(), [videoName(t, stuck.id)]);
  assert.equal(t.count('assets'), 1);
});

// --- The admin's test button -----------------------------------------------------

const runTest = async (t: Studio) => {
  const answer = await t.call('POST', '/api/admin/storage/test', t.admin.cookie, {});
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  return answer.data.checks as StorageCheck[];
};
const failedNames = (checks: StorageCheck[]) => checks.filter((c) => !c.ok).map((c) => c.name);

test('the storage test passes on a good bucket and leaves nothing', async () => {
  const t = await onB2();
  const checks = await runTest(t);
  assert.deepEqual(failedNames(checks), [], JSON.stringify(checks));
  assert.equal(checks.length, 9);
  assert.equal(b2.versionCount(), 0);
  assert.equal(b2.uploads.size, 0);
  assert.ok(b2.calls.length <= 50);
});

test('the storage test says what is wrong', async () => {
  const t = await onB2();
  b2.control.publicBucket = true;
  b2.control.deny.add('DeleteObjects');
  const checks = await runTest(t);
  assert.deepEqual(failedNames(checks), ['The bucket is private', 'Delete for good']);
  assert.match(checks.at(-1)!.detail, /AccessDenied/);
  noSecrets(JSON.stringify(checks));

  b2.control.down = true;
  assert.equal(failedNames(await runTest(t)).includes('A wrong key is refused'), true);
});

test('the storage test works on R2 too, and only admins can run it', async () => {
  const t = await setup();
  const checks = await runTest(t);
  assert.deepEqual(failedNames(checks), [], JSON.stringify(checks));
  assert.equal(t.r2.objects.size, 0);
  assert.equal(t.r2.uploads.size, 0);
  const refused = await t.call('POST', '/api/admin/storage/test', t.user.cookie, {});
  assert.equal(refused.status, 404);
  const outside = await t.send('/api/admin/storage/test', {
    method: 'POST',
    headers: { origin: ORIGIN.replace('videomcp', 'elsewhere'), cookie: t.admin.cookie },
  });
  assert.equal(outside.status, 403);
});

test('old unfinished uploads are found even when newer ones fill the first page', async () => {
  const t = await onB2();
  const put = (id: string, days: number) =>
    b2.uploads.set(id, {
      key: `media/u/${id}/video`,
      type: '',
      parts: new Map(),
      started: Date.now() - days * 86_400_000,
    });
  put('young-1', 0);
  put('young-2', 0);
  put('young-3', 0);
  put('old-1', 3);
  put('old-2', 3);
  b2.control.pageSize = 2;
  await cleanupMedia(t.env);
  assert.deepEqual([...b2.uploads.keys()], ['young-1', 'young-2', 'young-3']);
});
