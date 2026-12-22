import {
  MODEL_CATALOG,
  MODEL_CATALOG_SOURCE,
  type ModelCatalogEntry,
} from './model-catalog.generated.js'

export { MODEL_CATALOG_SOURCE }

export type ModelCatalog = Readonly<
  Record<string, { models: Readonly<Record<string, ModelCatalogEntry>> }>
>

export type ProviderRef = {
  readonly providerId?: string
  readonly baseURL?: string
}

const HOST_ALIASES: Readonly<Record<string, string>> = {
  'api.openai.com': 'openai',
  'api.anthropic.com': 'anthropic',
  'generativelanguage.googleapis.com': 'google',
  'openrouter.ai': 'openrouter',
  'api.deepseek.com': 'deepseek',
  'api.groq.com': 'groq',
  'api.mistral.ai': 'mistral',
  'api.x.ai': 'xai',
  'api.cohere.com': 'cohere',
  'api.fireworks.ai': 'fireworks-ai',
  'api.together.xyz': 'togetherai',
  'dashscope.aliyuncs.com': 'alibaba',
  'dashscope-intl.aliyuncs.com': 'alibaba',
  'api.moonshot.cn': 'moonshotai',
  'api.moonshot.ai': 'moonshotai',
  'api.z.ai': 'zai',
  'open.bigmodel.cn': 'zai',
  'api.siliconflow.com': 'siliconflow',
  'api.siliconflow.cn': 'siliconflow',
  'api.deepinfra.com': 'deepinfra',
  'api.perplexity.ai': 'perplexity',
  'api.novita.ai': 'novita-ai',
  'integrate.api.nvidia.com': 'nvidia',
  'router.huggingface.co': 'huggingface',
  'api.githubcopilot.com': 'github-copilot',
}

const SUFFIX_HOST_ALIASES: ReadonlyArray<readonly [suffix: string, providerId: string]> = [
  ['.amazonaws.com', 'amazon-bedrock'],
  ['.openai.azure.com', 'azure'],
  ['-aiplatform.googleapis.com', 'google-vertex'],
]

const DATE_SUFFIX = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/

function candidateIds(modelId: string): string[] {
  const candidates: string[] = [modelId]
  const parts = modelId.split('/')
  for (let i = 1; i < parts.length; i++) {
    candidates.push(parts.slice(i).join('/'))
  }
  for (const base of [...candidates]) {
    const stripped = base.replace(DATE_SUFFIX, '')
    if (stripped !== base) candidates.push(stripped)
  }
  return candidates
}

function findModelEntry(
  models: Readonly<Record<string, ModelCatalogEntry>>,
  modelId: string,
): ModelCatalogEntry | undefined {
  const candidates = candidateIds(modelId)
  for (const candidate of candidates) {
    const entry = models[candidate]
    if (entry !== undefined) return entry
  }
  const lowered = new Set(candidates.map((candidate) => candidate.toLowerCase()))
  for (const [key, entry] of Object.entries(models)) {
    if (lowered.has(key.toLowerCase())) return entry
  }
  return undefined
}

const normalizeProviderId = (id: string): string => id.trim().toLowerCase()

const hostOf = (baseURL: string): string | null => {
  try {
    return new URL(baseURL).hostname.toLowerCase()
  } catch {
    return null
  }
}

function resolveProviderBucket(
  providerRef: ProviderRef,
  catalog: ModelCatalog,
): { models: Readonly<Record<string, ModelCatalogEntry>> } | null {
  const id = providerRef.providerId
  if (id !== undefined && id.length > 0) {
    const bucket = catalog[normalizeProviderId(id)]
    if (bucket !== undefined) return bucket
  }
  const baseURL = providerRef.baseURL
  if (baseURL !== undefined && baseURL.length > 0) {
    const host = hostOf(baseURL)
    if (host !== null) {
      const aliased = HOST_ALIASES[host]
      if (aliased !== undefined && catalog[aliased] !== undefined) return catalog[aliased]
      for (const [suffix, providerId] of SUFFIX_HOST_ALIASES) {
        if (!host.endsWith(suffix)) continue
        const bucket = catalog[providerId]
        if (bucket !== undefined) return bucket
      }
    }
  }
  return null
}

export function resolveModelCatalogEntry(
  providerRef: ProviderRef,
  modelId: string,
  catalog: ModelCatalog = MODEL_CATALOG,
): ModelCatalogEntry | null {
  if (modelId.length === 0) return null
  const bucket = resolveProviderBucket(providerRef, catalog)
  if (bucket === null) return null
  return findModelEntry(bucket.models, modelId) ?? null
}

export function costUsdForCall(
  providerRef: ProviderRef,
  modelId: string,
  configured: {
    readonly costPer1kInput: number
    readonly costPer1kOutput: number
    readonly cacheReadCostPer1kInput?: number
  },
  tokens: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens?: number
  },
  catalog: ModelCatalog = MODEL_CATALOG,
): number | null {
  const cacheReadTokens = Math.max(tokens.cacheReadTokens ?? 0, 0)
  const uncachedInputTokens = Math.max(tokens.inputTokens - cacheReadTokens, 0)
  if (
    configured.costPer1kInput > 0 ||
    configured.costPer1kOutput > 0 ||
    configured.cacheReadCostPer1kInput !== undefined
  ) {
    const cacheReadPrice = configured.cacheReadCostPer1kInput ?? configured.costPer1kInput
    return (
      (uncachedInputTokens / 1000) * configured.costPer1kInput +
      (cacheReadTokens / 1000) * cacheReadPrice +
      (tokens.outputTokens / 1000) * configured.costPer1kOutput
    )
  }
  const entry = resolveModelCatalogEntry(providerRef, modelId, catalog)
  if (entry === null) return null
  if (entry.inputPricePerMTok === undefined && entry.outputPricePerMTok === undefined) return null
  const inputPrice = entry.inputPricePerMTok ?? 0
  const cacheReadPrice = entry.cacheReadPricePerMTok ?? inputPrice
  return (
    (uncachedInputTokens / 1_000_000) * inputPrice +
    (cacheReadTokens / 1_000_000) * cacheReadPrice +
    (tokens.outputTokens / 1_000_000) * (entry.outputPricePerMTok ?? 0)
  )
}
