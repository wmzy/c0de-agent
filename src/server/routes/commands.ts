import { Hono } from 'hono'
import { isSlashCommandRunEnabled } from '../../core/slash.js'
import type { ServerContext } from '../types.js'

function createCommandsRoute(ctx: ServerContext): Hono {
  const app = new Hono()
  app.get('/', (c) => {
    const registry = ctx.pluginRegistry.slashRegistry
    const commands = registry
      .list()
      .filter((cmd) => isSlashCommandRunEnabled(cmd, ctx.config.slashCommands?.enabled))
      .map((cmd) => ({
        name: cmd.name,
        description: cmd.description,
        ...(cmd.argsHint ? { argsHint: cmd.argsHint } : {}),
        ...(cmd.subcommands ? { subcommands: cmd.subcommands } : {}),
      }))
    return c.json({ commands })
  })
  return app
}

export { createCommandsRoute }
