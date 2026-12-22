import type { UsageSummary, UsageTotals } from '@shared/types/usage.js'
import { get, withProjectId } from '@/services/api.js'

export type { UsageSummary, UsageTotals }

export const usageAPI = {
  summary: (projectId?: string) =>
    get<UsageSummary>(withProjectId('/api/usage/summary', projectId)),
}

export function usageSummaryQueryOptions(projectId?: string) {
  return {
    queryKey: ['usage', 'summary', projectId ?? 'all'] as const,
    queryFn: () => usageAPI.summary(projectId),
  }
}
