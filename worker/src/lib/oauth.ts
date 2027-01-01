// A small OAuth 2.1 authorization server for MCP clients: dynamic registration,
// authorization code with PKCE (S256), and rotating refresh tokens. Public clients
// only. Codes and tokens are stored as hashes.
import { MCP_PATH, SCOPE, type Connection, type ConsentRequest } from '../../../shared/oauth';
import { cleanName } from '../../../shared/validation';
import { randomToken, sha256 } from './crypto';
import { ApiError, now } from './http';
import { rateLimit } from './rateLimit';

const ACCESS_SECONDS = 60 * 60;
const REFRESH_SECONDS = 30 * 86_400;
const CODE_SECONDS = 5 * 60;
/** A second use of a rotated token this soon is treated as a retry, not theft. */
const RETRY_GRACE_SECONDS = 30;

// Only Claude can receive a sign-in: its hosted callback, or a program on the
// person's own computer (Claude Code).
const HOSTED_CALLBACKS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const invalidGrant = () => new OAuthError('invalid_grant', 'The grant is invalid or has expired.');

export const resourceUrl = (origin: string) => `${origin}${MCP_PATH}`;

const resourceMatches = (origin: string, value: string | null) =>
  value === null || value.replace(/\/$/, '') === resourceUrl(origin);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const isLoopback = (url: URL) =>
  url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');

export function redirectAllowed(value: string): boolean {
  if (HOSTED_CALLBACKS.includes(value)) return true;
  const url = value.length <= 300 ? parseUrl(value) : null;
  return Boolean(url && isLoopback(url) && !url.username && !url.password && !url.hash);
}

/** Exact match, except that a local program may use any port. */
function redirectMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  const url = parseUrl(requested);
  if (!url || !isLoopback(url)) return false;
  return registered.some((entry) => {
    const other = parseUrl(entry);
    return Boolean(
      other &&
        isLoopback(other) &&
        other.hostname === url.hostname &&
        other.pathname === url.pathname &&
        other.search === url.search,
    );
  });
}

export async function registerClient(db: D1Database, body: Record<string, unknown>, at = now()) {
  const uris = body.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length < 1 ||
    uris.length > 5 ||
    !uris.every((uri): uri is string => typeof uri === 'string' && redirectAllowed(uri))
  ) {
    throw new OAuthError(
      'invalid_redirect_uri',
      'Only Claude’s callback address or a local loopback address can be registered.',
    );
  }
  const given = typeof body.client_name === 'string' ? body.client_name.slice(0, 80) : '';
  const clientName = cleanName(given) ?? 'Unnamed app';
  const clientId = crypto.randomUUID();
  // Counted only for requests that would be stored, so junk cannot use it up.
  await rateLimit(db, 'oauth-register:all', 2000, 86_400);
  await db
    .prepare(
      `INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, registration_type,
         created_at) VALUES (?, ?, ?, 'dcr', ?)`,
    )
    .bind(clientId, clientName, JSON.stringify(uris), at)
    .run();
  return {
    client_id: clientId,
    client_id_issued_at: at,
    client_name: clientName,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

interface Authorization {
  clientId: string;
  redirectUri: string;
  challenge: string;
  consent: ConsentRequest;
}

/**
 * Checks an authorization request. An unknown app or address is shown to the person
 * and never redirected to; other mistakes are reported back to the app.
 */
export async function checkAuthorization(
  db: D1Database,
  origin: string,
  params: URLSearchParams,
): Promise<{ request: Authorization } | { redirectTo: string }> {
  const clientId = params.get('client_id') ?? '';
  const client = await db
    .prepare(
      'SELECT client_name AS name, redirect_uris_json AS uris FROM oauth_clients WHERE client_id = ?',
    )
    .bind(clientId)
    .first<{ name: string; uris: string }>();
  if (!client) {
    throw new ApiError(
      400,
      'unknown_client',
      'This connection request is not recognised. Start again from Claude.',
    );
  }
  const redirectUri = params.get('redirect_uri') ?? '';
  if (!redirectAllowed(redirectUri) || !redirectMatches(JSON.parse(client.uris), redirectUri)) {
    throw new ApiError(400, 'bad_redirect', 'This request would send you to an unknown address.');
  }

  const challenge = params.get('code_challenge') ?? '';
  const error =
    params.get('response_type') !== 'code'
      ? 'unsupported_response_type'
      : params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)
        ? 'invalid_request'
        : !resourceMatches(origin, params.get('resource'))
          ? 'invalid_target'
          : null;
  if (error) return { redirectTo: answer(origin, redirectUri, params.get('state'), { error }) };

  const url = new URL(redirectUri);
  return {
    request: {
      clientId,
      redirectUri,
      challenge,
      consent: { clientName: client.name, redirectHost: url.host, loopback: isLoopback(url) },
    },
  };
}

function answer(
  origin: string,
  redirectUri: string,
  state: string | null,
  values: Record<string, string>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  if (state !== null) url.searchParams.set('state', state);
  url.searchParams.set('iss', origin);
  return url.toString();
}

/** The person's decision. Returns where to send their browser. */
export async function decide(
  db: D1Database,
  origin: string,
  userId: string,
  params: URLSearchParams,
  approve: boolean,
  at = now(),
): Promise<string> {
  const checked = await checkAuthorization(db, origin, params);
  if ('redirectTo' in checked) return checked.redirectTo;
  const { clientId, redirectUri, challenge } = checked.request;
  const state = params.get('state');
  if (!approve) return answer(origin, redirectUri, state, { error: 'access_denied' });

  const code = randomToken();
  await db
    .prepare(
      `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge,
         scope, resource, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      await sha256(code),
      clientId,
      userId,
      redirectUri,
      challenge,
      SCOPE,
      resourceUrl(origin),
      at + CODE_SECONDS,
      at,
    )
    .run();
  return answer(origin, redirectUri, state, { code });
}

const revokeFamily = (db: D1Database, familyId: string, at: number) =>
  db
    .prepare('UPDATE mcp_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL')
    .bind(at, familyId)
    .run();

async function newPair() {
  const access = randomToken();
  const refresh = randomToken();
  return {
    id: crypto.randomUUID(),
    access,
    refresh,
    accessHash: await sha256(access),
    refreshHash: await sha256(refresh),
  };
}

const tokenResponse = (pair: { access: string; refresh: string }) => ({
  access_token: pair.access,
  token_type: 'Bearer',
  expires_in: ACCESS_SECONDS,
  refresh_token: pair.refresh,
  scope: SCOPE,
});

async function exchangeCode(db: D1Database, params: URLSearchParams, at: number) {
  const code = params.get('code');
  const verifier = params.get('code_verifier');
  const clientId = params.get('client_id');
  if (!code || !verifier || !clientId) {
    throw new OAuthError('invalid_request', 'code, code_verifier and client_id are required.');
  }
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw invalidGrant();

  const codeHash = await sha256(code);
  const row = await db
    .prepare(
      `SELECT c.client_id AS clientId, c.user_id AS userId, c.redirect_uri AS redirectUri,
         c.code_challenge AS challenge, c.scope, c.resource, c.expires_at AS expiresAt
       FROM oauth_codes c JOIN users u ON u.id = c.user_id
       WHERE c.code_hash = ? AND u.status = 'active'`,
    )
    .bind(codeHash)
    .first<{
      clientId: string;
      userId: string;
      redirectUri: string;
      challenge: string;
      scope: string;
      resource: string;
      expiresAt: number;
    }>();
  if (
    !row ||
    row.clientId !== clientId ||
    row.redirectUri !== params.get('redirect_uri') ||
    row.expiresAt <= at ||
    (await sha256(verifier)) !== row.challenge
  ) {
    throw invalidGrant();
  }

  const claimed = await db
    .prepare(
      'UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING code_hash',
    )
    .bind(at, codeHash)
    .first();
  if (!claimed) {
    // A code presented twice may have been stolen: end what the first use created.
    await revokeFamily(db, codeHash, at);
    throw invalidGrant();
  }

  const pair = await newPair();
  await db.batch([
    db
      .prepare(
        `INSERT INTO mcp_tokens (id, user_id, client_id, family_id, access_hash, refresh_hash,
           scope, resource, access_expires_at, refresh_expires_at, created_at, granted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        pair.id,
        row.userId,
        clientId,
        codeHash,
        pair.accessHash,
        pair.refreshHash,
        row.scope,
        row.resource,
        at + ACCESS_SECONDS,
        at + REFRESH_SECONDS,
        at,
        at,
      ),
    db.prepare('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?').bind(at, clientId),
  ]);
  return tokenResponse(pair);
}

async function rotate(db: D1Database, params: URLSearchParams, at: number) {
  const token = params.get('refresh_token');
  const clientId = params.get('client_id');
  if (!token || !clientId) {
    throw new OAuthError('invalid_request', 'refresh_token and client_id are required.');
  }
  const row = await db
    .prepare(
      `SELECT t.id, t.client_id AS clientId, t.family_id AS familyId,
         t.refresh_expires_at AS expiresAt, t.revoked_at AS revokedAt
       FROM mcp_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.refresh_hash = ? AND u.status = 'active'`,
    )
    .bind(await sha256(token))
    .first<{
      id: string;
      clientId: string;
      familyId: string;
      expiresAt: number;
      revokedAt: number | null;
    }>();
  if (!row || row.clientId !== clientId) throw invalidGrant();
  if (row.revokedAt !== null) {
    if (at - row.revokedAt > RETRY_GRACE_SECONDS) await revokeFamily(db, row.familyId, at);
    throw invalidGrant();
  }
  if (row.expiresAt <= at) throw invalidGrant();

  const pair = await newPair();
  // One transaction: the new pair exists only if the old one was still live.
  await db.batch([
    db
      .prepare(
        `INSERT INTO mcp_tokens (id, user_id, client_id, family_id, access_hash, refresh_hash,
           scope, resource, access_expires_at, refresh_expires_at, created_at, granted_at,
           last_used_at)
         SELECT ?1, user_id, client_id, family_id, ?2, ?3, scope, resource, ?4, ?5, ?6,
           granted_at, last_used_at
         FROM mcp_tokens WHERE id = ?7 AND revoked_at IS NULL`,
      )
      .bind(
        pair.id,
        pair.accessHash,
        pair.refreshHash,
        at + ACCESS_SECONDS,
        at + REFRESH_SECONDS,
        at,
        row.id,
      ),
    db
      .prepare('UPDATE mcp_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL')
      .bind(at, row.id),
  ]);
  const made = await db.prepare('SELECT 1 FROM mcp_tokens WHERE id = ?').bind(pair.id).first();
  if (!made) throw invalidGrant();
  return tokenResponse(pair);
}

export function grantToken(db: D1Database, origin: string, params: URLSearchParams, at = now()) {
  if (!resourceMatches(origin, params.get('resource'))) {
    throw new OAuthError('invalid_target', 'This server only issues tokens for its own address.');
  }
  const type = params.get('grant_type');
  if (type === 'authorization_code') return exchangeCode(db, params, at);
  if (type === 'refresh_token') return rotate(db, params, at);
  throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

export interface Grant {
  tokenId: string;
  clientId: string;
  userId: string;
  expiresAt: number;
  lastUsedAt: number | null;
}

export async function verifyAccessToken(
  db: D1Database,
  origin: string,
  token: string,
  at = now(),
): Promise<Grant | null> {
  return db
    .prepare(
      `SELECT t.id AS tokenId, t.client_id AS clientId, t.user_id AS userId,
         t.access_expires_at AS expiresAt, t.last_used_at AS lastUsedAt
       FROM mcp_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.access_hash = ? AND t.revoked_at IS NULL AND t.access_expires_at > ?
         AND t.resource = ? AND u.status = 'active'`,
    )
    .bind(await sha256(token), at, resourceUrl(origin))
    .first<Grant>();
}

export async function listConnections(
  db: D1Database,
  userId: string,
  at = now(),
): Promise<Connection[]> {
  const { results } = await db
    .prepare(
      `SELECT t.family_id AS id, c.client_name AS clientName, c.redirect_uris_json AS uris,
         t.granted_at AS grantedAt, t.last_used_at AS lastUsedAt
       FROM mcp_tokens t JOIN oauth_clients c ON c.client_id = t.client_id
       WHERE t.user_id = ? AND t.revoked_at IS NULL AND t.refresh_expires_at > ?
       ORDER BY t.granted_at DESC`,
    )
    .bind(userId, at)
    .all<Omit<Connection, 'redirectHost'> & { uris: string }>();
  return results.map(({ uris, ...connection }) => ({
    ...connection,
    redirectHost: parseUrl((JSON.parse(uris) as string[])[0] ?? '')?.host ?? '',
  }));
}

export async function revokeConnection(
  db: D1Database,
  userId: string,
  familyId: string,
  at = now(),
): Promise<boolean> {
  const revoked = await db
    .prepare(
      `UPDATE mcp_tokens SET revoked_at = ?
       WHERE family_id = ? AND user_id = ? AND revoked_at IS NULL RETURNING id`,
    )
    .bind(at, familyId, userId)
    .first();
  return Boolean(revoked);
}
