import { compactSession } from '../../session/compaction.js'
import { getMessages, updateEntryContent } from '../../session/message.js'
import {
  applyShakeRegions,
  collectShakeRegions,
  DEFAULT_SHAKE_CONFIG,
} from '../../session/shake.js'
import { estimateMessageTokens } from '../../session/token.js'
import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import type { Message } from '../../shared/types/message.js'
import { errorMessage } from '../../shared/utils/string.js'
import { createSummarizerWithFallback } from '../compact.js'
import { estimateBudget, shouldCompact } from '../context.js'
import { getLogger } from '../logger.js'
import type { LoopDeps } from '../loop.js'
import { resolveRoleModel } from '../model-roles.js'
import { createLlmUsageListener } from '../side-usage.js'

const logger = getLogger('core.compaction')

function resolveCompactionModel(
  state: Pick<AgentState, 'compactionModel' | 'config'>,
  config: Config,
): { provider: string; model: string } {
  if (state.compactionModel) return state.compactionModel
  return resolveRoleModel(config, 'smol', {
    provider: state.config.provider,
    model: state.config.model,
  })
}

export { resolveCompactionModel }

export async function* compactContext(
  state: AgentState,
  deps: LoopDeps,
): AsyncGenerator<AgentEvent> {
  const { provider, model } = resolveCompactionModel(state, deps.config)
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
    state.postCompactionMonitor = { remaining: 5, noTextStreak: 0 }
  }
}

async function* silentCompact(state: AgentState, deps: LoopDeps): AsyncGenerator<AgentEvent> {
  for await (const ev of compactContext(state, deps)) {
    if (ev._tag === 'compaction_done') yield ev
  }
  state.messages = await getMessages(deps.db, state.session.id)
}

async function tryLocalShake(state: AgentState, deps: LoopDeps): Promise<boolean> {
  const messages = await getMessages(deps.db, state.session.id)
  const regions = collectShakeRegions(messages, DEFAULT_SHAKE_CONFIG)
  if (regions.length === 0) return false
  const shaken = applyShakeRegions(messages, regions)
  const affected = new Set(regions.map((r) => r.messageId))
  for (const msg of shaken) {
    if (!affected.has(msg.id)) continue
    await updateEntryContent(deps.db, msg.id, msg.content, estimateMessageTokens(msg.content))
  }
  state.messages = await getMessages(deps.db, state.session.id)
  state.tokenBudget.used = estimateBudget(state.messages, state.calibrationFactor)
  return true
}

export async function recoverFromOverflow(
  state: AgentState,
  deps: LoopDeps,
): Promise<'shake' | 'compacted' | false> {
  try {
    if (await tryLocalShake(state, deps)) return 'shake'
    for await (const _ev of compactContext(state, deps)) {
    }
    state.messages = await getMessages(deps.db, state.session.id)
    return 'compacted'
  } catch (e) {
    logger.warn(`[overflow-recovery] compaction failed: ${errorMessage(e)}`)
    return false
  }
}

export async function* runCompactionIfNeeded(
  state: AgentState,
  deps: LoopDeps,
  latestMessages: Message[],
): AsyncGenerator<AgentEvent> {
  if (
    !state.compactionDeadEnd &&
    shouldCompact(latestMessages, state.tokenBudget, deps.config.compaction)
  ) {
    try {
      yield* silentCompact(state, deps)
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

  if (
    deps.config.compaction.midTurnEnabled === true &&
    !state.compactionDeadEnd &&
    shouldCompact(latestMessages, state.tokenBudget, {
      ...deps.config.compaction,
      enabled: true,
    })
  ) {
    try {
      yield* silentCompact(state, deps)
    } catch (e) {
      logger.warn(`[mid-turn-compaction] failed: ${errorMessage(e)}`)
    }
  }
}
