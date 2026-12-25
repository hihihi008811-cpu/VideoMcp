import { Hono } from 'hono';
import type { Project } from '../../../shared/api';
import { cleanName, isAspectRatio } from '../../../shared/validation';
import type { AppContext } from '../env';
import { ApiError, now, readJson } from '../lib/http';
import { createProject, listProjects, PROJECT_COLUMNS } from '../lib/projects';
import { requireUser } from '../lib/session';

const notFound = () => new ApiError(404, 'not_found', 'Project not found.');

// Every query filters by user_id: that is the authorization check.
export const projectRoutes = new Hono<AppContext>();
projectRoutes.use('*', requireUser);

projectRoutes.get('/', async (c) =>
  c.json({ projects: await listProjects(c.env.DB, c.get('user').id) }),
);

projectRoutes.get('/:id', async (c) => {
  const project = await c.env.DB.prepare(
    `SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ? AND user_id = ?`,
  )
    .bind(c.req.param('id'), c.get('user').id)
    .first<Project>();
  if (!project) throw notFound();
  return c.json({ project });
});

projectRoutes.post('/', async (c) => {
  const body = await readJson(c);
  const project = await createProject(c.env.DB, c.get('user').id, {
    name: body.name,
    aspectRatio: body.aspectRatio,
  });
  return c.json({ project }, 201);
});

projectRoutes.patch('/:id', async (c) => {
  const body = await readJson(c);
  const name = body.name === undefined ? null : cleanName(body.name);
  if (body.name !== undefined && !name) {
    throw new ApiError(400, 'invalid_name', 'Enter a name of 1 to 80 characters.');
  }
  if (body.aspectRatio !== undefined && !isAspectRatio(body.aspectRatio)) {
    throw new ApiError(400, 'invalid_aspect', 'Choose 16:9, 9:16, 1:1 or 4:5.');
  }
  const project = await c.env.DB.prepare(
    `UPDATE projects SET name = COALESCE(?, name), aspect_ratio = COALESCE(?, aspect_ratio),
       version = version + 1, updated_at = ?
     WHERE id = ? AND user_id = ?
     RETURNING ${PROJECT_COLUMNS}`,
  )
    .bind(name, body.aspectRatio ?? null, now(), c.req.param('id'), c.get('user').id)
    .first<Project>();
  if (!project) throw notFound();
  return c.json({ project });
});

projectRoutes.delete('/:id', async (c) => {
  const deleted = await c.env.DB.prepare(
    'DELETE FROM projects WHERE id = ? AND user_id = ? RETURNING id',
  )
    .bind(c.req.param('id'), c.get('user').id)
    .first();
  if (!deleted) throw notFound();
  return c.json({ ok: true });
});
