import { createSummarizerWithFallback } from '../../core/compact.js'
import { resolveRoleModel } from '../../core/model-roles.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import { getLLMSegments } from '../../session/segments.js'
import type { Summarizer } from '../../session/types.js'
import type { Session } from '../../shared/types/message.js'
import type { ServerContext } from '../types.js'
import { resolveSessionScope } from '../util/session-scope.js'
import { resolveAgentCwd } from './session-guards.js'

async function resolveSessionSummarizer(
  ctx: ServerContext,
  session: Session,
  opts?: { maxTokens?: number; signal?: AbortSignal; domain?: 'compaction' | 'assist' },
): Promise<{ summarizer: Summarizer; sessionConfig: ServerContext['config'] }> {
  let sessionConfig = ctx.config
  let sessionRegistry = ctx.llmRegistry
  try {
    const sessionCwd = await resolveAgentCwd(ctx, session)
    const resolved = resolveSessionScope(ctx, {
      cwd: sessionCwd,
      registryKey: session.projectId ?? undefined,
      buildWithoutKey: true,
    })
    sessionConfig = resolved.config
    sessionRegistry = resolved.registry
  } catch {}
  const segs = await getLLMSegments(ctx.db, session.id)
  const lastSeg = segs[segs.length - 1]
  const fallback = {
    provider: lastSeg?.provider ?? sessionConfig.defaultProvider,
    model: lastSeg?.model ?? sessionConfig.defaultModel,
  }
  const domain = opts?.domain ?? 'compaction'
  const explicitCompaction =
    domain === 'compaction' ? sessionConfig.compaction.compactionModel : undefined
  const roleModel = resolveRoleModel(sessionConfig, 'smol', fallback)
  const provider = explicitCompaction?.provider ?? roleModel.provider
  const model = explicitCompaction?.model ?? roleModel.model
  const summarizerOpts: { maxTokens?: number; signal?: AbortSignal } = {
    ...(opts?.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
  }
  const onUsage = createLlmUsageListener({
    db: ctx.db,
    sessionId: session.id,
    projectId: session.projectId ?? null,
    registry: sessionRegistry,
    domain,
  })
  const summarizer = createSummarizerWithFallback(sessionRegistry, sessionConfig, provider, model, {
    ...summarizerOpts,
    ...(onUsage ? { onUsage } : {}),
  })
  return { summarizer, sessionConfig }
}

export { resolveSessionSummarizer }
