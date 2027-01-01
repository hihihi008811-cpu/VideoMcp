// The Claude connection, driven by the official MCP client against the real app.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { app } from '../worker/src/app';
import { sha256 } from '../worker/src/lib/crypto';
import { grantPurchased } from '../worker/src/lib/credits';
import { grantToken, verifyAccessToken } from '../worker/src/lib/oauth';
import { syncVoices } from '../worker/src/lib/voice/catalog';
import { createTestDb } from './d1';
import { B2_ENV, fakeB2 } from './fake-b2';
import { fakeProviders } from './voice-fixtures';

const ORIGIN = 'https://videomcp.test';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const PEPPER = 'p'.repeat(40);
const KEY = 'a'.repeat(43);
const VERIFIER = 'v'.repeat(64);

async function setup(extra: Record<string, string> = {}) {
  const db = createTestDb();
  const env = { DB: db.d1, AUTH_PEPPER: PEPPER, ...extra };
  const send = async (input: string | URL | Request, init?: RequestInit) =>
    app.fetch(new Request(input, init), env);

  async function web(method: string, path: string, cookie = '', body?: unknown) {
    const response = await send(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        origin: ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      data: (await response.json()) as any,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
    };
  }

  const account = await web('POST', '/api/auth/register', '', {
    email: 'lan@example.com',
    clientKey: KEY,
    displayName: 'Lan',
  });
  assert.equal(account.status, 201);
  const userId: string = account.data.user.id;

  return { ...db, send, web, cookie: account.cookie, userId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** What Claude does: register itself, send the person to approve, exchange the code. */
function claudeProvider() {
  const state: any = { verifier: '' };
  return {
    state_: state,
    get redirectUrl() {
      return CALLBACK;
    },
    get clientMetadata() {
      return {
        client_name: 'Claude',
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      };
    },
    state: () => 'state-123',
    clientInformation: () => state.client,
    saveClientInformation: (value: unknown) => void (state.client = value),
    tokens: () => state.tokens,
    saveTokens: (value: unknown) => void (state.tokens = value),
    redirectToAuthorization: (url: URL) => void (state.authorizationUrl = url),
    saveCodeVerifier: (value: string) => void (state.verifier = value),
    codeVerifier: () => state.verifier as string,
  };
}

async function approve(t: Setup, authorizationUrl: URL) {
  const shown = await t.web('GET', `/api/oauth/authorize${authorizationUrl.search}`, t.cookie);
  assert.equal(shown.status, 200);
  assert.deepEqual(shown.data.consent, {
    clientName: 'Claude',
    redirectHost: 'claude.ai',
    loopback: false,
  });
  const done = await t.web('POST', '/api/oauth/authorize', t.cookie, {
    query: authorizationUrl.search,
    approve: true,
  });
  const back = new URL(done.data.redirectTo);
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.equal(back.searchParams.get('state'), 'state-123');
  assert.equal(back.searchParams.get('iss'), ORIGIN);
  return back;
}

async function connect(t: Setup, versionNegotiation?: any) {
  const provider = claudeProvider();
  const url = new URL(`${ORIGIN}/mcp`);
  const transport = () =>
    new StreamableHTTPClientTransport(url, { authProvider: provider as any, fetch: t.send });
  const options = versionNegotiation ? { versionNegotiation } : undefined;

  const first = transport();
  await assert.rejects(new Client({ name: 'claude', version: '1' }, options).connect(first));
  const back = await approve(t, provider.state_.authorizationUrl);
  await first.finishAuth(back.searchParams);

  const client = new Client({ name: 'claude', version: '1' }, options);
  await client.connect(transport());
  return { client, provider, code: back.searchParams.get('code')! };
}

const textOf = (result: any) => result.content[0].text as string;

for (const [era, negotiation] of [
  ['2025 protocol', undefined],
  ['2026-07-28 protocol', { mode: { pin: '2026-07-28' } }],
] as const) {
  test(`Claude can sign in and use the tools (${era})`, async () => {
    const t = await setup();
    const { client } = await connect(t, negotiation);

    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'estimate_cost',
      'get_credit_balance',
      'media_frames',
      'media_get',
      'media_list',
      'project_create',
      'project_list',
      'render_request',
      'service_status',
      'voice_generate',
      'voice_list',
      'voice_preview',
    ]);
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });

    const balance = JSON.parse(textOf(await call('get_credit_balance')));
    assert.equal(balance.dailyCredits, 100);
    assert.equal(balance.topUpPage, `${ORIGIN}/topup`);

    await call('project_create', { name: 'Tết video', aspect_ratio: '9:16' });
    const list = JSON.parse(textOf(await call('project_list')));
    assert.equal(list.projects[0].name, 'Tết video');
    // The website sees the same project.
    assert.equal((await t.web('GET', '/api/projects', t.cookie)).data.projects.length, 1);

    const price = JSON.parse(
      textOf(await call('estimate_cost', { items: [{ operation: 'render_720p', quantity: 60 }] })),
    );
    assert.equal(price.total, 30);
    assert.equal(price.blockedBy, 'rendering_disabled');

    const asked = JSON.parse(textOf(await call('render_request', { resolution: '720p', minutes: 2 })));
    assert.equal(asked.rendered, false);
    assert.equal(asked.charged, 0);
    const demand = t.sqlite.prepare('SELECT minutes, source FROM render_demand').all();
    assert.deepEqual(demand.map((row) => ({ ...row })), [{ minutes: 2, source: 'mcp' }]);
    assert.equal(t.sqlite.prepare('SELECT COUNT(*) AS n FROM credit_reservations').get()!.n, 0);

    const bad = await call('estimate_cost', { items: [{ operation: 'render_4k' }] });
    assert.equal(bad.isError, true);
    await client.close();
  });
}

test('Claude spends on speech only after the person allows it and confirms the price', async (context) => {
  const providers = fakeProviders();
  context.after(() => providers.restore());
  const t = await setup({ GOOGLE_TTS_API_KEY: 'key' });
  await syncVoices({ DB: t.d1, GOOGLE_TTS_API_KEY: 'key' } as any, 'google');
  await syncVoices({ DB: t.d1 } as any, 'piper');
  t.sqlite.exec("UPDATE voice_models SET enabled = 1 WHERE id = 'piper:vi_VN-vais1000-medium'");
  await grantPurchased(t.d1, t.userId, 100, 'test');
  const { client } = await connect(t);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: textOf(result) } : JSON.parse(textOf(result));
  };

  const found = await call('voice_list', { language: 'vi-VN' });
  assert.equal(found.voices.length, 4);
  assert.deepEqual(found.providersNotConfigured, ['FPT.AI', 'Gemini']);
  assert.equal(found.voices.find((voice: any) => voice.voice_id.startsWith('google:')).emotions, 'imitated');

  const speech = { voice_id: 'google:Standard:vi-VN-Standard-A', text: 'Xin chào các bạn nhé.' };
  const confirmed = { ...speech, confirm_credits: 1, request_id: 'mcp-request-1' };
  const off = await call('voice_generate', confirmed);
  assert.deepEqual([off.generated, off.charged], [false, 0]);
  assert.match(off.reason, /Spending from Claude is off/);
  assert.equal(providers.spoken.length, 0);

  const allowed = await t.web('PATCH', '/api/account/claude-spending', t.cookie, { allowed: true });
  assert.equal(allowed.status, 200);
  const price = await call('voice_generate', speech);
  assert.deepEqual([price.generated, price.credits, price.purchasedCredits], [false, 1, 100]);
  assert.equal(providers.spoken.length, 0);

  assert.match(
    (await call('voice_generate', { ...confirmed, confirm_credits: 0 })).error,
    /costs 1 Credits/,
  );
  const made = await call('voice_generate', confirmed);
  assert.deepEqual([made.generated, made.charged, made.keptForMinutes], [true, 1, 60]);
  assert.match(made.listenAt, new RegExp(`^${ORIGIN}/voice\\?clip=`));
  assert.equal((await call('voice_generate', confirmed)).charged, 0);
  assert.equal(providers.spoken.length, 1);
  const spent = t.sqlite.prepare('SELECT source, credits FROM usage_logs').all();
  assert.deepEqual(spent.map((row) => ({ ...row })), [{ source: 'mcp', credits: 1 }]);

  const device = await call('voice_generate', {
    voice_id: 'piper:vi_VN-vais1000-medium:0',
    text: 'Bí mật & riêng tư',
  });
  assert.equal(device.generated, false);
  const link = new URL(device.openToGenerate);
  // The text stays in the part of the address that is never sent to a server.
  assert.equal(decodeURIComponent(link.hash), '#text=Bí mật & riêng tư');
  assert.ok(!link.search.includes('text'));
  const heard = await call('voice_preview', { voice_id: 'piper:vi_VN-vais1000-medium:0' });
  assert.match(heard.listenAt, /samples\/speaker_0\.mp3$/);
  await client.close();
});

test('the endpoint rejects strangers and tells Claude where to sign in', async () => {
  const t = await setup();
  const post = (headers: Record<string, string> = {}) =>
    t.send(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: '{}',
    });
  const anonymous = await post();
  assert.equal(anonymous.status, 401);
  assert.equal(
    anonymous.headers.get('www-authenticate'),
    `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="studio"`,
  );
  const forged = await post({ authorization: `Bearer ${'x'.repeat(43)}` });
  assert.match(forged.headers.get('www-authenticate')!, /error="invalid_token"/);
  assert.equal((await post({ origin: 'https://evil.example' })).status, 403);

  const resource = await (await t.send(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal((resource as any).resource, `${ORIGIN}/mcp`);

  const { provider } = await connect(t);
  const get = await t.send(`${ORIGIN}/mcp`, {
    headers: { authorization: `Bearer ${provider.state_.tokens.access_token}` },
  });
  assert.equal(get.status, 405);
});

test('only Claude addresses can be registered', async () => {
  const t = await setup();
  const register = (redirect: string) =>
    t.send(`${ORIGIN}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'x', redirect_uris: [redirect] }),
    });
  for (const bad of [
    'https://evil.example/callback',
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'http://192.168.1.2/callback',
    'javascript:alert(1)',
  ]) {
    assert.equal((await register(bad)).status, 400, bad);
  }
  assert.equal((await register('http://localhost/callback')).status, 201);
});

async function freshCode(t: Setup) {
  const registered: any = await (
    await t.send(`${ORIGIN}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK] }),
    })
  ).json();
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: registered.client_id,
    redirect_uri: CALLBACK,
    code_challenge: await sha256(VERIFIER),
    code_challenge_method: 'S256',
  });
  const done = await t.web('POST', '/api/oauth/authorize', t.cookie, {
    query: query.toString(),
    approve: true,
  });
  return {
    clientId: registered.client_id as string,
    exchange: (changes: Record<string, string> = {}) =>
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: new URL(done.data.redirectTo).searchParams.get('code')!,
        code_verifier: VERIFIER,
        client_id: registered.client_id,
        redirect_uri: CALLBACK,
        ...changes,
      }),
  };
}

const refused = (action: () => Promise<unknown>) =>
  assert.rejects(async () => action(), { code: 'invalid_grant' });

test('codes need the right verifier, work once, and a replay ends the connection', async () => {
  const t = await setup();
  const { exchange } = await freshCode(t);
  await refused(() => grantToken(t.d1, ORIGIN, exchange({ code_verifier: 'w'.repeat(64) })));
  await refused(() => grantToken(t.d1, ORIGIN, exchange({ redirect_uri: 'http://localhost/x' })));
  const tokens = await grantToken(t.d1, ORIGIN, exchange());
  assert.ok(await verifyAccessToken(t.d1, ORIGIN, tokens.access_token));
  // A token is only valid for the address it was issued for.
  assert.equal(await verifyAccessToken(t.d1, 'https://other.test', tokens.access_token), null);
  await refused(() => grantToken(t.d1, ORIGIN, exchange()));
  assert.equal(await verifyAccessToken(t.d1, ORIGIN, tokens.access_token), null);
});

test('refresh tokens rotate, and reuse later revokes the whole connection', async () => {
  const t = await setup();
  const { exchange, clientId } = await freshCode(t);
  const at = Math.floor(Date.now() / 1000) + 60;
  // The code was made with the real clock, so exchange it with the real clock too.
  const first = await grantToken(t.d1, ORIGIN, exchange());
  const refresh = (token: string) =>
    new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: clientId });
  const second = await grantToken(t.d1, ORIGIN, refresh(first.refresh_token), at);
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal(await verifyAccessToken(t.d1, ORIGIN, first.access_token, at), null);

  // A quick retry is refused but leaves the new pair working.
  await refused(() => grantToken(t.d1, ORIGIN, refresh(first.refresh_token), at + 5));
  assert.ok(await verifyAccessToken(t.d1, ORIGIN, second.access_token, at + 5));
  // Much later it looks stolen.
  await refused(() => grantToken(t.d1, ORIGIN, refresh(first.refresh_token), at + 600));
  assert.equal(await verifyAccessToken(t.d1, ORIGIN, second.access_token, at + 600), null);
  await refused(() => grantToken(t.d1, ORIGIN, refresh(second.refresh_token), at + 600));
});

test('the person can see and remove a connection', async () => {
  const t = await setup();
  const { provider } = await connect(t);
  const token = provider.state_.tokens.access_token;
  const listed = (await t.web('GET', '/api/connections', t.cookie)).data.connections;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].redirectHost, 'claude.ai');
  assert.equal(
    (await t.web('DELETE', `/api/connections/${listed[0].id}`, t.cookie)).status,
    200,
  );
  assert.equal(await verifyAccessToken(t.d1, ORIGIN, token), null);
  assert.equal((await t.web('GET', '/api/connections', t.cookie)).data.connections.length, 0);
});

test('denying sends Claude an error and creates nothing', async () => {
  const t = await setup();
  const provider = claudeProvider();
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    authProvider: provider as any,
    fetch: t.send,
  });
  await assert.rejects(new Client({ name: 'claude', version: '1' }).connect(transport));
  const done = await t.web('POST', '/api/oauth/authorize', t.cookie, {
    query: provider.state_.authorizationUrl.search,
    approve: false,
  });
  assert.equal(new URL(done.data.redirectTo).searchParams.get('error'), 'access_denied');
  assert.equal(t.sqlite.prepare('SELECT COUNT(*) AS n FROM oauth_codes').get()!.n, 0);
});

test('Claude gets the key frames of a video kept in Backblaze B2', async () => {
  const b2 = fakeB2();
  const restore = b2.install();
  try {
    const t = await setup(B2_ENV);
    const at = Math.floor(Date.now() / 1000);
    t.sqlite
      .prepare(
        `INSERT INTO assets (id, user_id, kind, r2_key, filename, content_type, size_bytes,
           duration_ms, width, height, status, created_at, expires_at, storage)
         VALUES ('v1', ?1, 'video', 'media/x/v1/video', 'a.mp4', 'video/mp4', 10, 5000, 1, 1,
           'ready', ?2, ?2 + 3600, 'b2')`,
      )
      .run(t.userId, at);
    t.sqlite.exec(`INSERT INTO media_frames (asset_id, idx, at_ms, size_bytes) VALUES ('v1', 0, 1000, 4)`);
    b2.add(`media/${t.userId}/v1/frame-0.jpg`, Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg');

    const { client } = await connect(t);
    const seen = (await client.callTool({ name: 'media_frames', arguments: { media_id: 'v1' } })) as any;
    const picture = seen.content.find((item: any) => item.type === 'image');
    assert.equal(picture.data, '/9j/4A==');
    assert.equal(picture.mimeType, 'image/jpeg');
    const status = (await client.callTool({ name: 'service_status', arguments: {} })) as any;
    assert.match(status.content[0].text, /"videoUploadSwitchedOn":\s*true/);
    assert.ok(!JSON.stringify([seen, status]).includes(B2_ENV.B2_KEY_ID));
  } finally {
    restore();
  }
});

test('signing out everywhere also disconnects Claude', async () => {
  const t = await setup();
  const { client, provider } = await connect(t);
  await client.listTools();
  const token: string = provider.state_.tokens.access_token;
  assert.ok(await verifyAccessToken(t.d1, ORIGIN, token));
  assert.equal((await t.web('POST', '/api/account/sign-out-all', t.cookie)).status, 200);
  assert.equal(await verifyAccessToken(t.d1, ORIGIN, token), null);
});

test('registering a client stores no raw address', async () => {
  const t = await setup();
  const response = await t.send(`${ORIGIN}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
    body: JSON.stringify(claudeProvider().clientMetadata),
  });
  assert.equal(response.status, 201);
  const buckets = t.sqlite.prepare('SELECT bucket FROM rate_limits').all() as { bucket: string }[];
  assert.ok(buckets.some((row) => row.bucket.startsWith('oauth-register:')));
  assert.ok(!buckets.some((row) => row.bucket.includes('198.51.100.7')));
});
