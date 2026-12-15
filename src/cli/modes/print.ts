import { resolve } from 'node:path'
import {
  type AdvisorRuntimeHandle,
  createAdvisorRuntime,
  renderAdvisoryNote,
  resolveAdvisorSettings,
} from '../../advisor/index.js'
import { abortAgent, createAgent, runAgent } from '../../core/agent.js'
import { collectAssistantText } from '../../core/loop/stream-collect.js'
import type { LoopDeps } from '../../core/loop.js'
import { buildMagicKeywordNotices } from '../../core/magic-keywords.js'
import { preflightRoute } from '../../core/provider-registry.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import { injectSteering } from '../../core/steering.js'
import { BUILTIN_WORKFLOWS } from '../../core/workflows/index.js'
import { createSharpshooterBackend, resolveMemorySettings } from '../../memory/index.js'
import { getByDirectory } from '../../project/index.js'
import { createSession, requireContinuableSession } from '../../session/session.js'
import { upgradeTemporarySession } from '../../session/trash.js'
import type { AgentConfig, AgentEvent } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import type { Session } from '../../shared/types/message.js'
import { PROJECT_BOUND_TOOLS, resolveEnabledToolNames } from '../../tools/index.js'

type PrintOptions = {
  model?: string
  format?: 'text' | 'json'
  maxTokens?: number
  /** 续接已有会话（--continue）：加载该会话历史作为上下文。 */
  sessionId?: string
  /** 事件观察回调（CLI 用于把 tool/thinking 写到 stderr）。 */
  onEvent?: (event: AgentEvent) => void
  /** P2-4：外部中止信号（ACP abort）——触发即中止 run 并抛错，
   *  让调用方如实返回失败而非谎报 ok。 */
  abortSignal?: AbortSignal
}

/** Print 模式：临时会话（或 --continue 指定会话）→ agent → 收集文本 → 返回。 */
async function runPrintMode(
  config: Config,
  message: string,
  deps: LoopDeps,
  opts: PrintOptions = {},
): Promise<string> {
  let session: Session
  if (opts.sessionId) {
    // 续接守卫（非 uuid/不存在统一转译 + 回收站拒绝）收敛在 session.ts 的
    // requireContinuableSession（与 chat /compact 同口径）。
    const existing = await requireContinuableSession(deps.db, opts.sessionId)
    // P2-6 修复：cwd 与会话 worktree 不一致时拒绝——文件工具在 cwd 执行，
    // 而 kanban/预算等绑定 session.projectId，同一会话上下文会分裂到两个目录，
    // 且毫无提示。给出切换目录的可操作指引，避免用户在错误目录误改文件。
    const worktree = existing.worktreePath
    if (worktree && resolve(worktree) !== resolve(deps.cwd)) {
      throw new Error(
        `该会话的工作目录（${worktree}）与当前目录（${deps.cwd}）不一致。` +
          `请先切换到会话目录再续接：\n  cd "${worktree}"\n` +
          `（会话绑定项目时，工具必须在原目录执行，否则看板与文件操作会分裂到两个目录）`,
      )
    }
    // 续接即升级为持久会话：30 天临时清理不再触及（P1：此前 --continue 的
    // 会话同样会在 30 天不活动后被物理删除，用户显式续接的历史静默丢失）。
    // P1-3：workflow 会话同口径——Web 继续追问的 workflow 会话此前无升级路径。
    if (existing.agentType === 'print' || existing.agentType === 'workflow') {
      await upgradeTemporarySession(deps.db, opts.sessionId)
    }
    session = existing
  } else {
    // agentType='print'：一次性 print 会话标记。purgeTemporarySessions 仅清理
    // print/workflow 会话；普通 CLI 会话（ACP 等）与 --continue 续接的历史永不误删。
    // P1-2 CLI/Web 同树：cwd 已注册为项目时直接绑定（续接后 Web 树按项目可见）；
    // worktreePath 落盘——Web 打开时工具在原目录执行，而非回退 serve cwd。
    const existing = await getByDirectory(deps.db, deps.cwd)
    session = await createSession(
      deps.db,
      'cli-print',
      existing?.id,
      'print',
      'cli',
      undefined,
      deps.cwd,
    )
  }

  const agentConfig: AgentConfig = {
    provider: config.defaultProvider,
    model: opts.model ?? config.defaultModel,
    // 工具集：enabled 含 '*' → 全部 registered；空 → 无工具（fail-closed）；否则 enabled ∩ registered
    // （disabled 已在 registry 层过滤）。无项目绑定（cwd 未注册为项目）时剔除
    // 项目绑定工具（kanban 等）——其 store 不会被注入，调用必失败。
    tools: resolveEnabledToolNames(deps.toolRegistry, config).filter(
      (n) => Boolean(session.projectId) || !PROJECT_BOUND_TOOLS.has(n),
    ),
    plugins: config.plugins.enabled,
    ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
  }

  // P3：首跑友好报错——未配置 provider 时不再让底层 NoRoute 异常裸抛，
  // 给出与 Web 端一致的引导（c0de serve → 设置 → Provider）。
  // 判定收敛到 core/provider-registry 的 preflightRoute（与 Web 路由同口径）：
  //  - 完全没有配置 provider → 引导添加；
  //  - provider 名不匹配（如 defaultProvider 仍是默认 'openai'，只配了 anthropic）
  //    → 列出已配置清单 + 修正指引（与 Web PROVIDER_NOT_FOUND 对齐）；
  //  - provider 声明了模型清单但请求模型不在其中 → 列出可用模型（与 Web
  //    MODEL_NOT_FOUND 对齐）。
  const pre = preflightRoute(
    deps.llmRegistry,
    config.providers,
    agentConfig.provider,
    agentConfig.model,
  )
  if (!pre.ok) {
    if (pre.reason === 'model-not-found') {
      throw new Error(
        `provider「${agentConfig.provider}」没有名为「${agentConfig.model}」的模型。` +
          `已配置模型：${pre.knownModels.join(', ')}（可用 \`c0de chat --model <model>\` 指定）。`,
      )
    }
    if (pre.reason === 'no-providers') {
      throw new Error(
        '未配置可用的 AI 服务。请运行 `c0de serve` 并在「设置 → Provider」中添加 API 服务并测试连接，' +
          '或使用 `c0de config set` 配置 providers。',
      )
    }
    // provider-not-found：列出已配置清单 + 修正指引
    throw new Error(
      `未找到名为「${agentConfig.provider}」的 AI 服务。已配置：${pre.configured.join(', ')}。` +
        `请检查拼写，或用 \`c0de config set defaultProvider <name>\` 修正默认服务。`,
    )
  }

  const state = await createAgent(session, agentConfig, deps)

  // sharpshooter 记忆提取（CLI 短命进程）：run 前触发（best-effort），run 后
  // 有界 flush——不 flush 则 in-flight 提取随进程退出而丢失。
  const memoryBackend =
    resolveMemorySettings(config).backend === 'sharpshooter'
      ? createSharpshooterBackend(config)
      : undefined
  if (memoryBackend) {
    try {
      memoryBackend.startExtractor({
        sessionId: session.id,
        projectId: session.projectId,
        cwd: deps.cwd,
        // DB Message → 提取器扁平 {role, content}（只取文本）。
        messages: state.messages.map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content
            .filter((p) => p._tag === 'text')
            .map((p) => (p._tag === 'text' ? p.text : ''))
            .join('\n'),
        })),
        current: { role: 'user', content: message },
      })
    } catch {
      // 提取失败不影响主对话路径
    }
  }

  // Advisor 影子审查（advisor.enabled）：CLI 同口径，note 经 steering 注入。
  let advisorRuntime: AdvisorRuntimeHandle | undefined
  if (resolveAdvisorSettings(deps.config).enabled) {
    const advisorUsage = createLlmUsageListener({
      db: deps.db,
      sessionId: session.id,
      projectId: session.projectId ?? null,
      registry: deps.llmRegistry,
      domain: 'advisor',
    })
    advisorRuntime = createAdvisorRuntime(deps.config, {
      onNote: (note) => injectSteering(state, renderAdvisoryNote(note)),
      ...(advisorUsage ? { onUsage: advisorUsage } : {}),
    })
    deps.advisorRuntime = advisorRuntime
  }

  // magic keywords（ultrathink/orchestrate/workflowz）：CLI chat 与 ACP（共用
  // print 通道）的用户消息同样触发隐藏指令注入——与 Web chat 路由同口径。
  for (const notice of buildMagicKeywordNotices(message, {
    tools: agentConfig.tools,
    config: config.magicKeywords,
    workflowList: BUILTIN_WORKFLOWS.map((w) => ({
      name: w.meta.name,
      description: w.meta.description,
    })),
  })) {
    injectSteering(state, notice.content)
  }

  // P2-4：ACP abort 真中止——把外部信号桥接到该 run 的 abortController。
  // abortAgent 会使 loop 在 turn/流边界 unwind，runAgent 随即结束。
  // 监听器必须在 run 终结处摘除：{ once: true } 只在「真的触发 abort」时
  // 自动摘除——正常完成的 run（绝大多数）从不触发 abort，闭包捕获整个
  // agent state，经 ACP 的 currentAbort（持有上一个 controller）钉住到
  // 下一次请求才释放（同型：executor/bash/permission checker 口径）。
  const onAbort = (): void => {
    abortAgent(state)
  }
  if (opts.abortSignal) {
    if (opts.abortSignal.aborted) {
      throw new Error('已中止')
    }
    opts.abortSignal.addEventListener('abort', onAbort, { once: true })
  }

  try {
    const events: AgentEvent[] = []
    for await (const event of runAgent(state, [{ _tag: 'text', text: message }], deps)) {
      events.push(event)
      opts.onEvent?.(event)
    }

    // P2-4：中止后如实报错（ACP 客户端收到 error 响应，而非谎报 ok 的完成结果）。
    if (opts.abortSignal?.aborted) {
      throw new Error('已中止')
    }

    // 终态错误（unexpected，含预算中止）必须反馈给用户而非静默返回半截文本——
    // 抛出后 dispatch 打印 message 并以非零码退出（预算超支中止等硬性护栏由此可见）。
    const terminal = events.find((e) => e._tag === 'error' && e.error._tag === 'unexpected')
    if (terminal && terminal._tag === 'error' && terminal.error._tag === 'unexpected') {
      throw new Error(terminal.error.message)
    }

    return collectAssistantText(events)
  } finally {
    opts.abortSignal?.removeEventListener('abort', onAbort)
    // 有界等待 in-flight 提取落盘（短命进程退出前的最后机会；失败静默）。
    await memoryBackend?.flushExtraction().catch(() => {})
    advisorRuntime?.dispose()
  }
}

export type { PrintOptions }
export { runPrintMode }
