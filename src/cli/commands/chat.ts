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
  /** 本地/远程共用：工作目录（远程模式用于会话目录校验）。 */
  cwd: string
  /** 权限水位横幅文案（P1-1）。本地模式由 dispatch 经 deps.resolvePermission 的
   *  单一决策树产出（与实际放行 checker 同源）；远程模式由 remotePermission 产出。 */
  waterLevel: string
  stdout?: (s: string) => void
  stderr?: (s: string) => void
} & (
  | {
      /** 本地模式依赖。 */
      deps: LoopDeps
      remote?: undefined
      permission?: undefined
    }
  | {
      /** 远程模式端点（serve 运行中自动进入客户端模式）。 */
      remote: ServeEndpoint
      /** 远程模式权限策略（与本地 -y/--allow 同义）。 */
      permission: RemotePermissionPolicy
      deps?: undefined
    }
)

/** 本地斜杠拦截需要 deps（远程模式由服务端处理斜杠命令）。 */
type LocalChatCommandContext = Extract<ChatCommandContext, { deps: LoopDeps }>

/**
 * CLI 斜杠命令拦截：与 Web chat 路由同语义（P1 跨端一致性）。
 * 此前 print 模式把 /clear、/config 等当普通文本发给 LLM，模型会虚构执行结果；
 * 现在 parseSlashInput + registry 拦截，未启用/未知命令回退与 Web 端一致。
 * /compact 需要会话上下文，由消费方在此执行压缩并输出摘要。
 */
async function runSlashCommand(
  message: string,
  continueId: string | undefined,
  ctx: LocalChatCommandContext,
): Promise<boolean> {
  const { createSlashRegistry, isSlashCommandEnabled, parseSlashInput } = await import(
    '../../core/slash.js'
  )
  const parsed = parseSlashInput(message)
  if (!parsed) return false
  const registry = createSlashRegistry()
  const cmd = registry.get(parsed.name)
  if (!cmd) return false // 未知斜杠命令：回退为正常消息发给 agent（与 Web 端一致）

  const out = resolveStdout(ctx)
  const err = resolveStderr(ctx)
  if (!isSlashCommandEnabled(ctx.config.slashCommands?.enabled, parsed.name)) {
    err(`斜杠命令 /${parsed.name} 未启用（config.slashCommands.enabled）\n`)
    return true
  }

  const { runManualCompact } = await import('../../core/loop.js')
  const { requireContinuableSession } = await import('../../session/session.js')

  // /workflow 命令注入二级注册表（内置 + 用户级）：此前 CLI 缺省回退仅内置
  // 注册表，~/.c0de/workflows 用户级工作流在 CLI 完全不可见/不可运行。项目级
  // 不在此注入——slash.ts 的 overlay 会对同一 cwd 做唯一一次信任判定与动态
  // 发现（此前这里先判一次信任并组装进注册表、slash 侧对同一 cwd 再判一次，
  // 同一条命令信任查询与项目发现各跑两遍；注册表缺项目级时 overlay 的
  // 「项目 > 用户 > 内置」解析语义完全等价）。
  let workflowRegistry: import('../../core/workflows/registry.js').WorkflowRegistry | undefined
  if (parsed.name === 'workflow') {
    const { createAndPopulateRegistry } = await import('../../core/workflows/index.js')
    workflowRegistry = await createAndPopulateRegistry(ctx.deps.cwd)
  }

  const result = await cmd.execute(parsed.args, {
    cwd: ctx.deps.cwd,
    config: ctx.config,
    deps: ctx.deps,
    sessionId: continueId,
    // 消费渠道：/model 等命令按渠道给指引（CLI 无底部模型选择器）。
    channel: 'cli',
    ...(workflowRegistry ? { workflowRegistry } : {}),
  })

  if (result._tag === 'compact') {
    // /compact：消费方执行压缩（Web 端由 chat 路由消费）。需要会话上下文。
    if (!continueId) {
      err('/compact 需要会话上下文：请加 --continue <session-id> 指定会话\n')
      return true
    }
    // 续接守卫与 print --continue 同口径（requireContinuableSession）：非 uuid/
    // 不存在统一转译 session not found，回收站会话拒绝压缩。
    const session = await requireContinuableSession(ctx.deps.db, continueId)
    // agent 组装与压缩执行收敛在 loop.runManualCompact；config 取值口径保留
    // CLI 侧：全局 defaultProvider/defaultModel。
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

/** 消息是否会被服务端斜杠通道接管（已知内置命令，不进模型）。远程模式下会话
 *  先于命令创建（服务端要求 sessionId），据此在命令处理完后清掉空会话。
 *  未知命令回退为普通消息（与 Web 端一致），不在其列。 */
async function isSlashCommandForServer(message: string): Promise<boolean> {
  const { createSlashRegistry, parseSlashInput } = await import('../../core/slash.js')
  const parsed = parseSlashInput(message)
  return !!parsed && createSlashRegistry().has(parsed.name)
}

/**
 * 客户端模式的权限策略与横幅。服务端判定哪些调用需要确认（服务端配置与会话
 * 覆盖为准），本 CLI 只决定如何答复确认请求——横幅如实描述这一侧，不拿本地
 * config 推断服务端的放行水位。
 */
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

/** `--continue last`：最近更新的会话 id（本地库与服务端会话列表同口径）。 */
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

  // --continue last：续接最近一次会话，免手抄 UUID（P3 产品发现性）。
  if (continueId === 'last') {
    if (ctx.remote) {
      continueId = latestSessionId(await listRemoteAllSessions(ctx.remote))
    } else {
      const { listAllSessions } = await import('../../session/session.js')
      continueId = latestSessionId(await listAllSessions(ctx.deps.db))
    }
  }

  // 斜杠命令拦截：本地模式在本地执行（与 Web 同语义），会话创建之前即返回；
  // 远程模式把原文发给服务端，由 chat 路由的斜杠通道执行（会话上下文在服务端），
  // 命令处理完再清掉仅为承载命令创建的空会话。
  if (ctx.deps) {
    if (await runSlashCommand(message, continueId, { ...ctx, deps: ctx.deps })) return
  }
  const slashOnServer = !ctx.deps && !continueId ? await isSlashCommandForServer(message) : false

  // P1-4：CLI 无可恢复的「暂停」交互，budgetAction='pause'/'abort' 时在单次询问前拦截——
  // 当月金额/token 预算超支则明确拒绝并给出操作路径，而非静默放行继续烧钱。
  // 与 Web 端暂停语义对齐（Web 暂停可恢复、CLI 直接拒绝本次执行）。
  // 启用判定统一走 budgetGateEnabled（金额/token 任一轴动作会阻断）。
  if (ctx.deps && budgetGateEnabled(ctx.config.usage)) {
    const localDeps = ctx.deps
    // 项目预算仅在 cwd 能解析到项目时检查；未归属目录的调用只受全局预算兜底。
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
      // P2-2：未超支但金额口径不可靠（价格未知调用无 token 兜底）——不拒绝，
      // 但显式告知用户预算护栏可能低估，保持「静默失效」零容忍。
      console.warn(`chat: 预算金额口径可能低估——${over.warnings.join('；')}`)
    }
  }

  // P1-1：显式打印「权限水位」，消除 Web↔CLI 的静默授权差异——未经确认的写工具在
  // 非交互下会被拒绝（default）或全自动放行（auto/-y），用户须在入口即知情。
  err(`[c0de] 权限水位：${ctx.waterLevel}\n`)

  const onEvent = (e: AgentEvent): void => {
    if (e._tag === 'tool_call_start') err(`[tool] ${e.tool}\n`)
    else if (e._tag === 'thinking') err(`[thinking] ${e.text}\n`)
    else if (e._tag === 'tool_call_end') {
      // P2-17：非交互模式被拒绝的工具调用，把拒绝原因直接可见地输出给用户
      //（拒绝原因本身含 -y / serve 指引），而不是只留给模型转述。
      const result = e.result as { _tag?: string; reason?: string }
      if (result?._tag === 'deny') {
        err(`[tool] 工具调用已拒绝：${result.reason ?? '需要确认'}\n`)
      }
    }
  }

  // 本地模式：进程内 agent；远程模式：serve 的 run（权限请求按策略回传）。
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
    // 服务端斜杠通道已处理（未进模型）：会话只是命令载体。本地模式的斜杠在
    // 会话创建前拦截、不留痕，这里对齐——清掉空会话，也不提示「一次性会话」。
    await remoteRequest(ctx.remote, 'DELETE', `/api/sessions/${createdSessionId}/empty`).catch(
      () => {},
    )
    return
  }

  // P2-5：一次性 CLI 问答（未续接）不进 Web 会话树，明确告知查看/续接途径，
  // 避免「我的会话去哪了」（--continue 续接时用户已知会话存在，不提示）。
  if (!continueId) {
    err(
      '此问答会话为一次性会话，暂不在 Web 会话树中；`c0de chat --continue <id>` 续接后即可在 Web 界面查看。\n' +
        '可用 `c0de sessions list` 列出全部会话。\n',
    )
  }
}

export type { ChatCommandContext }
export { remotePermission, runChatCommand }
