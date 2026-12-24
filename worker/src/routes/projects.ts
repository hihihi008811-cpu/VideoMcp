import { Hono } from 'hono';
import type { Project } from '../../../shared/api';
import { cleanName, isAspectRatio, MAX_PROJECTS } from '../../../shared/validation';
import type { AppContext } from '../env';
import { ApiError, now, readJson } from '../lib/http';
import { requireUser } from '../lib/session';

const COLUMNS = `id, name, aspect_ratio AS aspectRatio, version,
  created_at AS createdAt, updated_at AS updatedAt`;

const notFound = () => new ApiError(404, 'not_found', 'Project not found.');

// Every query filters by user_id: that is the authorization check.
export const projectRoutes = new Hono<AppContext>();
projectRoutes.use('*', requireUser);

projectRoutes.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT ${COLUMNS} FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`,
  )
    .bind(c.get('user').id, MAX_PROJECTS)
    .all<Project>();
  return c.json({ projects: results });
});

projectRoutes.get('/:id', async (c) => {
  const project = await c.env.DB.prepare(
    `SELECT ${COLUMNS} FROM projects WHERE id = ? AND user_id = ?`,
  )
    .bind(c.req.param('id'), c.get('user').id)
    .first<Project>();
  if (!project) throw notFound();
  return c.json({ project });
});

projectRoutes.post('/', async (c) => {
  const body = await readJson(c);
  const name = cleanName(body.name);
  if (!name) throw new ApiError(400, 'invalid_name', 'Enter a name of 1 to 80 characters.');
  if (!isAspectRatio(body.aspectRatio)) {
    throw new ApiError(400, 'invalid_aspect', 'Choose 16:9, 9:16, 1:1 or 4:5.');
  }
  const userId = c.get('user').id;
  const created = now();
  // The count check sits inside the insert so parallel requests cannot exceed the limit.
  const project = await c.env.DB.prepare(
    `INSERT INTO projects (id, user_id, name, aspect_ratio, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM projects WHERE user_id = ?) < ?
     RETURNING ${COLUMNS}`,
  )
    .bind(crypto.randomUUID(), userId, name, body.aspectRatio, created, created, userId, MAX_PROJECTS)
    .first<Project>();
  if (!project) {
    throw new ApiError(409, 'project_limit', `You can keep up to ${MAX_PROJECTS} projects.`);
  }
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
     RETURNING ${COLUMNS}`,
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
