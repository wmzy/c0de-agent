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
import type { ToolResult } from '../shared/types/tool.js'
import { errorMessage } from '../shared/utils/string.js'
import { splitToolSchemas } from '../tools/resolver.js'
import { createAgent } from './agent.js'
import { calibrateEstimate, createTokenBudget, estimateBudget } from './context.js'
import { discoverContextFiles, EMPTY_CONTEXT_FILES } from './context-files.js'
import { getLogger } from './logger.js'
import { compactContext, runCompactionIfNeeded } from './loop/compaction.js'
import { createLoopGuard } from './loop/loop-guard.js'
import { persistAssistantAndTools } from './loop/persist.js'
import { manageSegment, servedRoute } from './loop/segment.js'
import {
  collectStreamChunks,
  isParseErrorInput,
  type StreamCollectResult,
} from './loop/stream-collect.js'
import { processTodoTags } from './loop/todo.js'
import { containsKeyword, resolveMagicReasoningEffort } from './magic-keywords.js'
import { DEFAULT_EDIT_MODE, getToolMetrics, selectBestMode } from './metrics.js'
import {
  buildDynamicPrompt,
  createPromptRegistry,
  registerPromptSection,
} from './prompt-registry.js'
import { scrubSecrets } from './redact.js'
import type { ModelSkill } from './skills.js'
import { drainSteering, injectSteering } from './steering.js'
import type { CollectedToolCall } from './tool-exec.js'
import type { AgentDependencies, ContextFileBundle } from './types.js'

export { compactContext } from './loop/compaction.js'
export { runSubAgent, runSubAgents } from './loop/subagent.js'

const logger = getLogger('core.loop')

type LoopDeps = AgentDependencies & {
  chatStream?: typeof llmChatStream
  readonly _subagentYieldCollector?: (data: unknown) => void
  readonly _subagentEventSink?: (event: AgentEvent) => void
  readonly _subagentDepth?: number
  readonly budgetPause?: boolean
  readonly budgetAbort?: boolean
  readonly skills?: ModelSkill[]
}

export type { LoopDeps }

const FALLBACK_CONTEXT_WINDOW = 32_000

const effectiveContextWindowCache = new WeakMap<AgentState, number>()

const budgetWarnedStates = new WeakSet<AgentState>()

function scrubRequestSecrets(request: ChatRequest): ChatRequest {
  let hits = 0
  const kinds = new Set<string>()
  const scrubText = (text: string): string => {
    const res = scrubSecrets(text)
    if (res.found.length > 0) {
      hits += res.found.length
      for (const kind of res.found) kinds.add(kind)
    }
    return res.text
  }
  const messages = request.messages.map((msg) => {
    if (typeof msg.content === 'string') {
      return { ...msg, content: scrubText(msg.content) }
    }
    const parts = msg.content.map((part) =>
      part.type === 'text' ? { ...part, text: scrubText(part.text) } : part,
    )
    const toolCalls = msg.toolCalls?.map((tc) => ({
      ...tc,
      arguments: scrubText(tc.arguments),
    }))
    return {
      ...msg,
      content: parts,
      ...(toolCalls ? { toolCalls } : {}),
    }
  })
  const system = request.system !== undefined ? scrubText(request.system) : undefined
  if (hits > 0) {
    logger.warn(
      `[redact] 已在发往 provider 前脱敏 ${hits} 处密钥（${[...kinds].sort().join(', ')}）`,
    )
  }
  return {
    ...request,
    messages,
    ...(system !== undefined ? { system } : {}),
  }
}

function resolveEffectiveContextWindow(
  state: AgentState,
  raw: number | undefined,
  inputTokens: number,
  provider: string,
  model: string,
): number {
  if (typeof raw === 'number' && raw > 0) {
    effectiveContextWindowCache.set(state, raw)
    return raw
  }
  const cached = effectiveContextWindowCache.get(state)
  if (cached !== undefined) return cached
  const estimated = Math.max(inputTokens * 2, FALLBACK_CONTEXT_WINDOW)
  logger.warn(
    `[loop] provider "${provider}" / model "${model}" 未声明 contextWindow，` +
      `使用保守估算值 ${estimated}（基于本轮 input token）。压缩阈值可能不准——` +
      `建议在 provider 配置中声明 contextWindow。`,
  )
  effectiveContextWindowCache.set(state, estimated)
  return estimated
}

async function waitForResume(state: AgentState): Promise<void> {
  const signal = state.abortController.signal
  while (!signal.aborted) {
    await sleep(100)
    if (state.status._tag !== 'paused') return
  }
}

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
    await markBudgetPause(deps.db, state.session.id, opts.markReason).catch(() => {})
  }
  await waitForResume(state)
  return state.status._tag === 'running'
}

async function* budgetGuard(
  state: AgentState,
  deps: LoopDeps,
): AsyncGenerator<AgentEvent, { stop: boolean }> {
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
      budgetWarnedStates.add(state)
      logger.warn(`[usage] 预算金额口径低估告警：${warnings.join('；')}`)
    }
  } catch (err) {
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
  let overflowRecoveries = 0
  const loopGuard = createLoopGuard({ threshold: 5 })
  state.compactionDeadEnd = false

  for (let turn = 0; turn < maxTurns; turn++) {
    if (state.abortController.signal.aborted) {
      yield { _tag: 'error', error: { _tag: 'aborted' } }
      return
    }

    if (state.status._tag === 'paused') {
      const resumed = yield* pauseAndWait(state, deps)
      if (!resumed) return
    }

    const guard = yield* budgetGuard(state, deps)
    if (guard.stop) return

    state.status = { _tag: 'running', turnCount: turn }

    const steering = drainSteering(state)

    const { entries, snapshots } = await getSessionContext(deps.db, state.session.id, deps.cwd)
    let chatMessages = entriesToChatMessages(entries, snapshots)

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

    let contextFiles: ContextFileBundle = EMPTY_CONTEXT_FILES
    try {
      contextFiles = discoverContextFiles(deps.cwd, {
        enabled: deps.config.contextFiles?.enabled,
        extra: deps.config.contextFiles?.extra,
      })
      if (deps._subagentDepth !== undefined) {
        contextFiles = { ...contextFiles, files: contextFiles.files.filter((f) => f.forSubagents) }
      }
    } catch {}
    const { exposed: exposedTools, discoverable: hiddenTools } = splitToolSchemas(
      state.tools,
      state.loadedTools ?? [],
    )
    const promptCtx = {
      tools: exposedTools,
      discoverableTools: hiddenTools.map((tool) => ({
        name: tool.name,
        description: tool.description,
      })),
      config: state.config,
      projectInfo: detectProjectInfo(deps.cwd),
      skills: deps.skills ?? [],
      contextFiles,
      memoryContext: deps.loadMemoryContext
        ? ((await deps.loadMemoryContext(deps.cwd)) ?? undefined)
        : undefined,
      cwd: deps.cwd,
      projectTrusted: await resolveCwdProjectTrusted(deps.db, deps.cwd),
      sessionMode: deps.sessionMode?.() ?? 'normal',
    }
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
        } catch {}
      }
    }
    const modeHint = state.toolModeHint
    const baseReg = deps.promptRegistry
      ? { sections: new Map(deps.promptRegistry.sections) }
      : createPromptRegistry()
    if (state.config.agentRolePrompt) {
      registerPromptSection(baseReg, {
        id: 'role',
        content: state.config.agentRolePrompt,
        priority: 0,
      })
    }
    const systemPrompt =
      (state.config.systemPrompt ?? buildDynamicPrompt(baseReg, promptCtx)) + modeHint

    const tools: ChatTool[] = exposedTools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))

    const providerConfig = deps.config.providers.find((p) => p.name === state.config.provider)
    let lastUserText = ''
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      const m = chatMessages[i]
      if (m?.role !== 'user') continue
      lastUserText =
        typeof m.content === 'string'
          ? m.content
          : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('')
      break
    }
    const kwConfig = deps.config.magicKeywords
    const reasoningEffort: ChatRequest['reasoningEffort'] =
      state.config.reasoningEffort ??
      resolveMagicReasoningEffort(lastUserText, kwConfig) ??
      (kwConfig?.enabled !== false &&
      kwConfig?.ultrathink !== false &&
      containsKeyword(lastUserText, 'ultrathink')
        ? 'high'
        : undefined)
    let supportsThinking = false
    try {
      supportsThinking = resolveRoute(deps.llmRegistry, state.config.provider, state.config.model)
        .capabilities.supportsThinking
    } catch {}
    const reasoningParam =
      providerConfig?.compat?.reasoningParam ??
      providerConfig?.reasoningParam ??
      (supportsThinking ? 'reasoning_effort' : 'none')

    let request: ChatRequest = {
      model: state.config.model,
      messages: chatMessages,
      tools: tools.length > 0 ? tools : undefined,
      stream: true,
      system: systemPrompt,
      ...(state.config.maxTokens !== undefined ? { maxTokens: state.config.maxTokens } : {}),
      ...(state.config.temperature !== undefined ? { temperature: state.config.temperature } : {}),
      ...(providerConfig?.promptCacheKey === true ? { promptCacheKey: state.session.id } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort, reasoningParam } : {}),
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

    request = scrubRequestSecrets(request)

    const requestStartTime = Date.now()

    const collected: StreamCollectResult = yield* collectStreamChunks(
      state,
      deps,
      streamFn,
      request,
      overflowRecoveries,
    )
    overflowRecoveries = collected.overflowRecoveries
    if (collected.overflowRecovered) continue
    if (collected.ruleInterruption) {
      injectSteering(state, collected.ruleInterruption.injection)
      yield {
        _tag: 'stream_discarded',
        ruleName: collected.ruleInterruption.ruleName,
        reason: 'Stream rule matched; output discarded and retried with rule injected',
      }
      continue
    }
    if (collected.fatalError) return

    if (deps.hookRunner) {
      await deps.hookRunner.fireHooks('provider:after', { request, chunks: collected.chunks })
    }

    const totalLatency = Date.now() - requestStartTime
    let contextWindow: number | undefined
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
          ...(capabilities.cacheReadCostPer1kInput !== undefined
            ? { cacheReadCostPer1kInput: capabilities.cacheReadCostPer1kInput }
            : {}),
        },
        { inputTokens, outputTokens, cacheReadTokens: collected.usage?.cacheRead ?? 0 },
      )
    } catch {}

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
      const reserveTokens = deps.config.compaction.reserveTokens
      state.tokenBudget = createTokenBudget(
        effectiveWindow,
        reserveTokens > 0 ? { reserved: reserveTokens } : undefined,
      )
      state.tokenBudget.used = used
    }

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

    const validToolCalls = Array.from(collected.toolCalls.values()).filter(
      (c) => c.id.length > 0 && c.tool.length > 0,
    )

    const validCalls: CollectedToolCall[] = validToolCalls.filter(
      (tc) => !isParseErrorInput(tc.input),
    )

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

    const toolResults: Array<{ id: string; result: ToolResult }> = []
    for await (const ev of persistAssistantAndTools(state, deps, collected.text, validCalls)) {
      if (ev._tag === 'tool_call_end') toolResults.push({ id: ev.id, result: ev.result })
      yield ev
    }

    if (validCalls.length > 0) {
      const verdict = loopGuard.observe(validCalls, toolResults)
      if (verdict.action === 'steer') {
        injectSteering(state, verdict.message)
      } else if (verdict.action === 'stop') {
        const error = { _tag: 'unexpected' as const, message: verdict.message }
        yield { _tag: 'error', error }
        state.status = { _tag: 'stopped', reason: 'error', error }
        return
      }
    }

    yield* processTodoTags(state, collected.text.join(''))

    const latestMessages = await getMessages(deps.db, state.session.id)

    if (validToolCalls.length === 0) {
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
      deps.advisorRuntime?.onTurnEnd({
        sessionId: state.session.id,
        cwd: deps.cwd,
        messages: latestMessages,
        willContinue: false,
      })
      yield { _tag: 'done' }
      return
    }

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

    deps.advisorRuntime?.onTurnEnd({
      sessionId: state.session.id,
      cwd: deps.cwd,
      messages: latestMessages,
      willContinue: true,
    })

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
