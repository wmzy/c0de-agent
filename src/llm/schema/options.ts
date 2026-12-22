import type { JsonSchema, ModelID, ProviderID, ReasoningEffort } from './ids.js'
import { modelId, providerId } from './ids.js'

type HttpOptions = {
  body?: JsonSchema
  headers?: Record<string, string>
  query?: Record<string, string>
}

type ReasoningParam = 'reasoning_effort' | 'enable_thinking' | 'none'

type GenerationOptions = {
  maxTokens?: number
  temperature?: number
  topP?: number
  topK?: number
  frequencyPenalty?: number
  presencePenalty?: number
  seed?: number
  stop?: string[]
  promptCacheKey?: string
  reasoningEffort?: ReasoningEffort
  reasoningParam?: ReasoningParam
}

type ModelLimits = {
  context?: number
  output?: number
}

type Model = {
  readonly id: ModelID
  readonly provider: ProviderID
  readonly limits?: ModelLimits
}

const model = (id: string, provider: string, limits?: ModelLimits): Model => ({
  id: modelId(id),
  provider: providerId(provider),
  limits,
})

type ProviderOptions = Record<string, Record<string, unknown>>

type RouteDefaults = {
  headers?: Record<string, string>
  limits?: ModelLimits
  generation?: GenerationOptions
  providerOptions?: ProviderOptions
  http?: HttpOptions
}

export type {
  GenerationOptions,
  HttpOptions,
  Model,
  ProviderOptions,
  ReasoningParam,
  RouteDefaults,
}
export { model }
