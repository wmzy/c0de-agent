import { useQuery } from '@tanstack/react-query'
import { capabilitiesKey, providerAPI } from '@/services/provider.js'

export function useSupportsVision(
  projectId: string | undefined,
  selection: {
    provider?: string
    model?: string
  },
): boolean {
  const { provider, model } = selection
  const { data } = useQuery({
    queryKey: capabilitiesKey(projectId, provider ?? '', model ?? ''),
    queryFn: () => providerAPI.capabilities(provider ?? '', model ?? '', projectId),
    enabled: Boolean(provider && model),
    staleTime: 60_000,
    retry: false,
  })
  return data?.supportsVision ?? true
}
