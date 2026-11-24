import type { ModelCapabilities, ModelOverride, ModelRole } from '../shared/types/llm.js'
import { resolveModelCatalogEntry } from './model-catalog.js'
import { openAICompatRoute } from './protocols/openai-compat.js'
import { llmError } from './schema/errors.js'
import type { Model } from './schema/options.js'
import { model as makeModel } from './schema/options.js'

type RouteEntry = ReturnType<typeof openAICompatRoute> & {
  models: Record<string, ModelCapabilities>
}

/**
 * Atomic, replaceable snapshot of every route + role binding.
 *
 * `Registry.table` is the single mutable field on a registry; `rebuildRegistry`
 * swaps it in one reference assignment, so a `resolveRoute` /
 * `resolveModelByRole` call firing at any moment observes a fully
 * self-consistent table — either the complete previous set or the complete
 * new set — never the half-cleared / half-registered intermediate that
 * clear()-then-register would expose to a concurrent reader.
 */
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

/**
 * Default capabilities for models not explicitly declared in the route's models map.
 *
 * Modern models overwhelmingly support ≥128k context windows; the previous 8192
 * default caused false-positive compaction deadlocks on any provider that
 * didn't declare per-model capabilities. 128k is a conservative floor that
 * matches the most common modern context window.
 */
const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  contextWindow: 128_000,
  maxOutput: 8192,
  supportsTools: true,
  supportsVision: false,
  supportsThinking: false,
  costPer1kInput: 0,
  costPer1kOutput: 0,
}

/**
 * Merge sparse per-model overrides from config (ModelOverride) into full
 * ModelCapabilities by filling gaps with DEFAULT_MODEL_CAPABILITIES.
 * Strips `enabled` (a UI-only concern) — the registry tracks all models
 * regardless of selector visibility.
 */
function overrideToCapabilities(
  overrides: Record<string, ModelOverride>,
): Record<string, ModelCapabilities> {
  const result: Record<string, ModelCapabilities> = {}
  for (const [name, o] of Object.entries(overrides)) {
    result[name] = {
      contextWindow: o.contextWindow ?? DEFAULT_MODEL_CAPABILITIES.contextWindow,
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

/**
 * Resolve a (provider, modelId) pair into a route + typed model.
 * Throws NoRoute when the provider is unknown.
 */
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
  // 未在配置里声明能力的模型：先查打包目录（models.dev 生成，含 contextWindow），
  // 命中即用真实窗口；都查不到才回退保守下限。此前一律 128k 会让小窗口模型
  // 压缩触发过晚（改由 loop 的 overflow 恢复兜底），而目录里大多是已知值。
  const capabilities =
    route.models[modelId] ?? catalogCapabilities(provider, route.baseURL, modelId)
  return {
    route,
    model: makeModel(modelId, provider, {
      context: capabilities.contextWindow,
      output: capabilities.maxOutput,
    }),
    capabilities,
  }
}

/** 目录兜底能力：仅 contextWindow 取目录值，其余字段沿用默认。 */
function catalogCapabilities(
  provider: string,
  baseURL: string | undefined,
  modelId: string,
): ModelCapabilities {
  let contextWindow = DEFAULT_MODEL_CAPABILITIES.contextWindow
  try {
    const entry = resolveModelCatalogEntry({ providerId: provider, baseURL }, modelId)
    if (typeof entry?.contextWindow === 'number' && entry.contextWindow > 0) {
      contextWindow = entry.contextWindow
    }
  } catch {
    // 目录查询 best-effort：失败保持默认
  }
  return { ...DEFAULT_MODEL_CAPABILITIES, contextWindow }
}

/** Resolve the (provider, model) configured for a given role. */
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

/** Bind a role to a (provider, model) pair. */
const setRole = (registry: Registry, role: ModelRole, provider: string, model: string): void => {
  registry.table.roles.set(role._tag, { provider, model })
}

/**
 * Atomically rebuild the registry's routes + roles.
 *
 * `builder` populates a *detached* next registry via the normal
 * `registerProvider` / `setRole` API; only after it returns is the live
 * `table` pointer swapped in a single reference assignment. A reader that runs
 * at any point during the build therefore sees the previous complete table,
 * and the moment `rebuildRegistry` returns it sees the new complete table —
 * never the partial intermediate the builder is still filling.
 *
 * Prefer this over clear()-then-register whenever the registry is shared with
 * live request handlers (e.g. config hot-reload).
 */
const rebuildRegistry = (registry: Registry, builder: (next: Registry) => void): void => {
  const next = createRegistry()
  builder(next)
  registry.table = next.table
}

/**
 * 打包价目目录的版本标签（H3）：LLM 价格频繁变动，前端在用量/成本面板展示
 * 此版本提醒「估算可能过期」。目录由 `pnpm gen:models` 重新生成（日期见
 * MODEL_CATALOG_SOURCE），发版时同步更新此常量。
 */
const PRICE_CATALOG_VERSION = '2026-09-09'

export type { ProviderInput, Registry, ResolveResult, RouteEntry, RouteTable }
export {
  createRegistry,
  DEFAULT_MODEL_CAPABILITIES,
  overrideToCapabilities,
  PRICE_CATALOG_VERSION,
  rebuildRegistry,
  registerProvider,
  resolveModelByRole,
  resolveRoute,
  setRole,
}
