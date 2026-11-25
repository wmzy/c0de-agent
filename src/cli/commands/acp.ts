import readline from 'node:readline/promises'
import type { LoopDeps } from '../../core/loop.js'
import { getByDirectory } from '../../project/index.js'
import { createSession, listAllSessions } from '../../session/session.js'
import type { Config } from '../../shared/types/config.js'
import { listRemoteAllSessions, runRemotePrint } from '../client/remote-print.js'
import {
  createRemoteSession,
  requireServeForAcp,
  resolveRemoteProjectId,
  type ServeEndpoint,
} from '../client/serve-client.js'
import type { ACPHandler } from '../modes/acp.js'
import { formatACPEvent, runAcpLoop } from '../modes/acp.js'
import { runPrintMode } from '../modes/print.js'

type AcpHandlersOptions = {
  onEvent: (method: string, params: Record<string, unknown>) => void
  /** 远程模式（serve 运行中）：会话/聊天走服务端；每请求重新探测端点。 */
  remote?: ServeEndpoint
  /** 工作目录（远程模式用于会话解析）；缺省取进程 cwd（测试兼容）。 */
  cwd?: string
}

/** 构造 ACP method → handler 映射。chat 复用 Print 模式。 */
function createAcpHandlers(
  config: Config,
  deps: LoopDeps | undefined,
  opts: AcpHandlersOptions,
): Record<string, ACPHandler> {
  const acpCwd = opts.cwd ?? process.cwd()
  const requireDeps = (): LoopDeps => {
    if (!deps) throw new Error('acp: 本地模式缺少依赖（内部错误）')
    return deps
  }
  // P2-4：当前在途 chat run 的中止控制器。abort 请求触发其 abort，
  // runPrintMode 桥接信号后真中止 agent（此前 abort 是空操作）。远程模式下
  // 信号由 runRemotePrint 桥接为 POST /api/chat/abort。
  let currentAbort: AbortController | null = null
  return {
    'session/create': async (params) => {
      const title = (params.title as string | undefined) ?? 'acp-session'
      if (opts.remote) {
        const endpoint = await requireServeForAcp()
        const projectId = await resolveRemoteProjectId(endpoint, acpCwd)
        const session = await createRemoteSession(endpoint, { title, projectId })
        return { sessionId: session.id }
      }
      const local = requireDeps()
      // P1-2 CLI/Web 同树：cwd 已注册为项目时直接绑定；worktreePath 落盘保证
      // Web 打开时工具在原目录执行。ACP 会话无 print 标记，永不自动清理。
      const existing = await getByDirectory(local.db, local.cwd)
      const session = await createSession(
        local.db,
        title,
        existing?.id,
        undefined,
        'cli',
        undefined,
        local.cwd,
      )
      return { sessionId: session.id }
    },
    'session/list': async () => {
      if (opts.remote) {
        const endpoint = await requireServeForAcp()
        const sessions = await listRemoteAllSessions(endpoint)
        return { sessions }
      }
      const local = requireDeps()
      const sessions = await listAllSessions(local.db)
      return { sessions }
    },
    chat: async (params) => {
      const message = params.message as string | undefined
      if (!message) throw new Error('chat: message is required')
      const sessionId = params.sessionId as string | undefined
      const controller = new AbortController()
      currentAbort = controller
      try {
        if (opts.remote) {
          const endpoint = await requireServeForAcp()
          // ACP 语义为 full-auto（编辑器侧控制执行授权）：自动批准 ask 工具，
          // 服务端 permission.rules 的 deny 仍然生效。
          const text = await runRemotePrint(endpoint, message, {
            cwd: acpCwd,
            permission: 'approve-all',
            ...(sessionId ? { sessionId } : {}),
            onEvent: (e) => opts.onEvent('event', e as unknown as Record<string, unknown>),
            signal: controller.signal,
          })
          return { text }
        }
        const local = requireDeps()
        const text = await runPrintMode(config, message, local, {
          ...(sessionId ? { sessionId } : {}),
          onEvent: (e) => opts.onEvent('event', e as unknown as Record<string, unknown>),
          abortSignal: controller.signal,
        })
        return { text }
      } finally {
        if (currentAbort === controller) currentAbort = null
      }
    },
    abort: async () => {
      currentAbort?.abort()
      return { ok: true }
    },
  }
}

type AcpCommandContext = {
  config: Config
  /** 本地模式依赖；远程模式（serve 运行中）为 undefined。 */
  deps?: LoopDeps
  remote?: ServeEndpoint
  cwd?: string
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}

async function runAcpCommand(ctx: AcpCommandContext): Promise<void> {
  const out = ctx.stdout ?? process.stdout
  const rl = readline.createInterface({ input: ctx.stdin ?? process.stdin })

  async function* reader(): AsyncGenerator<string> {
    for await (const line of rl) yield line
  }

  const handlers = createAcpHandlers(ctx.config, ctx.deps, {
    onEvent: (_method, params) => out.write(`${formatACPEvent('event', params)}\n`),
    ...(ctx.remote ? { remote: ctx.remote } : {}),
    cwd: ctx.cwd ?? process.cwd(),
  })

  await runAcpLoop({
    reader: reader(),
    writer: (line) => out.write(`${line}\n`),
    handlers,
  })
}

export type { AcpCommandContext, AcpHandlersOptions }
export { createAcpHandlers, runAcpCommand }
