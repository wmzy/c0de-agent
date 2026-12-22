import { readFile, stat } from 'node:fs/promises'
import { type Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import {
  type AdvisorNote,
  type AdvisorRuntimeHandle,
  createAdvisorRuntime,
  renderAdvisoryNote,
  resolveAdvisorSettings,
} from '../../advisor/index.js'
import { createAgent, runAgent } from '../../core/agent.js'
import type { Config } from '../../core/config.js'
import { getLogger } from '../../core/logger.js'
import { runManualCompact } from '../../core/loop.js'
import { buildMagicKeywordNotices } from '../../core/magic-keywords.js'
import { preflightRoute } from '../../core/provider-registry.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import { isSlashCommandRunEnabled, parseSlashInput } from '../../core/slash.js'
import { injectSteering } from '../../core/steering.js'
import { createWorkflowRegistry, discoverWorkflows } from '../../core/workflows/index.js'
import type { Registry } from '../../llm/registry.js'
import { refreshDirtyMCPSessions } from '../../mcp/index.js'
import { getProject } from '../../project/project.js'
import { compactSession } from '../../session/compaction.js'
import { appendMessage, getEntries, getMessages, insertEntry } from '../../session/message.js'
import { getLLMSegments } from '../../session/segments.js'
import {
  consumeBudgetPauseMarker,
  getSession,
  isPermissionMode,
  markUnfinishedTurn,
  takePendingSubagentNotices,
  updateSessionLastRun,
  updateSessionMetadata,
} from '../../session/session.js'
import { upsertFileSnapshot } from '../../session/snapshot.js'
import { upgradeTemporarySession } from '../../session/trash.js'
import { budgetGateEnabled } from '../../session/usage.js'
import { isSessionMode, permissionTimeoutPauseReason } from '../../shared/permissions.js'
import type { AgentConfig } from '../../shared/types/agent.js'
import type { MessageContent } from '../../shared/types/message.js'
import { errorMessage } from '../../shared/utils/string.js'
import { PROJECT_BOUND_TOOLS, resolveEnabledToolNames } from '../../tools/index.js'
import { autoAllowChecker } from '../../tools/permission.js'
import type { FollowUpEntry } from '../agent-manager.js'
import { apiError } from '../middleware/error.js'
import { createInteractivePermissionChecker } from '../permission/interactive.js'
import {
  createStreamPermissionChecker,
  resolvePermissionTimeoutAction,
} from '../permission/stream-checker.js'
import { buildLoopDeps, childRunBridge } from '../runtime/loop-deps.js'
import {
  AgentCwdError,
  type ChatSession,
  getLiveSessionOr404,
  guardSessionNotBusy,
  guardSessionNotStarting,
  resolveAgentCwd,
  workflowRunIdFor,
} from '../runtime/session-guards.js'
import { resolveSessionSummarizer } from '../runtime/session-summarizer.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { safeResolve } from '../util/safe-path.js'
import { resolveSessionScope } from '../util/session-scope.js'
import {
  commandResultText,
  emitSseDone,
  emitSseError,
  emitSseEvent,
  emitSseText,
  startHeartbeat,
} from '../util/sse.js'
import {
  directoryTrustGateResponse,
  resolveWorkflowEntry,
  trustGateResponse,
} from './trust-gate.js'
import { createSlashWorkflowEmitter, runWorkflowChannel } from './workflow-run.js'

type SessionIdBodyResult =
  { ok: true; sessionId: string; body: Record<string, unknown> } | { ok: false; response: Response }

async function readSessionIdBody(c: Context): Promise<SessionIdBodyResult> {
  const parsed = await readJsonObject(c)
  if (!parsed.ok) return { ok: false, response: parsed.response }
  const sessionId = typeof parsed.body.sessionId === 'string' ? parsed.body.sessionId : ''
  if (!sessionId) {
    return { ok: false, response: apiError(c, 400, 'BAD_REQUEST', 'sessionId is required') }
  }
  return { ok: true, sessionId, body: parsed.body }
}

type ChatRunEnv = {
  c: Context
  ctx: ServerContext
  sessionId: string
  session: Exclude<ChatSession, null>
  body: Record<string, unknown>
  message: string | undefined
  images: Array<{ mediaType: string; data: string }> | undefined
  cwd: string
  sessionConfig: Config
  sessionDefaultMode: 'default' | 'auto' | undefined
  sessionRegistry: Registry
  permissionTimeoutAction: 'pause' | 'deny'
}

type ChatStageResult<T> = { ok: true; value: T } | { ok: false; response: Response }

async function parseChatRequestBody(c: Context): Promise<
  ChatStageResult<{
    body: Record<string, unknown>
    sessionId: string
    message: string | undefined
    images: Array<{ mediaType: string; data: string }> | undefined
    isContinue: boolean
  }>
> {
  const bodyParsed = await readJsonObject(c)
  if (!bodyParsed.ok) return { ok: false, response: bodyParsed.response }
  const { body } = bodyParsed
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
  const message = typeof body.message === 'string' ? body.message : undefined
  const images = body.images as Array<{ mediaType: string; data: string }> | undefined
  const isContinue = body.continue === true

  if (!sessionId || (!message && !images?.length && !isContinue)) {
    return {
      ok: false,
      response: apiError(c, 400, 'BAD_REQUEST', '消息内容不能为空：请输入文字或附带图片后再发送'),
    }
  }
  if (isContinue && (message || images?.length)) {
    return {
      ok: false,
      response: apiError(c, 400, 'BAD_REQUEST', 'continue 不能与 message/images 同时提供'),
    }
  }
  const requestEffort = body.reasoningEffort
  if (
    requestEffort !== undefined &&
    requestEffort !== 'low' &&
    requestEffort !== 'medium' &&
    requestEffort !== 'high'
  ) {
    return {
      ok: false,
      response: apiError(c, 400, 'BAD_REQUEST', 'reasoningEffort 必须是 low | medium | high'),
    }
  }
  if (images !== undefined) {
    if (!Array.isArray(images)) {
      return { ok: false, response: apiError(c, 400, 'INVALID_IMAGES', 'images 必须是数组') }
    }
    const MAX_IMAGE_COUNT = 6
    const MAX_IMAGE_BYTES = 8 * 1024 * 1024
    if (images.length > MAX_IMAGE_COUNT) {
      return {
        ok: false,
        response: apiError(
          c,
          400,
          'TOO_MANY_IMAGES',
          `最多 ${MAX_IMAGE_COUNT} 张图片（收到 ${images.length} 张）`,
        ),
      }
    }
    for (const img of images) {
      if (
        img === null ||
        typeof img !== 'object' ||
        Array.isArray(img) ||
        typeof img.mediaType !== 'string' ||
        !img.mediaType.startsWith('image/') ||
        typeof img.data !== 'string' ||
        img.data.length === 0
      ) {
        return {
          ok: false,
          response: apiError(
            c,
            400,
            'INVALID_IMAGE',
            'images 每项必须是 { mediaType: "image/...", data: "<base64>" }',
          ),
        }
      }
      let bytes = img.data.length
      try {
        bytes = Buffer.from(img.data, 'base64').length
      } catch {}
      if (bytes > MAX_IMAGE_BYTES) {
        const mb = (bytes / (1024 * 1024)).toFixed(1)
        return {
          ok: false,
          response: apiError(
            c,
            400,
            'IMAGE_TOO_LARGE',
            `图片大小 ${mb}MB 超过上限 ${MAX_IMAGE_BYTES / (1024 * 1024)}MB`,
          ),
        }
      }
    }
  }
  return { ok: true, value: { body, sessionId, message, images, isContinue } }
}

async function restoreChatSession(
  ctx: ServerContext,
  c: Context,
  sessionId: string,
): Promise<ChatStageResult<Exclude<ChatSession, null>>> {
  const live = await getLiveSessionOr404(ctx, c, sessionId, {
    deletedMessage: '会话不存在或已删除（如需继续对话请先从回收站恢复）',
  })
  if (!live.ok) return live
  const session = live.session
  if (session.agentType === 'print' || session.agentType === 'workflow') {
    await upgradeTemporarySession(ctx.db, sessionId).catch(() => {})
  }

  const permissionMode = session.metadata.permissionMode
  if (isPermissionMode(permissionMode)) {
    ctx.sessionPermissionModes.set(sessionId, permissionMode)
  }
  if (!ctx.sessionAlwaysAllow.has(sessionId)) {
    const list = (session.metadata as { alwaysAllow?: unknown }).alwaysAllow
    ctx.sessionAlwaysAllow.set(
      sessionId,
      Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string') : [],
    )
  }
  return { ok: true, value: session }
}

async function resolveChatProjectEnv(
  ctx: ServerContext,
  c: Context,
  session: Exclude<ChatSession, null>,
  cwd: string,
): Promise<
  ChatStageResult<{
    sessionConfig: Config
    sessionDefaultMode: 'default' | 'auto' | undefined
    sessionRegistry: Registry
    permissionTimeoutAction: 'pause' | 'deny'
  }>
> {
  const scope = resolveSessionScope(ctx, { cwd, registryKey: session.projectId ?? undefined })
  const sessionConfig = scope.config
  const sessionDefaultMode = scope.projectScope?.permission?.defaultMode
  if (session.projectId) {
    const project = await getProject(ctx.db, session.projectId)
    if (project) {
      const response = trustGateResponse(c, project)
      if (response) return { ok: false, response }
    }
  } else if (cwd !== ctx.cwd) {
    const response = directoryTrustGateResponse(c, cwd)
    if (response) return { ok: false, response }
  }
  return {
    ok: true,
    value: {
      sessionConfig,
      sessionDefaultMode,
      sessionRegistry: scope.registry,
      permissionTimeoutAction: resolvePermissionTimeoutAction(sessionConfig),
    },
  }
}

async function runWorkflowSlashChannel(
  ctx: ServerContext,
  opts: {
    c: Context
    sessionId: string
    projectId: string | null
    cwd: string
    sessionConfig: Config
    sessionDefaultMode: 'default' | 'auto' | undefined
    sessionRegistry: Registry
    workflowArgs: string
  },
): Promise<Response> {
  const { c, sessionId, projectId, cwd, sessionConfig } = opts
  const busy = guardSessionNotBusy(ctx, c, sessionId, '运行工作流')
  if (busy) return busy
  const parts = opts.workflowArgs.split(/\s+/).filter(Boolean)
  const name = parts[1]
  if (!name) {
    return apiError(c, 400, 'BAD_REQUEST', 'Usage: /workflow run <name> [args]')
  }
  const wfArgs = parts.slice(2).join(' ')
  const registry = ctx.workflowRegistry ?? createWorkflowRegistry()
  const { entry, trusted } = await resolveWorkflowEntry(ctx, { name, registry, projectId })
  if (!entry) {
    const discovered = trusted ? await discoverWorkflows(cwd) : []
    const available = [
      ...registry.list().map((e) => e.meta.name),
      ...discovered.map((e) => e.meta.name),
    ].join(', ')
    return streamSSE(c, async (stream) => {
      await emitSseText(stream, `未知工作流："${name}"。可用：${available || '(无)'}`)
    })
  }

  return runWorkflowChannel(ctx, {
    c,
    registry,
    name,
    entry,
    args: wfArgs,
    cwd,
    projectId: projectId ?? undefined,
    sessionConfig,
    sessionDefaultMode: opts.sessionDefaultMode,
    sessionRegistry: opts.sessionRegistry,
    hostSessionId: sessionId,
    tryAcquireBusyMessage: '该工作流会话已有进行中的执行',
    permissionPauseReason: permissionTimeoutPauseReason('对话'),
    createEmitter: createSlashWorkflowEmitter,
  })
}

async function dispatchSlashCommand(
  env: ChatRunEnv,
  parsed: { name: string; args: string },
): Promise<Response | undefined> {
  const { ctx, c, sessionId, body, sessionConfig, sessionDefaultMode, sessionRegistry, cwd } = env
  const registry = ctx.pluginRegistry.slashRegistry
  const cmd = registry.get(parsed.name)
  if (!cmd) return undefined
  const MUTATING_SLASH = new Set(['compact', 'clear', 'fork'])
  if (MUTATING_SLASH.has(parsed.name)) {
    const busy = guardSessionNotBusy(ctx, c, sessionId, `执行 /${parsed.name}`)
    if (busy) {
      if (
        parsed.name === 'compact' &&
        (ctx.agentManager.get(sessionId) !== undefined || ctx.agentManager.isStarting(sessionId))
      ) {
        const position = ctx.agentManager.enqueueFollowUp(sessionId, { kind: 'compact' })
        return streamSSE(c, async (stream) => {
          await emitSseText(stream, `已排队：当前运行结束后自动压缩（队列第 ${position} 位）`)
        })
      }
      return busy
    }
  }
  if (!isSlashCommandRunEnabled(cmd, sessionConfig.slashCommands?.enabled)) {
    return streamSSE(c, async (stream) => {
      await emitSseText(stream, `斜杠命令 /${parsed.name} 未启用（config.slashCommands.enabled）`)
    })
  }
  if (
    (parsed.name === 'workflow' && /^run(?:\s|$)/.test(parsed.args.trim())) ||
    parsed.name === 'review'
  ) {
    const workflowArgs =
      parsed.name === 'review' ? `run review ${parsed.args}`.trim() : parsed.args.trim()
    return runWorkflowSlashChannel(ctx, {
      c,
      sessionId,
      projectId: env.session.projectId,
      cwd,
      sessionConfig,
      sessionDefaultMode,
      sessionRegistry,
      workflowArgs,
    })
  }
  const commandCtx = {
    cwd,
    config: sessionConfig,
    sessionId,
    channel: 'web' as const,
    slashRegistry: registry,
    workflowRegistry: ctx.workflowRegistry,
    deps: {
      db: ctx.db,
      config: sessionConfig,
      cwd,
      permission: autoAllowChecker,
      toolRegistry: ctx.toolRegistry,
      llmRegistry: sessionRegistry,
      urlRegistry: ctx.urlRegistry,
      hookRunner: ctx.hookRunner,
      agentRegistry: ctx.agentRegistry,
      registerChildRun: childRunBridge(ctx.agentManager),
      ...(budgetGateEnabled(sessionConfig.usage) ? { budgetPause: true } : {}),
    },
  }
  return streamSSE(c, async (stream) => {
    const stopHeartbeat = startHeartbeat(stream)
    try {
      const permissionChecker = createStreamPermissionChecker(ctx, {
        stream,
        sessionId,
        defaultMode: sessionDefaultMode,
        timeoutAction: env.permissionTimeoutAction,
        rules: env.sessionConfig.permission.rules ?? [],
        onPauseExpired: () =>
          ctx.agentManager.pauseCascade(sessionId, permissionTimeoutPauseReason('对话')),
      })
      const streamCommandCtx = {
        ...commandCtx,
        deps: { ...commandCtx.deps, permission: permissionChecker },
      }
      const result = await cmd.execute(parsed.args, streamCommandCtx)
      if (result._tag === 'compact') {
        const provider = (body.provider as string) ?? sessionConfig.defaultProvider
        const model = (body.model as string) ?? sessionConfig.defaultModel
        try {
          for await (const event of runManualCompact(
            env.session,
            { provider, model, plugins: sessionConfig.plugins.enabled },
            commandCtx.deps,
          )) {
            await emitSseEvent(stream, event._tag, event)
          }
        } catch (e) {
          await emitSseError(stream, e)
        }
        await emitSseDone(stream)
      } else if (result._tag === 'error') {
        await emitSseError(stream, result)
        await emitSseDone(stream)
      } else {
        await emitSseText(stream, commandResultText(result))
      }
    } catch (e) {
      await emitSseError(stream, e)
      await emitSseDone(stream)
    } finally {
      stopHeartbeat()
    }
  })
}

async function buildUserContent(env: ChatRunEnv): Promise<ChatStageResult<MessageContent[]>> {
  const { ctx, c, cwd, body, message, images } = env
  const userContent: MessageContent[] = message ? [{ _tag: 'text', text: message }] : []
  if (images?.length) {
    for (const img of images) {
      userContent.push({ _tag: 'image', mediaType: img.mediaType, data: img.data })
    }
  }

  const mentionedAgents = (body.agents as string[]) ?? []
  if (mentionedAgents.length > 0) {
    const valid = mentionedAgents
      .map((n) => ctx.agentRegistry.get(n))
      .filter((d): d is NonNullable<typeof d> => Boolean(d && d.mode !== 'primary'))
    const validNames = new Set(valid.map((d) => d.name))
    const invalid = mentionedAgents.filter((n) => !validNames.has(n))
    if (invalid.length > 0) {
      return {
        ok: false,
        response: apiError(
          c,
          400,
          'INVALID_AGENT_MENTION',
          `未知或非 subagent 类型的 agent 提及：${invalid.join(', ')}`,
        ),
      }
    }
    const names = valid.map((d) => d.name).join(', ')
    const first = userContent[0]
    if (first && first._tag === 'text') {
      first.text = `[User requested subagent(s): ${names}]\n\n${first.text}`
    } else {
      userContent.unshift({ _tag: 'text', text: `[User requested subagent(s): ${names}]` })
    }
  }

  const files = body.files as string[] | undefined
  if (files?.length) {
    for (const p of files) {
      if (typeof p !== 'string' || p.length === 0) continue
      const resolved = safeResolve(cwd, p)
      if (!resolved) continue
      try {
        const st = await stat(resolved)
        const content = await readFile(resolved, 'utf-8')
        await upsertFileSnapshot(ctx.db, env.sessionId, p, content, st.mtimeMs)
      } catch {}
    }
  }
  return { ok: true, value: userContent }
}

function resolveProviderForRun(
  env: ChatRunEnv,
): ChatStageResult<{ provider: string; model: string }> {
  const { ctx, c, body, sessionConfig, sessionRegistry } = env
  const provider = (body.provider as string) ?? sessionConfig.defaultProvider
  const model = (body.model as string) ?? sessionConfig.defaultModel
  if (!ctx.chatStream) {
    const pre = preflightRoute(sessionRegistry, sessionConfig.providers, provider, model)
    if (!pre.ok) {
      if (pre.reason === 'model-not-found') {
        return {
          ok: false,
          response: apiError(
            c,
            400,
            'MODEL_NOT_FOUND',
            `provider「${provider}」没有名为「${model}」的模型。已配置模型：${pre.knownModels.join(', ')}`,
            { provider, model, knownModels: pre.knownModels },
          ),
        }
      }
      const configured = pre.configured.join(', ')
      return {
        ok: false,
        response: apiError(
          c,
          400,
          pre.reason === 'no-providers' ? 'NO_PROVIDER_CONFIGURED' : 'PROVIDER_NOT_FOUND',
          pre.reason === 'no-providers'
            ? `未配置可用的 AI 服务（provider: ${provider}）。请前往「设置 → Provider」添加 API 服务并测试连接`
            : `未找到名为「${provider}」的 AI 服务。已配置：${configured}。` +
                '请检查拼写，或前往「设置 → Provider」添加该服务。',
          {
            provider,
            configuredProviders: pre.configured,
            ...(configured ? { hint: `已配置：${configured}` } : {}),
          },
        ),
      }
    }
  }
  return { ok: true, value: { provider, model } }
}

async function streamAgentRun(
  env: ChatRunEnv,
  userContent: MessageContent[],
  provider: string,
  model: string,
  isContinue = false,
): Promise<Response> {
  const { ctx, c, sessionId, session, body, cwd, sessionConfig, sessionDefaultMode } = env
  const sessionRegistry = env.sessionRegistry
  if (ctx.workflowBusyBySession.has(sessionId)) {
    return apiError(
      c,
      409,
      'RUN_ACTIVE',
      '该会话有进行中的工作流执行（进度见工作流运行会话），请等待完成或中止后重试',
    )
  }

  if (!ctx.agentManager.tryAcquire(sessionId)) {
    return apiError(c, 409, 'RUN_ACTIVE', '该会话已有进行中的对话')
  }
  let handedOff = false
  try {
    if (ctx.mcpSessions && ctx.mcpSessions.length > 0) {
      await refreshDirtyMCPSessions(ctx.toolRegistry, ctx.mcpSessions)
    }
    if (isContinue) {
      const fresh = await getSession(ctx.db, sessionId)
      const lastStatus = fresh?.metadata.lastRun?.status
      if (lastStatus !== 'interrupted' && lastStatus !== 'aborted' && lastStatus !== 'error') {
        return apiError(
          c,
          409,
          'NOTHING_TO_CONTINUE',
          '该会话没有可续跑的中断对话（最近一次运行未处于中断或失败状态）',
        )
      }
    }
    const sessionHasProject = Boolean(session.projectId)
    const tools = resolveEnabledToolNames(
      ctx.toolRegistry,
      sessionConfig,
      body.tools as string[] | undefined,
    ).filter((n) => sessionHasProject || !PROJECT_BOUND_TOOLS.has(n))

    const agentName = (body.agent as string) ?? 'default'
    const agentDef = ctx.agentRegistry.get(agentName)
    if (!agentDef || agentDef.mode === 'subagent') {
      return apiError(c, 400, 'INVALID_AGENT', `Unknown or non-primary agent: ${agentName}`)
    }
    const resolvedTools = agentDef.tools ? agentDef.tools.filter((t) => tools.includes(t)) : tools
    const planRole =
      !agentDef.model && agentName === 'plan' ? sessionConfig.roleRouting?.plan : undefined
    const resolvedProvider = planRole?.provider ?? provider
    const resolvedModel = agentDef.model ?? planRole?.model ?? model

    const segs = await getLLMSegments(ctx.db, sessionId)
    const active = segs[segs.length - 1]
    if (active) {
      const loadedTools = new Set(
        Array.isArray(session.metadata.loadedTools)
          ? session.metadata.loadedTools.filter((name): name is string => typeof name === 'string')
          : [],
      )
      const exposedResolved = resolvedTools.filter((name) => {
        const def = ctx.toolRegistry.tools.get(name)
        return !def?.discoverable || loadedTools.has(name)
      })
      const reqTools = new Set(exposedResolved)
      const segTools = new Set(active.tools.map((t) => t.name))
      const toolsDiffer =
        reqTools.size !== segTools.size || [...reqTools].some((t) => !segTools.has(t))
      const modelDiffer = active.provider !== resolvedProvider || active.model !== resolvedModel
      const agentDiffer = (active.agentName ?? 'default') !== agentName
      const confirmed = (body.confirmSegmentBreak as boolean | undefined) === true
      if ((modelDiffer || toolsDiffer || agentDiffer) && !confirmed) {
        return apiError(
          c,
          409,
          'SEGMENT_BREAK_REQUIRED',
          '切换模型/工具将开始新的上下文段：此前的对话内容需要重新读取，需用户确认',
          {
            activeSegment: {
              provider: active.provider,
              model: active.model,
              tools: active.tools.map((t) => t.name),
            },
          },
        )
      }
    }

    ctx.sessionModes.set(
      sessionId,
      isSessionMode(session.metadata.sessionMode) ? session.metadata.sessionMode : 'normal',
    )
    const response = streamSSE(c, async (stream) => {
      const stopHeartbeat = startHeartbeat(stream)
      let doneSent = false
      let outcome: 'completed' | 'aborted' | 'error' = 'error'
      let runStartedAt: number | undefined
      let advisorRuntime: AdvisorRuntimeHandle | undefined
      try {
        await markUnfinishedTurn(ctx.db, sessionId).catch(() => {})
        if (isContinue) await appendInterruptedToolResults(ctx.db, sessionId).catch(() => {})
        const permissionChecker = createStreamPermissionChecker(ctx, {
          stream,
          sessionId,
          defaultMode: sessionDefaultMode,
          timeoutAction: env.permissionTimeoutAction,
          rules: sessionConfig.permission.rules ?? [],
          onPauseExpired: () =>
            ctx.agentManager.pauseCascade(sessionId, permissionTimeoutPauseReason('对话')),
        })

        const deps = await buildLoopDeps(ctx, {
          cwd,
          llmRegistry: sessionRegistry,
          config: sessionConfig,
          permission: permissionChecker,
          chatStream: ctx.chatStream,
          sessionId,
          stream,
        })

        let advisorContinuing = false
        const continueAfterAdvisory = async (note: AdvisorNote) => {
          if (advisorContinuing) return
          advisorContinuing = true
          try {
            if (!ctx.agentManager.tryAcquire(sessionId)) return
            let registered = false
            try {
              const messages = await getMessages(ctx.db, sessionId)
              let lastUserId: string | undefined
              for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i]?.role === 'user') {
                  lastUserId = messages[i]?.id
                  break
                }
              }
              if (!lastUserId) return
              const updated = await updateSessionMetadata(ctx.db, sessionId, (meta) => {
                if (meta.advisorContinue?.userMessageId === lastUserId) return null
                return {
                  ...meta,
                  advisorContinue: {
                    userMessageId: lastUserId,
                    severity: note.severity === 'concern' ? 'concern' : 'blocker',
                    at: Date.now(),
                  },
                }
              })
              if (!updated) return
              const contState = await createAgent(session, agentConfig, deps)
              injectSteering(contState, renderAdvisoryNote(note))
              const startedAt = Date.now()
              await updateSessionLastRun(ctx.db, sessionId, {
                status: 'running',
                ...(agentName !== 'default' ? { agentName } : {}),
                provider: resolvedProvider,
                model: resolvedModel,
                startedAt,
              })
              contState.lastRunStartedAt = startedAt
              ctx.agentManager.register({ sessionId, state: contState, deps })
              registered = true
              void (async () => {
                let outcome: 'completed' | 'aborted' | 'error' = 'error'
                try {
                  for await (const ev of runAgent(contState, [], deps)) {
                    if (ev._tag === 'done') outcome = 'completed'
                    else if (ev._tag === 'error') {
                      outcome =
                        ev.error._tag === 'aborted' || contState.abortController.signal.aborted
                          ? 'aborted'
                          : 'error'
                    }
                  }
                  if (outcome !== 'completed' && contState.abortController.signal.aborted) {
                    outcome = 'aborted'
                  }
                } catch {
                  outcome = contState.abortController.signal.aborted ? 'aborted' : 'error'
                } finally {
                  ctx.agentManager.unregister(sessionId)
                  await updateSessionLastRun(ctx.db, sessionId, {
                    status: outcome,
                    ...(agentName !== 'default' ? { agentName } : {}),
                    provider: resolvedProvider,
                    model: resolvedModel,
                    startedAt,
                  }).catch(() => {})
                }
              })()
            } finally {
              if (!registered) ctx.agentManager.unregister(sessionId)
            }
          } finally {
            advisorContinuing = false
          }
        }

        if (resolveAdvisorSettings(deps.config).enabled) {
          const advisorUsage = createLlmUsageListener({
            db: ctx.db,
            sessionId,
            projectId: env.session.projectId ?? null,
            registry: sessionRegistry,
            domain: 'advisor',
          })
          advisorRuntime = createAdvisorRuntime(deps.config, {
            onNote: (note) => {
              if (note.severity === 'nit' || ctx.agentManager.get(sessionId)) {
                injectSteering(state, renderAdvisoryNote(note))
                return
              }
              const continueSeverity = resolveAdvisorSettings(deps.config).continueSeverity
              if (continueSeverity === 'off') return
              if (continueSeverity === 'blocker' && note.severity !== 'blocker') return
              void continueAfterAdvisory(note).catch(() => {})
            },
            getRegistry: () => sessionRegistry,
            ...(advisorUsage ? { onUsage: advisorUsage } : {}),
          })
          deps.advisorRuntime = advisorRuntime
        }

        const bodyEffort = body.reasoningEffort
        const agentEffort =
          bodyEffort === 'low' || bodyEffort === 'medium' || bodyEffort === 'high'
            ? bodyEffort
            : undefined
        const agentConfig: AgentConfig = {
          provider: resolvedProvider,
          model: resolvedModel,
          tools: resolvedTools,
          plugins: sessionConfig.plugins.enabled,
          agentName,
          ...(agentDef.systemPrompt ? { agentRolePrompt: agentDef.systemPrompt } : {}),
          ...(agentEffort ? { reasoningEffort: agentEffort } : {}),
        }

        const state = await createAgent(session, agentConfig, deps)

        const priorBudgetPause = await consumeBudgetPauseMarker(ctx.db, sessionId).catch(() => null)
        if (priorBudgetPause) state.budgetPauseTriggered = true

        runStartedAt = Date.now()
        await updateSessionLastRun(ctx.db, sessionId, {
          status: 'running',
          ...(agentName !== 'default' ? { agentName } : {}),
          provider: resolvedProvider,
          model: resolvedModel,
          startedAt: runStartedAt,
        })
        state.lastRunStartedAt = runStartedAt

        ctx.agentManager.register({ sessionId, state, deps })

        for (const notice of await takePendingSubagentNotices(ctx.db, sessionId)) {
          injectSteering(state, notice)
        }

        if (env.message) {
          const wfList = ctx.workflowRegistry
            ? ctx.workflowRegistry.list().map((w) => ({
                name: w.meta.name,
                description: w.meta.description,
              }))
            : []
          for (const notice of buildMagicKeywordNotices(env.message, {
            tools: resolvedTools,
            config: sessionConfig.magicKeywords,
            workflowList: wfList,
          })) {
            injectSteering(state, notice.content)
          }
        }

        if (ctx.memoryBackend && typeof env.message === 'string' && env.message.trim() !== '') {
          try {
            ctx.memoryBackend.startExtractor({
              sessionId,
              projectId: session.projectId,
              cwd,
              messages: (await getMessages(ctx.db, sessionId)).map((m) => ({
                role: m.role as 'user' | 'assistant',
                content: m.content
                  .filter((p) => p._tag === 'text')
                  .map((p) => (p._tag === 'text' ? p.text : ''))
                  .join('\n'),
              })),
              current: { role: 'user', content: env.message ?? '' },
            })
          } catch {}
        }

        try {
          for await (const event of runAgent(state, userContent, deps)) {
            if (event._tag === 'done') {
              doneSent = true
              outcome = 'completed'
            } else if (event._tag === 'error') {
              outcome =
                event.error._tag === 'aborted' || state.abortController.signal.aborted
                  ? 'aborted'
                  : 'error'
            }
            await emitSseEvent(stream, event._tag, event)
          }
          if (!doneSent && state.abortController.signal.aborted) outcome = 'aborted'
        } catch (err) {
          outcome = state.abortController.signal.aborted ? 'aborted' : 'error'
          await emitSseError(stream, err)
        }
      } catch (err) {
        outcome = 'error'
        await emitSseError(stream, err, { swallow: true })
      } finally {
        stopHeartbeat()
        advisorRuntime?.dispose()
        ctx.agentManager.unregister(sessionId)
        if (!doneSent) {
          await emitSseDone(stream, { swallow: true })
        }
        if (runStartedAt !== undefined) {
          await updateSessionLastRun(ctx.db, sessionId, {
            status: outcome,
            ...(agentName !== 'default' ? { agentName } : {}),
            provider: resolvedProvider,
            model: resolvedModel,
            startedAt: runStartedAt,
          }).catch(() => {})
        }
        if (outcome === 'completed') {
          drainQueuedFollowUps(ctx, env, sessionId)
        } else {
          ctx.agentManager.clearFollowUps(sessionId)
        }
      }
    })
    handedOff = true
    return response
  } finally {
    if (!handedOff) ctx.agentManager.unregister(sessionId)
  }
}

async function appendInterruptedToolResults(
  db: ServerContext['db'],
  sessionId: string,
): Promise<number> {
  const entries = await getEntries(db, sessionId)
  const pending = new Map<string, string>()
  for (const entry of entries) {
    if ('_tag' in entry) continue
    if (entry.role === 'assistant') {
      for (const part of entry.content) {
        if (part._tag === 'tool_call' && part.id.length > 0) pending.set(part.id, part.tool)
      }
    } else if (entry.role === 'tool') {
      for (const part of entry.content) {
        if (part._tag === 'tool_result') pending.delete(part.id)
      }
    }
  }
  if (pending.size === 0) return 0
  const content: MessageContent[] = [...pending.entries()].map(([id, tool]) => ({
    _tag: 'tool_result',
    id,
    tool,
    output: { _tag: 'error', error: 'outcome unknown after interruption' },
  }))
  await appendMessage(db, sessionId, { role: 'tool', content })
  return content.length
}

function resolveControlTarget(
  ctx: ServerContext,
  c: Context,
  sessionId: string,
): { ok: true; targetId: string } | { ok: false; response: Response } {
  const busyWorkflowId = workflowRunIdFor(ctx, sessionId)
  if (busyWorkflowId) return { ok: true, targetId: busyWorkflowId }
  const starting = guardSessionNotStarting(ctx, c, sessionId)
  if (starting) return { ok: false, response: starting }
  return { ok: true, targetId: sessionId }
}

const chatLogger = getLogger('server.chat')

function createHeadlessPermissionChecker(
  ctx: ServerContext,
  sessionId: string,
  sessionConfig: Config,
  sessionDefaultMode: 'default' | 'auto' | undefined,
) {
  return createInteractivePermissionChecker(ctx.permissionStore, {
    rules: sessionConfig.permission.rules ?? [],
    getMode: () =>
      ctx.sessionPermissionModes.get(sessionId) ?? sessionDefaultMode ?? ctx.permissionMode,
    getSessionMode: () => ctx.sessionModes.get(sessionId) ?? 'normal',
    alwaysAllow: () => ctx.sessionAlwaysAllow.get(sessionId) ?? [],
    reportSessionId: sessionId,
  })
}

async function runQueuedFollowUp(
  ctx: ServerContext,
  env: ChatRunEnv,
  sessionId: string,
  entry: FollowUpEntry,
): Promise<void> {
  const { cwd, sessionConfig, sessionDefaultMode, sessionRegistry } = env
  try {
    const fresh = await getSession(ctx.db, sessionId)
    if (!fresh) return
    ctx.sessionModes.set(
      sessionId,
      isSessionMode(fresh.metadata.sessionMode) ? fresh.metadata.sessionMode : 'normal',
    )
    if (entry.kind === 'compact') {
      const { summarizer, sessionConfig: resolvedConfig } = await resolveSessionSummarizer(
        ctx,
        fresh,
      )
      await compactSession(ctx.db, sessionId, summarizer, {
        keepRecentTokens: resolvedConfig.compaction.keepRecentTokens,
      })
      return
    }
    const provider = entry.provider ?? sessionConfig.defaultProvider
    const model = entry.model ?? sessionConfig.defaultModel
    const sessionHasProject = Boolean(fresh.projectId)
    const tools = resolveEnabledToolNames(ctx.toolRegistry, sessionConfig).filter(
      (name) => sessionHasProject || !PROJECT_BOUND_TOOLS.has(name),
    )
    const permission = createHeadlessPermissionChecker(
      ctx,
      sessionId,
      sessionConfig,
      sessionDefaultMode,
    )
    const deps = await buildLoopDeps(ctx, {
      cwd,
      llmRegistry: sessionRegistry,
      config: sessionConfig,
      permission,
      sessionId,
      ...(ctx.chatStream ? { chatStream: ctx.chatStream } : {}),
    })
    const agentConfig: AgentConfig = {
      provider,
      model,
      tools,
      plugins: sessionConfig.plugins.enabled,
    }
    const state = await createAgent(fresh, agentConfig, deps)
    const startedAt = Date.now()
    state.lastRunStartedAt = startedAt
    await updateSessionLastRun(ctx.db, sessionId, {
      status: 'running',
      provider,
      model,
      startedAt,
    }).catch(() => {})
    ctx.agentManager.register({ sessionId, state, deps })
    let outcome: 'completed' | 'aborted' | 'error' = 'error'
    try {
      for await (const event of runAgent(state, entry.content, deps)) {
        if (event._tag === 'done') outcome = 'completed'
        else if (event._tag === 'error') {
          outcome =
            event.error._tag === 'aborted' || state.abortController.signal.aborted
              ? 'aborted'
              : 'error'
        }
      }
      if (outcome !== 'completed' && state.abortController.signal.aborted) outcome = 'aborted'
    } catch {
      outcome = state.abortController.signal.aborted ? 'aborted' : 'error'
    } finally {
      await updateSessionLastRun(ctx.db, sessionId, {
        status: outcome,
        provider,
        model,
        startedAt,
      }).catch(() => {})
    }
  } catch (err) {
    chatLogger.warn(`[chat] 排队的后续任务失败（session=${sessionId}）：${errorMessage(err)}`)
  } finally {
    ctx.agentManager.unregister(sessionId)
    drainQueuedFollowUps(ctx, env, sessionId)
  }
}

function drainQueuedFollowUps(ctx: ServerContext, env: ChatRunEnv, sessionId: string): void {
  if (ctx.agentManager.followUpCount(sessionId) === 0) return
  if (!ctx.agentManager.tryAcquire(sessionId)) return
  const next = ctx.agentManager.takeFollowUp(sessionId)
  if (!next) {
    ctx.agentManager.unregister(sessionId)
    return
  }
  void runQueuedFollowUp(ctx, env, sessionId, next)
}

function createChatRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.post('/', async (c) => {
    const request = await parseChatRequestBody(c)
    if (!request.ok) return request.response
    const { body, sessionId, message, images, isContinue } = request.value

    const restored = await restoreChatSession(ctx, c, sessionId)
    if (!restored.ok) return restored.response
    const session = restored.value

    let cwd: string
    try {
      cwd = await resolveAgentCwd(ctx, session)
    } catch (err) {
      if (err instanceof AgentCwdError) {
        return apiError(c, 409, err.kind, err.message.replace(`${err.kind}: `, ''))
      }
      const msg = errorMessage(err)
      return apiError(c, 500, 'CWD_RESOLVE_FAILED', msg)
    }

    const projectEnv = await resolveChatProjectEnv(ctx, c, session, cwd)
    if (!projectEnv.ok) return projectEnv.response

    const env: ChatRunEnv = {
      c,
      ctx,
      sessionId,
      session,
      body,
      message,
      images,
      cwd,
      ...projectEnv.value,
    }

    const parsed = parseSlashInput(message ?? '')
    if (parsed) {
      const slash = await dispatchSlashCommand(env, parsed)
      if (slash) return slash
    }

    const content: ChatStageResult<MessageContent[]> = isContinue
      ? { ok: true, value: [] }
      : await buildUserContent(env)
    if (!content.ok) return content.response

    const resolved = resolveProviderForRun(env)
    if (!resolved.ok) return resolved.response

    if (body.queue === true && !isContinue) {
      const runBusy =
        ctx.agentManager.get(sessionId) !== undefined || ctx.agentManager.isStarting(sessionId)
      if (runBusy) {
        const position = ctx.agentManager.enqueueFollowUp(sessionId, {
          content: content.value,
          provider: resolved.value.provider,
          model: resolved.value.model,
        })
        return c.json({ queued: true, position }, 202)
      }
    }

    return streamAgentRun(
      env,
      content.value,
      resolved.value.provider,
      resolved.value.model,
      isContinue,
    )
  })

  app.post('/abort', async (c) => {
    const parsed = await readSessionIdBody(c)
    if (!parsed.ok) return parsed.response
    const target = resolveControlTarget(ctx, c, parsed.sessionId)
    if (!target.ok) return target.response
    const aborted = ctx.agentManager.abort(target.targetId)
    if (aborted) await consumeBudgetPauseMarker(ctx.db, parsed.sessionId).catch(() => {})
    return c.json({ aborted })
  })

  app.post('/pause', async (c) => {
    const parsed = await readSessionIdBody(c)
    if (!parsed.ok) return parsed.response
    const target = resolveControlTarget(ctx, c, parsed.sessionId)
    if (!target.ok) return target.response
    const paused = ctx.agentManager.pauseCascade(target.targetId)
    return c.json({ paused })
  })

  app.post('/resume', async (c) => {
    const parsed = await readSessionIdBody(c)
    if (!parsed.ok) return parsed.response
    const target = resolveControlTarget(ctx, c, parsed.sessionId)
    if (!target.ok) return target.response
    const resumed = ctx.agentManager.resumeCascade(target.targetId)
    return c.json({ resumed })
  })

  app.post('/steer', async (c) => {
    const parsed = await readSessionIdBody(c)
    if (!parsed.ok) return parsed.response
    const { sessionId, body } = parsed
    const target = resolveControlTarget(ctx, c, sessionId)
    if (!target.ok) return target.response
    const message = typeof body.message === 'string' ? body.message.trim() : ''
    if (!message) return c.json({ steered: false })
    const steered = ctx.agentManager.steer(target.targetId, message)
    if (steered) {
      await insertEntry(ctx.db, {
        sessionId,
        tag: 'steering',
        content: { text: message },
      }).catch(() => {})
    }
    return c.json({ steered })
  })

  return app
}

export { createChatRoute }
