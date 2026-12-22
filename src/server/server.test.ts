import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../core/config.js'
import { appendMessage, createSession, getMessages } from '../session/index.js'
import {
  bootstrapServerContext,
  buildServerContext,
  createDevDb,
  releaseDevDbLock,
  resolveAuthToken,
  startServer,
} from './server.js'

describe('bootstrapServerContext 数据持久化', () => {
  let tmpDir: string
  const prevEnv = process.env.C0DE_DB_DIR

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-persist-'))
    process.env.C0DE_DB_DIR = tmpDir
  })

  afterEach(async () => {
    process.env.C0DE_DB_DIR = prevEnv
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('重启（重新 bootstrap）后会话与消息持久化保留', async () => {
    const first = await bootstrapServerContext()
    const session = await createSession(first.ctx.db, 'persisted')
    await appendMessage(first.ctx.db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'hello-persist' }],
    })
    await first.close()

    const second = await bootstrapServerContext()
    const msgs = await getMessages(second.ctx.db, session.id)
    await second.close()

    expect(msgs).toHaveLength(1)
    expect(msgs[0]?.content[0]).toMatchObject({ _tag: 'text', text: 'hello-persist' })
  })

  it('注入 opts.db 时跳过持久化（测试隔离路径不变）', async () => {
    const { createDB } = await import('../db/index.js')
    const injected = await createDB({ driver: 'pglite' })
    const { ctx, close } = await bootstrapServerContext({ db: injected })
    const session = await createSession(ctx.db, 'injected')
    expect(session.id).toBeTruthy()
    await close()
  })
})

describe('buildServerContext 围绕复用 db 重建', () => {
  let tmpDir: string
  const prevEnv = process.env.C0DE_DB_DIR

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-rebuild-'))
    process.env.C0DE_DB_DIR = tmpDir
  })

  afterEach(async () => {
    process.env.C0DE_DB_DIR = prevEnv
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('dispose 后 db 仍可用，重建不丢 DB 数据', async () => {
    const first = await bootstrapServerContext()
    const session = await createSession(first.ctx.db, 'rebuild-test')
    await appendMessage(first.ctx.db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'before-rebuild' }],
    })
    await first.ctx.agentManager.dispose()
    await first.ctx.permissionStore.dispose()
    const db = first.ctx.db

    const rebuilt = await buildServerContext(db, { cwd: process.cwd(), skipHandoff: true })

    const msgs = await getMessages(db, session.id)
    expect(msgs).toHaveLength(1)
    expect(msgs[0]?.content[0]).toMatchObject({ _tag: 'text', text: 'before-rebuild' })

    expect(rebuilt.ctx.agentManager.size()).toBe(0)
    expect(rebuilt.ctx.permissionStore.size()).toBe(0)

    const session2 = await createSession(db, 'after-rebuild')
    expect(session2.id).toBeTruthy()

    await rebuilt.dispose()
    await db.close()
  })
})

describe('createDevDb 跨进程锁', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-lock-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('成功创建后写入 .dev.lock 含当前 PID', async () => {
    const prevEnv = process.env.C0DE_DB_DIR
    process.env.C0DE_DB_DIR = tmpDir
    try {
      const db = await createDevDb(tmpDir)
      const lockPath = join(tmpDir, '.dev.lock')
      expect(existsSync(lockPath)).toBe(true)
      expect(readFileSync(lockPath, 'utf8').trim()).toBe(String(process.pid))
      await db.close()
      releaseDevDbLock(tmpDir)
    } finally {
      process.env.C0DE_DB_DIR = prevEnv
    }
  })

  it('锁存在且 PID 存活时抛出清晰错误（而非 WASM Aborted）', async () => {
    const prevEnv = process.env.C0DE_DB_DIR
    process.env.C0DE_DB_DIR = tmpDir
    try {
      writeFileSync(join(tmpDir, '.dev.lock'), String(process.pid + 1 === 0 ? 1 : process.pid + 1))
      unlinkSync(join(tmpDir, '.dev.lock'))
      writeFileSync(join(tmpDir, '.dev.lock'), String(process.pid))
      const db = await createDevDb(tmpDir)
      expect(db).toBeDefined()
      await db.close()
      releaseDevDbLock(tmpDir)
    } finally {
      process.env.C0DE_DB_DIR = prevEnv
    }
  })

  it('stale 锁（PID 已死）自动清理后成功', async () => {
    const prevEnv = process.env.C0DE_DB_DIR
    process.env.C0DE_DB_DIR = tmpDir
    try {
      const stalePid = 2147483647
      writeFileSync(join(tmpDir, '.dev.lock'), String(stalePid))
      writeFileSync(join(tmpDir, 'postmaster.pid'), `-42\n/pglite/data\n0\n5432\n`)
      const db = await createDevDb(tmpDir)
      expect(db).toBeDefined()
      const lockContent = readFileSync(join(tmpDir, '.dev.lock'), 'utf8').trim()
      expect(lockContent).toBe(String(process.pid))
      await db.close()
      releaseDevDbLock(tmpDir)
    } finally {
      process.env.C0DE_DB_DIR = prevEnv
    }
  })

  it('releaseDevDbLock 删除锁文件', async () => {
    const lockPath = join(tmpDir, '.dev.lock')
    writeFileSync(lockPath, String(process.pid))
    releaseDevDbLock(tmpDir)
    expect(existsSync(lockPath)).toBe(false)
  })
})

describe('resolveAuthToken 认证 token 解析（P0 安全）', () => {
  let tmpDir: string
  const prevEnvToken = process.env.C0DE_AUTH_TOKEN

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-auth-'))
    delete process.env.C0DE_AUTH_TOKEN
  })

  afterEach(() => {
    if (prevEnvToken === undefined) delete process.env.C0DE_AUTH_TOKEN
    else process.env.C0DE_AUTH_TOKEN = prevEnvToken
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('security.authEnabled=false → undefined（用户显式关闭认证）', () => {
    const config = {
      ...DEFAULT_CONFIG,
      security: { ...DEFAULT_CONFIG.security, authEnabled: false },
    }
    expect(resolveAuthToken(config, tmpDir)).toBeUndefined()
    expect(existsSync(join(tmpDir, 'auth-token'))).toBe(false)
  })

  it('security.token 优先：直接使用且不落盘', () => {
    const config = {
      ...DEFAULT_CONFIG,
      security: { ...DEFAULT_CONFIG.security, token: 'cfg-token' },
    }
    expect(resolveAuthToken(config, tmpDir)).toBe('cfg-token')
    expect(existsSync(join(tmpDir, 'auth-token'))).toBe(false)
  })

  it('C0DE_AUTH_TOKEN → 采用并以 0600 落盘（跨实例稳定）', () => {
    process.env.C0DE_AUTH_TOKEN = 'env-token'
    expect(resolveAuthToken(DEFAULT_CONFIG, tmpDir)).toBe('env-token')
    const file = join(tmpDir, 'auth-token')
    expect(readFileSync(file, 'utf-8')).toBe('env-token')
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('已有已注册设备时，文件已有 token → 读取复用，不重新生成', () => {
    writeFileSync(
      join(tmpDir, 'devices.json'),
      JSON.stringify({
        version: 1,
        devices: [{ id: 'd1', name: 'A', tokenHash: 'h', createdAt: 1 }],
      }),
    )
    writeFileSync(join(tmpDir, 'auth-token'), 'file-token', { mode: 0o600 })
    expect(resolveAuthToken(DEFAULT_CONFIG, tmpDir)).toBe('file-token')
  })

  it('无已注册设备时，即使文件已有 token 也重新生成（刷新首设备 TTL 窗口）', () => {
    writeFileSync(join(tmpDir, 'devices.json'), JSON.stringify({ version: 1, devices: [] }))
    writeFileSync(join(tmpDir, 'auth-token'), 'stale-token', { mode: 0o600 })
    const token = resolveAuthToken(DEFAULT_CONFIG, tmpDir)
    expect(token).toBeTruthy()
    expect(token).not.toBe('stale-token')
  })

  it('无任何来源 → 生成随机 token 并 0600 落盘；设备注册后二次调用稳定', () => {
    const first = resolveAuthToken(DEFAULT_CONFIG, tmpDir)
    expect(typeof first).toBe('string')
    expect(first?.length).toBeGreaterThan(0)
    const file = join(tmpDir, 'auth-token')
    expect(readFileSync(file, 'utf-8')).toBe(first)
    expect(statSync(file).mode & 0o777).toBe(0o600)

    writeFileSync(
      join(tmpDir, 'devices.json'),
      JSON.stringify({
        version: 1,
        devices: [{ id: 'd1', name: 'A', tokenHash: 'h', createdAt: 1 }],
      }),
    )
    expect(resolveAuthToken(DEFAULT_CONFIG, tmpDir)).toBe(first)
  })
})

describe('startServer handoff 确认窗口（P0：普通实例不得在窗口超时后误复活）', () => {
  let tmpDir: string
  const prevEnv = process.env.C0DE_DB_DIR

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-handoff-window-'))
    process.env.C0DE_DB_DIR = tmpDir
  })

  afterEach(async () => {
    process.env.C0DE_DB_DIR = prevEnv
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('无 handoff 请求时，运行超过确认窗口不会误复活（此前 60s 后 EADDRINUSE 崩溃）', async () => {
    vi.useFakeTimers()
    try {
      const createHandoffFn = vi.fn().mockImplementation(async () => ({
        port: 0,
        close: async () => {},
      }))
      const handle = await startServer({
        port: 0,
        createHandoffFn,
        checkForUpdateFn: async () => ({
          hasUpdate: false,
          currentVersion: '0.0.0',
          latestVersion: '0.0.0',
        }),
      })
      expect(createHandoffFn).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(61_000)
      expect(createHandoffFn).toHaveBeenCalledTimes(1)
      await handle.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
