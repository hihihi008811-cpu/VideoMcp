import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MCP_PATH, SCOPE } from '../../../shared/oauth';
import type { AppContext } from '../env';
import { ApiError, readJson } from '../lib/http';
import {
  checkAuthorization,
  decide,
  grantToken,
  listConnections,
  OAuthError,
  registerClient,
  resourceUrl,
  revokeConnection,
} from '../lib/oauth';
import { requirePepper } from '../lib/password';
import { ipKey, rateLimit } from '../lib/rateLimit';
import { requireUser } from '../lib/session';

const originOf = (url: string) => new URL(url).origin;

// Discovery documents (RFC 9728 and RFC 8414).
export const wellKnownRoutes = new Hono<AppContext>();

for (const path of ['/oauth-protected-resource', `/oauth-protected-resource${MCP_PATH}`]) {
  wellKnownRoutes.get(path, (c) => {
    const origin = originOf(c.req.url);
    return c.json({
      resource: resourceUrl(origin),
      resource_name: 'VideoMCP',
      authorization_servers: [origin],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
    });
  });
}

wellKnownRoutes.get('/oauth-authorization-server', (c) => {
  const origin = originOf(c.req.url);
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    scopes_supported: [SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
  });
});

// Called by Claude's servers, not by this site's pages: no cookies, no CSRF check.
export const oauthRoutes = new Hono<AppContext>();

oauthRoutes.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
});
oauthRoutes.use(
  '*',
  bodyLimit({
    maxSize: 16 * 1024,
    onError: (c) => c.json({ error: 'invalid_request' }, 413),
  }),
);

oauthRoutes.onError((error, c) => {
  if (error instanceof OAuthError) {
    return c.json({ error: error.code, error_description: error.message }, 400);
  }
  if (error instanceof ApiError) {
    return c.json({ error: error.code, error_description: error.message }, error.status);
  }
  console.error(error);
  return c.json({ error: 'server_error' }, 500);
});

oauthRoutes.post('/register', async (c) => {
  // Claude reaches every user through a few shared addresses, so these limits are high.
  const ip = await ipKey(c, requirePepper(c.env));
  await rateLimit(c.env.DB, `oauth-register:${ip}`, 300, 3600);
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== 'object' || body === null) {
    throw new OAuthError('invalid_client_metadata', 'Send the client metadata as JSON.');
  }
  return c.json(await registerClient(c.env.DB, body as Record<string, unknown>), 201);
});

oauthRoutes.post('/token', async (c) => {
  if (!c.req.header('content-type')?.startsWith('application/x-www-form-urlencoded')) {
    throw new OAuthError('invalid_request', 'Send the request as a URL-encoded form.');
  }
  const params = new URLSearchParams(await c.req.text());
  const clientId = (params.get('client_id') ?? '').slice(0, 64);
  // The client ID is chosen by the caller, so the address is counted too.
  await rateLimit(c.env.DB, `oauth-token-ip:${await ipKey(c, requirePepper(c.env))}`, 600, 60);
  await rateLimit(c.env.DB, `oauth-token:${clientId}`, 30, 60);
  return c.json(await grantToken(c.env.DB, originOf(c.req.url), params));
});

// The sign-in approval page. Uses the website session, so CSRF rules apply.
export const consentRoutes = new Hono<AppContext>();
consentRoutes.use('*', requireUser);

consentRoutes.get('/authorize', async (c) => {
  const url = new URL(c.req.url);
  const checked = await checkAuthorization(c.env.DB, url.origin, url.searchParams);
  return c.json(
    'redirectTo' in checked
      ? { redirectTo: checked.redirectTo }
      : { consent: checked.request.consent },
  );
});

consentRoutes.post('/authorize', async (c) => {
  const body = await readJson(c);
  if (typeof body.query !== 'string' || typeof body.approve !== 'boolean') {
    throw new ApiError(400, 'invalid_request', 'The approval could not be read.');
  }
  const redirectTo = await decide(
    c.env.DB,
    originOf(c.req.url),
    c.get('user').id,
    new URLSearchParams(body.query),
    body.approve,
  );
  return c.json({ redirectTo });
});

export const connectionRoutes = new Hono<AppContext>();
connectionRoutes.use('*', requireUser);

connectionRoutes.get('/', async (c) =>
  c.json({ connections: await listConnections(c.env.DB, c.get('user').id) }),
);

connectionRoutes.delete('/:id', async (c) => {
  if (!(await revokeConnection(c.env.DB, c.get('user').id, c.req.param('id')))) {
    throw new ApiError(404, 'not_found', 'Connection not found.');
  }
  return c.json({ ok: true });
});
