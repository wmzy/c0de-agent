import type { ModelCapabilities, ModelOverride, ModelRole } from '../shared/types/llm.js'
import { type ProviderRef, resolveModelCatalogEntry } from './model-catalog.js'
import { openAICompatRoute } from './protocols/openai-compat.js'
import { llmError } from './schema/errors.js'
import type { Model } from './schema/options.js'
import { model as makeModel } from './schema/options.js'

type RouteEntry = ReturnType<typeof openAICompatRoute> & {
  models: Record<string, ModelCapabilities>
}

type RouteTable = {
  routes: Map<string, RouteEntry>
  roles: Map<string, { provider: string; model: string }>
}

type Registry = {
  table: RouteTable
}

const createRegistry = (): Registry => ({ table: { routes: new Map(), roles: new Map() } })

type ProviderInput = {
  name: string
  baseURL: string
  apiKey: string
  headers?: () => Record<string, string>
  path?: string
  models?: Record<string, ModelCapabilities>
}

const registerProvider = (registry: Registry, input: ProviderInput): void => {
  registry.table.routes.set(input.name, {
    ...openAICompatRoute({
      id: input.name,
      provider: input.name,
      baseURL: input.baseURL,
      apiKey: input.apiKey,
      headers: input.headers,
      path: input.path,
    }),
    models: input.models ?? {},
  })
}

type ResolveResult = {
  route: RouteEntry
  model: Model
  capabilities: ModelCapabilities
}

const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  contextWindow: 128_000,
  maxOutput: 8192,
  supportsTools: true,
  supportsVision: false,
  supportsThinking: false,
  costPer1kInput: 0,
  costPer1kOutput: 0,
}

function overrideToCapabilities(
  overrides: Record<string, ModelOverride>,
  route: ProviderRef = {},
): Record<string, ModelCapabilities> {
  const result: Record<string, ModelCapabilities> = {}
  for (const [name, o] of Object.entries(overrides)) {
    result[name] = {
      contextWindow: o.contextWindow ?? catalogCapabilities(route, name).contextWindow,
      maxOutput: o.maxOutput ?? DEFAULT_MODEL_CAPABILITIES.maxOutput,
      supportsTools: o.supportsTools ?? DEFAULT_MODEL_CAPABILITIES.supportsTools,
      supportsVision: o.supportsVision ?? DEFAULT_MODEL_CAPABILITIES.supportsVision,
      supportsThinking: o.supportsThinking ?? DEFAULT_MODEL_CAPABILITIES.supportsThinking,
      costPer1kInput: o.costPer1kInput ?? DEFAULT_MODEL_CAPABILITIES.costPer1kInput,
      costPer1kOutput: o.costPer1kOutput ?? DEFAULT_MODEL_CAPABILITIES.costPer1kOutput,
    }
  }
  return result
}

const resolveRoute = (registry: Registry, provider: string, modelId: string): ResolveResult => {
  const route = registry.table.routes.get(provider)
  if (route === undefined) {
    throw llmError('LLM', 'resolve', {
      _tag: 'NoRoute',
      route: `${provider}`,
      provider,
      model: modelId,
    })
  }
  const capabilities =
    route.models[modelId] ??
    catalogCapabilities({ providerId: provider, baseURL: route.baseURL }, modelId)
  return {
    route,
    model: makeModel(modelId, provider, {
      context: capabilities.contextWindow,
      output: capabilities.maxOutput,
    }),
    capabilities,
  }
}

function catalogCapabilities(route: ProviderRef, modelId: string): ModelCapabilities {
  let contextWindow = DEFAULT_MODEL_CAPABILITIES.contextWindow
  try {
    const entry = resolveModelCatalogEntry(route, modelId)
    if (typeof entry?.contextWindow === 'number' && entry.contextWindow > 0) {
      contextWindow = entry.contextWindow
    }
  } catch {}
  return { ...DEFAULT_MODEL_CAPABILITIES, contextWindow }
}

const resolveModelByRole = (
  registry: Registry,
  role: ModelRole,
): { provider: string; model: string } => {
  const key = role._tag
  const entry = registry.table.roles.get(key)
  if (entry === undefined) {
    const fallback = registry.table.roles.get('default')
    if (fallback === undefined) {
      throw llmError('LLM', 'resolve', {
        _tag: 'NoRoute',
        route: `role:${key}`,
        provider: 'unknown',
        model: 'unknown',
      })
    }
    return fallback
  }
  return entry
}

const setRole = (registry: Registry, role: ModelRole, provider: string, model: string): void => {
  registry.table.roles.set(role._tag, { provider, model })
}

const rebuildRegistry = (registry: Registry, builder: (next: Registry) => void): void => {
  const next = createRegistry()
  builder(next)
  registry.table = next.table
}

export type { ProviderInput, Registry, ResolveResult, RouteEntry, RouteTable }
export {
  createRegistry,
  DEFAULT_MODEL_CAPABILITIES,
  overrideToCapabilities,
  rebuildRegistry,
  registerProvider,
  resolveModelByRole,
  resolveRoute,
  setRole,
}
