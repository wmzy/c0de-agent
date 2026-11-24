import { compactSession } from '../../session/compaction.js'
import { getMessages } from '../../session/message.js'
import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import type { Message } from '../../shared/types/message.js'
import { errorMessage } from '../../shared/utils/string.js'
import { createSummarizerWithFallback } from '../compact.js'
import { estimateBudget, shouldCompact } from '../context.js'
import { getLogger } from '../logger.js'
import type { LoopDeps } from '../loop.js'
import { createLlmUsageListener } from '../side-usage.js'

const logger = getLogger('core.compaction')

/**
 * 执行会话压缩并刷新 token 预算。
 *
 * 自动压缩（agentLoop 阈值触发）与手动 /compact 共用此逻辑：复用
 * createSummarizer + compactSession（session 层），压缩改写消息历史后标记下一段 trigger='compaction'。
 *
 * 成功时 yield 一条 text_delta 通知：手动 /compact 透传给用户；自动压缩由调用方
 * 静默消费。失败时抛错，由调用方决定是否记录（自动压缩非致命，仅 logger.warn）。
 */
export async function* compactContext(
  state: AgentState,
  deps: LoopDeps,
): AsyncGenerator<AgentEvent> {
  // summarizer 优先用 compactionModel 覆盖，否则回退当前会话 provider/model。
  // 回退链接线收敛到 createSummarizerWithFallback 单点（此前此处自持一份
  // buildFallbackChain + 条件展开骨架，与 core/compact 的单点并存即漂移）。
  const cm = state.compactionModel
  const provider = cm ? cm.provider : state.config.provider
  const model = cm ? cm.model : state.config.model
  // 摘要调用计入成本账本（与 budget 护栏同口径；此前的 usage chunk 被丢弃）。
  const onUsage = createLlmUsageListener({
    db: deps.db,
    sessionId: state.session.id,
    projectId: state.session.projectId ?? null,
    registry: deps.llmRegistry,
    domain: 'compaction',
  })
  const summarizer = createSummarizerWithFallback(deps.llmRegistry, deps.config, provider, model, {
    signal: state.abortController.signal,
    ...(onUsage ? { onUsage } : {}),
  })
  const result = await compactSession(deps.db, state.session.id, summarizer, {
    keepRecentTokens: deps.config.compaction.keepRecentTokens,
  })
  // 压缩改写了消息历史 → 标记下一轮强制开新段（段边界）
  state.pendingSegmentTrigger = 'compaction'
  state.tokenBudget.used = estimateBudget(
    await getMessages(deps.db, state.session.id),
    state.calibrationFactor,
  )
  yield {
    _tag: 'text_delta',
    text: result.compacted
      ? `Context compacted: ${result.compactedCount} messages summarized.`
      : 'Nothing to compact yet.',
  }
  // 压缩成功后分发事件（spec: plugin-hooks `session:compact`）：
  //  - session:compact hook（broadcast，插件可订阅；before=压缩条数，after=保留条数）
  //  - compaction_done AgentEvent（前端/UI 可观测，携带 summary/archiveId）
  // 仅在实际发生压缩时触发（nothing_to_compact 无 before/after 语义）。
  if (result.compacted) {
    if (deps.hookRunner) {
      await deps.hookRunner.fireHooks('session:compact', {
        before: result.compactedCount,
        after: result.keptCount,
      })
    }
    yield {
      _tag: 'compaction_done',
      summary: result.summary,
      archiveId: result.archiveId,
      compactedCount: result.compactedCount,
      keptCount: result.keptCount,
    }
    // 压缩成功后初始化退化监测器：监测接下来 5 轮 assistant 回复，
    // 若连续产生空回复（无实质文本且无 tool_call）则发出警告（不中断循环）。
    state.postCompactionMonitor = { remaining: 5, noTextStreak: 0 }
  }
}

/** 静默压缩消费骨架（turn-end / mid-turn 共用）：跑 compactContext，静默消费
 *  text_delta 通知、只把 compaction_done 透传给前端（上下文被改写，用户应被告知，
 *  可在归档面板查看原始内容，而非悄然失忆），结束后把压缩改写后的消息历史重载进
 *  内存视图。recoverFromOverflow 不复用此处：它连 compaction_done 也一并静默消费，
 *  且压缩/重载失败要整体回退 false 走原始错误路径，口径不同。 */
async function* silentCompact(state: AgentState, deps: LoopDeps): AsyncGenerator<AgentEvent> {
  for await (const ev of compactContext(state, deps)) {
    if (ev._tag === 'compaction_done') yield ev
  }
  // 压缩改写了消息历史 → 刷新内存视图，供下一轮上下文重建使用
  state.messages = await getMessages(deps.db, state.session.id)
}

/**
 * 响应式溢出恢复（reactive overflow compaction）：context-overflow 时压缩
 * 历史并刷新内存消息，使下一轮重建出更小的上下文。仅在 assistant 尚未开始
 * 输出（无 text delta、无 tool_call）时由调用方判定后调用。
 *
 * 成功返回 true（已压缩、已重载 messages，调用方 `continue` 重试本轮）；
 * 压缩失败返回 false，由调用方回退到原始错误处理（透传 error 并停止）。
 */
export async function recoverFromOverflow(state: AgentState, deps: LoopDeps): Promise<boolean> {
  try {
    for await (const _ev of compactContext(state, deps)) {
      // 静默消费压缩通知（与自动压缩一致，不透传给用户）
    }
    state.messages = await getMessages(deps.db, state.session.id)
    return true
  } catch (e) {
    logger.warn(`[overflow-recovery] compaction failed: ${errorMessage(e)}`)
    return false
  }
}

/** 轮末压缩：turn-end 自动压缩（含死锁检测）+ mid-turn 压缩，复用 compactContext。
 *
 *  - turn-end：shouldCompact 触发时静默压缩；压缩后仍超阈值（典型成因 keepRecentTokens
 *    本身已超 historyBudget）则标记死锁暂停后续自动压缩，并发出非致命警告（不中断循环）。
 *    死锁在下一轮用户输入（agentLoop 重入）时重置。
 *  - mid-turn：midTurnEnabled 单独 opt-in（默认关闭）时按 enabled:true 阈值静默压缩，
 *    复用 shouldCompact 逻辑但不发 error/warning，压缩后刷新内存消息视图。
 *  两者复用 silentCompact：静默消费 text_delta 通知、把 compaction_done 透传给前端，
 *  让用户在上下文被改写时得到提示（可在归档面板查看原始内容），并重载内存消息视图。 */
export async function* runCompactionIfNeeded(
  state: AgentState,
  deps: LoopDeps,
  latestMessages: Message[],
): AsyncGenerator<AgentEvent> {
  // 死锁时跳过自动压缩：上一轮压缩已证明无法释放足够空间，重试只会无限循环。
  if (
    !state.compactionDeadEnd &&
    shouldCompact(latestMessages, state.tokenBudget, deps.config.compaction)
  ) {
    // 自动压缩：复用 compactContext；失败非致命，仅记录警告不中断主循环。
    try {
      yield* silentCompact(state, deps)
      // 进度保护：compactContext 已重算 state.tokenBudget.used。若压缩后仍超阈值
      // （典型成因：keepRecentTokens 本身已超 historyBudget），压缩无法再释放足够
      // 空间 → 标记死锁暂停后续自动压缩，并发出非致命警告（不中断循环）。
      // 死锁在下一轮用户输入（agentLoop 重入）时重置。
      // silentCompact 已把压缩后的消息重载进 state.messages，死锁检测直接读它。
      if (shouldCompact(state.messages, state.tokenBudget, deps.config.compaction)) {
        state.compactionDeadEnd = true
        yield {
          _tag: 'error',
          error: {
            _tag: 'unexpected',
            message:
              'Compaction freed too little context to make progress (keepRecentTokens may exceed the threshold). Auto-compaction paused until the next user message.',
          },
        }
      }
    } catch (e) {
      logger.warn(`[compaction] failed: ${errorMessage(e)}`)
    }
  }

  // —— 中轮压缩（mid-run compaction）——
  // 单个 turn 内工具结果可能剧增 token（如长 bash 输出），在下一次 LLM 请求前
  // 按 midTurnEnabled 检查阈值并静默压缩。与上方 turn-end 自动压缩独立：
  // midTurnEnabled 是单独的 opt-in 闸门（默认关闭），以它为条件复用 shouldCompact
  // 的阈值逻辑（传入 enabled:true 使阈值判定不受 compaction.enabled 影响），
  // 便于在保留 turn-end 自动压缩行为的同时精确控制中轮压缩。
  // 此时 state.tokenBudget.used 已是最新值（上方已重算；若 turn-end 压缩已触发，
  // compactContext 内部也已重算），shouldCompact 只读取 budget，不依赖 messages。
  if (
    deps.config.compaction.midTurnEnabled === true &&
    !state.compactionDeadEnd &&
    shouldCompact(latestMessages, state.tokenBudget, {
      ...deps.config.compaction,
      enabled: true,
    })
  ) {
    // 中轮压缩静默执行：compactContext 内部已发 text_delta 通知，
    // 不再 yield error/warning（与 turn-end 自动压缩的进度保护语义不同）。
    try {
      yield* silentCompact(state, deps)
    } catch (e) {
      logger.warn(`[mid-turn-compaction] failed: ${errorMessage(e)}`)
    }
  }
}
