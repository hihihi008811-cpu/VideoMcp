// The Remote MCP endpoint (Streamable HTTP, stateless).
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { MCP_PATH, SCOPE } from '../../../shared/oauth';
import type { AppContext } from '../env';
import { now } from '../lib/http';
import { verifyAccessToken } from '../lib/oauth';
import { rateLimit } from '../lib/rateLimit';
import { buildServer } from '../mcp/server';

// Claude calls from its servers and sends no Origin. A browser page from elsewhere
// is refused, which also blocks DNS rebinding.
const BROWSER_ORIGINS = ['https://claude.ai', 'https://claude.com'];

export const mcpRoutes = new Hono<AppContext>();

mcpRoutes.all('/', async (c) => {
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  const origin = new URL(c.req.url).origin;
  const from = c.req.header('origin');
  if (from && from !== origin && !BROWSER_ORIGINS.includes(from)) {
    return c.json({ error: 'forbidden_origin' }, 403);
  }

  const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/i.exec(c.req.header('authorization') ?? '')?.[1];
  const grant = token ? await verifyAccessToken(c.env.DB, origin, token) : null;
  if (!token || !grant) {
    const metadata = `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;
    c.header(
      'WWW-Authenticate',
      `Bearer ${token ? 'error="invalid_token", ' : ''}resource_metadata="${metadata}", scope="${SCOPE}"`,
    );
    return c.json({ error: 'invalid_token', error_description: 'Sign in to use VideoMCP.' }, 401);
  }
  if (c.req.method !== 'POST') {
    c.header('Allow', 'POST');
    return c.json({ error: 'method_not_allowed' }, 405);
  }
  await rateLimit(c.env.DB, `mcp:${grant.userId}`, 120, 60);
  // Once an hour is enough for "last used" and saves D1 writes.
  if (!grant.lastUsedAt || now() - grant.lastUsedAt > 3600) {
    await c.env.DB.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?')
      .bind(now(), grant.tokenId)
      .run();
  }

  const handler = createMcpHandler(
    () => buildServer({ db: c.env.DB, userId: grant.userId, origin }),
    // Stateless Worker: no subscriptions or keep-alive timers.
    { maxSubscriptions: 0, keepAliveMs: 0, maxRequestBodySize: 64 * 1024 },
  );
  const response = await handler.fetch(c.req.raw, {
    authInfo: { token, clientId: grant.clientId, scopes: [SCOPE], expiresAt: grant.expiresAt },
  });
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(response.body, { status: response.status, headers });
});
