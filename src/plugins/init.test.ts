import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../core/config.js'
import { createDefaultRegistry } from '../tools/index.js'
import { initPlugins, reloadPlugins } from './init.js'

const tmpDirs: string[] = []
afterEach(() => {
  for (const p of tmpDirs.splice(0)) rmSync(p, { recursive: true, force: true })
})

function makePluginCwd(files: Record<string, string>): string {
  const cwd = mkdtempSync(join(tmpdir(), 'init-plugins-'))
  tmpDirs.push(cwd)
  for (const [rel, content] of Object.entries(files)) {
    const p = join(cwd, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  return cwd
}

const resolveThemePlugin = `export default {
  name: 'theme-resolver',
  version: '1.0.0',
  setup(ctx) {
    ctx.on('config:resolve', (data) => ({ config: { ...data.config, theme: 'light' } }))
  },
}
`

describe('initPlugins config:resolve', () => {
  it('applies plugin config:resolve handlers and returns the resolved config', async () => {
    const cwd = makePluginCwd({
      '.c0de/plugins/theme-resolver/index.js': resolveThemePlugin,
    })
    const result = await initPlugins({
      cwd,
      config: DEFAULT_CONFIG,
      toolRegistry: createDefaultRegistry(),
      llmRegistry: {},
      projectTrusted: true,
    })
    expect(result.config.theme).toBe('light')
    expect(DEFAULT_CONFIG.theme).toBe('system')
  })

  it('returns the original config when no handler is registered', async () => {
    const cwd = makePluginCwd({})
    const config = { ...DEFAULT_CONFIG }
    const result = await initPlugins({
      cwd,
      config,
      toolRegistry: createDefaultRegistry(),
      llmRegistry: {},
      projectTrusted: true,
    })
    expect(result.config).toBe(config)
  })

  it('keeps the original config when a handler aborts with false', async () => {
    const cwd = makePluginCwd({
      '.c0de/plugins/abort-resolver/index.js': `export default {
  name: 'abort-resolver',
  version: '1.0.0',
  setup(ctx) {
    ctx.on('config:resolve', () => false)
  },
}
`,
    })
    const config = { ...DEFAULT_CONFIG }
    const result = await initPlugins({
      cwd,
      config,
      toolRegistry: createDefaultRegistry(),
      llmRegistry: {},
      projectTrusted: true,
    })
    expect(result.config).toBe(config)
  })
})

describe('reloadPlugins', () => {
  it('re-imports plugins with cache busting and replaces their slash commands', async () => {
    const pluginSource = (version: string) => `export default {
  name: 'fresh-plugin',
  version: '1.0.0',
  setup(ctx) {
    ctx.registerCommand({
      name: 'freshcmd',
      description: '${version} command',
      execute: async () => ({ _tag: 'text', text: '${version}' }),
    })
  },
}
`
    const cwd = makePluginCwd({
      '.c0de/plugins/fresh-plugin/index.js': pluginSource('v1'),
    })
    const config = { ...DEFAULT_CONFIG }
    const toolRegistry = createDefaultRegistry()
    const llmRegistry = {}
    const result = await initPlugins({
      cwd,
      config,
      toolRegistry,
      llmRegistry,
      projectTrusted: true,
    })
    expect(result.pluginRegistry.slashRegistry.get('freshcmd')?.description).toBe('v1 command')

    writeFileSync(join(cwd, '.c0de/plugins/fresh-plugin/index.js'), pluginSource('v2'), 'utf-8')
    await reloadPlugins(result.pluginRegistry, {
      cwd,
      config,
      toolRegistry,
      llmRegistry,
      projectTrusted: true,
    })
    expect(result.pluginRegistry.slashRegistry.get('freshcmd')?.description).toBe('v2 command')
    expect(result.pluginRegistry.plugins.get('fresh-plugin')?.registrations.commands).toEqual([
      'freshcmd',
    ])
  })
})
