import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { saveConfigScoped } from '../../core/config.js'
import type { CommandArgs } from '../parser.js'
import { resolveWrite } from './io.js'

type InitCommandContext = {
  args: CommandArgs
  cwd: string
  write?: (s: string) => void
}

async function runInitCommand(ctx: InitCommandContext): Promise<void> {
  const write = resolveWrite(ctx)
  const force = (ctx.args.options.force as boolean | undefined) ?? false
  const path = join(ctx.cwd, '.c0de', 'config.json')

  if (existsSync(path) && !force) {
    throw new Error(`init: config already exists at ${path} (use --force to overwrite)`)
  }

  await saveConfigScoped('project', ctx.cwd, {})
  write(`Created ${path}\n`)
}

export type { InitCommandContext }
export { runInitCommand }
