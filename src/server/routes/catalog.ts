import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { type Context, Hono } from 'hono'
import { resolveGlobalConfigDir } from '../../core/config.js'
import type { CatalogModel, CatalogProvider } from '../../shared/types/catalog.js'
import { readJsonFileSafe, writeJsonFileSafe } from '../../shared/utils/json-file.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'

const MODELS_DEV_URL = process.env.C0DE_MODELS_URL || 'https://models.dev/api.json'

const CACHE_TTL_MS = 5 * 60 * 1000

let memCache: { data: CatalogData; fetchedAt: number } | null = null

type CatalogData = Record<string, CatalogProviderInternal>

type CatalogProviderInternal = {
  id: string
  name: string
  npm?: string
  api?: string
  env: string[]
  doc?: string
  models: Record<string, CatalogModelInternal>
}

type CatalogModelInternal = {
  id: string
  name: string
  family?: string
  reasoning: boolean
  tool_call: boolean
  attachment: boolean
  temperature: boolean
  limit: { context: number; output: number }
  cost?: { input?: number; output?: number }
}

function getCacheDir(): string {
  return join(resolveGlobalConfigDir(), 'cache')
}

function getCachePath(): string {
  return join(getCacheDir(), 'models-dev.json')
}

function clearCatalogCache(): void {
  memCache = null
  const p = getCachePath()
  if (existsSync(p)) {
    try {
      unlinkSync(p)
    } catch {}
  }
}

function readDiskCache(): { data: CatalogData; fetchedAt: number } | null {
  return readJsonFileSafe<{ data: CatalogData; fetchedAt: number }>(getCachePath())
}

function writeDiskCache(data: CatalogData, fetchedAt: number): void {
  try {
    writeJsonFileSafe(getCachePath(), { data, fetchedAt }, { pretty: true })
  } catch {}
}

async function fetchCatalog(force = false): Promise<{ data: CatalogData; fetchedAt: number }> {
  const now = Date.now()
  if (!force && memCache && now - memCache.fetchedAt < CACHE_TTL_MS) {
    return memCache
  }

  const disk = readDiskCache()
  if (!force && disk && now - disk.fetchedAt < CACHE_TTL_MS) {
    memCache = disk
    return disk
  }

  try {
    const res = await fetch(MODELS_DEV_URL, {
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const data = (await res.json()) as CatalogData
    const fetchedAt = now
    memCache = { data, fetchedAt }
    writeDiskCache(data, fetchedAt)
    return { data, fetchedAt }
  } catch (err) {
    if (disk) {
      memCache = disk
      return disk
    }
    throw err
  }
}

function toProviderListItem(id: string, p: CatalogProviderInternal): CatalogProvider {
  return {
    id,
    name: p.name,
    npm: p.npm,
    api: p.api,
    env: p.env,
    doc: p.doc,
    modelCount: Object.keys(p.models).length,
  }
}

function toModelItem(m: CatalogModelInternal): CatalogModel {
  return {
    id: m.id,
    name: m.name,
    family: m.family,
    reasoning: m.reasoning,
    toolCall: m.tool_call,
    attachment: m.attachment,
    temperature: m.temperature,
    context: m.limit.context,
    output: m.limit.output,
    costInput: m.cost?.input,
    costOutput: m.cost?.output,
  }
}

function catalogErrorResponse(c: Context, err: unknown, action: 'fetch' | 'refresh'): Response {
  return apiError(
    c,
    502,
    'CATALOG_FETCH_FAILED',
    `Failed to ${action} models.dev catalog: ${errorMessage(err)}`,
  )
}

function createCatalogRoute(ctx: ServerContext): Hono {
  const app = new Hono()
  void ctx

  app.get('/providers', async (c) => {
    try {
      const { data } = await fetchCatalog()
      const providers = Object.entries(data)
        .map(([id, p]) => toProviderListItem(id, p))
        .sort((a, b) => a.name.localeCompare(b.name))
      return c.json({ providers })
    } catch (err) {
      return catalogErrorResponse(c, err, 'fetch')
    }
  })

  app.get('/providers/:id/models', async (c) => {
    const id = c.req.param('id')
    try {
      const { data } = await fetchCatalog()
      const provider = data[id]
      if (!provider) return apiError(c, 404, 'NOT_FOUND', `Provider "${id}" not found`)
      const models = Object.values(provider.models)
        .map(toModelItem)
        .sort((a, b) => a.name.localeCompare(b.name))
      return c.json({
        provider: toProviderListItem(id, provider),
        models,
      })
    } catch (err) {
      return catalogErrorResponse(c, err, 'fetch')
    }
  })

  app.get('/search', async (c) => {
    const q = c.req.query('q')
    if (!q) return apiError(c, 400, 'BAD_REQUEST', 'Query parameter q is required')
    try {
      const { data } = await fetchCatalog()
      const lower = q.toLowerCase()
      const providers: CatalogProvider[] = []
      const models: Array<CatalogProvider & { model: CatalogModel }> = []
      for (const [id, p] of Object.entries(data)) {
        const item = toProviderListItem(id, p)
        const nameMatch = p.name.toLowerCase().includes(lower) || id.toLowerCase().includes(lower)
        if (nameMatch) providers.push(item)
        for (const m of Object.values(p.models)) {
          const modelItem = toModelItem(m)
          const modelMatch =
            m.name.toLowerCase().includes(lower) ||
            m.id.toLowerCase().includes(lower) ||
            m.family?.toLowerCase().includes(lower)
          if (modelMatch) models.push({ ...item, model: modelItem })
        }
      }
      return c.json({ providers, models })
    } catch (err) {
      return catalogErrorResponse(c, err, 'fetch')
    }
  })

  app.post('/refresh', async (c) => {
    try {
      await fetchCatalog(true)
      return c.json({ refreshed: true })
    } catch (err) {
      return catalogErrorResponse(c, err, 'refresh')
    }
  })

  return app
}

export { clearCatalogCache, createCatalogRoute, fetchCatalog }
