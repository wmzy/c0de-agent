import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../../core/config.js'
import type { DB } from '../../db/client.js'
import { createTestDB } from '../../db/test-utils.js'
import { initPlugins } from '../../plugins/init.js'
import { createServerContext } from '../context.js'
import { createCommandsRoute } from './commands.js'
import { createPluginsRoute } from './plugins.js'

let dbHandle: DB
beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(() => {
  delete process.env.C0DE_CONFIG_DIR
})

function pluginSource(version: string): string {
  return `export default {
  name: 'demo-plugin',
  version: '1.0.0',
  description: 'demo',
  setup(ctx) {
    ctx.registerCommand({
      name: 'mycommand',
      description: '${version} command',
      execute: async () => ({ _tag: 'text', text: '${version}' }),
    })
    ctx.registerPromptSection({ id: 'demo-section', content: 'DEMO ${version}', priority: 15 })
  },
}
`
}

describe('plugins routes', () => {
  it('GET lists plugin records and POST reload picks up new command version', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'plugins-route-config-'))
    const cwd = mkdtempSync(join(tmpdir(), 'plugins-route-cwd-'))
    process.env.C0DE_CONFIG_DIR = configDir
    try {
      const pluginDir = join(configDir, 'plugins', 'demo-plugin')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(join(pluginDir, 'index.js'), pluginSource('v1'), 'utf-8')

      const ctx = createServerContext({
        db: dbHandle,
        llmRegistry: {} as never,
        config: DEFAULT_CONFIG,
        cwd,
      })
      const init = await initPlugins({
        cwd,
        config: DEFAULT_CONFIG,
        toolRegistry: ctx.toolRegistry,
        llmRegistry: ctx.llmRegistry,
        projectTrusted: false,
      })
      ctx.pluginRegistry = init.pluginRegistry
      ctx.hookRunner = init.hookRunner

      const app = createPluginsRoute(ctx)
      const list = await app.request('/')
      expect(list.status).toBe(200)
      const body = (await list.json()) as {
        plugins: Array<{
          name: string
          status: string
          registrations: { commands: string[]; promptSections: string[] }
        }>
      }
      const demo = body.plugins.find((p) => p.name === 'demo-plugin')
      expect(demo?.status).toBe('active')
      expect(demo?.registrations.commands).toEqual(['mycommand'])
      expect(demo?.registrations.promptSections).toEqual(['demo-section'])
      expect(body.plugins.some((p) => p.name === 'tool-audit-log')).toBe(true)

      const commandsBefore = await createCommandsRoute(ctx).request('/')
      const beforeBody = (await commandsBefore.json()) as {
        commands: Array<{ name: string; description: string }>
      }
      expect(beforeBody.commands.find((c) => c.name === 'mycommand')?.description).toBe(
        'v1 command',
      )

      writeFileSync(join(pluginDir, 'index.js'), pluginSource('v2'), 'utf-8')
      const reload = await app.request('/reload', { method: 'POST' })
      expect(reload.status).toBe(200)
      const reloadBody = (await reload.json()) as {
        ok: boolean
        plugins: Array<{ name: string; registrations: { commands: string[] } }>
      }
      expect(reloadBody.ok).toBe(true)
      expect(
        reloadBody.plugins.find((p) => p.name === 'demo-plugin')?.registrations.commands,
      ).toEqual(['mycommand'])
      expect(ctx.pluginRegistry.slashRegistry.get('mycommand')?.description).toBe('v2 command')
      expect(ctx.pluginRegistry.promptRegistry.sections.get('demo-section')?.content).toBe(
        'DEMO v2',
      )
    } finally {
      rmSync(configDir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
