// src/core/side-usage.ts
// 侧信道 LLM 调用的统一记账：memory（提取/整合）、advisor、compaction 摘要、
// assist（预测/回顾）、commit message、标题生成都在主循环之外发请求。此前它们的
// usage chunk 被丢弃，usage_events 只有主循环调用——成本面板系统性偏低，预算护栏
// （金额/token 双轴）看不到这些花费。本模块把「解析价格 + 落账」收敛成一处，
// 各域只需在组装点提供 db/会话归属与 registry。

import type { DB } from '../db/client.js'
import { costUsdForCall } from '../llm/model-catalog.js'
import { type Registry, resolveRoute } from '../llm/registry.js'
import { recordDirectUsage } from '../session/usage.js'
import type { LlmUsageListener } from '../shared/types/llm.js'
import { errorMessage } from '../shared/utils/string.js'
import { getLogger } from './logger.js'

const logger = getLogger('core.side-usage')

/** 侧调用来源（仅诊断日志；账本行无 kind 列，按 provider/model 归属）。 */
type SideUsageDomain = 'memory' | 'advisor' | 'compaction' | 'assist' | 'commit' | 'title'

type SideUsageOptions = {
  /** 缺省（无持久库的测试/预览上下文）返回 undefined，调用方零开销。 */
  db?: DB
  sessionId?: string | null
  /** 会话所属项目：预算的项目口径聚合需要。后台整合等无归属调用为 null。 */
  projectId?: string | null
  /** 与真实调用同一个 registry——价格解析（含用户自定义价目）才能一致。 */
  registry: Registry
  domain: SideUsageDomain
}

/**
 * 构造记账监听器。返回的监听器同步返回、内部 fire-and-forget 落账：
 * 侧调用本身是 best-effort，记账失败只 warn，绝不影响主流程。
 * 价格解析失败（provider 未注册/未登记模型）写 cost=null——聚合层按 $0 计入
 * 并计「价格未知调用数」，与主循环口径一致。
 */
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
        },
        { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
      )
    } catch {
      // provider 未注册：价格未知（cost=null）
    }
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
