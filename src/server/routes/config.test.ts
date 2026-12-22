import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mergeConfig } from '../../core/config.js'
import { decryptSecret, isEncryptedSecret } from '../../core/secret.js'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import type { Config } from '../../shared/types/config.js'
import { createServerContext } from '../context.js'
import { createConfigRoute } from './config.js'

let dbHandle: DB
let tmpCwd: string | undefined
let tmpHome: string | undefined
const originalHome = process.env.HOME

beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
  if (tmpCwd) {
    rmSync(tmpCwd, { recursive: true, force: true })
    tmpCwd = undefined
  }
  if (tmpHome) {
    rmSync(tmpHome, { recursive: true, force: true })
    tmpHome = undefined
  }
  process.env.HOME = originalHome
  vi.restoreAllMocks()
})

async function setup(overrides?: Partial<Config>) {
  const db = dbHandle
  tmpCwd = mkdtempSync(join(tmpdir(), 'c0de-cfg-'))
  tmpHome = mkdtempSync(join(tmpdir(), 'c0de-cfg-home-'))
  process.env.HOME = tmpHome
  const config = mergeConfig(overrides)
  const ctx = createServerContext({
    db,
    llmRegistry: createRegistry(),
    config,
    cwd: tmpCwd,
  })
  const app = createConfigRoute(ctx)
  return { app, ctx }
}

function patchBody(app: ReturnType<typeof createConfigRoute>, body: unknown) {
  return app.request('/', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('config route — apiKey 加密（spec §24.2）', () => {
  it('PATCH providers 明文 apiKey → 内存与落盘均加密', async () => {
    const { app, ctx } = await setup({ providers: [] })
    const res = await patchBody(app, {
      providers: [
        { name: 'demo', protocol: 'openai', apiKey: 'sk-plain', baseURL: 'https://demo/v1' },
      ],
    })
    expect(res.status).toBe(200)

    const saved = ctx.config.providers[0]
    expect(saved).toBeDefined()
    expect(isEncryptedSecret(saved?.apiKey ?? '')).toBe(true)
    expect(saved?.apiKey).not.toBe('sk-plain')
    expect(decryptSecret(saved?.apiKey ?? '')).toBe('sk-plain')

    const file = JSON.parse(readFileSync(join(ctx.cwd, '.c0de', 'config.json'), 'utf-8')) as Config
    const fileProvider = file.providers[0]
    expect(fileProvider).toBeDefined()
    expect(isEncryptedSecret(fileProvider?.apiKey ?? '')).toBe(true)
  })

  it('PATCH providers 已加密 apiKey → 不重复加密', async () => {
    const { app, ctx } = await setup()
    const enc = (await import('../../core/secret.js')).encryptSecret('sk-orig')
    const res = await patchBody(app, {
      providers: [{ name: 'demo', protocol: 'openai', apiKey: enc, baseURL: 'https://demo/v1' }],
    })
    expect(res.status).toBe(200)
    expect(ctx.config.providers[0]?.apiKey).toBe(enc)
    expect(decryptSecret(ctx.config.providers[0]?.apiKey ?? '')).toBe('sk-orig')
  })

  it('PATCH providers 无 apiKey → 正常写入不加密', async () => {
    const { app, ctx } = await setup()
    const res = await patchBody(app, {
      providers: [{ name: 'demo', protocol: 'openai', baseURL: 'https://demo/v1' }],
    })
    expect(res.status).toBe(200)
    expect(ctx.config.providers[0]?.apiKey).toBeUndefined()
  })

  it('PATCH providers 条目为 null → 400（不得在 apiKey 加密映射处 TypeError 500）', async () => {
    const { app } = await setup({ providers: [] })
    const res = await patchBody(app, { providers: [null] })
    expect(res.status).toBe(400)
  })

  it('PATCH providers 条目为字符串 → 400（不得把毒化条目持久化进配置）', async () => {
    const { app } = await setup({ providers: [] })
    const res = await patchBody(app, { providers: ['oops'] })
    expect(res.status).toBe(400)
  })

  it('GET / 不脱敏 apiKey（config route 直接返回；脱敏在 provider route）', async () => {
    const { app } = await setup({
      providers: [{ name: 'demo', protocol: 'openai', apiKey: 'sk-x', baseURL: 'https://demo/v1' }],
    })
    const res = await app.request('/')
    const body = (await res.json()) as { config: Config }
    expect(body.config.providers[0]?.apiKey).toBe('sk-x')
  })
})

describe('config route — scoped patch 与保存反馈（P1-2/P2-3）', () => {
  it('PATCH security 变更返回 needsRestart: true（security 仅全局作用域）', async () => {
    const { app } = await setup()
    const res = await patchBody(app, { scope: 'global', security: { authEnabled: true } })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean }
    expect(body.needsRestart).toBe(true)
  })

  it('PATCH 项目作用域写入 security → 400 SECURITY_IN_PROJECT_SCOPE', async () => {
    const { app } = await setup()
    const res = await patchBody(app, { scope: 'project', security: { authEnabled: false } })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('SECURITY_IN_PROJECT_SCOPE')
  })

  it('PATCH permission.timeoutMs 返回 needsRestart: true', async () => {
    const { app } = await setup()
    const res = await patchBody(app, { scope: 'global', permission: { timeoutMs: 3_600_000 } })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean }
    expect(body.needsRestart).toBe(true)
  })

  it('PATCH permission.expireGraceMs 返回 needsRestart: true', async () => {
    const { app } = await setup()
    const res = await patchBody(app, { scope: 'global', permission: { expireGraceMs: 60_000 } })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean }
    expect(body.needsRestart).toBe(true)
  })

  it('PATCH permission: null（整段删除）返回 needsRestart: true', async () => {
    const { app } = await setup()
    await patchBody(app, { scope: 'global', permission: { timeoutMs: 3_600_000 } })
    const res = await patchBody(app, { scope: 'global', permission: null })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean; config: Config }
    expect(body.needsRestart).toBe(true)
    expect(body.config.permission.timeoutMs).not.toBe(3_600_000)
  })

  it('PATCH permission.defaultMode 不打「需重启」标记（运行时即生效）', async () => {
    const { app } = await setup()
    const res = await patchBody(app, { scope: 'global', permission: { defaultMode: 'auto' } })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean }
    expect(body.needsRestart).toBe(false)
  })

  it('PATCH mcpServers 返回 needsRestart: true', async () => {
    const { app } = await setup()
    const res = await patchBody(app, {
      scope: 'global',
      mcpServers: [{ name: 'alpha', transport: 'stdio', command: 'node' }],
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean }
    expect(body.needsRestart).toBe(true)
  })

  it('PATCH 非 security 变更 needsRestart 为 false', async () => {
    const { app } = await setup()
    const res = await patchBody(app, { defaultModel: 'gpt-5' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { needsRestart?: boolean }
    expect(body.needsRestart).toBe(false)
  })

  it('PATCH null 键删除该作用域中的键（unset 语义）', async () => {
    const { app, ctx } = await setup()
    await patchBody(app, { defaultModel: 'proj-model', theme: 'dark' })
    const res = await patchBody(app, { defaultModel: null })
    expect(res.status).toBe(200)
    expect(ctx.config.defaultModel).toBe('gpt-4o')
    const file = JSON.parse(readFileSync(join(ctx.cwd, '.c0de', 'config.json'), 'utf-8')) as Record<
      string,
      unknown
    >
    expect(file.defaultModel).toBeUndefined()
    expect(file.theme).toBe('dark')
  })

  it('落盘失败返回 500 CONFIG_SAVE_FAILED', async () => {
    const { app, ctx } = await setup()
    writeFileSync(join(ctx.cwd, '.c0de'), 'not a dir')
    const res = await patchBody(app, { defaultModel: 'gpt-5' })
    expect(res.status).toBe(500)
    const body = (await res.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('CONFIG_SAVE_FAILED')
  })
})

describe('config route — git 误提交警告', () => {
  it('项目级配置含 token 且位于 git 仓库内 → gitWarning 非空', async () => {
    const { app, ctx } = await setup()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(ctx.cwd, '.c0de'), { recursive: true })
    mkdirSync(join(ctx.cwd, '.git'), { recursive: true })
    writeFileSync(
      join(ctx.cwd, '.c0de', 'config.json'),
      JSON.stringify({ security: { token: 'static-token-xyz' } }),
    )
    const res = await app.request('/')
    const body = (await res.json()) as { gitWarning: string | null }
    expect(body.gitWarning).toBeTruthy()
    expect(body.gitWarning).toContain('.gitignore')
  })

  it('项目级配置无密钥 → gitWarning 为 null', async () => {
    const { app, ctx } = await setup()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(ctx.cwd, '.c0de'), { recursive: true })
    mkdirSync(join(ctx.cwd, '.git'), { recursive: true })
    writeFileSync(join(ctx.cwd, '.c0de', 'config.json'), JSON.stringify({ defaultModel: 'gpt-5' }))
    const res = await app.request('/')
    const body = (await res.json()) as { gitWarning: string | null }
    expect(body.gitWarning).toBeNull()
  })

  it('含密钥但不在 git 仓库内 → gitWarning 为 null', async () => {
    const { app, ctx } = await setup()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(ctx.cwd, '.c0de'), { recursive: true })
    writeFileSync(
      join(ctx.cwd, '.c0de', 'config.json'),
      JSON.stringify({ security: { token: 'static-token-xyz' } }),
    )
    const res = await app.request('/')
    const body = (await res.json()) as { gitWarning: string | null }
    expect(body.gitWarning).toBeNull()
  })
})

describe('config route — 权限模式运行时同步（P1 修复）', () => {
  it('PATCH permission.defaultMode=auto → ctx.permissionMode 立即生效（无需重启）', async () => {
    const { app, ctx } = await setup()
    expect(ctx.permissionMode).toBe('default')
    const res = await patchBody(app, { permission: { defaultMode: 'auto' } })
    expect(res.status).toBe(200)
    expect(ctx.permissionMode).toBe('auto')
    const file = JSON.parse(readFileSync(join(ctx.cwd, '.c0de', 'config.json'), 'utf-8')) as {
      permission?: { defaultMode?: string }
    }
    expect(file.permission?.defaultMode).toBe('auto')
  })

  it('PATCH 其他键不影响 permissionMode（按合并结果同步，不误写）', async () => {
    const { app, ctx } = await setup()
    await patchBody(app, { defaultModel: 'gpt-5' })
    expect(ctx.permissionMode).toBe('default')
  })

  it('PATCH 畸形 JSON body → 400 而非 500', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{broken-json',
    })
    expect(res.status).toBe(400)
  })

  it('PATCH null body → 400 而非 500', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    })
    expect(res.status).toBe(400)
  })
})

describe('config route — config:resolve 链随磁盘重建重跑', () => {
  it('PATCH 后插件注入的运行时键不丢（与启动 resolvedConfig 同口径）', async () => {
    const { app, ctx } = await setup()
    ctx.hookRunner.on('config:resolve', (data) => {
      const { config } = data as { config: Config }
      return { config: { ...config, defaultModel: 'plugin-injected' } }
    })
    const res = await patchBody(app, { permission: { defaultMode: 'auto' } })
    expect(res.status).toBe(200)
    expect(ctx.config.defaultModel).toBe('plugin-injected')
    expect(ctx.permissionMode).toBe('auto')
  })
})
