import { Hono } from 'hono'
import { resolveEnabledToolNames } from '../../tools/index.js'
import { listTools } from '../../tools/registry.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'
import { resolveSessionScope } from '../util/session-scope.js'

function createToolRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/', async (c) => {
    let config = ctx.config
    const projectId = c.req.query('projectId')
    if (projectId) {
      const target = await getProjectOr404(ctx.db, c, projectId)
      if (!target.ok) return target.response
      const project = target.project
      config = resolveSessionScope(ctx, { cwd: project.worktree }).config
    }
    const enabledNames = resolveEnabledToolNames(ctx.toolRegistry, config)
    const enabledSet = new Set(enabledNames)
    const tools = listTools(ctx.toolRegistry, { config: {}, cwd: ctx.cwd })
      .filter((t) => enabledSet.has(t.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        permission: t.permission,
      }))
    return c.json(tools)
  })

  app.post('/confirm', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    if (typeof body.toolCallId !== 'string' || body.toolCallId.length === 0) {
      return apiError(c, 400, 'BAD_REQUEST', 'toolCallId is required')
    }
    const ok = ctx.permissionStore.resolve(body.toolCallId, body.approved === true)
    if (!ok) {
      return apiError(c, 404, 'NOT_FOUND', 'No pending permission for this tool call')
    }
    return c.json({ confirmed: true })
  })

  return app
}

export { createToolRoute }
