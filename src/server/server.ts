// src/server/server.ts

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
  type SessionSnapshot,
} from '../update/index.js'
// HandoffError 经深导入（而非 update/index.js barrel）获取：barrel 归 update
// 包维护，此处仅用其类型标注 requestHandoff 抛错的 kind/status 分流。
import type { HandoffError } from '../update/ipc.js'
import { createAgentManager } from './agent-manager.js'
import { createApp, hasWebAssets, resolveWebRoot } from './app.js'
import { createAuthManager, readDevicesFile, readTokenFile } from './auth-manager.js'
import { newCliToken, removeCliToken, writeCliToken } from './cli-token.js'
import { isAllowedOrigin } from './middleware/cors.js'
import { createPermissionStore } from './permission/store.js'
import { PTYManager } from './terminal/pty-manager.js'
import type { HandoffServer, ServerContext } from './types.js'

// Background diagnostics go to the structured file log (stderr echo for
// warn/error); deliberate user-facing output (startup banner lives in the CLI
// serve command) stays on console.
const terminalLogger = getLogger('server.terminal')
const trashLogger = getLogger('server.trash')
const usageLogger = getLogger('server.usage')
const handoffLogger = getLogger('server.handoff')

type StartServerOptions = {
  port?: number
  /** 绑定地址（默认 127.0.0.1，仅本机可达）。显式配置非回环地址（0.0.0.0/局域网 IP）
   *  时服务对网络可达，安全仅靠 token + allowedOrigins 保证——serve 命令会打印醒目警告。 */
  host?: string
  cwd?: string
  /** 注入已有 DB（测试用）。 */
  db?: DB
  /** 热更新新实例启动时从此快照文件恢复会话状态。 */
  restoreFrom?: string
  /** 新实例启动时提供：请求旧实例 handoff 后再绑端口（spec §18.3）。 */
  handoffPort?: number
  /** 测试注入：跳过 handoff 请求与重试绑端口。 */
  skipHandoff?: boolean
  /** 测试注入：覆盖 checkForUpdate（默认走真实 npm registry）。 */
  checkForUpdateFn?: typeof checkForUpdate
  /** 测试注入：覆盖 createHandoffServer。 */
  createHandoffFn?: typeof createHandoffServer
}

type RunningServer = {
  app: Hono
  port: number
  /** 认证 token（authEnabled=false 时为 undefined）；serve 命令据此打印带 token 的 URL。 */
  authToken?: string
  /** 前端静态资源（<包根>/dist-web）是否就绪；false 时根路径只有 API 清单。 */
  webAssets: boolean
  close(): Promise<void>
}

type BootstrappedServer = {
  ctx: ServerContext
  close(): Promise<void>
}

/** serve 默认端口：避开 node 生态常用端口（3000/4000/5173/8000/8080…），
 * 降低与其他本地服务撞端口的概率。显式 --port 始终优先。 */
export const DEFAULT_SERVE_PORT = 7310

/** 全局数据根目录：XDG_DATA_HOME 优先，否则 ~/.local/share/c0de。
 * 与 opencode (~/.local/share/opencode/)、oh-my-pi (~/.omp/agent/) 同约定——
 * 数据库等运行时数据放全局，项目 .c0de/ 只留配置和扩展。 */
function resolveGlobalDataRoot(): string {
  const xdg = process.env.XDG_DATA_HOME
  if (xdg && xdg.trim() !== '') return join(xdg, 'c0de')
  return join(homedir(), '.local', 'share', 'c0de')
}

/** 解析 PGLite 持久化数据目录：优先 C0DE_DB_DIR，否则全局数据根下 pglite 子目录。
 *
 * 历史上数据库放在 <cwd>/.c0de/pglite（项目级），但项目 DB schema 通过 projectId
 * 区分项目，设计本意是全局共享单库。旧路径已在 migrateLegacyPglite 中自动迁移。 */
function resolveDbDir(): string {
  const envDir = process.env.C0DE_DB_DIR
  if (envDir && envDir.trim() !== '') return envDir
  return join(resolveGlobalDataRoot(), 'pglite')
}

/**
 * 认证 token 解析（P0 安全修复）：
 * 1. security.authEnabled 显式为 false → 无认证（用户显式选择）。
 * 2. 用户配置 security.token → 使用。
 * 3. 环境变量 C0DE_AUTH_TOKEN（热更新新实例经 updater 传入）→ 采用并落盘。
 * 4. 已有已注册设备 → 复用 auth-token 文件（跨重启稳定；设备 token 存 devices.json）。
 * 5. 无已注册设备（首设备待注册态）→ 每次 serve 都重新生成 bootstrap，刷新
 *    firstDeviceTtlMs 窗口。此前「复用旧文件」会让过期 bootstrap 无法通过重启恢复。
 */
function resolveAuthToken(config: Config, dataDir: string): string | undefined {
  if (config.security.authEnabled === false) return undefined
  if (config.security.token && config.security.token.length > 0) return config.security.token

  const tokenFile = join(dataDir, 'auth-token')
  const envToken = process.env.C0DE_AUTH_TOKEN

  /** token 落盘（0o600）；失败不影响本次运行——仍可用内存 token。 */
  const persistToken = (value: string): void => {
    try {
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(tokenFile, value, { mode: 0o600 })
    } catch {
      // 落盘失败不影响本次运行，仍可用内存 token
    }
  }

  if (envToken) {
    persistToken(envToken)
    return envToken
  }

  // 已有设备 → 复用 auth-token 文件，保持跨重启稳定（已授权设备经 devices.json 认 token）。
  // 读取单源 auth-manager 的 readTokenFile（缺失/空白/读失败 → undefined，走生成分支）。
  if (hasRegisteredDevices(dataDir)) {
    const existing = readTokenFile(tokenFile)
    if (existing) return existing
  }

  const generated = randomBytes(24).toString('hex')
  persistToken(generated)
  return generated
}

/** dataDir 下是否存在已授权设备（devices.json 非空）。
 *  读取委托 auth-manager 的 readDevicesFile 单源：逐字段防御后计数，
 *  与认证路径对同一磁盘状态得出一致结论（畸形条目不算已注册设备）。 */
function hasRegisteredDevices(dataDir: string): boolean {
  return readDevicesFile(join(dataDir, 'devices.json')).length > 0
}

/** handoff 握手 token：updater spawn 时经 C0DE_AUTH_TOKEN 环境变量传入，
 *  否则读 auth-token 文件（读取单源 auth-manager 的 readTokenFile，与 bootstrap
 *  加载同实现）。仅握手读取，语义窄于 resolveAuthToken（不含其配置解析/
 *  bootstrap 生成等多分支逻辑——握手只消费既有凭据，绝不生成）。 */
function handoffHandshakeToken(): string | undefined {
  return process.env.C0DE_AUTH_TOKEN ?? readTokenFile(join(resolveDbDir(), 'auth-token'))
}

/** 一次性迁移：<cwd>/.c0de/pglite → 全局路径。仅当目标不存在时执行。
 *
 * 多个项目各有 .c0de/pglite 时只迁移第一个遇到的（首次启动即触发）；
 * 其余项目的旧数据保留在原地（已被 .gitignore 覆盖，不影响 git，但不再读取）。
 * 用户可用 C0DE_DB_DIR 手动指向旧路径访问遗留数据。 */
function migrateLegacyPglite(cwd: string, targetDir: string): void {
  const legacy = join(cwd, '.c0de', 'pglite')
  if (!existsSync(legacy)) return
  if (existsSync(targetDir)) return // 全局目录已有数据，不覆盖
  const parent = dirname(targetDir)
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true })
  try {
    renameSync(legacy, targetDir)
    return
  } catch {
    // 跨文件系统 rename 失败，fallback 到 copy
  }
  try {
    cpSync(legacy, targetDir, { recursive: true })
    rmSync(legacy, { recursive: true, force: true })
  } catch {
    // 迁移失败：旧数据留在项目目录（已 gitignore，无害），用户可手动迁移
  }
}

/**
 * 围绕已有 DB handle 组装 ServerContext（不建/不关闭 DB）。
 *
 * dev 热重载重建复用此函数：PGLite 单写者约束下 DB handle 必须跨重载存活，
 * 但 ctx 其余资源（agentManager/permissionStore/registries/plugins）全部重建为新实例。
 * 返回的 dispose 清理 ctx 资源但**不 close db**——db 由调用方持有。
 */
async function buildServerContext(
  db: DB,
  opts: StartServerOptions = {},
): Promise<{ ctx: ServerContext; dispose: () => Promise<void> }> {
  const cwd = opts.cwd ?? process.cwd()

  // P1：快照携带的终端元信息——新实例原位重建 shell（同 id）。提前解析出来，
  // ptyManager 创建后立即恢复；旧快照无 terminals 字段时为空。
  let restoredTerminals: Array<{
    id: string
    shell: string
    cwd: string
    title: string
    projectId?: string
    command?: string
  }> = []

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

  // 启动序列（config → registries → 信任门禁 → 插件 → MCP）单一实现在
  // core/bootstrap.ts（信任门禁口径的正本也在其 doc comment）。server 侧生命
  // 周期差异：持有 pluginRegistry/mcpSessions，供关闭时断开（dispose 级联里
  // deactivateAll / disconnectMCPServer）。
  const {
    toolRegistry,
    llmRegistry,
    pluginRegistry,
    hookRunner,
    resolvedConfig,
    mcpSessions,
    projectTrusted,
  } = await bootstrapRuntime(cwd, db)
  const urlRegistry = createDefaultURLRegistry({ db })

  // 跨会话项目决策记忆（sharpshooter）：backend='sharpshooter' 时进 ctx（server
  // 生命周期单例）；off 时零开销。整合调度器在 bootstrapServerContext 挂载/停止
  // （那里拥有 close 生命周期）。registry 传 live 引用保持模型路由/密钥热更一致。
  const memorySettings = resolveMemorySettings(resolvedConfig)
  const memoryBackend =
    memorySettings.backend === 'sharpshooter'
      ? createSharpshooterBackend(resolvedConfig, {
          getRegistry: () => llmRegistry,
          // 侧调用记账：提取按会话归属；后台整合无会话归属（sessionId=null），
          // 只进全局预算口径。
          usageListenerFor: (sessionId) =>
            createLlmUsageListener({
              db,
              sessionId,
              projectId: null,
              registry: llmRegistry,
              domain: 'memory',
            }),
        })
      : undefined

  // 工作流注册表：三级发现（builtin → global → project），eager 初始化。
  // 此前是惰性 getter 只注册 builtin，导致项目级 .c0de/workflows/*.js 永远不可见。
  // P0 信任边界：项目级工作流与 .c0de/plugins 同为仓库自带任意代码执行面，
  // 仅在 serve 目录项目当前可信任（projectTrusted）时 dynamic import——与上方
  // 插件加载同口径，杜绝「克隆即执行」。
  const workflowRegistry = await createAndPopulateRegistry(cwd, { projectTrusted })

  const dataDir = resolveDbDir()
  // 先解析/生成 bootstrap token（落盘），再创建 authManager 读取——
  // 首启时文件由 resolveAuthToken 生成，顺序颠倒会导致 bootstrap 读到空值。
  // 自 initPlugins 之后一律用 resolvedConfig（config:resolve hook 的产物）。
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
  // 本机 CLI 凭据：仅认证开启时发放（关闭时 CLI 无需凭据）。随进程生命周期生成，
  // 落盘 0o600；热更新由新实例覆盖，旧实例 dispose 只删自己的值。
  const cliToken = resolvedToken ? newCliToken() : undefined
  if (cliToken) writeCliToken(dataDir, cliToken)

  const ptyManager = new PTYManager()
  // P1：热更新恢复——按快照元信息原位重建终端 shell（同 id，前端布局无感重连）。
  // 进程内状态（运行中的 dev server 等）无法续命，但用户在熟悉的布局里得到新 shell，
  // 且 cwd/title/shell 保持一致。恢复失败（极端环境）不阻塞启动。
  for (const t of restoredTerminals) {
    try {
      ptyManager.create({
        id: t.id,
        shell: t.shell,
        cwd: t.cwd,
        title: t.title || undefined,
        ...(t.projectId ? { projectId: t.projectId } : {}),
      })
      // P3-7：用户勾选的「更新后自动重启」——重建 shell 后把前台命令写入 stdin 重跑
      // （如 `npm run dev`）。写入由 PTY 缓冲，shell 初始化完成后即执行；失败不阻塞启动。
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
    // P3：权限双层超时可配置（config.permission.timeoutMs/expireGraceMs）；
    // 缺省回退 store 内置默认（5 分钟 + 25 分钟）。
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
    sessionAlwaysAllow: new Map(),
    workflowBusyBySession: new Map(),
    workflowBusyByScope: new Map(),
    authToken: resolvedToken,
    authManager: resolvedConfig.security.authEnabled === false ? undefined : authManager,
    ...(cliToken ? { cliToken } : {}),
    // Agent 注册表：内置 4 个默认 agent；项目/用户自定义 agent 可在启动后补充加载。
    agentRegistry: (() => {
      const reg = createAgentRegistry()
      for (const def of BUILTIN_AGENTS) reg.register(def)
      return reg
    })(),
    workflowRegistry,
    // spec §18.1 后台版本检查调度器；config.update.enabled 控制是否启动。
    updateScheduler: createUpdateScheduler({
      checkFn: opts.checkForUpdateFn ?? checkForUpdate,
      intervalMs: resolvedConfig.update.intervalMs,
      initialDelayMs: resolvedConfig.update.initialDelayMs,
    }),
    cwd,
    ptyManager,
    // MCP 会话句柄：关闭时统一断开（stdio 子进程由 close 杀死）。
    ...(mcpSessions.length > 0 ? { mcpSessions } : {}),
  }

  // handoff server 不在此创建：它需要持有主 HTTP server 引用以触发完整关停，
  // 由 startServer 在 serve() 之后创建（dev 模式走 vite，不创建）。
  return {
    ctx,
    dispose: async () => {
      // dev 重建前调用：中止活跃 run + settle pending permission +
      // 停 scheduler + 关 devices.json watcher + 断开 MCP 连接。
      // **不 close db**（调用方持有）。
      // 插件 dispose 契约在此兑现（onDispose handler + plugin.dispose()）——
      // 此前 deactivateAll 无任何调用方，插件的清理钩子在真实生命周期中从不执行。
      try {
        await deactivateAll(ctx.pluginRegistry)
      } catch {
        // 单个插件的 dispose 失败不阻断其余资源清理（deactivateAll 内部逐插件吞错）
      }
      ctx.agentManager.dispose()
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

/**
 * Cross-process guard for PGLite dataDir.
 *
 * PGLite is single-writer WASM Postgres — two processes on the same dataDir
 * always abort (`RuntimeError: Aborted()`). This lock prevents silent
 * corruption when multiple dev servers (e.g. different ports) target the
 * same project.
 *
 * - Live PID in lock → throw clear error instead of cryptic WASM abort.
 * - Dead PID in lock → stale: remove `.dev.lock` + `postmaster.pid`, proceed.
 */
function acquireDevDbLock(dataDir: string): void {
  const lockPath = join(dataDir, DEV_LOCK_FILE)
  if (existsSync(lockPath)) {
    const oldPid = parseInt(readFileSync(lockPath, 'utf8').trim(), 10)
    let stale = false
    if (oldPid && oldPid !== process.pid) {
      try {
        process.kill(oldPid, 0) // signal 0 = liveness check
      } catch (err: unknown) {
        // ESRCH = process dead → stale lock, fall through to cleanup.
        // Any other error (EPERM etc.) re-throws — don't clobber a live lock.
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
    // Stale lock cleanup
    try {
      unlinkSync(lockPath)
    } catch {
      /* best-effort */
    }
    try {
      unlinkSync(join(dataDir, 'postmaster.pid'))
    } catch {
      /* best-effort */
    }
  }
  writeFileSync(lockPath, String(process.pid))
}

/** Release the dev DB lock (best-effort, stale-detection covers missed calls). */
function releaseDevDbLock(dataDir: string): void {
  try {
    unlinkSync(join(dataDir, DEV_LOCK_FILE))
  } catch {
    /* best-effort */
  }
}

const SERVE_INFO_FILE = 'serve-info.json'

/** serve 运行信息落盘（port + pid）：CLI 在锁冲突（serve 占用持久库）时读取，
 *  引导用户直接打开 Web 界面继续对话，而不是给出无从下手的报错。不落 token。 */
function writeServeInfo(dataDir: string, port: number, host: string): void {
  try {
    writeJsonFileSafe(join(dataDir, SERVE_INFO_FILE), {
      pid: process.pid,
      port,
      host,
      startedAt: Date.now(),
    })
  } catch {
    /* best-effort：仅影响 CLI 引导文案，不影响服务本身 */
  }
}

/** 关闭时清除本进程写入的 serve 信息（pid 匹配才删，防止误删热更新新实例的信息）。 */
function removeServeInfo(dataDir: string): void {
  try {
    const path = join(dataDir, SERVE_INFO_FILE)
    if (!existsSync(path)) return
    const parsed = readJsonFileSafe<{ pid?: unknown }>(path)
    if (parsed?.pid === process.pid) unlinkSync(path)
  } catch {
    /* best-effort */
  }
}

/** 读取运行中 serve 的端口/监听地址（CLI 客户端模式与锁冲突引导用）。文件缺失/损坏 → null。 */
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

/** dev 专用：创建 + migrate PGLite，跨热重载复用（单写者，只建一次）。 */
async function createDevDb(cwd: string): Promise<DB> {
  const dataDir = resolveDbDir()
  migrateLegacyPglite(cwd, dataDir)
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true })

  acquireDevDbLock(dataDir)

  const db = await createDB({ driver: 'pglite', dataDir })
  // migrateDB 失败必须 close + release lock，否则 WASM 实例泄漏锁住 dataDir。
  try {
    await migrateDB(db)
  } catch (err) {
    await db.close().catch(() => {})
    releaseDevDbLock(dataDir)
    throw err
  }
  return db
}

/** 回收站两阶段清理结果的单点日志（会话/看板共用同一模板——此前两段 then 块
 *  逐字同构且看板腿丢失「保留期 N 天」后缀，收敛后模板不再漂移）。
 *  仅在有到期/清除动作时输出，与 fire-and-forget 的「结果落日志可查」口径配套。 */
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

/** 初始化 DB + 配置 + 注册表，返回 ServerContext + 清理函数（dev 与独立后端共用）。 */
async function bootstrapServerContext(opts: StartServerOptions = {}): Promise<BootstrappedServer> {
  const cwd = opts.cwd ?? process.cwd()
  const ownsDb = !opts.db
  // 持久化 PGLite 数据：全局路径 ~/.local/share/c0de/pglite（可用 C0DE_DB_DIR 覆盖）。
  // 跨项目共享单库，通过 projects/sessions 表的 projectId 区分。
  // 测试注入 opts.db 时跳过（保持 in-memory 隔离）。
  let db: DB
  if (opts.db) {
    db = opts.db
    // 注入 db 仍需 migrate（测试可能注入全新 in-memory db）。
    // migrateDB 失败时若 ownsDb 才 close（注入的由调用方管）。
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

  // sharpshooter 整合调度器（60s tick；backend off 时不创建）——close 生命周期
  // 与本函数的 purge/sync 定时器同批清理。
  const memoryScheduler = ctx.memoryBackend ? startScheduler(ctx.memoryBackend) : null

  // P2 成本账本 backfill：升级后首次启动把遗留 segments 补齐进 usage_events
  // （幂等，callId 唯一约束去重；app_meta 标记保证只执行一次——导入会话的
  // segments 已剥离 call id，不产生账本行）。fire-and-forget。
  void backfillUsageEventsOnce(db)
    .then((added) => {
      if (added > 0) usageLogger.info(`[server] 成本账本补齐：新增 ${added} 条历史调用记录`)
    })
    .catch((err: unknown) => {
      usageLogger.warn(`[server] 成本账本补齐失败：${errorMessage(err)}`)
    })

  // P2-4 + A3：回收站两阶段清理——启动时清一次 + 每 24h 清一次。
  // 阶段一标记到期条目进入宽限期（UI 可见可恢复），阶段二物理清除宽限期满的条目。
  // fire-and-forget：清理失败不阻塞服务启动；结果落日志可查。
  const runTrashPurge = () => {
    void purgeDeletedSessions(db)
      .then((r) => logPurgeResult('会话', r))
      // 清理失败不阻塞启动，但必须落日志（与上方 backfill 同口径）——静默吞错
      // 会让「回收站越积越多」无从排查。
      .catch((err: unknown) => {
        trashLogger.warn(`[server] 回收站清理失败：${errorMessage(err)}`)
      })
    // P2-5：回收站看板两阶段清理（与会话回收站同策略：到期先标记宽限，期满再物理清除，
    // 杜绝「到期即静默清空」）。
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
      // P2：CLI print / 工作流临时会话同样每日清理（30 天保留）
      void purgeTemporarySessions(db).catch(() => {})
      // C4：长期空置的 web 空会话每日清理（7 天保留）
      void purgeEmptySessions(db).catch(() => {})
    },
    24 * 60 * 60 * 1000,
  )
  purgeTimer.unref()
  // P2：启动时同步清一次临时会话（每日定时之外的兜底）
  void purgeTemporarySessions(db).catch(() => {})
  // C4：启动时同步清一次空会话（兜底）
  void purgeEmptySessions(db).catch(() => {})
  // P2：标记崩溃遗留的后台子 agent 任务（lastRun=running 的 subagent 会话）
  // 并给父会话注入失败通知。fire-and-forget：失败不阻塞启动。
  void markDeadBackgroundJobs(db).catch(() => {})

  // P2-15：PGLite WAL 周期刷盘（30s），缩短 kill -9 等突然停机时的已提交数据丢失窗口。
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
        // P0 修复：优雅关闭（含热更新 handoff）时显式释放 .dev.lock。
        // 旧流程依赖新实例的 stale-PID 检测清理锁文件，而旧进程在 handoff
        // 响应后延迟 250ms 才退出——新实例若在该窗口内做锁检查（PID 仍存活）
        // 会抛「Database is locked」崩溃，且旧实例已退出，双输。显式释放后
        // 锁文件在进程存活期就已移除，新实例直接重建锁，无竞态窗口。
        releaseDevDbLock(resolveDbDir())
      }
    },
  }
}

/**
 * 请求旧实例 handoff 后轮询端口释放（spec §18.3）。旧实例收到 /handoff 后
 * 优雅退出释放端口；新实例轮询 TCP 连接直到被拒（端口已释放）或超时报错。
 */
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
    // 连接层失败（ECONNREFUSED 等）：旧实例未启 handoff 端点（update 未启用）；
    // 直接尝试绑端口。
    if (handoffErr?.kind === 'connect') return
    // HTTP 401：旧实例存在但 auth token 不匹配——立即明确报错退出。若继续
    // bind 必撞 EADDRINUSE，把真实原因（token 校验失败）误报成端口占用。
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
        resolve(false) // 连上 → 旧实例还在
      })
      sock.once('error', () => resolve(true)) // 连接拒绝 → 端口已释放
    })
    if (released) return
    await sleep(delayMs)
  }
  throw new Error(
    `handoff: old instance on port ${port} did not release after ${maxAttempts} attempts`,
  )
}
/**
 * 两阶段 handoff 的确认窗口（P3 回滚修复）：旧实例响应 POST /handoff 后不退出，
 * 等待新实例绑定端口成功后 POST /handoff-confirm 再退。窗口内未收到确认
 * （新实例启动失败）→ 旧实例原地复活重新接管端口，用户工作零损失。
 * 窗口需覆盖新实例 bootstrap（DB 迁移/快照恢复）耗时，取 60s 留裕量。
 */
const HANDOFF_CONFIRM_WINDOW_MS = 60_000

/** 组装终端 WebSocket upgrade 处理器（bringUp 与复活共用）。 */
function attachTerminalUpgrade(ctx: ServerContext, wss: WebSocketServer, server: NodeServer): void {
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '', `http://${req.headers.host ?? 'localhost'}`)
    const match = url.pathname.match(/^\/api\/terminal\/([^/]+)\/ws$/)
    if (!match) {
      socket.destroy()
      return
    }
    // Origin 校验：浏览器 WS 不受 CORS 约束，必须在服务端显式校验。
    // 非浏览器客户端（无 Origin 头）放行——token 仍是硬门槛。
    const origin = req.headers.origin
    if (origin && !isAllowedOrigin(origin, ctx.config.security.allowedOrigins)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return
    }
    // 认证：token 通过 query 参数传递（浏览器 WS 无法设置 Authorization header）。
    // P2-16：优先 authManager 校验（设备 token）；回退 ctx.authToken 兼容测试上下文。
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
  // 默认仅绑定回环地址（安全默认：本地工具不应默认暴露局域网/公网）。
  // 需要容器/远程访问时显式 --host 0.0.0.0（serve 命令会打印非回环警告）。
  const host = opts.host ?? '127.0.0.1'

  // spec §18.3：新实例从 --handoff-port 拿到旧实例端口，请求优雅退出后绑端口。
  if (opts.handoffPort && !opts.skipHandoff) {
    const pendingToken = handoffHandshakeToken()
    await requestHandoffWithRetry(opts.handoffPort, pendingToken)
  }

  // 两阶段 handoff 状态（旧实例视角）：确认窗口定时器与复活互斥锁。
  let confirmTimer: ReturnType<typeof setTimeout> | null = null
  let reviving = false
  let handoffServer: HandoffServer | undefined
  let currentClose: (() => Promise<void>) | null = null
  // RunningServer 暴露的稳定句柄（复活后更新；app/authToken 每次 bringUp 重建）。
  let currentApp: RunningServer['app'] | null = null
  let currentAuthToken: string | undefined

  const clearConfirmTimer = (): void => {
    if (confirmTimer) {
      clearTimeout(confirmTimer)
      confirmTimer = null
    }
  }

  /**
   * 组装完整服务栈（bootstrap → app → 调度器 → 绑定端口 → WS → handoff server）。
   * 首次启动与超时复活共用。复活时新实例可能已绑定端口：serve() 抛 EADDRINUSE
   * 说明新实例实际上已接管（确认请求丢失），旧实例退出即可。
   */
  const bringUp = async (): Promise<void> => {
    const { ctx, close: closeCtx } = await bootstrapServerContext(opts)
    const app = createApp(ctx)

    // config.update.enabled 时启动后台调度器。
    if (ctx.config.update.enabled) ctx.updateScheduler.start()

    const server = serve({ fetch: app.fetch, port, hostname: host }) as unknown as NodeServer
    ctx.port = port
    ctx.host = host
    writeServeInfo(resolveDbDir(), port, host)

    // WebSocket：终端双向流。Hono v2 无原生 WS，用 ws 包直接挂载到 HTTP server。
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

    // spec §18.3 handoff server：旧实例收到 POST /handoff 后关闭主服务与资源，
    // 响应 200。两阶段交接：不再立即退出——等待新实例 POST /handoff-confirm
    // （onConfirm）确认接管；窗口超时未确认则 revive 原地复活。
    // config.update.enabled=false 或 skipHandoff 时跳过。
    if (ctx.config.update.enabled && !opts.skipHandoff) {
      const createHandoff = opts.createHandoffFn ?? createHandoffServer
      // P0 修复：确认窗口必须在「收到 POST /handoff（交接开始）」时才启动，
      // 而非 bringUp 时无条件启动——否则任何运行超过 HANDOFF_CONFIRM_WINDOW_MS
      // 的普通实例都会在窗口超时后误判「新实例未确认」，重新 bringUp 时第二
      // listen 触发 EADDRINUSE（unhandled 'error'）崩溃。窗口从交接实际发生起算。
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
                // 新实例已绑定端口（确认请求丢失）→ 它已接管，旧实例正常退出。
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
          // P2-16：token 轮换后新旧实例 bootstrap 可能不同，用 verifyHandoff 接受
          // 当前/历史 bootstrap 与设备 token；无 authManager 回退字符串比较。
          ...(ctx.authManager
            ? { verify: (t) => ctx.authManager?.verifyHandoff(t) ?? false }
            : { expectedToken: ctx.authToken }),
          exitAfterResponse: false,
          onConfirm: () => {
            // 新实例确认已接管端口 → 旧实例退出（延迟保证确认响应刷出）。
            clearConfirmTimer()
            setTimeout(() => process.exit(0), 250)
          },
        },
      )
      ctx.handoff = { port: handoffServer.port, server: handoffServer }
    }

    // 两阶段交接第二阶段：新实例绑定成功后确认旧实例可退出。
    // 旧实例（无 handoffPort）跳过；确认失败静默（窗口超时兜底）。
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
    // P：仅「首设备待注册」时回传 bootstrap 供 serve 命令拼 ?token= 注册 URL。
    // 已有已注册设备时 auth-token 文件里是注册后被轮换的旧值——带进 URL 会让新浏览器
    // 误点「注册链接」却得到 BOOTSTRAP_CONSUMED 引导配对（横幅文案误导）。此时不携带，
    // serve 打印无 token 的 URL，新浏览器自然走配对流程。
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
