import { get, post, withProjectId } from '@/services/api.js'

type ProviderListItem = {
  name: string
  protocol: 'openai' | 'anthropic' | 'google' | 'openai-compat'
  baseURL: string
  hasKey: boolean
}

type ProviderListResponse = {
  providers: ProviderListItem[]
  defaultProvider: string
}

type TestResult = { ok: true; models: string[] } | { ok: false; error: string }

type ModelCapabilitiesInfo = {
  provider: string
  model: string
  supportsVision: boolean
  supportsThinking: boolean
  contextWindow: number
}

const providerAPI = {
  list: (projectId?: string) =>
    get<ProviderListResponse>(withProjectId('/api/providers', projectId)),
  capabilities: (provider: string, model: string, projectId?: string) =>
    get<ModelCapabilitiesInfo>(
      withProjectId(
        `/api/providers/capabilities?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`,
        projectId,
      ),
    ),
  test: (baseURL: string, apiKey: string) =>
    post<TestResult>('/api/providers/test', { baseURL, apiKey }),
}

export type { ModelCapabilitiesInfo, ProviderListItem, ProviderListResponse, TestResult }
export { providerAPI }

export function providersQueryOptions(projectId?: string) {
  return {
    queryKey: ['providers', projectId] as const,
    queryFn: () => providerAPI.list(projectId),
  }
}

export function capabilitiesKey(projectId: string | undefined, provider: string, model: string) {
  return ['capabilities', projectId, provider, model] as const
}
