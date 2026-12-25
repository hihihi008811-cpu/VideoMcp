import { Hono } from 'hono';
import type { AppContext } from '../env';
import { recordRenderDemand } from '../lib/demand';
import { readJson } from '../lib/http';
import { requireUser } from '../lib/session';

export const demandRoutes = new Hono<AppContext>();
demandRoutes.use('*', requireUser);

demandRoutes.post('/', async (c) => {
  const body = await readJson(c);
  await recordRenderDemand(
    c.env.DB,
    c.get('user').id,
    { resolution: body.resolution, minutes: body.minutes },
    'web',
  );
  return c.json({ ok: true });
});
