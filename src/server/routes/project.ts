import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { parse } from 'node:path'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { projects, sessions } from '../../db/schema.js'
import { softDeleteKanbanBoardsByProject } from '../../kanban/store.js'
import {
  fromDirectory,
  getByDirectory,
  listProjects,
  relocateProject,
  resolveProject,
  trustProject,
  updateProjectName,
} from '../../project/index.js'
import type { Project } from '../../project/project.js'
import { softDeleteSessionRows } from '../../session/trash.js'
import { generateId } from '../../shared/index.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404, projectNotFoundResponse } from '../util/project-guard.js'
import { expandPath } from './filesystem.js'
import { projectDisplayName } from './trust-gate.js'

type ProjectWithBranch = Project & { gitBranch: string | null; worktreeMissing: boolean }

function realpathSafe(p: string): string | null {
  try {
    return realpathSync(p)
  } catch {
    return null
  }
}

function withBranch(project: Project): ProjectWithBranch {
  const worktreeMissing = !existsSync(project.worktree)
  return { ...project, gitBranch: resolveProject(project.worktree).gitBranch, worktreeMissing }
}

async function activeSessionIdsForProject(
  ctx: ServerContext,
  projectId: string,
): Promise<string[]> {
  const rows = await ctx.db.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.projectId, projectId))
  return rows
    .filter((r) => ctx.agentManager.get(r.id) !== undefined || ctx.agentManager.isStarting(r.id))
    .map((r) => r.id)
}

function createProjectRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  const activeSessionsConflict = async (c: Context, id: string, action: string) => {
    const active = await activeSessionIdsForProject(ctx, id)
    if (active.length === 0) return undefined
    return apiError(
      c,
      409,
      'PROJECT_HAS_ACTIVE_SESSIONS',
      `项目下有 ${active.length} 个进行中的对话，请先中止后再${action}`,
    )
  }

  const openTerminalsConflict = (c: Context, id: string, action: string) => {
    const open = ctx.ptyManager.list().filter((t) => t.projectId === id)
    if (open.length === 0) return undefined
    return apiError(
      c,
      409,
      'PROJECT_HAS_OPEN_TERMINALS',
      `项目下有 ${open.length} 个打开的终端，请先关闭终端后再${action}`,
    )
  }

  app.post('/from-directory', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const directory = typeof parsed.body.directory === 'string' ? parsed.body.directory : ''
    if (!directory) return apiError(c, 400, 'BAD_REQUEST', 'directory is required')
    const project = await fromDirectory(ctx.db, expandPath(directory))
    return c.json(withBranch(project), 200)
  })

  app.get('/', async (c) => {
    const list = await listProjects(ctx.db)
    return c.json(list.map(withBranch))
  })

  app.get('/current', async (c) => {
    const existing = await getByDirectory(ctx.db, ctx.cwd)
    if (existing) return c.json(withBranch(existing), 200)
    const dir = realpathSafe(ctx.cwd) ?? ctx.cwd
    const home = realpathSafe(homedir())
    const root = parse(dir).root
    if ((home && dir === home) || dir === root) {
      return apiError(
        c,
        404,
        'PROJECT_DIR_REQUIRED',
        '当前目录（home 目录）不是项目，未自动注册。请在项目目录启动 c0de serve，' +
          '或在项目列表中显式添加该目录。',
      )
    }
    const project = await fromDirectory(ctx.db, ctx.cwd)
    return c.json(withBranch(project), 200)
  })

  app.get('/:id', async (c) => {
    const target = await getProjectOr404(ctx.db, c, c.req.param('id'))
    if (!target.ok) return target.response
    return c.json(withBranch(target.project))
  })

  app.patch('/:id', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const name = typeof parsed.body.name === 'string' ? parsed.body.name : ''
    if (!name) return apiError(c, 400, 'BAD_REQUEST', 'name is required')
    const project = await updateProjectName(ctx.db, c.req.param('id'), name)
    if (!project) return projectNotFoundResponse(c)
    return c.json(withBranch(project))
  })

  app.post('/:id/trust', async (c) => {
    const project = await trustProject(ctx.db, c.req.param('id'))
    if (!project) return projectNotFoundResponse(c)
    return c.json({ ok: true, project: withBranch(project) })
  })

  app.post('/:id/relocate', async (c) => {
    const id = c.req.param('id')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const directory = typeof parsed.body.directory === 'string' ? parsed.body.directory.trim() : ''
    if (!directory) return apiError(c, 400, 'DIRECTORY_REQUIRED', 'directory is required')
    if (!existsSync(directory)) {
      return apiError(c, 400, 'DIRECTORY_MISSING', `目录不存在或不可访问：${directory}`)
    }

    const activeConflict = await activeSessionsConflict(c, id, '重新定位')
    if (activeConflict) return activeConflict
    const terminalConflict = openTerminalsConflict(c, id, '重新定位')
    if (terminalConflict) return terminalConflict

    try {
      const project = await relocateProject(ctx.db, id, directory)
      return c.json({ ok: true, project: withBranch(project) })
    } catch (err) {
      const msg = errorMessage(err)
      if (msg === 'PROJECT_NOT_FOUND') return projectNotFoundResponse(c)
      if (msg.startsWith('TARGET_OCCUPIED')) {
        return apiError(c, 409, 'TARGET_OCCUPIED', msg.replace('TARGET_OCCUPIED: ', ''))
      }
      return apiError(c, 500, 'RELOCATE_FAILED', msg)
    }
  })

  app.delete('/:id', async (c) => {
    const id = c.req.param('id')
    const target = await getProjectOr404(ctx.db, c, id)
    if (!target.ok) return target.response
    const project = target.project

    const activeConflict = await activeSessionsConflict(c, id, '删除')
    if (activeConflict) return activeConflict

    const terminalConflict = openTerminalsConflict(c, id, '删除项目')
    if (terminalConflict) return terminalConflict

    const deletedSessions = await ctx.db.db.transaction(async (tx) => {
      const now = new Date()
      const batchId = generateId()
      const bound = await tx
        .select({
          id: sessions.id,
          metadata: sessions.metadata,
        })
        .from(sessions)
        .where(and(eq(sessions.projectId, id), isNull(sessions.deletedAt)))
      const softDeletedSessions = await softDeleteSessionRows(tx, bound, {
        deletedAt: now,
        deletedBatchId: batchId,
        worktreePath: sql`coalesce(${sessions.worktreePath}, ${project.worktree})`,
      })
      await softDeleteKanbanBoardsByProject(tx, id, projectDisplayName(project), project.worktree)
      await tx.delete(projects).where(eq(projects.id, id))
      return softDeletedSessions
    })
    return c.json({ ok: true, deletedSessions })
  })

  return app
}

export { createProjectRoute }
