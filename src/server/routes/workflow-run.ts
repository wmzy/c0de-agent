import type { Context } from 'hono'
import { type SSEStreamingApi, streamSSE } from 'hono/streaming'
import { createAgent } from '../../core/agent.js'
import type { Config } from '../../core/config.js'
import type { CommandResult } from '../../core/types.js'
import {
  buildWorkflowAgentConfig,
  executeWorkflow,
  workflowSessionTitle,
} from '../../core/workflows/index.js'
import type { WorkflowRegistry } from '../../core/workflows/registry.js'
import type { WorkflowEntry } from '../../core/workflows/types.js'
import type { Registry } from '../../llm/registry.js'
import { createSession, updateSessionLastRun } from '../../session/session.js'
import { apiError } from '../middleware/error.js'
import {
  createStreamPermissionChecker,
  resolvePermissionTimeoutAction,
} from '../permission/stream-checker.js'
import { buildLoopDeps } from '../runtime/loop-deps.js'
import type { ServerContext } from '../types.js'
import {
  commandResultText,
  emitSseDone,
  emitSseError,
  emitSseEvent,
  emitSseText,
  startHeartbeat,
} from '../util/sse.js'

interface WorkflowChannelEmitter {
  progress: (message: string, detail?: unknown) => Promise<void>
  result: (result: CommandResult) => Promise<void>
  error: (error: unknown) => Promise<void>
}

function createSlashWorkflowEmitter(stream: SSEStreamingApi): WorkflowChannelEmitter {
  return {
    progress: async (message, detail) => {
      await emitSseEvent(stream, 'progress', { _tag: 'progress', message, detail })
    },
    result: async (result) => {
      if (result._tag === 'error') {
        await emitSseError(stream, result)
        await emitSseDone(stream)
      } else {
        await emitSseText(stream, commandResultText(result))
      }
    },
    error: async (e) => {
      await emitSseError(stream, e, { swallow: true })
      await emitSseDone(stream, { swallow: true })
    },
  }
}

function createRestWorkflowEmitter(stream: SSEStreamingApi): WorkflowChannelEmitter {
  return {
    progress: async (message, detail) => {
      await emitSseEvent(stream, 'progress', { message, detail })
    },
    result: async (result) => {
      await emitSseEvent(stream, 'result', result)
    },
    error: async (e) => {
      await emitSseError(stream, e, { flat: true, swallow: true })
    },
  }
}

interface RunWorkflowChannelOptions {
  c: Context
  registry: WorkflowRegistry
  name: string
  entry: WorkflowEntry
  args: string
  cwd: string
  projectId?: string
  sessionConfig: Config
  sessionDefaultMode?: 'default' | 'auto'
  sessionRegistry: Registry
  hostSessionId?: string
  tryAcquireBusyMessage: string
  permissionPauseReason: string
  createEmitter: (stream: SSEStreamingApi) => WorkflowChannelEmitter
}

async function runWorkflowChannel(
  ctx: ServerContext,
  opts: RunWorkflowChannelOptions,
): Promise<Response> {
  const { c, registry, name, entry, args, cwd, projectId } = opts

  const scopeKey = projectId ? `project:${projectId}` : `dir:${cwd}`
  if (ctx.workflowBusyByScope.has(scopeKey)) {
    return apiError(
      c,
      409,
      'RUN_ACTIVE',
      '该项目/目录已有进行中的工作流执行，请等待完成或中止后重试',
    )
  }
  ctx.workflowBusyByScope.set(scopeKey, `starting:${name}`)

  let workflowSession: Awaited<ReturnType<typeof createSession>>
  try {
    workflowSession = await createSession(
      ctx.db,
      workflowSessionTitle(name),
      projectId,
      'workflow',
      undefined,
      undefined,
      cwd,
      { workflowName: name },
      ctx.hookRunner,
    )
  } catch (e) {
    ctx.workflowBusyByScope.delete(scopeKey)
    throw e
  }
  ctx.workflowBusyByScope.set(scopeKey, workflowSession.id)
  if (opts.hostSessionId) {
    ctx.workflowBusyBySession.set(opts.hostSessionId, workflowSession.id)
  }
  const releaseWorkflowBusy = () => {
    if (ctx.workflowBusyByScope.get(scopeKey) === workflowSession.id) {
      ctx.workflowBusyByScope.delete(scopeKey)
    }
    if (
      opts.hostSessionId &&
      ctx.workflowBusyBySession.get(opts.hostSessionId) === workflowSession.id
    ) {
      ctx.workflowBusyBySession.delete(opts.hostSessionId)
    }
  }

  const permissionTimeoutAction = resolvePermissionTimeoutAction(opts.sessionConfig)

  const agentConfig = buildWorkflowAgentConfig(opts.sessionConfig, ctx.toolRegistry, projectId)

  if (!ctx.agentManager.tryAcquire(workflowSession.id)) {
    releaseWorkflowBusy()
    return apiError(c, 409, 'RUN_ACTIVE', opts.tryAcquireBusyMessage)
  }
  const startedAtMs = Date.now()
  await updateSessionLastRun(ctx.db, workflowSession.id, {
    status: 'running',
    startedAt: startedAtMs,
  }).catch(() => {})
  let handedOff = false
  try {
    const response = streamSSE(c, async (stream) => {
      const stopHeartbeat = startHeartbeat(stream)
      const emit = opts.createEmitter(stream)
      try {
        const permissionSessionId = opts.hostSessionId ?? workflowSession.id
        const permissionChecker = createStreamPermissionChecker(ctx, {
          stream,
          sessionId: permissionSessionId,
          defaultMode: opts.sessionDefaultMode,
          timeoutAction: permissionTimeoutAction,
          rules: opts.sessionConfig.permission.rules ?? [],
          onPauseExpired: () =>
            ctx.agentManager.pauseCascade(workflowSession.id, opts.permissionPauseReason),
        })

        const deps = await buildLoopDeps(ctx, {
          cwd,
          llmRegistry: opts.sessionRegistry,
          config: opts.sessionConfig,
          permission: permissionChecker,
          sessionId: permissionSessionId,
          stream,
        })

        const parent = await createAgent(workflowSession, agentConfig, deps)
        ctx.agentManager.register({ sessionId: workflowSession.id, state: parent, deps })

        const result = await executeWorkflow({
          registry,
          name,
          entry,
          args,
          deps,
          parent,
          onProgress: async (message, detail) => {
            await emit.progress(message, detail)
          },
        })
        await emit.result(result)
      } catch (e) {
        await emit.error(e)
      } finally {
        stopHeartbeat()
        ctx.agentManager.unregister(workflowSession.id)
        void updateSessionLastRun(ctx.db, workflowSession.id, {
          status: 'completed',
          startedAt: startedAtMs,
        }).catch(() => {})
        releaseWorkflowBusy()
      }
    })
    handedOff = true
    return response
  } finally {
    if (!handedOff) {
      ctx.agentManager.unregister(workflowSession.id)
      releaseWorkflowBusy()
    }
  }
}

export {
  createRestWorkflowEmitter,
  createSlashWorkflowEmitter,
  type RunWorkflowChannelOptions,
  runWorkflowChannel,
}
