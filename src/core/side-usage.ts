import type { DB } from '../db/client.js'
import { costUsdForCall } from '../llm/model-catalog.js'
import { type Registry, resolveRoute } from '../llm/registry.js'
import { recordDirectUsage } from '../session/usage.js'
import type { LlmUsageListener } from '../shared/types/llm.js'
import { errorMessage } from '../shared/utils/string.js'
import { getLogger } from './logger.js'

const logger = getLogger('core.side-usage')

type SideUsageDomain = 'memory' | 'advisor' | 'compaction' | 'assist' | 'commit' | 'title'

type SideUsageOptions = {
  db?: DB
  sessionId?: string | null
  projectId?: string | null
  registry: Registry
  domain: SideUsageDomain
}

export function createLlmUsageListener(opts: SideUsageOptions): LlmUsageListener | undefined {
  const { db } = opts
  if (!db) return undefined
  return (usage) => {
    let cost: number | null = null
    try {
      const { route, capabilities } = resolveRoute(opts.registry, usage.provider, usage.model)
      cost = costUsdForCall(
        { providerId: usage.provider, baseURL: route.baseURL },
        usage.model,
        {
          costPer1kInput: capabilities.costPer1kInput,
          costPer1kOutput: capabilities.costPer1kOutput,
          ...(capabilities.cacheReadCostPer1kInput !== undefined
            ? { cacheReadCostPer1kInput: capabilities.cacheReadCostPer1kInput }
            : {}),
        },
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheRead ?? 0,
        },
      )
    } catch {}
    void recordDirectUsage(db, {
      sessionId: opts.sessionId ?? null,
      projectId: opts.projectId ?? null,
      provider: usage.provider,
      model: usage.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...(usage.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
      cost,
      timestamp: Date.now(),
    }).catch((err: unknown) => {
      logger.warn(
        `[${opts.domain}] usage_events 写入失败（成本账本将缺失本次调用）：${errorMessage(err)}`,
      )
    })
  }
}

export type { SideUsageDomain, SideUsageOptions }
