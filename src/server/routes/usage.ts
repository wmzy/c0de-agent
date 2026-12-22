import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { usageEvents } from '../../db/schema.js'
import { MODEL_CATALOG_SOURCE } from '../../llm/model-catalog.js'
import { localMonthKey } from '../../session/usage.js'
import type { UsageSummary, UsageTotals } from '../../shared/types/usage.js'
import type { ServerContext } from '../types.js'

const emptyTotals = (): UsageTotals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheRead: 0,
  cost: 0,
  unknownCostCalls: 0,
  calls: 0,
})

const add = (
  t: UsageTotals,
  input: number,
  output: number,
  cacheRead: number,
  cost: number,
  unknownCostCalls: number,
  calls: number,
): void => {
  t.inputTokens += input
  t.outputTokens += output
  t.cacheRead += cacheRead
  t.cost += cost
  t.unknownCostCalls += unknownCostCalls
  t.calls += calls
}

function serverTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function createUsageRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/summary', async (c) => {
    const projectId = c.req.query('projectId')
    const where = projectId ? eq(usageEvents.projectId, projectId) : undefined
    const tz = serverTimeZone()
    if (!/^[A-Za-z0-9_+\-/]+$/.test(tz)) {
      const monthKey = localMonthKey(Date.now())
      return c.json({
        totals: emptyTotals(),
        priceCatalogVersion: MODEL_CATALOG_SOURCE,
        byMonth: [],
        byModel: [],
        currentMonth: { key: monthKey, ...emptyTotals() },
      } satisfies UsageSummary)
    }
    const monthExpr = sql<string>`to_char(to_timestamp(${usageEvents.timestamp} / 1000.0) AT TIME ZONE '${sql.raw(tz)}', 'YYYY-MM')`

    const rows = await ctx.db.db
      .select({
        month: monthExpr,
        provider: usageEvents.provider,
        model: usageEvents.model,
        projectId: usageEvents.projectId,
        input: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)::float8`,
        output: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)::float8`,
        cacheRead: sql<number>`coalesce(sum(${usageEvents.cacheRead}), 0)::float8`,
        cost: sql<number>`coalesce(sum(${usageEvents.cost}), 0)::float8`,
        calls: sql<number>`count(*)::int`,
        unknownCalls: sql<number>`count(*) filter (where ${usageEvents.cost} is null)::int`,
      })
      .from(usageEvents)
      .where(where ?? sql`true`)
      .groupBy(({ month, provider, model, projectId }) => [month, provider, model, projectId])

    const totals = emptyTotals()
    const byMonth = new Map<string, UsageTotals>()
    const byModel = new Map<string, UsageTotals>()
    const unassigned = emptyTotals()

    for (const row of rows) {
      const modelLabel = `${row.provider ?? '未知'}/${row.model ?? '未知'}`
      const cost = Math.round((row.cost ?? 0) * 1e6) / 1e6
      const input = row.input
      const output = row.output
      const cacheRead = row.cacheRead
      const unknownCalls = row.unknownCalls
      const calls = row.calls
      add(totals, input, output, cacheRead, cost, unknownCalls, calls)

      const m = byMonth.get(row.month) ?? emptyTotals()
      add(m, input, output, cacheRead, cost, unknownCalls, calls)
      byMonth.set(row.month, m)

      const mdl = byModel.get(modelLabel) ?? emptyTotals()
      add(mdl, input, output, cacheRead, cost, unknownCalls, calls)
      byModel.set(modelLabel, mdl)

      if (row.projectId === null) {
        add(unassigned, input, output, cacheRead, cost, unknownCalls, calls)
      }
    }

    const monthKey = localMonthKey(Date.now())
    const current = byMonth.get(monthKey) ?? emptyTotals()

    return c.json({
      totals,
      priceCatalogVersion: MODEL_CATALOG_SOURCE,
      currentMonth: { key: monthKey, ...current },
      ...(projectId ? {} : { unassigned }),
      byMonth: [...byMonth.entries()]
        .sort((a, b) => (a[0] < b[0] ? 1 : -1))
        .slice(0, 12)
        .map(([month, t]) => ({ month, ...t })),
      byModel: [...byModel.entries()]
        .sort((a, b) => b[1].cost - a[1].cost)
        .slice(0, 10)
        .map(([model, t]) => ({ model, ...t })),
    } satisfies UsageSummary)
  })

  return app
}

export { createUsageRoute }
