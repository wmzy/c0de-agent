import readline from 'node:readline/promises'
import type { LoopDeps } from '../../core/loop.js'
import { getByDirectory } from '../../project/index.js'
import { createSession, listAllSessions } from '../../session/session.js'
import type { Config } from '../../shared/types/config.js'
import { listRemoteAllSessions, runRemotePrint } from '../client/remote-print.js'
import {
  createRemoteSession,
  requireServeForAcp,
  type ServeEndpoint,
} from '../client/serve-client.js'
import type { ACPHandler } from '../modes/acp.js'
import { formatACPEvent, runAcpLoop } from '../modes/acp.js'
import { runPrintMode } from '../modes/print.js'

type AcpHandlersOptions = {
  onEvent: (method: string, params: Record<string, unknown>) => void
  remote?: ServeEndpoint
  cwd?: string
}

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
  let currentAbort: AbortController | null = null
  return {
    'session/create': async (params) => {
      const title = (params.title as string | undefined) ?? 'acp-session'
      if (opts.remote) {
        const endpoint = await requireServeForAcp()
        const session = await createRemoteSession(endpoint, { title, worktreePath: acpCwd })
        return { sessionId: session.id }
      }
      const local = requireDeps()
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
