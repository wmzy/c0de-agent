import type { Context } from 'hono'
import type { DB } from '../../db/client.js'
import { getProject, type Project } from '../../project/project.js'
import { apiError } from '../middleware/error.js'

export type ProjectOr404 = { ok: true; project: Project } | { ok: false; response: Response }

export function projectNotFoundResponse(c: Context, message = '项目不存在'): Response {
  return apiError(c, 404, 'PROJECT_NOT_FOUND', message)
}

export async function getProjectOr404(
  handle: DB,
  c: Context,
  projectId: string,
  message?: string,
): Promise<ProjectOr404> {
  const project = await getProject(handle, projectId)
  if (!project) {
    return { ok: false, response: projectNotFoundResponse(c, message) }
  }
  return { ok: true, project }
}
