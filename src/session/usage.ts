import { and, eq, gte } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { appMeta, sessions, usageEvents } from '../db/schema.js'
import { generateId } from '../shared/index.js'
import { roundTo } from '../shared/round.js'
import type { UsageConfig } from '../shared/types/config.js'

type SegmentCall = {
  id?: unknown
  timestamp?: unknown
  usage?: { input?: unknown; output?: unknown; cacheRead?: unknown }
  cost?: unknown
}

type SegmentRecord = {
  provider?: unknown
  model?: unknown
  calls?: SegmentCall[]
}

export async function backfillUsageEvents(handle: DB): Promise<number> {
  const rows = await handle.db
    .select({ id: sessions.id, projectId: sessions.projectId, metadata: sessions.metadata })
    .from(sessions)

  const CHUNK_SIZE = 500
  const values: Array<typeof usageEvents.$inferInsert> = []
  const flush = async (): Promise<number> => {
    if (values.length === 0) return 0
    const chunk = values.splice(0, values.length)
    const result = await handle.db.insert(usageEvents).values(chunk).onConflictDoNothing()
    return result.rowCount ?? 0
  }
  let added = 0
  for (const row of rows) {
    const meta = (row.metadata ?? {}) as { segments?: SegmentRecord[] }
    for (const seg of meta.segments ?? []) {
      if (typeof seg.provider !== 'string' || typeof seg.model !== 'string') continue
      for (const call of seg.calls ?? []) {
        if (typeof call.id !== 'string' || call.id.length === 0) continue
        const ts = typeof call.timestamp === 'number' && call.timestamp > 0 ? call.timestamp : 0
        if (ts === 0) continue
        values.push({
          callId: call.id,
          sessionId: row.id,
          projectId: row.projectId,
          provider: seg.provider,
          model: seg.model,
          inputTokens: typeof call.usage?.input === 'number' ? call.usage.input : 0,
          outputTokens: typeof call.usage?.output === 'number' ? call.usage.output : 0,
          cacheRead: typeof call.usage?.cacheRead === 'number' ? call.usage.cacheRead : 0,
          cost: typeof call.cost === 'number' ? call.cost : null,
          timestamp: ts,
        })
        if (values.length >= CHUNK_SIZE) added += await flush()
      }
    }
  }
  added += await flush()
  return added
}

export async function monthUsage(
  handle: DB,
  opts: { projectId?: string | null; sinceMs: number },
): Promise<{ cost: number; tokens: number; unknownCostCalls: number }> {
  const conds = [gte(usageEvents.timestamp, opts.sinceMs)]
  if (opts.projectId) conds.push(eq(usageEvents.projectId, opts.projectId))
  const rows = await handle.db
    .select({
      cost: usageEvents.cost,
      inputTokens: usageEvents.inputTokens,
      outputTokens: usageEvents.outputTokens,
      cacheRead: usageEvents.cacheRead,
    })
    .from(usageEvents)
    .where(and(...conds))
  let cost = 0
  let tokens = 0
  let unknownCostCalls = 0
  for (const r of rows) {
    if (typeof r.cost === 'number') cost += r.cost
    else unknownCostCalls += 1
    tokens += r.inputTokens + r.outputTokens + (r.cacheRead ?? 0)
  }
  return { cost, tokens, unknownCostCalls }
}

export async function currentMonthUsage(
  handle: DB,
  projectId?: string | null,
  now = new Date(),
): Promise<{ cost: number; tokens: number; unknownCostCalls: number }> {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  return monthUsage(handle, { projectId, sinceMs: monthStart })
}

export type BudgetOverage = {
  parts: string[]
  action: 'pause' | 'abort'
  warnings: string[]
}

export function budgetGateEnabled(usage: UsageConfig | undefined): boolean {
  if (!usage) return false
  const amountAction = usage.budgetAction ?? 'warn'
  const tokenAction = usage.tokenBudgetAction ?? amountAction
  return (
    amountAction === 'pause' ||
    amountAction === 'abort' ||
    tokenAction === 'pause' ||
    tokenAction === 'abort'
  )
}

export async function budgetOverageParts(
  handle: DB,
  usage: UsageConfig,
  projectId: string | null | undefined,
  now = new Date(),
): Promise<BudgetOverage> {
  const projectBudgetUsd = usage.monthlyBudgetUsd ?? 0
  const globalBudgetUsd = usage.globalMonthlyBudgetUsd ?? 0
  const projectTokenBudget = usage.monthlyTokenBudget ?? 0
  const globalTokenBudget = usage.globalMonthlyTokenBudget ?? 0
  const amountAction = usage.budgetAction ?? 'warn'
  const tokenAction = usage.tokenBudgetAction ?? amountAction
  const amountBlocks = amountAction === 'pause' || amountAction === 'abort'
  const tokenBlocks = tokenAction === 'pause' || tokenAction === 'abort'
  const projectScoped = projectId != null && (projectBudgetUsd > 0 || projectTokenBudget > 0)
  const globalScoped = globalBudgetUsd > 0 || globalTokenBudget > 0
  if (!projectScoped && !globalScoped) return { parts: [], action: 'pause', warnings: [] }

  const [project, global] = await Promise.all([
    projectScoped ? currentMonthUsage(handle, projectId, now) : Promise.resolve(null),
    globalScoped ? currentMonthUsage(handle, undefined, now) : Promise.resolve(null),
  ])

  const warnings: string[] = []
  const amountAxisActive =
    amountBlocks && (globalBudgetUsd > 0 || (projectBudgetUsd > 0 && projectId != null))
  if (amountAxisActive) {
    const globalUnknown = global?.unknownCostCalls ?? 0
    if (globalBudgetUsd > 0 && globalTokenBudget <= 0 && globalUnknown > 0) {
      warnings.push(
        `金额口径低估：本月有 ${globalUnknown} 次调用价格未知（按 $0 计入），且未设置全局 token 预算兜底`,
      )
    }
    const projectUnknown = project?.unknownCostCalls ?? 0
    if (
      projectBudgetUsd > 0 &&
      projectTokenBudget <= 0 &&
      projectId != null &&
      projectUnknown > 0
    ) {
      warnings.push(
        `金额口径低估：本项目有 ${projectUnknown} 次调用价格未知（按 $0 计入），且未设置项目 token 预算兜底`,
      )
    }
  }

  const parts: string[] = []
  let action: 'pause' | 'abort' = 'pause'
  if (amountBlocks && globalBudgetUsd > 0 && global && global.cost > globalBudgetUsd) {
    parts.push(
      `全局预算 $${roundTo(globalBudgetUsd, 2).toFixed(2)}：本月全部项目已 $${roundTo(global.cost, 2).toFixed(2)}`,
    )
    if (amountAction === 'abort') action = 'abort'
  }
  if (amountBlocks && projectBudgetUsd > 0 && project && project.cost > projectBudgetUsd) {
    parts.push(
      `项目预算 $${roundTo(projectBudgetUsd, 2).toFixed(2)}：本项目已 $${roundTo(project.cost, 2).toFixed(2)}`,
    )
    if (amountAction === 'abort') action = 'abort'
  }
  if (tokenBlocks && globalTokenBudget > 0 && global && global.tokens > globalTokenBudget) {
    parts.push(
      `全局 token 预算 ${globalTokenBudget.toLocaleString('en-US')}：本月已 ${global.tokens.toLocaleString('en-US')} tokens`,
    )
    if (tokenAction === 'abort') action = 'abort'
  }
  if (tokenBlocks && projectTokenBudget > 0 && project && project.tokens > projectTokenBudget) {
    parts.push(
      `项目 token 预算 ${projectTokenBudget.toLocaleString('en-US')}：本项目已 ${project.tokens.toLocaleString('en-US')} tokens`,
    )
    if (tokenAction === 'abort') action = 'abort'
  }
  return { parts, action, warnings }
}

export function localMonthKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export const USAGE_BACKFILL_MARKER = 'usage_backfill_v1'

export async function backfillUsageEventsOnce(handle: DB): Promise<number> {
  const [marker] = await handle.db
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, USAGE_BACKFILL_MARKER))
  if (marker) return 0
  const added = await backfillUsageEvents(handle)
  await handle.db.insert(appMeta).values({ key: USAGE_BACKFILL_MARKER, value: String(Date.now()) })
  return added
}

export async function recordDirectUsage(
  handle: DB,
  rec: {
    sessionId?: string | null
    projectId?: string | null
    provider: string
    model: string
    inputTokens?: number
    outputTokens?: number
    cacheRead?: number
    cost?: number | null
    timestamp?: number
  },
): Promise<void> {
  await handle.db
    .insert(usageEvents)
    .values({
      callId: generateId(),
      sessionId: rec.sessionId ?? null,
      projectId: rec.projectId ?? null,
      provider: rec.provider,
      model: rec.model,
      inputTokens: rec.inputTokens ?? 0,
      outputTokens: rec.outputTokens ?? 0,
      cacheRead: rec.cacheRead ?? 0,
      cost: rec.cost ?? null,
      timestamp: rec.timestamp ?? Date.now(),
    })
    .onConflictDoNothing()
}
