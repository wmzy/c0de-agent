import { isAbsolute } from 'node:path'
import { type Context, Hono } from 'hono'
import {
  ASSIST_DEADLINE_MS,
  ASSIST_MAX_TOKENS,
  buildPredictionPrompt,
  buildRecapPrompt,
  recentTranscript,
  sanitizePrediction,
  sanitizeRecap,
} from '../../core/assist.js'
import { createSummarizerWithFallback } from '../../core/compact.js'
import type { Config } from '../../core/config.js'
import { resolveRoleModel } from '../../core/model-roles.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import { fromDirectory, getByDirectory } from '../../project/index.js'
import { archiveOriginalEntries, listArchives } from '../../session/archive.js'
import {
  BranchPointOutOfRangeError,
  forkSession,
  getBranches,
  getTree,
} from '../../session/branch.js'
import { compactSession } from '../../session/compaction.js'
import { importSessionData, parseTimestampMs } from '../../session/import.js'
import { getMessages, getSteeringAsMessages, updateEntryContent } from '../../session/message.js'
import { getLLMSegments } from '../../session/segments.js'
import {
  createSession,
  getSession,
  listAllSessions,
  listSessions,
  listSessionsByProject,
  sanitizePermissionMetadata,
  searchSessions,
  touchLastOpened,
  updateSessionMetadata,
  updateSessionTitle,
} from '../../session/session.js'
import {
  applyShakeRegions,
  collectShakeRegions,
  DEFAULT_SHAKE_CONFIG,
  toRegionViews,
} from '../../session/shake.js'
import { estimateMessageTokens } from '../../session/token.js'
import {
  emptyTrash,
  listDeletedSessions,
  listOrphanDeletedSessions,
  permanentlyDeleteSession,
  purgeEmptySession,
  rebindSession,
  resolveRestoreOwnership,
  restoreSessionCore,
  softDeleteSession,
  touchTrashSeen,
} from '../../session/trash.js'
import type { Summarizer } from '../../session/types.js'
import { generateId } from '../../shared/index.js'
import type { Session } from '../../shared/types/message.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import { uuidParamGuard } from '../middleware/uuid-param.js'
import {
  getLiveSessionOr404,
  guardSessionNotBusy,
  guardSessionNotStarting,
  hasBusySession,
  resolveAgentCwd,
  workflowRunIdFor,
} from '../runtime/session-guards.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'
import { resolveSessionScope } from '../util/session-scope.js'

export const SESSION_NOT_FOUND_MESSAGE = '会话不存在或已删除'

function createSessionRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.post('/import', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    if (body.version !== 1 || !body.session || !Array.isArray(body.messages)) {
      return apiError(
        c,
        400,
        'INVALID_EXPORT',
        '无效的会话导出 JSON：需要 version/session/messages 字段',
      )
    }
    const srcSession = body.session as { title?: unknown; parentId?: unknown; metadata?: unknown }
    const MAX_IMPORT_MESSAGES = 20000
    const MAX_IMPORT_ARCHIVES = 2000
    if (body.messages.length > MAX_IMPORT_MESSAGES) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入消息数 ${body.messages.length} 超过上限 ${MAX_IMPORT_MESSAGES}`,
      )
    }
    if (Array.isArray(body.archives) && body.archives.length > MAX_IMPORT_ARCHIVES) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入归档数 ${body.archives.length} 超过上限 ${MAX_IMPORT_ARCHIVES}`,
      )
    }
    const projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : ''
    if (!projectId) {
      return apiError(c, 400, 'PROJECT_REQUIRED', '导入会话必须指定目标项目（projectId）')
    }
    const target = await getProjectOr404(ctx.db, c, projectId, '目标项目不存在')
    if (!target.ok) return target.response
    const title =
      typeof srcSession.title === 'string' && srcSession.title ? srcSession.title : '导入的会话'
    const importPermissions = body.importPermissions === true
    const metadata: Record<string, unknown> = {}
    if (importPermissions) {
      Object.assign(metadata, sanitizePermissionMetadata(srcSession.metadata))
    }
    const importedMsgs = body.messages as Array<{ createdAt?: unknown }>
    let maxMsgTs = 0
    for (const m of importedMsgs) {
      const raw = m?.createdAt
      const ts = typeof raw === 'number' || typeof raw === 'string' ? parseTimestampMs(raw) : null
      if (ts !== null && ts > 0 && ts > maxMsgTs) maxMsgTs = ts
    }
    const srcMetaAny = srcSession.metadata as { segments?: unknown } | undefined
    if (maxMsgTs > 0 && Array.isArray(srcMetaAny?.segments)) {
      metadata.segments = srcMetaAny.segments
        .filter(
          (seg): seg is Record<string, unknown> =>
            !!seg &&
            typeof seg === 'object' &&
            !Array.isArray(seg) &&
            typeof (seg as { provider?: unknown }).provider === 'string' &&
            typeof (seg as { model?: unknown }).model === 'string' &&
            Array.isArray((seg as { calls?: unknown }).calls),
        )
        .map((seg) => ({
          ...seg,
          calls: (seg.calls as Array<Record<string, unknown>>)
            .filter((c) => {
              const ts = c?.timestamp
              return typeof ts === 'number' && ts > 0 && ts <= maxMsgTs
            })
            .map(({ id: _stripped, ...rest }) => rest),
        }))
    }
    const flattened = typeof srcSession.parentId === 'string' && srcSession.parentId.length > 0
    const result = await importSessionData(ctx.db, {
      title,
      projectId,
      messages: body.messages as Parameters<typeof importSessionData>[1]['messages'],
      archives: Array.isArray(body.archives)
        ? (body.archives as Parameters<typeof importSessionData>[1]['archives'])
        : [],
      metadata,
    })
    return c.json({ ok: true, ...result, flattened, permissionsMigrated: importPermissions })
  })

  app.post('/', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    const title = typeof body.title === 'string' ? body.title : 'New Session'
    const directory = typeof body.directory === 'string' ? body.directory : undefined
    const explicitProjectId = typeof body.projectId === 'string' ? body.projectId : undefined
    const source = body.source === 'cli' ? 'cli' : undefined
    const agentType = source === 'cli' && body.agentType === 'print' ? 'print' : undefined
    const worktreePath =
      typeof body.worktreePath === 'string' && isAbsolute(body.worktreePath)
        ? body.worktreePath
        : undefined
    if (source !== 'cli' && body.worktreePath !== undefined) {
      return apiError(c, 400, 'BAD_REQUEST', 'worktreePath 仅 source=cli 会话可指定')
    }
    if (source === 'cli' && !worktreePath) {
      return apiError(
        c,
        400,
        'WORKTREE_PATH_REQUIRED',
        'CLI 会话必须指定工作目录 worktreePath（绝对路径）',
      )
    }
    let projectId: string | undefined
    if (directory) {
      const project = await fromDirectory(ctx.db, directory)
      projectId = project.id
    } else if (explicitProjectId) {
      projectId = explicitProjectId
    } else if (source === 'cli' && worktreePath) {
      projectId = (await getByDirectory(ctx.db, worktreePath))?.id
    }
    if (!projectId && source !== 'cli') {
      return apiError(
        c,
        400,
        'PROJECT_REQUIRED',
        '创建会话必须指定项目：传 directory（自动解析）或 projectId',
      )
    }
    if (explicitProjectId) {
      const target = await getProjectOr404(ctx.db, c, explicitProjectId, '目标项目不存在')
      if (!target.ok) return target.response
    }
    const session = await createSession(
      ctx.db,
      title,
      projectId,
      agentType,
      source,
      undefined,
      worktreePath,
      undefined,
      ctx.hookRunner,
    )
    return c.json(session, 201)
  })

  app.get('/', async (c) => {
    const projectId = c.req.query('projectId')
    const all = c.req.query('all') === '1' || c.req.query('all') === 'true'
    if (all) {
      const sessions = await listAllSessions(ctx.db)
      return c.json(projectId ? sessions.filter((s) => s.projectId === projectId) : sessions)
    }
    const sessions = projectId
      ? await listSessionsByProject(ctx.db, projectId)
      : await listSessions(ctx.db)
    return c.json(sessions)
  })

  app.get('/tree', async (c) => {
    const tree = await getTree(ctx.db)
    return c.json(tree)
  })

  app.get('/search', async (c) => {
    const q = c.req.query('q') ?? ''
    const projectId = c.req.query('projectId')
    const includeDeleted =
      c.req.query('includeDeleted') === '1' || c.req.query('includeDeleted') === 'true'
    if (!q.trim()) return c.json({ results: [] })
    const results = await searchSessions(ctx.db, q, projectId, { includeDeleted })
    return c.json({ results })
  })

  app.get('/deleted', async (c) => {
    const projectId = c.req.query('projectId')
    if (c.req.query('orphan') === '1') {
      return c.json(await listOrphanDeletedSessions(ctx.db))
    }
    await touchTrashSeen(ctx.db, projectId ? { projectId } : {})
    return c.json(await listDeletedSessions(ctx.db, projectId))
  })

  app.get('/deleted/orphans/count', async (c) => {
    const orphans = await listOrphanDeletedSessions(ctx.db)
    return c.json({ count: orphans.length })
  })

  app.post('/deleted/orphans/seen', async (c) => {
    const touched = await touchTrashSeen(ctx.db, { orphan: true })
    return c.json({ ok: true, touched })
  })

  app.delete('/deleted', async (c) => {
    const projectId = c.req.query('projectId')
    const count = await emptyTrash(ctx.db, projectId)
    return c.json({ ok: true, deleted: count })
  })

  const guardSessionId = uuidParamGuard('id', 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
  app.use('/:id', guardSessionId)
  app.use('/:id/*', guardSessionId)

  app.get('/:id', async (c) => {
    const live = await getLiveSessionOr404(ctx, c, c.req.param('id'), {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    return c.json(live.session)
  })

  app.patch('/:id', async (c) => {
    const id = c.req.param('id')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const title = typeof parsed.body.title === 'string' ? parsed.body.title.trim() : ''
    if (!title) return apiError(c, 400, 'BAD_REQUEST', 'title is required')
    if (title.length > 120) {
      return apiError(c, 400, 'BAD_REQUEST', 'title must be at most 120 characters')
    }
    const live = await getLiveSessionOr404(ctx, c, id)
    if (!live.ok) return live.response
    await updateSessionTitle(ctx.db, id, title)
    return c.json({ ok: true, title })
  })

  app.post('/:id/fork', async (c) => {
    const id = c.req.param('id')
    const existing = await getLiveSessionOr404(ctx, c, id)
    if (!existing.ok) return existing.response
    const busy = guardSessionNotBusy(ctx, c, id, '分支')
    if (busy) return busy
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const rawIndex = parsed.body.messageIndex
    let messageIndex =
      typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : undefined
    if (messageIndex === undefined || !Number.isFinite(messageIndex)) {
      const messages = await getMessages(ctx.db, id)
      if (messages.length === 0) {
        return apiError(c, 400, 'EMPTY_SESSION', '空会话无法分支')
      }
      messageIndex = messages.length - 1
    }
    try {
      const forked = await forkSession(ctx.db, id, messageIndex, ctx.hookRunner)
      return c.json(forked, 201)
    } catch (error) {
      if (error instanceof BranchPointOutOfRangeError) {
        return apiError(c, 400, 'BRANCH_POINT_OUT_OF_RANGE', error.message)
      }
      const message = errorMessage(error)
      if (message.startsWith('Session not found')) {
        return apiError(c, 404, 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
      }
      return apiError(c, 500, 'FORK_FAILED', message)
    }
  })

  app.delete('/:id', async (c) => {
    const id = c.req.param('id')
    const starting = guardSessionNotStarting(ctx, c, id)
    if (starting) return starting
    const busyWorkflowId = workflowRunIdFor(ctx, id)
    if (busyWorkflowId) {
      ctx.agentManager.abortCascade(busyWorkflowId)
    }
    ctx.agentManager.abortCascade(id)
    const ok = await softDeleteSession(ctx.db, id)
    if (!ok) return apiError(c, 404, 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
    return c.body(null, 204)
  })

  app.delete('/:id/forever', async (c) => {
    let count: number
    try {
      count = await permanentlyDeleteSession(ctx.db, c.req.param('id'))
    } catch {
      return apiError(c, 404, 'NOT_FOUND', '会话不存在或不在回收站')
    }
    if (count === 0) return apiError(c, 404, 'NOT_FOUND', '会话不存在或不在回收站')
    return c.json({ ok: true, deleted: count })
  })

  app.delete('/:id/empty', async (c) => {
    const ok = await purgeEmptySession(ctx.db, c.req.param('id'))
    if (!ok) {
      return apiError(c, 409, 'SESSION_NOT_EMPTY', '会话不存在或非空（请使用常规删除，移入回收站）')
    }
    return c.json({ ok: true })
  })

  app.get('/:id/archives', async (c) => {
    const id = c.req.param('id')
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response
    const q = c.req.query('q')
    const archives = await listArchives(ctx.db, id, q)
    return c.json({ archives })
  })

  app.get('/:id/export', async (c) => {
    const id = c.req.param('id')
    const live = await getLiveSessionOr404(ctx, c, id)
    if (!live.ok) return live.response
    const session = live.session
    const messages = await getMessages(ctx.db, id)
    const archives = await listArchives(ctx.db, id)
    const includeSnapshots = c.req.query('includeSnapshots') === '1'
    const includePermissions = c.req.query('includePermissions') === '1'
    const exportSession = includePermissions
      ? session
      : {
          ...session,
          metadata: (() => {
            const m = { ...((session.metadata ?? {}) as Record<string, unknown>) }
            delete m.permissionMode
            delete m.alwaysAllow
            return m
          })(),
        }
    return c.json({
      version: 1,
      exportedAt: new Date().toISOString(),
      session: exportSession,
      messages,
      archives: includeSnapshots
        ? archives
        : archives.map((a) => ({ ...a, fileSnapshots: undefined })),
    })
  })

  app.post('/:id/restore', async (c) => {
    const id = c.req.param('id')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    const requestProjectId =
      typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined
    const preferCurrentProject = body.restoreMode === 'current-project'
    const result = await restoreSessionCore(ctx.db, id)
    if (!result.restored) return apiError(c, 404, 'NOT_FOUND', '会话不存在或未删除')
    const session = await getSession(ctx.db, id)
    const ownership = await resolveRestoreOwnership(ctx.db, result.restoredIds, session, {
      fallbackProjectId: requestProjectId,
      skipRebuild: preferCurrentProject,
    })
    return c.json({
      ok: true,
      rebound: ownership.status === 'rebuilt' || ownership.status === 'assigned',
      orphaned: ownership.status === 'unowned',
      recreatedProject:
        ownership.status === 'rebuilt'
          ? { id: ownership.project.id, name: ownership.project.name }
          : null,
      restoredAncestorCount: result.restoredAncestorCount,
      crossedBatchAncestor: result.crossedBatchAncestor,
      leftBehindDescendantCount: result.leftBehindDescendantCount,
      adoptedCount: ownership.adoptedCount,
    })
  })

  app.post('/:id/rebind', async (c) => {
    const id = c.req.param('id')
    const busy = guardSessionNotBusy(ctx, c, id, '更改归属')
    if (busy) return busy
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const projectId =
      typeof parsed.body.projectId === 'string' && parsed.body.projectId
        ? parsed.body.projectId
        : ''
    if (!projectId) return apiError(c, 400, 'PROJECT_REQUIRED', 'projectId is required')
    const target = await getProjectOr404(ctx.db, c, projectId, '目标项目不存在')
    if (!target.ok) return target.response
    const project = target.project
    const ok = await rebindSession(ctx.db, id, project)
    if (!ok) return apiError(c, 404, 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
    return c.json({ ok: true, projectId: project.id })
  })

  app.get('/:id/messages', async (c) => {
    const id = c.req.param('id')
    const live = await getLiveSessionOr404(ctx, c, id, {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    const [messages, steering] = await Promise.all([
      getMessages(ctx.db, id),
      getSteeringAsMessages(ctx.db, id),
    ])
    if (steering.length === 0) return c.json(messages)
    return c.json([...messages, ...steering].sort((a, b) => a.createdAt - b.createdAt))
  })

  app.get('/:id/llm-details', async (c) => {
    const run = ctx.agentManager.get(c.req.param('id'))
    if (run) return c.json(run.state.segments)
    const live = await getLiveSessionOr404(ctx, c, c.req.param('id'), {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    const persisted = await getLLMSegments(ctx.db, c.req.param('id'))
    return c.json(persisted)
  })

  const resolveSessionSummarizer = async (
    session: Session,
    opts?: { maxTokens?: number; signal?: AbortSignal; domain?: 'compaction' | 'assist' },
  ): Promise<{ summarizer: Summarizer; sessionConfig: Config }> => {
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
    const summarizer = createSummarizerWithFallback(
      sessionRegistry,
      sessionConfig,
      provider,
      model,
      { ...summarizerOpts, ...(onUsage ? { onUsage } : {}) },
    )
    return { summarizer, sessionConfig }
  }

  app.post('/:id/compact', async (c) => {
    const id = c.req.param('id')
    const busy = guardSessionNotBusy(ctx, c, id, '压缩')
    if (busy) return busy
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response
    const { summarizer, sessionConfig } = await resolveSessionSummarizer(live.session)
    try {
      const result = await compactSession(ctx.db, id, summarizer, {
        keepRecentTokens: sessionConfig.compaction.keepRecentTokens,
      })
      return c.json(result)
    } catch (e) {
      return apiError(
        c,
        500,
        'COMPACTION_FAILED',
        e instanceof Error ? e.message : 'Compaction failed',
      )
    }
  })

  const isInterruptedLastRun = (status: string | undefined): boolean =>
    status === 'running' || status === 'paused'

  app.get('/:id/status', async (c) => {
    const busyWorkflowId = workflowRunIdFor(ctx, c.req.param('id'))
    if (busyWorkflowId) {
      const wfRun = ctx.agentManager.get(busyWorkflowId)
      if (wfRun) return c.json(wfRun.state.status)
    }
    const run = ctx.agentManager.get(c.req.param('id'))
    if (run) return c.json(run.state.status)
    const session = await getSession(ctx.db, c.req.param('id'))
    if (isInterruptedLastRun(session?.metadata.lastRun?.status)) {
      return c.json({ _tag: 'interrupted' })
    }
    return c.json({ _tag: 'idle' })
  })

  const assistPrereq = async (
    c: Context,
    id: string,
    feature: 'prediction' | 'recap',
  ): Promise<
    | { ok: true; session: Session; transcript: string; lastMessageId: string }
    | { ok: false; response: Response }
  > => {
    const assist = ctx.config.assist
    const enabled = feature === 'prediction' ? assist?.predictionEnabled : assist?.recapEnabled
    if (!enabled) return { ok: false, response: apiError(c, 404, 'NOT_FOUND', 'Feature disabled') }
    const busy = hasBusySession(ctx, id)
    if (busy === 'run' || busy === 'workflow') {
      return { ok: false, response: apiError(c, 409, 'RUN_ACTIVE', 'Session has an active run') }
    }
    const live = await getLiveSessionOr404(ctx, c, id)
    if (!live.ok) return { ok: false, response: live.response }
    const { session } = live
    if (isInterruptedLastRun(session.metadata.lastRun?.status)) {
      return { ok: false, response: apiError(c, 409, 'RUN_ACTIVE', 'Session has an active run') }
    }
    const messages = await getMessages(ctx.db, id)
    const transcript = recentTranscript(messages)
    const last = messages[messages.length - 1]
    if (!transcript || !last) {
      return { ok: false, response: apiError(c, 409, 'EMPTY_SESSION', 'Session has no messages') }
    }
    return { ok: true, session, transcript, lastMessageId: last.id }
  }

  const runAssistTurn = async (session: Session, prompt: string): Promise<string> => {
    const { summarizer } = await resolveSessionSummarizer(session, {
      maxTokens: ASSIST_MAX_TOKENS,
      signal: AbortSignal.timeout(ASSIST_DEADLINE_MS),
      domain: 'assist',
    })
    return summarizer(prompt)
  }

  app.post('/:id/predict-prompt', async (c) => {
    const id = c.req.param('id')
    const prereq = await assistPrereq(c, id, 'prediction')
    if (!prereq.ok) return prereq.response
    try {
      const reply = await runAssistTurn(prereq.session, buildPredictionPrompt(prereq.transcript))
      return c.json({ prediction: sanitizePrediction(reply) })
    } catch {
      return c.json({ prediction: null })
    }
  })

  app.get('/:id/recap', async (c) => {
    const id = c.req.param('id')
    const prereq = await assistPrereq(c, id, 'recap')
    if (!prereq.ok) return prereq.response
    const cached = prereq.session.metadata.lastRecap
    if (cached && cached.anchorId === prereq.lastMessageId) {
      return c.json({ recap: cached.text, cached: true })
    }
    try {
      const reply = await runAssistTurn(prereq.session, buildRecapPrompt(prereq.transcript))
      const recap = sanitizeRecap(reply)
      if (recap) {
        await updateSessionMetadata(ctx.db, id, (meta) => {
          meta.lastRecap = { anchorId: prereq.lastMessageId, text: recap, createdAt: Date.now() }
          return meta
        })
      }
      return c.json({ recap, cached: false })
    } catch (e) {
      return apiError(c, 500, 'RECAP_FAILED', e instanceof Error ? e.message : 'Recap failed')
    }
  })

  app.post('/:id/shake/preview', async (c) => {
    const id = c.req.param('id')
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response
    const messages = await getMessages(ctx.db, id)
    const manualConfig = { ...DEFAULT_SHAKE_CONFIG, protectTokens: 0, minSavings: 0 }
    const regions = collectShakeRegions(messages, manualConfig)
    const views = toRegionViews(regions, DEFAULT_SHAKE_CONFIG, messages)
    return c.json({ regions: views })
  })

  app.post('/:id/shake/apply', async (c) => {
    const id = c.req.param('id')
    const busy = guardSessionNotBusy(ctx, c, id, ' Shake')
    if (busy) return busy
    const live = await getLiveSessionOr404(ctx, c, id, { requireLive: false })
    if (!live.ok) return live.response

    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    if (body.regionIds !== undefined && !Array.isArray(body.regionIds)) {
      return apiError(c, 400, 'INVALID_REGIONS', 'regionIds 必须是数组')
    }
    const regionIds = (body.regionIds as string[] | undefined) ?? []

    const messages = await getMessages(ctx.db, id)
    const manualConfig = { ...DEFAULT_SHAKE_CONFIG, protectTokens: 0, minSavings: 0 }
    const regions = collectShakeRegions(messages, manualConfig)

    const availableIds = new Set(regions.map((r) => r.id))
    const unknownIds = regionIds.filter((rid) => !availableIds.has(rid))
    if (unknownIds.length > 0) {
      return apiError(c, 400, 'INVALID_REGIONS', '消息已变化，请重新预览')
    }

    const selectedSet = new Set(regionIds)
    const selected = regions.filter((r) => selectedSet.has(r.id))
    if (selected.length === 0) {
      return c.json({ shaken: 0, archiveId: '' })
    }

    const affectedIds = [...new Set(selected.map((r) => r.messageId))]
    const originalMessages = messages.filter((m) => affectedIds.includes(m.id))

    const archiveId = generateId()
    const totalTokens = selected.reduce((sum, r) => sum + r.tokens, 0)
    await archiveOriginalEntries(
      ctx.db,
      id,
      originalMessages,
      'shake',
      `Shaken ${selected.length} regions, saved ${totalTokens} tokens`,
      archiveId,
    )

    const shakenMessages = applyShakeRegions(messages, selected)

    for (const msg of shakenMessages) {
      if (!affectedIds.includes(msg.id)) continue
      await updateEntryContent(ctx.db, msg.id, msg.content, estimateMessageTokens(msg.content))
    }

    return c.json({ shaken: selected.length, archiveId })
  })

  app.post('/:id/open', async (c) => {
    const id = c.req.param('id')
    const live = await getLiveSessionOr404(ctx, c, id, {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    await touchLastOpened(ctx.db, id)
    return c.json({ ok: true })
  })

  app.get('/:id/branches', async (c) => {
    const branches = await getBranches(ctx.db, c.req.param('id'))
    return c.json(branches)
  })

  return app
}

export { createSessionRoute }
