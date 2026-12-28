import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { FEATURES, type Status } from '../../shared/api';
import { MAX_CHUNK_TEXT, MAX_FRAME_BYTES, MAX_FRAMES, PART_BYTES } from '../../shared/media';
import { MCP_PATH } from '../../shared/oauth';
import type { AppContext } from './env';
import { renderingEnabled } from './lib/credits';
import { ApiError } from './lib/http';
import { accountRoutes } from './routes/account';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { creditRoutes } from './routes/credits';
import { demandRoutes } from './routes/demand';
import { fileRoutes } from './routes/files';
import { mcpRoutes } from './routes/mcp';
import { mediaRoutes } from './routes/media';
import { connectionRoutes, consentRoutes, oauthRoutes, wellKnownRoutes } from './routes/oauth';
import { paymentRoutes, webhookRoutes } from './routes/payments';
import { projectRoutes } from './routes/projects';
import { voiceRoutes } from './routes/voices';

export const app = new Hono<AppContext>();

app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
});

// CSRF protection: state-changing requests must come from this site's own pages.
// Webhooks come from another server and are authenticated by signature instead.
app.use('/api/*', async (c, next) => {
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
  const url = new URL(c.req.url);
  const webhook = url.pathname.startsWith('/api/webhooks/');
  if (!safe && !webhook && c.req.header('origin') !== url.origin) {
    throw new ApiError(403, 'bad_origin', 'This request came from another site.');
  }
  await next();
});

// Small requests everywhere, except the three that carry a video's data.
const limit = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new ApiError(413, 'too_large', 'The request is too large.');
    },
  });
const small = limit(16 * 1024);
const DATA_ROUTES = [
  { path: /^\/api\/media\/[^/]+\/parts\/\d+$/, limit: limit(PART_BYTES) },
  { path: /^\/api\/media\/[^/]+\/transcript\/parts\/\d+$/, limit: limit(MAX_CHUNK_TEXT) },
  { path: /^\/api\/media\/[^/]+\/frames$/, limit: limit(MAX_FRAMES * MAX_FRAME_BYTES + 100_000) },
];

app.use('/api/*', (c, next) =>
  (DATA_ROUTES.find((route) => route.path.test(c.req.path))?.limit ?? small)(c, next),
);

app.get('/api/health', async (c) => {
  // Fails if migrations have not been applied.
  const database = await c.env.DB.prepare('SELECT (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM credit_packages)')
    .first()
    .then(() => true)
    .catch(() => false);
  const authConfigured = (c.env.AUTH_PEPPER?.length ?? 0) >= 32;
  return c.json({ ok: database && authConfigured, database, authConfigured });
});

app.get('/api/status', async (c) => {
  const status: Status = {
    renderingEnabled: await renderingEnabled(c.env.DB).catch(() => false),
    configured: (c.env.AUTH_PEPPER?.length ?? 0) >= 32,
    inviteRequired: Boolean(c.env.INVITE_CODE),
    features: FEATURES,
  };
  return c.json(status);
});

app.route('/api/auth', authRoutes);
app.route('/api/projects', projectRoutes);
app.route('/api/account', accountRoutes);
app.route('/api/credits', creditRoutes);
app.route('/api/payments', paymentRoutes);
app.route('/api/webhooks', webhookRoutes);
app.route('/api/oauth', consentRoutes);
app.route('/api/connections', connectionRoutes);
app.route('/api/render-requests', demandRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/voices', voiceRoutes);
app.route('/api/media', mediaRoutes);
app.route('/api/files', fileRoutes);
// Used by Claude, not by this site's pages.
app.route('/.well-known', wellKnownRoutes);
app.route('/oauth', oauthRoutes);
app.route(MCP_PATH, mcpRoutes);

app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404));

app.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json({ error: { code: error.code, message: error.message } }, error.status);
  }
  console.error(error);
  return c.json(
    { error: { code: 'server_error', message: 'The server hit an error. Try again.' } },
    500,
  );
});
