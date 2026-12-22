type TokenBucket = {
  inputTokens?: number
  outputTokens?: number
  cacheRead?: number
}

export function monthTokenSum(t: TokenBucket | null | undefined): number {
  return (t?.inputTokens ?? 0) + (t?.outputTokens ?? 0) + (t?.cacheRead ?? 0)
}

export function resolveEffectiveBudget(
  projectId: string | undefined,
  budgetUsd: number | undefined,
  globalBudgetUsd: number | undefined,
): number {
  return projectId ? (budgetUsd ?? 0) : (globalBudgetUsd ?? 0)
}

export function resolveEffectiveTokenBudget(
  projectId: string | undefined,
  budgetTokens: number | undefined,
  globalBudgetTokens: number | undefined,
): number {
  return projectId ? (budgetTokens ?? 0) : (globalBudgetTokens ?? 0)
}

export type BudgetStatus = {
  effectiveBudget: number
  overBudget: boolean
  nearBudget: boolean
  effectiveTokenBudget: number
  overTokenBudget: boolean
}

export function budgetStatus(args: {
  projectId: string | undefined
  cost: number
  monthTokens: number
  monthlyBudgetUsd: number | undefined
  globalMonthlyBudgetUsd: number | undefined
  monthlyTokenBudget: number | undefined
  globalMonthlyTokenBudget: number | undefined
}): BudgetStatus {
  const effectiveBudget = resolveEffectiveBudget(
    args.projectId,
    args.monthlyBudgetUsd,
    args.globalMonthlyBudgetUsd,
  )
  const overBudget = effectiveBudget > 0 && args.cost > effectiveBudget
  const nearBudget = effectiveBudget > 0 && !overBudget && args.cost >= effectiveBudget * 0.8
  const effectiveTokenBudget = resolveEffectiveTokenBudget(
    args.projectId,
    args.monthlyTokenBudget,
    args.globalMonthlyTokenBudget,
  )
  const overTokenBudget = effectiveTokenBudget > 0 && args.monthTokens > effectiveTokenBudget
  return { effectiveBudget, overBudget, nearBudget, effectiveTokenBudget, overTokenBudget }
}
