import type { LoopDeps } from '../../core/loop.js'
import { budgetGateEnabled, budgetOverageParts } from '../../session/usage.js'
import type { AgentEvent } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import { listRemoteAllSessions, runRemotePrint } from '../client/remote-print.js'
import {
  type RemotePermissionPolicy,
  remoteRequest,
  type ServeEndpoint,
} from '../client/serve-client.js'
import { runPrintMode } from '../modes/print.js'
import type { CommandArgs } from '../parser.js'
import { resolveStderr, resolveStdout } from './io.js'

type ChatCommandContext = {
  args: CommandArgs
  config: Config
  cwd: string
  waterLevel: string
  stdout?: (s: string) => void
  stderr?: (s: string) => void
} & (
  | {
      deps: LoopDeps
      remote?: undefined
      permission?: undefined
    }
  | {
      remote: ServeEndpoint
      permission: RemotePermissionPolicy
      deps?: undefined
    }
)

type LocalChatCommandContext = Extract<ChatCommandContext, { deps: LoopDeps }>

async function runSlashCommand(
  message: string,
  continueId: string | undefined,
  ctx: LocalChatCommandContext,
): Promise<boolean> {
  const { createSlashRegistry, isSlashCommandRunEnabled, parseSlashInput } = await import(
    '../../core/slash.js'
  )
  const parsed = parseSlashInput(message)
  if (!parsed) return false
  const registry = ctx.deps.slashRegistry ?? createSlashRegistry()
  const cmd = registry.get(parsed.name)
  if (!cmd) return false

  const out = resolveStdout(ctx)
  const err = resolveStderr(ctx)
  if (!isSlashCommandRunEnabled(cmd, ctx.config.slashCommands?.enabled)) {
    err(`斜杠命令 /${parsed.name} 未启用（config.slashCommands.enabled）\n`)
    return true
  }

  const { runManualCompact } = await import('../../core/loop.js')
  const { requireContinuableSession } = await import('../../session/session.js')

  let workflowRegistry: import('../../core/workflows/registry.js').WorkflowRegistry | undefined
  if (parsed.name === 'workflow') {
    const { createAndPopulateRegistry } = await import('../../core/workflows/index.js')
    workflowRegistry = await createAndPopulateRegistry(ctx.deps.cwd)
  }

  const result = await cmd.execute(parsed.args, {
    cwd: ctx.deps.cwd,
    config: ctx.config,
    deps: ctx.deps,
    slashRegistry: registry,
    sessionId: continueId,
    channel: 'cli',
    ...(workflowRegistry ? { workflowRegistry } : {}),
  })

  if (result._tag === 'compact') {
    if (!continueId) {
      err('/compact 需要会话上下文：请加 --continue <session-id> 指定会话\n')
      return true
    }
    const session = await requireContinuableSession(ctx.deps.db, continueId)
    for await (const event of runManualCompact(
      session,
      {
        provider: ctx.config.defaultProvider,
        model: ctx.config.defaultModel,
        plugins: ctx.config.plugins.enabled,
      },
      ctx.deps,
    )) {
      if (event._tag === 'text_delta') out(`${event.text}\n`)
    }
    return true
  }

  if (result._tag === 'error') {
    err(`${result.message}\n`)
    return true
  }
  const text = result._tag === 'success' ? result.message : result.text
  out(`${text}\n`)
  return true
}

async function isSlashCommandForServer(message: string): Promise<boolean> {
  const { createSlashRegistry, parseSlashInput } = await import('../../core/slash.js')
  const parsed = parseSlashInput(message)
  return !!parsed && createSlashRegistry().has(parsed.name)
}

function remotePermission(
  strategy: 'full-auto' | undefined,
  allowTools: readonly string[] | undefined,
): { permission: RemotePermissionPolicy; waterLevel: string } {
  if (strategy === 'full-auto') {
    return { permission: 'approve-all', waterLevel: '服务端要求确认的工具全部放行（-y）' }
  }
  if (allowTools && allowTools.length > 0) {
    return {
      permission: { allow: [...allowTools] },
      waterLevel: `服务端要求确认的工具仅放行 ${allowTools.join('、')}（--allow），其余拒绝`,
    }
  }
  return {
    permission: 'deny-all',
    waterLevel: '服务端要求确认的工具将被拒绝（非交互；加 -y 全量放行 / --allow <工具>）',
  }
}

function latestSessionId(sessions: readonly { id: string; updatedAt: number }[]): string {
  if (sessions.length === 0) {
    throw new Error('chat: no sessions to continue (run c0de chat once first)')
  }
  let latest = sessions[0] as (typeof sessions)[number]
  for (const s of sessions) {
    if (s.updatedAt > latest.updatedAt) latest = s
  }
  if (!latest.id) throw new Error('chat: no sessions to continue')
  return latest.id
}

async function runChatCommand(ctx: ChatCommandContext): Promise<void> {
  const message = ctx.args.positionals.join(' ').trim()
  if (!message) throw new Error('chat: a message is required (c0de chat "your question")')

  const out = resolveStdout(ctx)
  const err = resolveStderr(ctx)
  const format = (ctx.args.options.format as 'text' | 'json' | undefined) ?? 'text'
  const model = ctx.args.options.model as string | undefined
  let continueId = ctx.args.options.continue as string | undefined

  if (continueId === 'last') {
    if (ctx.remote) {
      continueId = latestSessionId(await listRemoteAllSessions(ctx.remote))
    } else {
      const { listAllSessions } = await import('../../session/session.js')
      continueId = latestSessionId(await listAllSessions(ctx.deps.db))
    }
  }

  if (ctx.deps) {
    if (await runSlashCommand(message, continueId, { ...ctx, deps: ctx.deps })) return
  }
  const slashOnServer = !ctx.deps && !continueId ? await isSlashCommandForServer(message) : false

  if (ctx.deps && budgetGateEnabled(ctx.config.usage)) {
    const localDeps = ctx.deps
    const { getByDirectory } = await import('../../project/index.js')
    let projectId: string | null = null
    try {
      projectId = (await getByDirectory(localDeps.db, localDeps.cwd))?.id ?? null
    } catch {
      projectId = null
    }
    const over = await budgetOverageParts(localDeps.db, ctx.config.usage, projectId)
    if (over.parts.length > 0) {
      throw new Error(
        `chat: 月度预算已超支（${over.parts.join('；')}）。` +
          'CLI 无法暂停对话，已拒绝本次执行。请提升预算、改用更便宜的模型，或经 Web 界面调整后再试。',
      )
    }
    if (over.warnings.length > 0) {
      console.warn(`chat: 预算金额口径可能低估——${over.warnings.join('；')}`)
    }
  }

  err(`[c0de] 权限水位：${ctx.waterLevel}\n`)

  const onEvent = (e: AgentEvent): void => {
    if (e._tag === 'tool_call_start') err(`[tool] ${e.tool}\n`)
    else if (e._tag === 'thinking') err(`[thinking] ${e.text}\n`)
    else if (e._tag === 'tool_call_end') {
      const result = e.result as { _tag?: string; reason?: string }
      if (result?._tag === 'deny') {
        err(`[tool] 工具调用已拒绝：${result.reason ?? '需要确认'}\n`)
      }
    }
  }

  let createdSessionId: string | undefined
  const text = ctx.deps
    ? await runPrintMode(ctx.config, message, ctx.deps, {
        ...(model ? { model } : {}),
        ...(continueId ? { sessionId: continueId } : {}),
        onEvent,
      })
    : await runRemotePrint(ctx.remote, message, {
        cwd: ctx.cwd,
        permission: ctx.permission,
        ...(model ? { model } : {}),
        ...(continueId ? { sessionId: continueId } : {}),
        onEvent,
        stderr: err,
        onSessionCreated: (id) => {
          createdSessionId = id
        },
      })

  if (format === 'json') {
    out(`${JSON.stringify({ text })}\n`)
  } else {
    out(`${text}\n`)
  }

  if (!continueId && createdSessionId && ctx.remote && slashOnServer) {
    await remoteRequest(ctx.remote, 'DELETE', `/api/sessions/${createdSessionId}/empty`).catch(
      () => {},
    )
    return
  }

  if (!continueId) {
    err(
      '此问答会话为一次性会话，暂不在 Web 会话树中；`c0de chat --continue <id>` 续接后即可在 Web 界面查看。\n' +
        '可用 `c0de sessions list` 列出全部会话。\n',
    )
  }
}

export type { ChatCommandContext }
export { remotePermission, runChatCommand }
