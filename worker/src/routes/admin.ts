import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppContext } from '../env';
import { ApiError, readJson } from '../lib/http';
import {
  approveVps,
  recordExpense,
  recordReserve,
  revokeVps,
  setVpsCost,
  vpsReport,
} from '../lib/vps';
import { requireUser } from '../lib/session';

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
