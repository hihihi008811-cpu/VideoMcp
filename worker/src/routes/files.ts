// Signed download links. No cookie is needed: the link itself is the permission.

import { Hono } from 'hono';
import type { AppContext } from '../env';
import { serveFile } from '../lib/media';

export const fileRoutes = new Hono<AppContext>();

fileRoutes.get('/:id/:file', (c) =>
  serveFile(c.env, {
    assetId: c.req.param('id'),
    file: c.req.param('file'),
    expires: c.req.query('exp') ?? '',
    signature: c.req.query('sig') ?? '',
    range: c.req.header('range'),
    download: c.req.query('download') === '1',
  }),
);
