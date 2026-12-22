import { Hono } from 'hono'
import { reloadPlugins } from '../../plugins/init.js'
import { listPluginInfo } from '../../plugins/lifecycle.js'
import { resolveCwdProjectTrusted } from '../../project/index.js'
import type { ServerContext } from '../types.js'

function createPluginsRoute(ctx: ServerContext) {
  const app = new Hono()

  app.get('/', (c) => {
    return c.json({ plugins: listPluginInfo(ctx.pluginRegistry) })
  })

  app.post('/reload', async (c) => {
    const projectTrusted = await resolveCwdProjectTrusted(ctx.db, ctx.cwd)
    await reloadPlugins(ctx.pluginRegistry, {
      cwd: ctx.cwd,
      config: ctx.config,
      toolRegistry: ctx.toolRegistry,
      llmRegistry: ctx.llmRegistry,
      projectTrusted,
    })
    return c.json({ ok: true, plugins: listPluginInfo(ctx.pluginRegistry) })
  })

  return app
}

export { createPluginsRoute }
