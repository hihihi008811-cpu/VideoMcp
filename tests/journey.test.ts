// One person's whole path through the real app, with the store used in production:
// sign up, buy Credits, upload a video, connect Claude, then leave. Only B2, the speech
// model and the bank are stand-ins.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { B2_ENV, fakeB2 } from './fake-b2';
import { seconds } from './media-helpers';
import { ORIGIN, setup } from './media-setup';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

test('sign up, pay, upload, connect Claude, sign out everywhere and delete the account', async (context) => {
  const b2 = fakeB2();
  context.after(b2.install());
  const t = await setup({
    env: { ...B2_ENV, PAY_ACCOUNT: '0123456789', PAY_BANK: 'Vietcombank', PAY_ACCOUNT_NAME: 'NGUYEN VAN A' },
  });
  const ok = async (method: string, path: string, cookie: string, body?: unknown, status = 200) => {
    const result = await t.call(method, path, cookie, body);
    assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(result.data)}`);
    return result.data;
  };
  const { cookie } = t.user;

  // Buy Credits by bank transfer; the admin confirms.
  const shop = await ok('GET', '/api/payments', cookie);
  const { order } = await ok('POST', '/api/payments/orders', cookie, { packageId: shop.packages[0].id }, 201);
  await ok('POST', `/api/payments/orders/${order.id}/claim`, cookie, {});
  assert.equal((await ok('GET', '/api/admin/users', t.admin.cookie)).overview.paymentsWaiting, 1);
  await ok('POST', `/api/admin/payments/${order.id}/approve`, t.admin.cookie, {
    confirm: true,
    receivedVnd: order.amountVnd,
    bankReference: 'FT26001',
  });
  const people = await ok('GET', '/api/admin/users', t.admin.cookie);
  assert.equal(people.overview.vndThisMonth, order.amountVnd);
  assert.equal((await t.wallet()).purchased, order.credits);

  // Upload a video, transcribe it and save a key frame.
  const { id } = await t.upload();
  assert.equal((await t.transcribe(id)).status, 200);
  for (const index of [0, 1, 2]) {
    const sent = await t.chunk(id, index, index * 20_000, seconds(20));
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
  }
  assert.equal((await t.frames(id, [JPEG])).status, 200);
  const { media } = await ok('GET', `/api/media/${id}`, cookie);
  assert.equal((await t.send(media.videoUrl)).status, 200);

  // Claude registers, the person allows it, and Claude sees the video.
  const client = await ok('POST', '/oauth/register', '', {
    client_name: 'Claude',
    redirect_uris: [CALLBACK],
    token_endpoint_auth_method: 'none',
  }, 201);
  const verifier = 'v'.repeat(64);
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: CALLBACK,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${ORIGIN}/mcp`,
  });
  const allowed = await ok('POST', '/api/oauth/authorize', cookie, { query: `?${query}`, approve: true });
  const code = new URL(allowed.redirectTo).searchParams.get('code')!;
  const token = await t.send('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      redirect_uri: CALLBACK,
      code,
      code_verifier: verifier,
    }).toString(),
  });
  assert.equal(token.status, 200);
  const { access_token: access } = (await token.json()) as any;
  const mcp = () =>
    t.send('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${access}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'media_list', arguments: {} } }),
    });
  const listed = await mcp();
  assert.equal(listed.status, 200);
  assert.ok((await listed.text()).includes(id), 'Claude sees the uploaded video');

  // Signing out everywhere ends Claude's access too.
  await ok('POST', '/api/account/sign-out-all', cookie, {});
  assert.equal((await mcp()).status, 401);

  // Sign in again and delete the account: nothing of theirs is left behind.
  const back = await t.call('POST', '/api/auth/login', '', { email: 'user@example.com', clientKey: 'a'.repeat(43) });
  assert.equal(back.status, 200);
  await ok('DELETE', '/api/account', back.cookie, { confirm: 'DELETE', clientKey: 'a'.repeat(43) });
  assert.deepEqual(b2.visible(), []);
  assert.equal(b2.versionCount(), 0);
  for (const table of ['assets', 'transcripts', 'media_frames', 'mcp_tokens', 'password_resets']) {
    assert.equal(t.count(table), 0, table);
  }
});
