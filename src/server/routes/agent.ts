import { Hono } from 'hono'
import type { ServerContext } from '../types.js'

function createAgentRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/', (c) => {
    const all = ctx.agentRegistry.list()
    return c.json({
      agents: all.map((d) => ({
        name: d.name,
        description: d.description,
        mode: d.mode,
        source: d.source,
        hasTools: Boolean(d.tools),
      })),
    })
  })

  app.get('/active', (c) => {
    const parentSessionId = c.req.query('parentSessionId')
    const active = ctx.agentManager
      .listActive()
      .filter((r) => (parentSessionId ? r.parentSessionId === parentSessionId : true))
    return c.json({ active })
  })

  return app
}

export { createAgentRoute }
