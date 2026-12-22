import readline from 'node:readline/promises'
import type { LoopDeps } from '../../core/loop.js'
import { getByDirectory } from '../../project/index.js'
import { createSession, listAllSessions, updateSessionLastRun } from '../../session/session.js'
import type { AgentEvent } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import type { PermissionChecker } from '../../tools/types.js'
import { getCurrentVersion } from '../../update/version.js'
import { listRemoteAllSessions, runRemotePrint } from '../client/remote-print.js'
import {
  createRemoteSession,
  requireServeForAcp,
  type ServeEndpoint,
} from '../client/serve-client.js'
import type { ACPHandler, ACPHandlerContext } from '../modes/acp.js'
import { formatACPEvent, runAcpLoop } from '../modes/acp.js'
import { runPrintMode } from '../modes/print.js'

const ACP_PROTOCOL_VERSION = 1

type AcpHandlersOptions = {
  onEvent: (method: string, params: Record<string, unknown>) => void
  remote?: ServeEndpoint
  cwd?: string
  signal?: AbortSignal
}

type PromptBlock = {
  type?: unknown
  text?: unknown
}

function promptText(prompt: unknown): string {
  if (typeof prompt === 'string') return prompt.trim()
  if (!Array.isArray(prompt)) {
    throw new Error('session/prompt: prompt must be an array of content blocks')
  }
  const texts: string[] = []
  for (const raw of prompt) {
    if (raw === null || typeof raw !== 'object') continue
    const block = raw as PromptBlock
    if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
  }
  const text = texts.join('\n').trim()
  if (!text) throw new Error('session/prompt: prompt must contain at least one text block')
  return text
}

function eventToSessionUpdate(
  sessionId: string,
  event: AgentEvent,
): { sessionId: string; update: Record<string, unknown> } | null {
  switch (event._tag) {
    case 'text_delta':
      return {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: event.text },
        },
      }
    case 'thinking':
      return {
        sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: event.text },
        },
      }
    case 'tool_call_start':
      return {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: event.id,
          title: event.tool,
          kind: 'other',
          status: 'in_progress',
          rawInput: event.input,
        },
      }
    case 'tool_call_progress':
      return {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: event.id,
          status: 'in_progress',
          rawOutput: event.progress,
        },
      }
    case 'tool_call_end': {
      const { result } = event
      const text =
        result._tag === 'success'
          ? result.output
          : result._tag === 'error'
            ? result.error
            : 'reason' in result
              ? result.reason
              : result._tag
      return {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: event.id,
          status: result._tag === 'success' ? 'completed' : 'failed',
          content: [{ type: 'content', content: { type: 'text', text } }],
        },
      }
    }
    default:
      return null
  }
}

function wrapPermissionChecker(
  base: PermissionChecker,
  sessionId: string,
  request: ACPHandlerContext['request'],
  signal: AbortSignal,
): PermissionChecker {
  return {
    async check(tool, input, ctx) {
      const result = await base.check(tool, input, ctx)
      if (result._tag !== 'ask') return result
      const response = (await request(
        'session/request_permission',
        {
          sessionId,
          toolCall: {
            toolCallId: result.toolCallId,
            title: `Use tool ${tool.name}`,
            status: 'pending',
          },
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'allow_always', name: 'Allow always', kind: 'allow_always' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        },
        { signal },
      )) as { outcome?: { outcome?: string; optionId?: string } } | undefined
      const outcome = response?.outcome
      if (outcome?.outcome === 'selected' && outcome.optionId?.startsWith('allow')) {
        return { _tag: 'allow' }
      }
      return { _tag: 'deny', reason: `Tool "${tool.name}" denied by ACP client` }
    },
    confirm: (toolCallId, approved) => base.confirm(toolCallId, approved),
  }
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
  let activeSessionId: string | null = null

  const createSessionFor = async (
    params: Record<string, unknown>,
    defaultTitle: string,
  ): Promise<{ sessionId: string }> => {
    const title = (params.title as string | undefined) ?? defaultTitle
    const cwd = typeof params.cwd === 'string' && params.cwd.length > 0 ? params.cwd : acpCwd
    if (opts.remote) {
      const endpoint = await requireServeForAcp()
      const session = await createRemoteSession(endpoint, { title, worktreePath: cwd })
      return { sessionId: session.id }
    }
    const local = requireDeps()
    const existing = await getByDirectory(local.db, cwd)
    const session = await createSession(
      local.db,
      title,
      existing?.id,
      undefined,
      'cli',
      undefined,
      cwd,
    )
    return { sessionId: session.id }
  }

  const runPrompt = async (
    sessionId: string | undefined,
    message: string,
    controller: AbortController,
    mode: 'legacy' | 'spec',
    handlerCtx?: ACPHandlerContext,
  ): Promise<string> => {
    currentAbort = controller
    activeSessionId = sessionId ?? null
    const onEvent = (event: AgentEvent): void => {
      if (mode === 'legacy') {
        opts.onEvent('event', event as unknown as Record<string, unknown>)
        return
      }
      if (!sessionId) return
      const update = eventToSessionUpdate(sessionId, event)
      if (update) opts.onEvent('session/update', update)
    }
    try {
      if (opts.remote) {
        const endpoint = await requireServeForAcp()
        return await runRemotePrint(endpoint, message, {
          cwd: acpCwd,
          permission: 'approve-all',
          ...(sessionId ? { sessionId } : {}),
          onEvent,
          signal: controller.signal,
        })
      }
      const local = requireDeps()
      const promptDeps =
        mode === 'spec' && sessionId && handlerCtx
          ? {
              ...local,
              permission: wrapPermissionChecker(
                local.permission,
                sessionId,
                handlerCtx.request,
                controller.signal,
              ),
            }
          : local
      return await runPrintMode(config, message, promptDeps, {
        ...(sessionId ? { sessionId } : {}),
        onEvent,
        abortSignal: controller.signal,
      })
    } finally {
      if (currentAbort === controller) {
        currentAbort = null
        activeSessionId = null
      }
    }
  }

  const onShutdown = (): void => {
    currentAbort?.abort()
    if (activeSessionId && deps) {
      const sessionId = activeSessionId
      void updateSessionLastRun(deps.db, sessionId, {
        status: 'interrupted',
        provider: config.defaultProvider,
        model: config.defaultModel,
        startedAt: Date.now(),
      }).catch(() => {})
    }
  }
  if (opts.signal) {
    if (opts.signal.aborted) onShutdown()
    else opts.signal.addEventListener('abort', onShutdown, { once: true })
  }

  const createLegacy = async (params: Record<string, unknown>) =>
    createSessionFor(params, 'acp-session')
  const promptHandler = async (
    params: Record<string, unknown>,
    handlerCtx?: ACPHandlerContext,
  ): Promise<Record<string, unknown>> => {
    const sessionId = params.sessionId as string | undefined
    if (!sessionId) throw new Error('session/prompt: sessionId is required')
    const message = promptText(params.prompt)
    const controller = new AbortController()
    try {
      await runPrompt(sessionId, message, controller, 'spec', handlerCtx)
      return { stopReason: 'end_turn' }
    } catch (err) {
      if (controller.signal.aborted) return { stopReason: 'cancelled' }
      if (err instanceof Error && err.message === '已中止') return { stopReason: 'cancelled' }
      throw err
    }
  }

  return {
    initialize: async (params) => {
      const clientVersion = params.protocolVersion
      return {
        protocolVersion:
          typeof clientVersion === 'number' && clientVersion >= ACP_PROTOCOL_VERSION
            ? ACP_PROTOCOL_VERSION
            : ACP_PROTOCOL_VERSION,
        agentCapabilities: {
          promptCapabilities: { image: true, embeddedContext: false },
        },
        agentInfo: { name: 'c0de-agent', version: getCurrentVersion() },
        authMethods: [],
      }
    },
    'session/new': async (params) => createSessionFor(params, 'acp-session'),
    'session/create': createLegacy,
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
    'session/prompt': promptHandler,
    'session/cancel': async (params) => {
      const sessionId = params.sessionId
      if (typeof sessionId !== 'string' || !activeSessionId || activeSessionId === sessionId) {
        currentAbort?.abort()
      }
      return {}
    },
    chat: async (params) => {
      const message = params.message as string | undefined
      if (!message) throw new Error('chat: message is required')
      const sessionId = params.sessionId as string | undefined
      const controller = new AbortController()
      const text = await runPrompt(sessionId, message, controller, 'legacy')
      return { text }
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
  const shutdown = new AbortController()

  async function* reader(): AsyncGenerator<string> {
    for await (const line of rl) yield line
  }

  const handlers = createAcpHandlers(ctx.config, ctx.deps, {
    onEvent: (method, params) => out.write(`${formatACPEvent(method, params)}\n`),
    ...(ctx.remote ? { remote: ctx.remote } : {}),
    cwd: ctx.cwd ?? process.cwd(),
    signal: shutdown.signal,
  })

  const onSignal = (): void => {
    shutdown.abort()
    rl.close()
  }
  process.once('SIGTERM', onSignal)
  process.once('SIGHUP', onSignal)
  try {
    await runAcpLoop({
      reader: reader(),
      writer: (line) => out.write(`${line}\n`),
      handlers,
    })
  } finally {
    process.off('SIGTERM', onSignal)
    process.off('SIGHUP', onSignal)
    rl.close()
  }
}

export type { AcpCommandContext, AcpHandlersOptions }
export {
  ACP_PROTOCOL_VERSION,
  createAcpHandlers,
  eventToSessionUpdate,
  promptText,
  runAcpCommand,
  wrapPermissionChecker,
}
