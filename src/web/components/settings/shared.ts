import type { ProviderConfig } from '@shared/types/llm.js'

function declaredModels(providers: ProviderConfig[], providerName: string): string[] | undefined {
  const entry = providers.find((p) => p.name === providerName)
  if (!entry?.models) return undefined
  return Object.entries(entry.models)
    .filter(([, v]) => v.enabled !== false)
    .map(([name]) => name)
}

function enabledModelsOf(providers: ProviderConfig[], providerName: string): string[] {
  return declaredModels(providers, providerName) ?? []
}

function providerCandidates(providers: ProviderConfig[]): ProviderConfig[] {
  return providers.filter((p) => (p.name ?? '').trim() !== '')
}

export { declaredModels, enabledModelsOf, providerCandidates }
