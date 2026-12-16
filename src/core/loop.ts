import { costUsdForCall } from '../llm/model-catalog.js'
import { chatStream as llmChatStream } from '../llm/provider.js'
import { resolveRoute } from '../llm/registry.js'
import { detectProjectInfo } from '../project/detect.js'
import { resolveCwdProjectTrusted } from '../project/index.js'
import { entriesToChatMessages, getSessionContext } from '../session/context.js'
import { getMessages } from '../session/message.js'
import { markBudgetPause, updateSessionLastRun } from '../session/session.js'
import { estimateTokens } from '../session/token.js'
import { budgetOverageParts } from '../session/usage.js'
import { sleep } from '../shared/timer.js'
import type { AgentConfig, AgentEvent, AgentState } from '../shared/types/agent.js'
import type { ChatRequest, ChatTool } from '../shared/types/llm.js'
import type { Session } from '../shared/types/message.js'
import { errorMessage } from '../shared/utils/string.js'
import { createAgent } from './agent.js'
import { calibrateEstimate, createTokenBudget, estimateBudget } from './context.js'
import { discoverContextFiles, EMPTY_CONTEXT_FILES } from './context-files.js'
import { getLogger } from './logger.js'
import { compactContext, runCompactionIfNeeded } from './loop/compaction.js'
import { persistAssistantAndTools } from './loop/persist.js'
import { manageSegment, servedRoute } from './loop/segment.js'
import {
  collectStreamChunks,
  isParseErrorInput,
  type StreamCollectResult,
} from './loop/stream-collect.js'
import { processTodoTags } from './loop/todo.js'
import { DEFAULT_EDIT_MODE, getToolMetrics, selectBestMode } from './metrics.js'
import {
  buildDynamicPrompt,
  createPromptRegistry,
  registerPromptSection,
} from './prompt-registry.js'
import { drainSteering, injectSteering } from './steering.js'
import type { CollectedToolCall } from './tool-exec.js'
import type { AgentDependencies, ContextFileBundle } from './types.js'

export { compactContext } from './loop/compaction.js'
export { runSubAgent, runSubAgents } from './loop/subagent.js'

const logger = getLogger('core.loop')

type LoopDeps = AgentDependencies & {
  chatStream?: typeof llmChatStream
  /** 子 agent 运行时注入：yield 工具的结果收集器（透传到 ToolContext.collectYield）。 */
  readonly _subagentYieldCollector?: (data: unknown) => void
  /** 子 agent 运行时注入：事件回调，子 agent 的 subagent_start/end 事件推入此 sink，
   *  由父 agentLoop 缓冲后在工具执行后 yield 出去（spec §4.5 step 7）。 */
  readonly _subagentEventSink?: (event: AgentEvent) => void
  /** 当前递归深度（0=顶层主 agent）。用于 maxRecursion 控制（spec §4.5 step 4）。 */
  readonly _subagentDepth?: number
  /** P3 成本护栏：Web 会话「启用预算检查」的门禁。具体 pause/abort 由
   *  budgetOverageParts 按超支轴配置动作判定（abort > pause），此处仅表启用。
   *  由 chat 路由按 usage 任一轴动作为 'pause'/'abort' 注入。 */
  readonly budgetPause?: boolean
  /** 预算护栏的 CLI 变体：无恢复 UI，超支时**中止 run**并产出 error（而非暂停挂起）。
   *  由 CLI deps 组装（buildAgentDeps）按 usage 动作注入，替代 budgetPause（恒 abort）。 */
  readonly budgetAbort?: boolean
  /** 已发现技能名列表（src/core/skills.ts discoverSkills）→ PromptContext.skills →
   *  system prompt ## Loaded Skills 段。宿主（CLI/Web 各通道）注入；未注入时为空。 */
  readonly skills?: string[]
}

export type { LoopDeps }

/** provider 未声明 contextWindow 时回填的保守下限（避免估计过大不压缩、过小过度压缩）。 */
const FALLBACK_CONTEXT_WINDOW = 32_000

/** 每个 agent 已解析的有效 contextWindow 缓存（真实值或保守估计）。
 *  避免每轮重复解析/告警，并防止估计值随每轮 input token 抖动导致预算基准漂移。 */
const effectiveContextWindowCache = new WeakMap<AgentState, number>()

/** 已记录「金额口径低估」告警的 agent（每 run 至多记一次，防逐轮刷屏）。 */
const budgetWarnedStates = new WeakSet<AgentState>()

/**
 * 解析本轮有效 contextWindow，确保 shouldCompact 始终有合理基准：
 *  - provider 已声明（capabilities.contextWindow 为正数）→ 原样采用，不改变正常配置行为。
 *  - 缺失（provider 未注册 / 模型未知 / 未声明 contextWindow）→ 以本轮真实 input token
 *    为下限回填保守估计 max(inputTokens × 2, FALLBACK_CONTEXT_WINDOW)，并在首次回填时
 *    logger.warn 告警（非致命——provider 未配置 contextWindow 不是致命错误）。
 *
 * 结果按 agent 缓存：首轮回填后后续轮次复用同一估计值，告警仅触发一次，
 * 使 contextWindow 缺失时不再静默退化压缩阈值。
 */
function resolveEffectiveContextWindow(
  state: AgentState,
  raw: number | undefined,
  inputTokens: number,
  provider: string,
  model: string,
): number {
  // provider 已声明有效 contextWindow → 直接采用并缓存
  if (typeof raw === 'number' && raw > 0) {
    effectiveContextWindowCache.set(state, raw)
    return raw
  }
  // 已缓存（首轮已回填的估计值）→ 复用，避免重复告警与基准抖动
  const cached = effectiveContextWindowCache.get(state)
  if (cached !== undefined) return cached
  // 缺失：以本轮真实 input token 作下限回填保守估计
  const estimated = Math.max(inputTokens * 2, FALLBACK_CONTEXT_WINDOW)
  logger.warn(
    `[loop] provider "${provider}" / model "${model}" 未声明 contextWindow，` +
      `使用保守估算值 ${estimated}（基于本轮 input token）。压缩阈值可能不准——` +
      `建议在 provider 配置中声明 contextWindow。`,
  )
  effectiveContextWindowCache.set(state, estimated)
  return estimated
}

/**
 * 等待 resume（或 abort）。暂停态只由 status 表达，但 abort 路径不止一条：
 * `abortAgent` 会同时置 stopped，而父→子 abort 联动等 signal-only 路径不会——
 * 只查 status 会让暂停中的 run 在 100ms 空转里永久等待（run 槽位不释放、父 run
 * 的工具批次永不返回、会话 409 RUN_ACTIVE 锁死）。故 signal 中止同样结束等待，
 * 由调用方按「仍是 paused」判定为中止退出。
 */
async function waitForResume(state: AgentState): Promise<void> {
  const signal = state.abortController.signal
  while (!signal.aborted) {
    await sleep(100)
    if (state.status._tag !== 'paused') return
  }
}

/**
 * 暂停点公共序列（用户暂停与预算超支暂停共用）：
 * yield status_change(paused) → 持久化 lastRun（供热更新/重启后恢复）→
 * 可选落盘暂停原因（P2-3 预算暂停标记）→ 阻塞等待 resume → 判定等待期间是否被中止。
 * 返回 false=已被中止，调用方必须结束本 run——继续往下会把状态复位成 running
 * 并再发一次 LLM 请求，已中止的 run 复活成「运行中」。
 * 中止路径不止一条：abortAgent 会同时置 stopped，而父→子 abort 联动等
 * signal-only 路径不会（见 waitForResume）——「仍是 paused」同样按中止退出。
 */
async function* pauseAndWait(
  state: AgentState,
  deps: LoopDeps,
  opts: { markReason?: string } = {},
): AsyncGenerator<AgentEvent, boolean> {
  yield { _tag: 'status_change', status: state.status }
  await updateSessionLastRun(deps.db, state.session.id, {
    status: 'paused',
    agentName: state.config.agentName,
    provider: state.config.provider,
    model: state.config.model,
    startedAt: state.lastRunStartedAt ?? Date.now(),
  }).catch(() => {})
  if (opts.markReason !== undefined) {
    // P2-3：暂停原因落盘——热更新/重启后 run 重建，消费此标记还原
    // budgetPauseTriggered，避免同一超支原因二次暂停打断用户。
    await markBudgetPause(deps.db, state.session.id, opts.markReason).catch(() => {})
  }
  await waitForResume(state)
  // 本函数无先验收窄，state.status 即 AgentStatus（原调用点的 as 断言是
  // 为绕开 if (paused) 收窄在 await 后仍生效导致的「无交集」比较错误）。
  return state.status._tag === 'running'
}

/**
 * 预算护栏（agentLoop 每轮 LLM 请求前的检查块）：
 * 金额 + token 双口径（token 兜底价格未知的自建网关/未登记模型），每 run 至多
 * 触发一次（budgetPauseTriggered），恢复后用户已知情继续。deps.budgetPause 由
 * Web 路由按配置注入；deps.budgetAbort 由 CLI 组装注入（无恢复 UI，超支中止
 * 而非暂停挂起）。
 * 顶层 agent：超支 → 暂停（Web，可恢复）/ 中止（CLI，产出 error）。
 * 子 agent：无恢复 UI，超支 → 提前中止自身（把超支作为错误回报父 agent，父
 *   run 下一轮检查将暂停）——收紧子 agent 单轮内 fan-out 的超支粒度。
 * 事件（error/status_change）经 yield 透传给 agentLoop 消费方；返回
 * { stop: true } 表示调用方必须立即结束本 run（yield 顺序与原内联实现逐事件一致）。
 */
async function* budgetGuard(
  state: AgentState,
  deps: LoopDeps,
): AsyncGenerator<AgentEvent, { stop: boolean }> {
  // 「中止本轮」共用序列：置 stopped(error) → yield error → 通知调用方结束 run。
  // 超支中止（CLI abort / Web abort 动作）、子 agent 超支中止、账本查询失败
  // fail-closed 三处逐字相同，收敛于此。
  const stopWithError = function* (reason: string): Generator<AgentEvent, { stop: boolean }> {
    state.status = {
      _tag: 'stopped',
      reason: 'error',
      error: { _tag: 'unexpected', message: reason },
    }
    yield { _tag: 'error', error: { _tag: 'unexpected', message: reason } }
    return { stop: true }
  }
  if (!(deps.budgetPause === true || deps.budgetAbort === true) || state.budgetPauseTriggered) {
    return { stop: false }
  }
  try {
    const { parts, action, warnings } = await budgetOverageParts(
      deps.db,
      deps.config.usage,
      state.session.projectId,
    )
    if (parts.length > 0) {
      state.budgetPauseTriggered = true
      const reason = `月度预算超支（${parts.join('；')}）${
        warnings.length > 0 ? `；注意：${warnings.join('；')}` : ''
      }`
      if (deps._subagentDepth === undefined) {
        // CLI（budgetAbort）恒中止；Web 按超支轴配置动作判定（abort > pause）。
        if (deps.budgetAbort === true || action === 'abort') {
          return yield* stopWithError(reason)
        }
        state.status = { _tag: 'paused', pauseReason: reason }
        const resumed = yield* pauseAndWait(state, deps, { markReason: reason })
        if (!resumed) return { stop: true }
      } else {
        return yield* stopWithError(reason)
      }
    } else if (warnings.length > 0 && !budgetWarnedStates.has(state)) {
      // P2-2：未超支但金额口径不可靠（价格未知调用无 token 兜底）——每 run
      // 记日志一次，不阻断。用户主动看日志即可发现「预算未真正兜底」。
      budgetWarnedStates.add(state)
      logger.warn(`[usage] 预算金额口径低估告警：${warnings.join('；')}`)
    }
  } catch (err) {
    // 账本查询失败：记录告警。'warn'/'pause' 路径 fail-open（可用性优先）；
    // 'abort' 路径（用户显式要求硬封顶）保守 fail-closed——账本不可用即无法
    // 保证「绝不超限」，宁可本轮中止并明示，而非静默放行继续烧钱。
    logger.error(`[usage] 预算护栏账本查询失败：${errorMessage(err)}`)
    const abortSeverity =
      deps.config.usage.budgetAction === 'abort' || deps.config.usage.tokenBudgetAction === 'abort'
    if (abortSeverity) {
      return yield* stopWithError(
        '月度预算账本查询失败且预算动作为 abort（硬封顶）：无法确认是否超支，出于安全中止本轮',
      )
    }
  }
  return { stop: false }
}

export async function* agentLoop(state: AgentState, deps: LoopDeps): AsyncGenerator<AgentEvent> {
  const maxTurns = state.config.maxTurns ?? 50
  const streamFn = deps.chatStream ?? llmChatStream
  // 响应式溢出恢复：context-overflow 时压缩后重试，最多 1 次（防无限循环）
  let overflowCompacted = false
  // 新一轮用户输入：重置压缩死锁标记（新消息改变上下文，压缩或许能再次生效）
  state.compactionDeadEnd = false

  for (let turn = 0; turn < maxTurns; turn++) {
    if (state.abortController.signal.aborted) {
      yield { _tag: 'error', error: { _tag: 'aborted' } }
      return
    }

    if (state.status._tag === 'paused') {
      // 暂停点：上一轮原子操作（工具执行批次）已完成。
      // 持久化 paused 状态供热更新/重启后恢复，随后阻塞等待 resume
      // （共享序列见 pauseAndWait）。
      const resumed = yield* pauseAndWait(state, deps)
      if (!resumed) return
    }

    const guard = yield* budgetGuard(state, deps)
    if (guard.stop) return

    state.status = { _tag: 'running', turnCount: turn }

    const steering = drainSteering(state)

    const { entries, snapshots } = await getSessionContext(deps.db, state.session.id, deps.cwd)
    let chatMessages = entriesToChatMessages(entries, snapshots)

    // steering 消息必须插入到最后一条 user 消息之前（而非末尾 push），
    // 使 notice 在相关 user 消息的同一 turn 生效。
    // 参考 oh-my-pi magic-keyword fix：末尾 system 消息会被模型忽略。
    // 所有 steering 的插入位置相同（最后一条 user 消息之前），扫描一次即可；
    // 批量 splice 保持 steering 原有顺序。
    let lastUserIdx = -1
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      if (chatMessages[i]?.role === 'user') {
        lastUserIdx = i
        break
      }
    }
    const steeringMessages = steering.map((s) => ({ role: 'system' as const, content: s }))
    if (lastUserIdx >= 0) {
      chatMessages.splice(lastUserIdx, 0, ...steeringMessages)
    } else {
      chatMessages.push(...steeringMessages)
    }

    if (deps.hookRunner) {
      const hookResult = await deps.hookRunner.runHooks('message:before', {
        messages: chatMessages,
      })
      if (hookResult === false) {
        yield {
          _tag: 'error',
          error: { _tag: 'unexpected', message: 'Aborted by message:before hook' },
        }
        return
      }
      chatMessages = hookResult.messages
    }

    // 仓库上下文文件（AGENTS.md/CLAUDE.md/.cursor rules 等，恒注入）：主 agent
    // 全量；子 agent 剔除 AGENTS.md/CLAUDE.md 层级文件（omp 口径——assignment
    // 自带上下文，省 token），保留 cursor/copilot/cline 等来源。
    let contextFiles: ContextFileBundle = EMPTY_CONTEXT_FILES
    try {
      contextFiles = discoverContextFiles(deps.cwd, {
        enabled: deps.config.contextFiles?.enabled,
        extra: deps.config.contextFiles?.extra,
      })
      if (deps._subagentDepth !== undefined) {
        contextFiles = { ...contextFiles, files: contextFiles.files.filter((f) => f.forSubagents) }
      }
    } catch {
      // best-effort 层：发现失败不阻断 prompt 组装
    }
    const promptCtx = {
      tools: state.tools,
      config: state.config,
      projectInfo: detectProjectInfo(deps.cwd),
      skills: deps.skills ?? [],
      contextFiles,
      // 跨会话项目决策记忆：宿主注入 loader 时每轮读取（backend 内部有缓存，
      // 不必每轮重读磁盘全部内容）。
      memoryContext: deps.loadMemoryContext
        ? ((await deps.loadMemoryContext(deps.cwd)) ?? undefined)
        : undefined,
      cwd: deps.cwd,
      // 项目级提示词覆写（.c0de/prompts/*.md）仅信任项目加载——与插件/工作流
      // 门禁同口径（prompt 文本随 git clone 传播、直接引导模型行为）。
      projectTrusted: await resolveCwdProjectTrusted(deps.db, deps.cwd),
    }
    // spec §16.5：edit 工具模式偏好。每 run 只解析一次（state.toolModeHint 缓存）：
    // 提示追加在 system prompt 末尾，逐轮随成功率翻转会让整段对话的 prompt
    // 前缀缓存失效；配置/指标变化在下一个 run 生效。
    if (state.toolModeHint === undefined) {
      state.toolModeHint = ''
      if (deps.config.toolMetrics.enabled && state.tools.some((t) => t.name === 'edit')) {
        try {
          const ms = await getToolMetrics(deps.db, state.config.model, 'edit')
          const best = selectBestMode(ms, DEFAULT_EDIT_MODE, {
            threshold: deps.config.toolMetrics.threshold,
            minSamples: deps.config.toolMetrics.minSamples,
          })
          if (best !== DEFAULT_EDIT_MODE) {
            state.toolModeHint = `\n\n# Tool-mode preference\nFor the \`edit\` tool prefer the \`${best}\` mode (content-hash-anchored patch) — your historical success rate is highest with it for this model.`
          }
        } catch {
          // metrics 查询失败非致命，跳过偏好注入
        }
      }
    }
    const modeHint = state.toolModeHint
    // primary agent 的 role prompt 覆盖 role section（保留工具/项目等动态段）。
    // 仅当未走 config.systemPrompt 整段替换时生效。
    const baseReg = deps.promptRegistry ?? createPromptRegistry()
    if (state.config.agentRolePrompt) {
      registerPromptSection(baseReg, {
        id: 'role',
        content: state.config.agentRolePrompt,
        priority: 0,
      })
    }
    const systemPrompt =
      (state.config.systemPrompt ?? buildDynamicPrompt(baseReg, promptCtx)) + modeHint

    const tools: ChatTool[] = state.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))

    let request: ChatRequest = {
      model: state.config.model,
      messages: chatMessages,
      tools: tools.length > 0 ? tools : undefined,
      stream: true,
      system: systemPrompt,
      ...(state.config.maxTokens !== undefined ? { maxTokens: state.config.maxTokens } : {}),
      ...(state.config.temperature !== undefined ? { temperature: state.config.temperature } : {}),
    }

    if (deps.hookRunner) {
      const hookResult = await deps.hookRunner.runHooks('provider:before', { request })
      if (hookResult === false) {
        yield {
          _tag: 'error',
          error: { _tag: 'unexpected', message: 'Aborted by provider:before hook' },
        }
        return
      }
      request = hookResult.request
    }

    const requestStartTime = Date.now()

    // —— 流式收集 LLM 输出（透传 text_delta/thinking/usage/error，内部处理溢出恢复）——
    const collected: StreamCollectResult = yield* collectStreamChunks(
      state,
      deps,
      streamFn,
      request,
      overflowCompacted,
    )
    overflowCompacted = collected.overflowCompacted
    // 溢出恢复成功 → 压缩历史后重试本轮（collectStreamChunks 已 reload messages）
    if (collected.overflowRecovered) continue
    // TTSR 流规则命中 → 丢弃本轮输出（不持久化 assistant/tool）、注入规则、
    // 通知前端撤回已渲染增量，从同点重试。命中规则自身的 repeat 门控
    //（once/turn-gap）保证不会无限循环；turn 配额照常递减作为硬护栏。
    if (collected.ruleInterruption) {
      injectSteering(state, collected.ruleInterruption.injection)
      yield {
        _tag: 'stream_discarded',
        ruleName: collected.ruleInterruption.ruleName,
        reason: 'Stream rule matched; output discarded and retried with rule injected',
      }
      continue
    }
    // 致命错误（abort / provider 抛错）→ collectStreamChunks 已 yield error 并设状态，直接终止
    if (collected.fatalError) return

    if (deps.hookRunner) {
      await deps.hookRunner.fireHooks('provider:after', { request, chunks: collected.chunks })
    }

    const totalLatency = Date.now() - requestStartTime
    let contextWindow: number | undefined
    // H2：价格未知时 cost=null（聚合按 $0 计 + 显式计数），不再静默记 0。
    // 价目优先级：用户配置价目（costPer1k* > 0）不变；未配置时回退打包目录
    // MODEL_CATALOG（scripts/gen-models.mjs 生成，见 llm/model-catalog.ts）——
    // 未登记模型不再恒 $0。仍未知（目录也无此模型）：provider 未注册/解析
    // 失败，或两处均未声明价格。
    // 成本按实际服务路由定价（回退目标的价目可能不同）；上下文窗口仍按会话
    // 请求的模型——token 预算是「这个会话的模型」的口径。
    const served = servedRoute(collected.usage, state.config)
    let computedCost: number | null = null
    try {
      contextWindow = resolveRoute(deps.llmRegistry, state.config.provider, state.config.model)
        .capabilities.contextWindow
      const { route, capabilities } = resolveRoute(deps.llmRegistry, served.provider, served.model)
      const inputTokens = collected.usage?.inputTokens ?? 0
      const outputTokens = collected.usage?.outputTokens ?? 0
      computedCost = costUsdForCall(
        { providerId: served.provider, baseURL: route.baseURL },
        served.model,
        {
          costPer1kInput: capabilities.costPer1kInput,
          costPer1kOutput: capabilities.costPer1kOutput,
        },
        { inputTokens, outputTokens },
      )
    } catch {
      // provider 未注册：保留 contextWindow=undefined、cost=null
    }

    // —— contextWindow 兜底 + token 预算同步 ——
    // provider 未声明 contextWindow 时回填保守估计（见 resolveEffectiveContextWindow），
    // 并把 token 预算同步到真实/估计 contextWindow（总数变化时重算，保留 used），
    // 使后续 shouldCompact 判断有合理基准，避免压缩阈值静默退化。
    const effectiveWindow = resolveEffectiveContextWindow(
      state,
      contextWindow,
      collected.usage?.inputTokens ?? 0,
      state.config.provider,
      state.config.model,
    )
    contextWindow = effectiveWindow
    if (state.tokenBudget.total !== effectiveWindow) {
      const used = state.tokenBudget.used
      state.tokenBudget = createTokenBudget(effectiveWindow)
      state.tokenBudget.used = used
    }

    // —— 段管理：判断段边界 + 构造 LLMCall + 持久化 ——
    await manageSegment(
      state,
      deps,
      systemPrompt,
      tools,
      requestStartTime,
      totalLatency,
      collected.usage,
      collected.text,
      collected.thinking,
      collected.truncated,
      collected.firstTokenTime,
      contextWindow,
      computedCost,
    )
    yield { _tag: 'llm_detail' }

    if (collected.hadError) {
      state.status = { _tag: 'stopped', reason: 'error' }
      return
    }

    // 过滤掉无效 tool call（id 或工具名为空）。部分输出不规范的 provider
    // 会把单个 tool call 的 arguments 流式片段拆成多个独立 delta，每片
    // id/name 为空——这些碎片无法执行，且其空 id 在下一轮发回 provider 时
    // 触发 "invalid tool_call_id"。这里在持久化/执行前将其丢弃。
    const validToolCalls = Array.from(collected.toolCalls.values()).filter(
      (c) => c.id.length > 0 && c.tool.length > 0,
    )

    // 区分入参解析成功 / 失败的调用。解析失败（模型输出不完整 JSON，常见于流被截断）
    // 的调用对系统完全透明：不执行、不持久化、不发前端事件（见 persistAssistantAndTools），
    // 仅保留解析成功的调用供执行与持久化，避免 _raw/_parseError 容错标记泄漏。
    const validCalls: CollectedToolCall[] = validToolCalls.filter(
      (tc) => !isParseErrorInput(tc.input),
    )

    // —— 压缩退化监测（spec: degradation-monitor）——
    // 压缩成功后监测接下来若干轮 assistant 回复：连续产生空回复（无实质文本且
    // 无 tool_call）说明 agent 可能在"沉默退化"。仅发警告、不中断循环、不设
    // hadError；remaining 耗尽即清除监测器。有 tool_call 的轮次不算退化
    // （正常的工具调用轮次不是"沉默"）。参考 progress guard 的非致命 error 模式。
    const monitor = state.postCompactionMonitor
    if (monitor && monitor.remaining > 0) {
      const replyText = collected.text.join('').trim()
      const noMeaningfulOutput = replyText.length < 10 && validCalls.length === 0
      if (noMeaningfulOutput) {
        monitor.noTextStreak += 1
      }
      monitor.remaining -= 1
      if (monitor.noTextStreak >= 3) {
        yield {
          _tag: 'error',
          error: {
            _tag: 'unexpected',
            message:
              'Agent may be degraded after compaction (no meaningful output for 3 consecutive turns)',
          },
        }
      }
      if (monitor.remaining === 0) {
        state.postCompactionMonitor = undefined
      }
    }

    // —— 持久化 assistant + 执行工具 + 透传 tool_call/subagent 事件 ——
    yield* persistAssistantAndTools(state, deps, collected.text, validCalls)

    // —— 处理 assistant 文本中的 <todo:*> 标签 ——
    yield* processTodoTags(state, collected.text.join(''))

    if (validToolCalls.length === 0) {
      // finish_reason=length/content_filter 表示响应被截断或被内容过滤，而非正常说完。
      // 若当作 completed，被截断的半截回答会静默成功（用户看到"中断但无报错"）。
      if (collected.truncated !== null) {
        const message =
          collected.truncated === 'length'
            ? 'Response truncated: the model hit max_tokens before finishing (finish_reason=length)'
            : 'Response filtered by content policy (finish_reason=content_filter)'
        yield { _tag: 'error', error: { _tag: 'unexpected', message } }
        state.status = { _tag: 'stopped', reason: 'error', error: { _tag: 'unexpected', message } }
        return
      }
      state.status = { _tag: 'stopped', reason: 'completed' }
      yield { _tag: 'done' }
      return
    }

    const latestMessages = await getMessages(deps.db, state.session.id)
    // 校准估算系数：本轮真实 input token（system prompt + 工具描述 + 消息序列全口径）
    // 反算 estimateTokens 的系统性系数，反哺 used/fitToBudget 的裁剪与压缩判断。
    if (collected.usage && collected.usage.inputTokens > 0) {
      const estimatedRequest =
        estimateTokens(systemPrompt) +
        tools.reduce((sum, t) => sum + estimateTokens(JSON.stringify(t)), 0) +
        estimateTokens(JSON.stringify(chatMessages))
      state.calibrationFactor = calibrateEstimate(
        state.calibrationFactor,
        estimatedRequest,
        collected.usage.inputTokens,
      )
    }
    state.tokenBudget.used = estimateBudget(latestMessages, state.calibrationFactor)
    state.messages = latestMessages

    // Advisor 影子审查（fire-and-forget）：本轮工具批次已持久化、即将进入下一
    // 轮——把全量消息交给 advisor（其内部 diff 增量），不阻塞主循环；note 经
    // 注入回调在下一 turn 边界合入（与用户 steer 同通道）。完成轮（无工具调用
    // 直接 done）不审——最终产出由用户直接消费。
    deps.advisorRuntime?.onTurnEnd({
      sessionId: state.session.id,
      cwd: deps.cwd,
      messages: latestMessages,
      willContinue: true,
    })

    // —— 轮末压缩（turn-end 自动压缩 + mid-turn 压缩）——
    yield* runCompactionIfNeeded(state, deps, latestMessages)
  }

  yield {
    _tag: 'error',
    error: { _tag: 'max_turns', maxTurns },
  }
  state.status = {
    _tag: 'stopped',
    reason: 'error',
    error: { _tag: 'max_turns', maxTurns },
  }
}

/**
 * 手动 /compact：组装一次性 agent 并执行 compactContext 流。
 *
 * Web 斜杠路由与 CLI chat 的 /compact 消费块共用（消费块迁移由后续波次完成）：
 * createAgent 产出的 state 仅用于携带 provider/model/plugins 构建 summarizer，
 * 不创建主 agent、不进入 LLM turn 循环（不把 /compact 当作 user 消息发给模型）。
 * config 的取值口径由调用方决定（Web：body.provider/model ?? 会话默认；
 * CLI：全局 defaultProvider/defaultModel；plugins 一律取 config.plugins.enabled）。
 *
 * 返回 compactContext 的事件 async iterable；事件渲染（SSE 透传 / 终端输出）
 * 留在调用方。压缩失败时 compactContext 抛错，由调用方决定如何呈现。
 */
export async function* runManualCompact(
  session: Session,
  config: { provider: string; model: string; plugins: string[] },
  deps: LoopDeps,
): AsyncGenerator<AgentEvent> {
  const agentConfig: AgentConfig = {
    provider: config.provider,
    model: config.model,
    tools: [],
    plugins: config.plugins,
    agentName: 'default',
  }
  const state = await createAgent(session, agentConfig, deps)
  yield* compactContext(state, deps)
}
