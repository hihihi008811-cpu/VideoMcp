// Project rules shared by the website and the Claude tools.
import type { Project } from '../../../shared/api';
import { cleanName, isAspectRatio, MAX_PROJECTS } from '../../../shared/validation';
import { ApiError, now } from './http';

export const PROJECT_COLUMNS = `id, name, aspect_ratio AS aspectRatio, version,
  created_at AS createdAt, updated_at AS updatedAt`;

export async function listProjects(db: D1Database, userId: string): Promise<Project[]> {
  const { results } = await db
    .prepare(
      `SELECT ${PROJECT_COLUMNS} FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`,
    )
    .bind(userId, MAX_PROJECTS)
    .all<Project>();
  return results;
}

export async function createProject(
  db: D1Database,
  userId: string,
  input: { name: unknown; aspectRatio: unknown },
): Promise<Project> {
  const name = cleanName(input.name);
  if (!name) throw new ApiError(400, 'invalid_name', 'Enter a name of 1 to 80 characters.');
  if (!isAspectRatio(input.aspectRatio)) {
    throw new ApiError(400, 'invalid_aspect', 'Choose 16:9, 9:16, 1:1 or 4:5.');
  }
  const created = now();
  // The count check sits inside the insert so parallel requests cannot exceed the limit.
  const project = await db
    .prepare(
      `INSERT INTO projects (id, user_id, name, aspect_ratio, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM projects WHERE user_id = ?) < ?
       RETURNING ${PROJECT_COLUMNS}`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      name,
      input.aspectRatio,
      created,
      created,
      userId,
      MAX_PROJECTS,
    )
    .first<Project>();
  if (!project) {
    throw new ApiError(409, 'project_limit', `You can keep up to ${MAX_PROJECTS} projects.`);
  }
  return project;
}
