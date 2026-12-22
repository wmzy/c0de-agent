import { existsSync } from 'node:fs'
import type { Context } from 'hono'
import { getProject } from '../../project/project.js'
import { getSession } from '../../session/session.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'

export type ChatSession = Awaited<ReturnType<typeof getSession>>

export class AgentCwdError extends Error {
  readonly kind: 'PROJECT_MISSING' | 'WORKTREE_MISSING'

  constructor(kind: 'PROJECT_MISSING' | 'WORKTREE_MISSING', message: string) {
    super(message)
    this.kind = kind
  }
}

export async function resolveAgentCwd(
  ctx: ServerContext,
  session: { projectId: string | null; worktreePath?: string | null },
): Promise<string> {
  if (session.worktreePath) {
    if (!existsSync(session.worktreePath)) {
      throw new AgentCwdError(
        'WORKTREE_MISSING',
        `WORKTREE_MISSING: 会话工作目录已失效（${session.worktreePath}）。请检查目录是否被移动或删除`,
      )
    }
    return session.worktreePath
  }
  if (!session.projectId) return ctx.cwd
  const project = await getProject(ctx.db, session.projectId)
  if (!project) {
    throw new AgentCwdError(
      'PROJECT_MISSING',
      `PROJECT_MISSING: 会话所属项目已不存在（projectId=${session.projectId}）`,
    )
  }
  if (!existsSync(project.worktree)) {
    throw new AgentCwdError(
      'WORKTREE_MISSING',
      `WORKTREE_MISSING: 项目工作目录已失效（${project.worktree}）。请检查目录是否被移动或删除`,
    )
  }
  return project.worktree
}

export function hasBusySession(
  ctx: ServerContext,
  sessionId: string,
): 'run' | 'starting' | 'workflow' | null {
  if (ctx.agentManager.get(sessionId)) return 'run'
  if (ctx.agentManager.isStarting(sessionId)) return 'starting'
  if (ctx.workflowBusyBySession.has(sessionId)) return 'workflow'
  return null
}

export function guardSessionNotBusy(
  ctx: ServerContext,
  c: Context,
  sessionId: string,
  verb: string,
): Response | undefined {
  const busy = hasBusySession(ctx, sessionId)
  if (busy === 'run' || busy === 'workflow') {
    return apiError(c, 409, 'RUN_ACTIVE', `该会话已有进行中的对话，请等待完成或中止后再${verb}`)
  }
  if (busy === 'starting') {
    return apiError(c, 409, 'RUN_STARTING', '该会话的对话正在启动，请稍后重试')
  }
  return undefined
}

export function guardSessionNotStarting(
  ctx: ServerContext,
  c: Context,
  sessionId: string,
): Response | undefined {
  return ctx.agentManager.isStarting(sessionId)
    ? apiError(c, 409, 'RUN_STARTING', '该会话的对话正在启动，请稍后重试')
    : undefined
}

export type LiveSessionResult =
  { ok: true; session: Exclude<ChatSession, null> } | { ok: false; response: Response }

export async function getLiveSessionOr404(
  ctx: ServerContext,
  c: Context,
  id: string,
  opts: {
    requireLive?: boolean
    notFoundMessage?: string
    deletedMessage?: string
  } = {},
): Promise<LiveSessionResult> {
  const requireLive = opts.requireLive ?? true
  const notFoundMessage = opts.notFoundMessage ?? 'Session not found'
  const deletedMessage = opts.deletedMessage ?? '会话不存在或已删除'
  let session: ChatSession
  try {
    session = await getSession(ctx.db, id)
  } catch {
    return { ok: false, response: apiError(c, 404, 'NOT_FOUND', notFoundMessage) }
  }
  if (!session) {
    return { ok: false, response: apiError(c, 404, 'NOT_FOUND', notFoundMessage) }
  }
  if (requireLive && session.deletedAt) {
    return { ok: false, response: apiError(c, 404, 'NOT_FOUND', deletedMessage) }
  }
  return { ok: true, session }
}

export function workflowRunIdFor(ctx: ServerContext, sessionId: string): string | undefined {
  return ctx.workflowBusyBySession.get(sessionId)
}
