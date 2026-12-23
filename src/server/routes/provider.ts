import type { Context } from 'hono'
import { Hono } from 'hono'
import { decryptSecret } from '../../core/secret.js'
import { resolveRoute } from '../../llm/registry.js'
import { errorMessage, headChars } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'
import { resolveSessionScope } from '../util/session-scope.js'

type TestBody = {
  baseURL?: string
  apiKey?: string
}

type TestResult = { ok: true; models: string[] } | { ok: false; error: string }

async function probeModels(baseURL: string, apiKey: string): Promise<TestResult> {
  const base = baseURL.replace(/\/+$/, '')
  const url = `${base}/models`
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return { ok: false, error: `HTTP ${res.status} ${headChars(text, 200) || res.statusText}` }
    }
    const json = (await res.json()) as { data?: { id?: string }[] }
    const models = Array.isArray(json.data)
      ? json.data.map((m) => m.id).filter((id): id is string => typeof id === 'string')
      : []
    return { ok: true, models }
  } catch (err) {
    const msg = errorMessage(err)
    return { ok: false, error: msg }
  }
}

function createProviderRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  const resolveForProject = async (c: Context) => {
    const projectId = c.req.query('projectId')
    if (!projectId) return { config: ctx.config, registry: ctx.llmRegistry }
    const target = await getProjectOr404(ctx.db, c, projectId)
    if (!target.ok) return target.response
    const { config, registry } = resolveSessionScope(ctx, {
      cwd: target.project.worktree,
      baseline: 'disk',
      registryKey: projectId,
    })
    return { config, registry }
  }

  app.get('/', async (c) => {
    const resolved = await resolveForProject(c)
    if (resolved instanceof Response) return resolved
    const providers = resolved.config.providers.map((p) => ({
      name: p.name || (p as { _tag?: string })._tag || '',
      protocol: p.protocol ?? 'openai-compat',
      baseURL: p.baseURL ?? '',
      hasKey: !!p.apiKey,
    }))
    return c.json({ providers, defaultProvider: resolved.config.defaultProvider })
  })

  app.get('/capabilities', async (c) => {
    const provider = c.req.query('provider')
    const model = c.req.query('model')
    if (!provider || !model) {
      return apiError(c, 400, 'BAD_REQUEST', 'provider and model are required')
    }
    const project = await resolveForProject(c)
    if (project instanceof Response) return project
    try {
      const route = resolveRoute(project.registry, provider, model)
      return c.json({
        provider,
        model,
        supportsVision: route.capabilities.supportsVision,
        supportsThinking: route.capabilities.supportsThinking,
        contextWindow: route.capabilities.contextWindow,
      })
    } catch {
      return apiError(c, 404, 'NOT_FOUND', 'provider/model not registered')
    }
  })

  app.post('/test', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { baseURL, apiKey } = parsed.body as TestBody
    if (typeof baseURL !== 'string' || !baseURL) {
      return apiError(c, 400, 'BAD_REQUEST', 'baseURL is required')
    }
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(baseURL)?.[1]?.toLowerCase()
    if (!scheme || (scheme !== 'http' && scheme !== 'https')) {
      return apiError(c, 400, 'BAD_REQUEST', 'baseURL must be an http(s) URL')
    }
    const secret = apiKey ? decryptSecret(apiKey) : ''
    const result = await probeModels(baseURL, secret)
    return c.json(result)
  })

  return app
}

export { createProviderRoute, probeModels }
