import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppContext } from '../env';
import { adjustCredits, adminPeople, createResetLink, setStatus } from '../lib/admin';
import { ApiError, readJson } from '../lib/http';
import { adminOrders, approveOrder, rejectOrder, reviewHistory } from '../lib/payments';
import {
  approveVps,
  recordExpense,
  recordReserve,
  revokeVps,
  setVpsCost,
  vpsReport,
} from '../lib/vps';
import { requireUser } from '../lib/session';
import { rateLimit } from '../lib/rateLimit';
import { testStorage } from '../lib/storage/selftest';
import { setAddonsEnabled, storageReport } from '../lib/storagePlans';
import { adminVoices, setModelsEnabled, syncVoices } from '../lib/voice/catalog';

// To everyone else these routes do not exist.
const requireAdmin = createMiddleware<AppContext>(async (c, next) => {
  if (c.get('user').role !== 'admin') throw new ApiError(404, 'not_found', 'Not found.');
  await next();
});

export const adminRoutes = new Hono<AppContext>();
adminRoutes.use('*', requireUser, requireAdmin);

adminRoutes.get('/vps', async (c) => c.json({ report: await vpsReport(c.env.DB) }));

adminRoutes.put('/vps/expense', async (c) => {
  const body = await readJson(c);
  await recordExpense(c.env.DB, c.get('user').id, {
    month: body.month,
    amountVnd: body.amountVnd,
    note: body.note,
  });
  return c.json({ report: await vpsReport(c.env.DB) });
});

adminRoutes.put('/vps/reserve', async (c) => {
  await recordReserve(c.env.DB, c.get('user').id, (await readJson(c)).amountVnd);
  return c.json({ report: await vpsReport(c.env.DB) });
});

adminRoutes.put('/vps/cost', async (c) => {
  await setVpsCost(c.env.DB, (await readJson(c)).amountVnd);
  return c.json({ report: await vpsReport(c.env.DB) });
});

adminRoutes.post('/vps/approve', async (c) => {
  const body = await readJson(c);
  if (body.confirm !== true) {
    throw new ApiError(400, 'not_confirmed', 'Tick the box to confirm.');
  }
  await approveVps(c.env.DB, c.get('user').id, body.note);
  return c.json({ report: await vpsReport(c.env.DB) });
});

adminRoutes.post('/vps/revoke', async (c) => {
  await revokeVps(c.env.DB, c.get('user').id, (await readJson(c)).note);
  return c.json({ report: await vpsReport(c.env.DB) });
});

const paymentsView = async (db: D1Database, code?: string) => ({
  orders: await adminOrders(db, code),
  reviews: await reviewHistory(db),
});

adminRoutes.get('/payments', async (c) =>
  c.json(await paymentsView(c.env.DB, c.req.query('code'))),
);

adminRoutes.post('/payments/:id/approve', async (c) => {
  const body = await readJson(c);
  if (body.confirm !== true) {
    throw new ApiError(400, 'not_confirmed', 'Tick the box to confirm the money arrived.');
  }
  await approveOrder(c.env.DB, {
    orderId: c.req.param('id'),
    source: 'admin',
    adminId: c.get('user').id,
    receivedVnd: body.receivedVnd,
    bankReference: body.bankReference,
    note: body.note,
  });
  return c.json(await paymentsView(c.env.DB));
});

adminRoutes.post('/payments/:id/reject', async (c) => {
  const body = await readJson(c);
  await rejectOrder(c.env.DB, c.req.param('id'), c.get('user').id, body.reason);
  return c.json(await paymentsView(c.env.DB));
});

adminRoutes.get('/users', async (c) => c.json(await adminPeople(c.env.DB, c.req.query('q'))));

adminRoutes.post('/users/:id/status', async (c) => {
  const body = await readJson(c);
  await setStatus(c.env.DB, c.get('user').id, c.req.param('id'), {
    status: body.status,
    reason: body.reason,
  });
  return c.json({ ok: true });
});

adminRoutes.post('/users/:id/reset-link', async (c) =>
  c.json(
    await createResetLink(c.env.DB, c.get('user').id, c.req.param('id'), new URL(c.req.url).origin),
  ),
);

adminRoutes.post('/users/:id/credits', async (c) => {
  const body = await readJson(c);
  await adjustCredits(c.env.DB, c.get('user').id, c.req.param('id'), {
    amount: body.amount,
    reason: body.reason,
    requestId: body.requestId,
  });
  return c.json({ ok: true });
});

adminRoutes.get('/voices', async (c) => c.json(await adminVoices(c.env)));

adminRoutes.post('/voices/sync', async (c) => {
  const { provider } = await readJson(c);
  const found = await syncVoices(c.env, provider);
  return c.json({ found, ...(await adminVoices(c.env)) });
});

adminRoutes.post('/voices/enable', async (c) => {
  const { ids, enabled, accepted } = await readJson(c);
  await setModelsEnabled(c.env.DB, ids, enabled, accepted);
  return c.json(await adminVoices(c.env));
});

adminRoutes.get('/storage', async (c) => c.json({ report: await storageReport(c.env) }));

// Talks to the real store with the Worker's own secrets.
adminRoutes.post('/storage/test', async (c) => {
  await rateLimit(c.env.DB, 'storage-test', 6, 3600);
  return c.json({ checks: await testStorage(c.env) });
});

adminRoutes.patch('/storage', async (c) => {
  await setAddonsEnabled(c.env.DB, (await readJson(c)).addonsEnabled);
  return c.json({ report: await storageReport(c.env) });
});
