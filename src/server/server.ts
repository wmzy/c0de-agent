import { randomBytes } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import type { Server as NodeServer } from 'node:http'
import { connect as tcpConnect } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { serve } from '@hono/node-server'
import type { Hono } from 'hono'
import { WebSocketServer } from 'ws'
import { BUILTIN_AGENTS, createAgentRegistry } from '../core/agents/index.js'
import { bootstrapRuntime } from '../core/bootstrap.js'
import { getLogger } from '../core/logger.js'
import { createLlmUsageListener } from '../core/side-usage.js'
import { createAndPopulateRegistry } from '../core/workflows/index.js'
import type { DB } from '../db/client.js'
import { createDB, migrateDB } from '../db/index.js'
import { purgeDeletedKanbanBoards } from '../kanban/index.js'
import { disconnectMCPServer } from '../mcp/index.js'
import {
  createSharpshooterBackend,
  resolveMemorySettings,
  startScheduler,
} from '../memory/index.js'
import { deactivateAll } from '../plugins/lifecycle.js'
import { markDeadBackgroundJobs } from '../session/jobs.js'
import { markStaleRuns } from '../session/session.js'
import {
  purgeDeletedSessions,
  purgeEmptySessions,
  purgeTemporarySessions,
  TRASH_PURGE_GRACE_MS,
  TRASH_RETENTION_MS,
} from '../session/trash.js'
import { backfillUsageEventsOnce } from '../session/usage.js'
import { sleep } from '../shared/timer.js'
import type { Config } from '../shared/types/config.js'
import { readJsonFileSafe, writeJsonFileSafe } from '../shared/utils/json-file.js'
import { errorMessage } from '../shared/utils/string.js'
import { createDefaultURLRegistry } from '../tools/index.js'
import {
  checkForUpdate,
  confirmHandoff,
  createHandoffServer,
  createUpdateScheduler,
  requestHandoff,
  restoreSessions,
  type SerializedTerminal,
  type SessionSnapshot,
} from '../update/index.js'
import type { HandoffError } from '../update/ipc.js'
import { createAgentManager } from './agent-manager.js'
import { createApp, hasWebAssets, resolveWebRoot } from './app.js'
import { createAskManager } from './ask-manager.js'
import { createAuthManager, readDevicesFile } from './auth-manager.js'
import { newCliToken, removeCliToken, writeCliToken } from './cli-token.js'
import { createBashJobs } from './jobs/bash-jobs.js'
import { isAllowedOrigin } from './middleware/cors.js'
import { createPermissionStore } from './permission/store.js'
import { PTYManager } from './terminal/pty-manager.js'
import { readTokenFile, writeTokenFile } from './token-file.js'
import type { HandoffServer, ServerContext } from './types.js'

const terminalLogger = getLogger('server.terminal')
const trashLogger = getLogger('server.trash')
const usageLogger = getLogger('server.usage')
const handoffLogger = getLogger('server.handoff')

type StartServerOptions = {
  port?: number
  host?: string
  cwd?: string
  db?: DB
  restoreFrom?: string
  handoffPort?: number
  skipHandoff?: boolean
  checkForUpdateFn?: typeof checkForUpdate
  createHandoffFn?: typeof createHandoffServer
}

type RunningServer = {
  app: Hono
  port: number
  authToken?: string
  webAssets: boolean
  close(): Promise<void>
}

type BootstrappedServer = {
  ctx: ServerContext
  close(): Promise<void>
}

export const DEFAULT_SERVE_PORT = 7310

function resolveGlobalDataRoot(): string {
  const xdg = process.env.XDG_DATA_HOME
  if (xdg && xdg.trim() !== '') return join(xdg, 'c0de')
  return join(homedir(), '.local', 'share', 'c0de')
}

function resolveDbDir(): string {
  const envDir = process.env.C0DE_DB_DIR
  if (envDir && envDir.trim() !== '') return envDir
  return join(resolveGlobalDataRoot(), 'pglite')
}

function resolveAuthToken(config: Config, dataDir: string): string | undefined {
  if (config.security.authEnabled === false) return undefined
  if (config.security.token && config.security.token.length > 0) return config.security.token

  const tokenFile = join(dataDir, 'auth-token')
  const envToken = process.env.C0DE_AUTH_TOKEN

  const persistToken = (value: string): void => {
    try {
      writeTokenFile(tokenFile, value)
    } catch {}
  }

  if (envToken) {
    persistToken(envToken)
    return envToken
  }

  if (hasRegisteredDevices(dataDir)) {
    const existing = readTokenFile(tokenFile)
    if (existing) return existing
  }

  const generated = randomBytes(24).toString('hex')
  persistToken(generated)
  return generated
}

function hasRegisteredDevices(dataDir: string): boolean {
  return readDevicesFile(join(dataDir, 'devices.json')).length > 0
}

function handoffHandshakeToken(): string | undefined {
  return process.env.C0DE_AUTH_TOKEN ?? readTokenFile(join(resolveDbDir(), 'auth-token'))
}

function migrateLegacyPglite(cwd: string, targetDir: string): void {
  const legacy = join(cwd, '.c0de', 'pglite')
  if (!existsSync(legacy)) return
  if (existsSync(targetDir)) return
  const parent = dirname(targetDir)
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true })
  try {
    renameSync(legacy, targetDir)
    return
  } catch {}
  try {
    cpSync(legacy, targetDir, { recursive: true })
    rmSync(legacy, { recursive: true, force: true })
  } catch {}
}

async function buildServerContext(
  db: DB,
  opts: StartServerOptions = {},
): Promise<{ ctx: ServerContext; dispose: () => Promise<void> }> {
  const cwd = opts.cwd ?? process.cwd()

  let restoredTerminals: SerializedTerminal[] = []

  if (opts.restoreFrom) {
    const snapshot = JSON.parse(readFileSync(opts.restoreFrom, 'utf8')) as SessionSnapshot
    await restoreSessions(db, snapshot)
    restoredTerminals = Array.isArray(snapshot.terminals)
      ? snapshot.terminals.filter(
          (t): t is NonNullable<typeof t> =>
            !!t &&
            typeof t.id === 'string' &&
            typeof t.shell === 'string' &&
            typeof t.cwd === 'string',
        )
      : []
  }

  const {
    toolRegistry,
    llmRegistry,
    pluginRegistry,
    hookRunner,
    resolvedConfig,
    mcpSessions,
    projectTrusted,
  } = await bootstrapRuntime(cwd, db)
  const bashJobs = createBashJobs()
  const urlRegistry = createDefaultURLRegistry({ db, bashJobs })

  const memorySettings = resolveMemorySettings(resolvedConfig)
  const memoryBackend =
    memorySettings.backend === 'sharpshooter'
      ? createSharpshooterBackend(resolvedConfig, {
          getRegistry: () => llmRegistry,
          usageListenerFor: (sessionId, projectId) =>
            createLlmUsageListener({
              db,
              sessionId,
              projectId,
              registry: llmRegistry,
              domain: 'memory',
            }),
        })
      : undefined

  const workflowRegistry = await createAndPopulateRegistry(cwd, { projectTrusted })

  const dataDir = resolveDbDir()
  const resolvedToken = resolveAuthToken(resolvedConfig, dataDir)
  const authManager = createAuthManager({
    dataDir,
    ...(resolvedConfig.security.token && resolvedConfig.security.token.length > 0
      ? { staticToken: resolvedConfig.security.token }
      : {}),
    ...(resolvedConfig.security.firstDeviceTtlMs !== undefined
      ? { firstDeviceTtlMs: resolvedConfig.security.firstDeviceTtlMs }
      : {}),
  })
  const cliToken = resolvedToken ? newCliToken() : undefined
  if (cliToken) writeCliToken(dataDir, cliToken)

  const ptyManager = new PTYManager()
  for (const t of restoredTerminals) {
    try {
      ptyManager.create({
        id: t.id,
        shell: t.shell,
        cwd: t.cwd,
        title: t.title || undefined,
        ...(t.projectId ? { projectId: t.projectId } : {}),
      })
      if (typeof t.command === 'string' && t.command.length > 0) {
        try {
          ptyManager.write(t.id, `${t.command}\n`)
        } catch (err) {
          terminalLogger.warn(`[server] 终端命令重跑失败（${t.id}）：${errorMessage(err)}`)
        }
      }
    } catch (err) {
      terminalLogger.warn(`[server] 终端恢复失败（${t.id}）：${errorMessage(err)}`)
    }
  }

  const ctx: ServerContext = {
    db,
    config: resolvedConfig,
    toolRegistry,
    llmRegistry,
    urlRegistry,
    ...(memoryBackend ? { memoryBackend } : {}),
    hookRunner,
    pluginRegistry,
    agentManager: createAgentManager(),
    askManager: createAskManager(),
    bashJobs,
    permissionStore: createPermissionStore({
      ...(resolvedConfig.permission.timeoutMs !== undefined &&
      resolvedConfig.permission.timeoutMs > 0
        ? { timeoutMs: resolvedConfig.permission.timeoutMs }
        : {}),
      ...(resolvedConfig.permission.expireGraceMs !== undefined &&
      resolvedConfig.permission.expireGraceMs > 0
        ? { expireGraceMs: resolvedConfig.permission.expireGraceMs }
        : {}),
    }),
    permissionMode: resolvedConfig.permission.defaultMode,
    sessionPermissionModes: new Map(),
    sessionModes: new Map(),
    sessionAlwaysAllow: new Map(),
    workflowBusyBySession: new Map(),
    workflowBusyByScope: new Map(),
    authToken: resolvedToken,
    authManager: resolvedConfig.security.authEnabled === false ? undefined : authManager,
    ...(cliToken ? { cliToken } : {}),
    agentRegistry: (() => {
      const reg = createAgentRegistry()
      for (const def of BUILTIN_AGENTS) reg.register(def)
      return reg
    })(),
    workflowRegistry,
    updateScheduler: createUpdateScheduler({
      checkFn: opts.checkForUpdateFn ?? checkForUpdate,
      intervalMs: resolvedConfig.update.intervalMs,
      initialDelayMs: resolvedConfig.update.initialDelayMs,
    }),
    cwd,
    ptyManager,
    ...(mcpSessions.length > 0 ? { mcpSessions } : {}),
  }

  return {
    ctx,
    dispose: async () => {
      try {
        await deactivateAll(ctx.pluginRegistry)
      } catch {}
      ctx.agentManager.dispose()
      ctx.askManager.dispose()
      ctx.bashJobs.dispose()
      ctx.permissionStore.dispose()
      ctx.updateScheduler.stop()
      ctx.ptyManager.dispose()
      ctx.authManager?.dispose()
      if (cliToken) removeCliToken(dataDir, cliToken)
      for (const session of ctx.mcpSessions ?? []) disconnectMCPServer(session)
    },
  }
}

const DEV_LOCK_FILE = '.dev.lock'

function acquireDevDbLock(dataDir: string): void {
  const lockPath = join(dataDir, DEV_LOCK_FILE)
  if (existsSync(lockPath)) {
    const oldPid = parseInt(readFileSync(lockPath, 'utf8').trim(), 10)
    let stale = false
    if (oldPid && oldPid !== process.pid) {
      try {
        process.kill(oldPid, 0)
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
        stale = true
      }
      if (!stale) {
        throw new Error(
          `Database is locked by another c0de process (PID ${oldPid}).\n` +
            `PGLite is single-writer — only one process may use:\n  ${dataDir}\n` +
            `Kill the other process and retry:\n  kill ${oldPid}`,
        )
      }
    }
    try {
      unlinkSync(lockPath)
    } catch {}
    try {
      unlinkSync(join(dataDir, 'postmaster.pid'))
    } catch {}
  }
  writeFileSync(lockPath, String(process.pid))
}

function releaseDevDbLock(dataDir: string): void {
  try {
    unlinkSync(join(dataDir, DEV_LOCK_FILE))
  } catch {}
}

const SERVE_INFO_FILE = 'serve-info.json'

function writeServeInfo(dataDir: string, port: number, host: string): void {
  try {
    writeJsonFileSafe(join(dataDir, SERVE_INFO_FILE), {
      pid: process.pid,
      port,
      host,
      startedAt: Date.now(),
    })
  } catch {}
}

function removeServeInfo(dataDir: string): void {
  try {
    const path = join(dataDir, SERVE_INFO_FILE)
    if (!existsSync(path)) return
    const parsed = readJsonFileSafe<{ pid?: unknown }>(path)
    if (parsed?.pid === process.pid) unlinkSync(path)
  } catch {}
}

function readServeInfo(dataDir: string): { pid: number; port: number; host?: string } | null {
  const parsed = readJsonFileSafe<{ pid?: unknown; port?: unknown; host?: unknown }>(
    join(dataDir, SERVE_INFO_FILE),
  )
  if (typeof parsed?.pid === 'number' && typeof parsed.port === 'number') {
    return {
      pid: parsed.pid,
      port: parsed.port,
      ...(typeof parsed.host === 'string' && parsed.host.length > 0 ? { host: parsed.host } : {}),
    }
  }
  return null
}

async function createDevDb(cwd: string): Promise<DB> {
  const dataDir = resolveDbDir()
  migrateLegacyPglite(cwd, dataDir)
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true })

  acquireDevDbLock(dataDir)

  const db = await createDB({ driver: 'pglite', dataDir })
  try {
    await migrateDB(db)
  } catch (err) {
    await db.close().catch(() => {})
    releaseDevDbLock(dataDir)
    throw err
  }
  return db
}

function logPurgeResult(kind: '会话' | '看板', r: { marked: number; deleted: number }): void {
  if (r.marked > 0) {
    trashLogger.info(
      `[server] 回收站清理：${r.marked} 个${kind}已到期，进入 ${TRASH_PURGE_GRACE_MS / (24 * 60 * 60 * 1000)} 天宽限期（期间可恢复）`,
    )
  }
  if (r.deleted > 0) {
    trashLogger.info(
      `[server] 回收站清理：已物理清除 ${r.deleted} 个超过宽限期的${kind}（保留期 ${TRASH_RETENTION_MS / (24 * 60 * 60 * 1000)} 天）`,
    )
  }
}

async function bootstrapServerContext(opts: StartServerOptions = {}): Promise<BootstrappedServer> {
  const cwd = opts.cwd ?? process.cwd()
  const ownsDb = !opts.db
  let db: DB
  if (opts.db) {
    db = opts.db
    try {
      await migrateDB(db)
    } catch (err) {
      if (ownsDb) await db.close().catch(() => {})
      throw err
    }
  } else {
    db = await createDevDb(cwd)
  }

  const { ctx, dispose } = await buildServerContext(db, opts)

  const memoryScheduler = ctx.memoryBackend ? startScheduler(ctx.memoryBackend) : null

  void backfillUsageEventsOnce(db)
    .then((added) => {
      if (added > 0) usageLogger.info(`[server] 成本账本补齐：新增 ${added} 条历史调用记录`)
    })
    .catch((err: unknown) => {
      usageLogger.warn(`[server] 成本账本补齐失败：${errorMessage(err)}`)
    })

  const runTrashPurge = () => {
    void purgeDeletedSessions(db)
      .then((r) => logPurgeResult('会话', r))
      .catch((err: unknown) => {
        trashLogger.warn(`[server] 回收站清理失败：${errorMessage(err)}`)
      })
    void purgeDeletedKanbanBoards(db, TRASH_RETENTION_MS, TRASH_PURGE_GRACE_MS)
      .then((r) => logPurgeResult('看板', r))
      .catch((err: unknown) => {
        trashLogger.warn(`[server] 回收站清理失败：${errorMessage(err)}`)
      })
  }
  runTrashPurge()
  const purgeTimer = setInterval(
    () => {
      runTrashPurge()
      void purgeTemporarySessions(db).catch(() => {})
      void purgeEmptySessions(db).catch(() => {})
    },
    24 * 60 * 60 * 1000,
  )
  purgeTimer.unref()
  void purgeTemporarySessions(db).catch(() => {})
  void purgeEmptySessions(db).catch(() => {})
  await markDeadBackgroundJobs(db).catch(() => {})
  await markStaleRuns(db).catch(() => {})

  const syncTimer = db.sync
    ? setInterval(() => {
        void db.sync?.().catch(() => {})
      }, 30_000)
    : null
  syncTimer?.unref()

  return {
    ctx,
    close: async () => {
      memoryScheduler?.()
      clearInterval(purgeTimer)
      if (syncTimer) clearInterval(syncTimer)
      await dispose()
      if (ownsDb) {
        await db.close()
        releaseDevDbLock(resolveDbDir())
      }
    },
  }
}

async function requestHandoffWithRetry(
  port: number,
  token?: string,
  maxAttempts = 30,
  delayMs = 100,
): Promise<void> {
  try {
    await requestHandoff(port, '127.0.0.1', token)
  } catch (err) {
    const handoffErr = err as HandoffError
    if (handoffErr?.kind === 'connect') return
    if (handoffErr?.kind === 'http' && handoffErr.status === 401) {
      throw new Error(
        `handoff: 端口 ${port} 上的旧实例拒绝让渡（HTTP 401：auth token 不匹配）。\n` +
          `新旧实例须共享同一 token（C0DE_AUTH_TOKEN 环境变量或数据目录 auth-token 文件），\n` +
          `请核对配置后重试。`,
      )
    }
    throw err
  }
  for (let i = 0; i < maxAttempts; i++) {
    const released = await new Promise<boolean>((resolve) => {
      const sock = tcpConnect({ host: '127.0.0.1', port })
      sock.once('connect', () => {
        sock.destroy()
        resolve(false)
      })
      sock.once('error', () => resolve(true))
    })
    if (released) return
    await sleep(delayMs)
  }
  throw new Error(
    `handoff: old instance on port ${port} did not release after ${maxAttempts} attempts`,
  )
}
const HANDOFF_CONFIRM_WINDOW_MS = 60_000

function attachTerminalUpgrade(ctx: ServerContext, wss: WebSocketServer, server: NodeServer): void {
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '', `http://${req.headers.host ?? 'localhost'}`)
    const match = url.pathname.match(/^\/api\/terminal\/([^/]+)\/ws$/)
    if (!match) {
      socket.destroy()
      return
    }
    const origin = req.headers.origin
    if (origin && !isAllowedOrigin(origin, ctx.config.security.allowedOrigins)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return
    }
    if (ctx.authManager || ctx.authToken) {
      const token = url.searchParams.get('token')
      const ok = ctx.authManager
        ? ctx.authManager.verify(token ?? undefined)
        : token === ctx.authToken
      if (!ok) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }
    }
    const ptyId = match[1]
    if (!ptyId) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const attached = ctx.ptyManager.attachWebSocket(ptyId, ws)
      if (!attached) {
        ws.send(JSON.stringify({ type: 'error', message: 'Terminal not found' }))
        ws.close(1008, 'Terminal not found')
      }
    })
  })
}

async function startServer(opts: StartServerOptions = {}): Promise<RunningServer> {
  const port = opts.port ?? DEFAULT_SERVE_PORT
  const host = opts.host ?? '127.0.0.1'

  if (opts.handoffPort && !opts.skipHandoff) {
    const pendingToken = handoffHandshakeToken()
    await requestHandoffWithRetry(opts.handoffPort, pendingToken)
  }

  let confirmTimer: ReturnType<typeof setTimeout> | null = null
  let reviving = false
  let handoffServer: HandoffServer | undefined
  let currentClose: (() => Promise<void>) | null = null
  let currentApp: RunningServer['app'] | null = null
  let currentAuthToken: string | undefined

  const clearConfirmTimer = (): void => {
    if (confirmTimer) {
      clearTimeout(confirmTimer)
      confirmTimer = null
    }
  }

  const bringUp = async (): Promise<void> => {
    const { ctx, close: closeCtx } = await bootstrapServerContext(opts)
    const app = createApp(ctx)

    if (ctx.config.update.enabled) ctx.updateScheduler.start()

    const server = serve({ fetch: app.fetch, port, hostname: host }) as unknown as NodeServer
    ctx.port = port
    ctx.host = host
    writeServeInfo(resolveDbDir(), port, host)

    const wss = new WebSocketServer({ noServer: true })
    attachTerminalUpgrade(ctx, wss, server)

    let closed = false
    const closeMain = async () => {
      if (closed) return
      closed = true
      wss.close()
      server.close()
      removeServeInfo(resolveDbDir())
      await closeCtx()
    }
    const close = async () => {
      clearConfirmTimer()
      await closeMain()
      await handoffServer?.close()
    }
    currentClose = close
    currentApp = app
    currentAuthToken = ctx.authToken

    if (ctx.config.update.enabled && !opts.skipHandoff) {
      const createHandoff = opts.createHandoffFn ?? createHandoffServer
      const armConfirmWindow = (): void => {
        clearConfirmTimer()
        confirmTimer = setTimeout(() => {
          void (async () => {
            if (reviving) return
            reviving = true
            try {
              await bringUp()
              handoffLogger.warn('[handoff] 新实例未确认接管，旧实例已复活并重新接管端口')
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
                handoffLogger.warn('[handoff] 端口已被新实例接管，旧实例退出')
                process.exit(0)
              }
              handoffLogger.error(`[handoff] 旧实例复活失败，退出：${errorMessage(err)}`)
              process.exit(1)
            } finally {
              reviving = false
            }
          })()
        }, HANDOFF_CONFIRM_WINDOW_MS)
      }
      handoffServer = await createHandoff(
        async () => {
          await closeMain()
          armConfirmWindow()
        },
        {
          ...(ctx.authManager
            ? { verify: (t) => ctx.authManager?.verifyHandoff(t) ?? false }
            : { expectedToken: ctx.authToken }),
          exitAfterResponse: false,
          onConfirm: () => {
            clearConfirmTimer()
            setTimeout(() => process.exit(0), 250)
          },
        },
      )
      ctx.handoff = { port: handoffServer.port, server: handoffServer }
    }

    if (opts.handoffPort) {
      const confirmToken = handoffHandshakeToken()
      void confirmHandoff(opts.handoffPort, '127.0.0.1', confirmToken)
    }
  }

  await bringUp()
  if (!currentApp) throw new Error('server failed to start: app not built')

  return {
    app: currentApp,
    port,
    webAssets: hasWebAssets(resolveWebRoot()),
    close: async () => {
      await currentClose?.()
    },
    ...(currentAuthToken && !hasRegisteredDevices(resolveDbDir())
      ? { authToken: currentAuthToken }
      : {}),
  }
}

export type { BootstrappedServer, RunningServer, StartServerOptions }
export {
  acquireDevDbLock,
  bootstrapServerContext,
  buildServerContext,
  createDevDb,
  readServeInfo,
  releaseDevDbLock,
  resolveAuthToken,
  resolveDbDir,
  startServer,
}
