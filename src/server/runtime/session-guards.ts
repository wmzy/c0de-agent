// src/server/runtime/session-guards.ts
// 会话级路由守卫（404 资源守卫 / 忙判定 / 工作目录解析）。此前这些函数导出
// 自 routes/chat.ts，被 session/permissions/todo 路由反向 import——路由层互引
// 让依赖图出现隐式环，且「chat 路由」成了跨域工具库。守卫是跨路由共享的
// 运行时策略，住在 server/runtime 下。

import { existsSync } from 'node:fs'
import type { Context } from 'hono'
import { getProject } from '../../project/project.js'
import { getSession } from '../../session/session.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'

/** getSession 的返回类型（含 null）；路由层守卫块的公共输入。 */
export type ChatSession = Awaited<ReturnType<typeof getSession>>

/** resolveAgentCwd 的失败种类：上层据此分流 409（PROJECT_MISSING/WORKTREE_MISSING）。
 *  此前用消息字符串前缀约定 + startsWith/replace 解码，改为 instanceof + kind
 *  （消息仍保留「KIND: 」前缀，测试与日志可读）。 */
export class AgentCwdError extends Error {
  readonly kind: 'PROJECT_MISSING' | 'WORKTREE_MISSING'

  constructor(kind: 'PROJECT_MISSING' | 'WORKTREE_MISSING', message: string) {
    super(message)
    this.kind = kind
  }
}

/** 按 session.worktreePath / projectId 解析 agent 工作目录：
 *  - 会话落盘了工作目录 → 用它（目录失效抛错，由上层转 409）。CLI 会话的
 *    worktreePath 是发起时的 cwd：在子目录发起的会话绑定的是仓库根项目，工具
 *    必须在原目录执行而非项目根（与本地模式一致）；rebind/恢复写入的
 *    worktreePath 恒等于项目 worktree。
 *  - 无 worktreePath：有 projectId → 项目 worktree（缺失/项目不存在抛错）。
 *  - 两者皆无（从未绑定项目的会话）→ 回退 ctx.cwd。绝不静默回退到错误目录。 */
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

/** 会话「忙」判定统一口径：活跃 run / tryAcquire 占位（starting）/ 工作流运行期
 *  （发起会话无主 run，busy 映射承载）。变更型操作（fork/compact/clear 等）在斜杠
 *  与 REST 双入口共用本判定，防止守卫漂移。 */
export function hasBusySession(
  ctx: ServerContext,
  sessionId: string,
): 'run' | 'starting' | 'workflow' | null {
  if (ctx.agentManager.get(sessionId)) return 'run'
  if (ctx.agentManager.isStarting(sessionId)) return 'starting'
  if (ctx.workflowBusyBySession.has(sessionId)) return 'workflow'
  return null
}

/** 「会话忙」双 409 守卫：活跃 run / 工作流运行期 → RUN_ACTIVE（动词拼提示文案），
 *  启动占位 → RUN_STARTING。session.ts 的 fork/rebind/compact/shake 与 chat 的
 *  变更型斜杠命令共用。 */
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

/** 「会话启动占位」409 守卫（单点）：tryAcquire 后、register 前的会话尚无
 *  run state 可供操作（chat 控制端点 abort/pause/resume/steer、session.ts
 *  DELETE /:id 删除）。 */
export function guardSessionNotStarting(
  ctx: ServerContext,
  c: Context,
  sessionId: string,
): Response | undefined {
  return ctx.agentManager.isStarting(sessionId)
    ? apiError(c, 409, 'RUN_STARTING', '该会话的对话正在启动，请稍后重试')
    : undefined
}

/** getLiveSessionOr404 的判别结果：ok=false 时 response 为可直接 return 的 404。 */
export type LiveSessionResult =
  | { ok: true; session: Exclude<ChatSession, null> }
  | { ok: false; response: Response }

/** getSession 守卫块统一口径（session.ts 各端点 + chat POST /）：查询异常/
 *  不存在 → 404；requireLive（默认）时回收站会话同样 404。两种历史文案
 *  （'Session not found' / '会话不存在或已删除'）经 opts 逐点保留。 */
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

/** 发起会话→工作流 run 路由读取单点（resolveControlTarget 的读取腿，供 session
 *  路由复用）：发起会话在工作流运行期的 workflowBusyBySession 映射读取。
 *  只收敛 Map 读取；abortCascade/状态读取等动作语义留各调用方。 */
export function workflowRunIdFor(ctx: ServerContext, sessionId: string): string | undefined {
  return ctx.workflowBusyBySession.get(sessionId)
}
