import { and, eq } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { toolMetrics } from '../db/schema.js'
import { toEpochMs } from '../session/time.js'
import type { ModelToolMetrics } from '../shared/types/tool.js'

export const DEFAULT_TOOL_MODE = 'default'

export const DEFAULT_EDIT_MODE = 'diff'

export function inferToolMode(tool: string, input: unknown): string {
  if (tool === 'edit') {
    if (input !== null && typeof input === 'object' && 'patch' in input) return 'hashline'
    return 'diff'
  }
  return DEFAULT_TOOL_MODE
}

function rowToMetrics(row: typeof toolMetrics.$inferSelect): ModelToolMetrics {
  const lastUsed = toEpochMs(row.lastUsed)
  return {
    model: row.model,
    tool: row.tool,
    mode: row.mode,
    attempts: row.attempts,
    successes: row.successes,
    failures: row.failures,
    avgLatencyMs: row.avgLatencyMs,
    lastUsed,
  }
}

export async function getToolMetrics(
  handle: DB,
  model: string,
  tool: string,
): Promise<ModelToolMetrics[]> {
  const rows = await handle.db
    .select()
    .from(toolMetrics)
    .where(and(eq(toolMetrics.model, model), eq(toolMetrics.tool, tool)))
  return rows.map(rowToMetrics)
}

export async function recordToolMetrics(
  handle: DB,
  model: string,
  tool: string,
  mode: string,
  success: boolean,
  latencyMs: number,
): Promise<void> {
  const whereMode = and(
    eq(toolMetrics.model, model),
    eq(toolMetrics.tool, tool),
    eq(toolMetrics.mode, mode),
  )
  const existing = await handle.db.select().from(toolMetrics).where(whereMode).limit(1)

  if (existing.length === 0) {
    await handle.db.insert(toolMetrics).values({
      model,
      tool,
      mode,
      attempts: 1,
      successes: success ? 1 : 0,
      failures: success ? 0 : 1,
      avgLatencyMs: latencyMs,
      lastUsed: new Date(),
    })
    return
  }

  const row = existing[0]
  if (!row) return
  const attempts = row.attempts + 1
  const successes = row.successes + (success ? 1 : 0)
  const failures = row.failures + (success ? 0 : 1)
  const avgLatencyMs = row.avgLatencyMs + (latencyMs - row.avgLatencyMs) / attempts
  await handle.db
    .update(toolMetrics)
    .set({ attempts, successes, failures, avgLatencyMs, lastUsed: new Date() })
    .where(whereMode)
}

export function selectBestMode(
  metrics: ModelToolMetrics[],
  defaultMode: string,
  opts: { threshold?: number; minSamples?: number } = {},
): string {
  const threshold = opts.threshold ?? 0.8
  const minSamples = opts.minSamples ?? 5
  const eligible = metrics.filter((x) => x.attempts >= minSamples)
  if (eligible.length === 0) return defaultMode
  const good = eligible.filter((x) => x.successes / x.attempts >= threshold)
  if (good.length === 0) return defaultMode
  good.sort((a, b) => {
    const ra = a.successes / a.attempts
    const rb = b.successes / b.attempts
    return rb - ra || b.attempts - a.attempts
  })
  return good[0]?.mode ?? defaultMode
}
