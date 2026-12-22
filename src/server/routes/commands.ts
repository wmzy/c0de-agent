import { Hono } from 'hono'
import { createSlashRegistry, isSlashCommandEnabled } from '../../core/slash.js'
import type { ServerContext } from '../types.js'

function createCommandsRoute(ctx: ServerContext): Hono {
  const app = new Hono()
  app.get('/', (c) => {
    const registry = createSlashRegistry()
    const commands = registry
      .list()
      .filter((cmd) => isSlashCommandEnabled(ctx.config.slashCommands?.enabled, cmd.name))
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
