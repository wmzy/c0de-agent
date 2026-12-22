export type UsageTotals = {
  inputTokens: number
  outputTokens: number
  cacheRead: number
  cost: number
  unknownCostCalls: number
  calls: number
}

export type UsageSummary = {
  totals: UsageTotals
  priceCatalogVersion: string
  currentMonth: { key: string } & UsageTotals
  unassigned?: UsageTotals
  byMonth: Array<{ month: string } & UsageTotals>
  byModel: Array<{ model: string } & UsageTotals>
}
