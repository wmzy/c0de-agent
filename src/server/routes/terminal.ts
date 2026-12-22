import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { Hono } from 'hono'
import { getProject } from '../../project/index.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'

const ALLOWED_SHELLS = new Set(['bash', 'zsh', 'fish', 'sh'])

const PTY_NOT_FOUND_MESSAGE = 'Terminal not found'

function createTerminalRoute(ctx: ServerContext): Hono {
  const app = new Hono()
  const mgr = ctx.ptyManager

  app.get('/', (c) => {
    return c.json({ terminals: mgr.list() })
  })

  app.post('/', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    const projectId =
      typeof body.projectId === 'string' && body.projectId.length > 0 ? body.projectId : undefined

    let defaultCwd = ctx.cwd
    if (!(typeof body.cwd === 'string' && body.cwd.length > 0) && projectId) {
      try {
        const project = await getProject(ctx.db, projectId)
        if (project && existsSync(project.worktree)) defaultCwd = project.worktree
      } catch {}
    }
    const cwd = typeof body.cwd === 'string' && body.cwd.length > 0 ? body.cwd : defaultCwd
    const cols = Number.isFinite(body.cols) ? Number(body.cols) : undefined
    const rows = Number.isFinite(body.rows) ? Number(body.rows) : undefined
    const title = typeof body.title === 'string' ? body.title : undefined
    const shell = typeof body.shell === 'string' && body.shell.length > 0 ? body.shell : undefined

    if (shell !== undefined) {
      if (shell.includes('/') || shell.includes('\\') || !ALLOWED_SHELLS.has(shell)) {
        return apiError(
          c,
          400,
          'INVALID_SHELL',
          `shell 必须是 ${[...ALLOWED_SHELLS].join('/')} 之一`,
        )
      }
    }
    if (typeof cwd === 'string' && cwd.length > 0 && !isAbsolute(cwd)) {
      return apiError(c, 400, 'INVALID_CWD', 'cwd 必须是绝对路径')
    }

    try {
      const info = mgr.create({ cwd, cols, rows, title, shell, projectId })
      return c.json(info, 201)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create terminal'
      return apiError(c, 500, 'PTY_CREATE_FAILED', message)
    }
  })

  app.get('/:id', (c) => {
    const info = mgr.get(c.req.param('id'))
    if (!info) return apiError(c, 404, 'PTY_NOT_FOUND', PTY_NOT_FOUND_MESSAGE)
    return c.json(info)
  })

  app.put('/:id', async (c) => {
    const id = c.req.param('id')
    const info = mgr.get(id)
    if (!info) return apiError(c, 404, 'PTY_NOT_FOUND', PTY_NOT_FOUND_MESSAGE)

    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed

    if (body.cols != null && body.rows != null) {
      const cols = Number(body.cols)
      const rows = Number(body.rows)
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) {
        return apiError(c, 400, 'INVALID_SIZE', 'cols and rows must be numbers')
      }
      mgr.resize(id, cols, rows)
    }

    if (typeof body.title === 'string') {
      mgr.setTitle(id, body.title)
    }

    return c.json(mgr.get(id))
  })

  app.delete('/:id', (c) => {
    const id = c.req.param('id')
    if (!mgr.get(id)) return apiError(c, 404, 'PTY_NOT_FOUND', PTY_NOT_FOUND_MESSAGE)
    mgr.kill(id)
    return c.json({ ok: true })
  })

  return app
}

export { createTerminalRoute }
