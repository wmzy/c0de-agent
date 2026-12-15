// src/cli/client/remote-print.ts
// 客户端模式下的 print 语义（c0de chat / c0de acp 共用）：会话解析/创建 +
// 聊天 SSE。与本地 print 模式的契约保持一致（一次性会话、--continue 目录校验、
// 终态错误抛出），差异只在传输层。

import { resolve } from 'node:path'
import type { AgentEvent } from '../../shared/types/agent.js'
import {
  createRemoteSession,
  fetchRemoteSession,
  type RemotePermissionPolicy,
  type RemoteSession,
  remoteRequest,
  type ServeEndpoint,
  streamRemoteChat,
} from './serve-client.js'

type RemotePrintOptions = {
  cwd: string
  sessionId?: string
  model?: string
  permission: RemotePermissionPolicy
  onEvent?: (event: AgentEvent) => void
  stderr?: (line: string) => void
  signal?: AbortSignal
  /** 流空闲超时（毫秒）；缺省 90s。服务端静默超过阈值即断开并报超时。 */
  idleTimeoutMs?: number
  /** 新建会话后回调（调用方据此善后，如服务端斜杠通道处理完的空会话）。 */
  onSessionCreated?: (sessionId: string) => void
}

/**
 * 远程执行一次 print 问答。未给 sessionId 时新建一次性 CLI 会话
 * （source=cli + agentType=print，30 天临时清理语义与本地模式一致）；
 * worktreePath 落盘 cwd，工具在该目录执行、--continue 时据此校验目录一致。
 */
async function runRemotePrint(
  endpoint: ServeEndpoint,
  message: string,
  opts: RemotePrintOptions,
): Promise<string> {
  let sessionId = opts.sessionId
  if (sessionId) {
    const existing = await fetchRemoteSession(endpoint, sessionId)
    // 与本地 print --continue 同口径：工作目录不一致时拒绝，避免工具执行目录
    // 与会话绑定项目/看板分裂。
    const worktree = existing.worktreePath
    if (worktree && resolve(worktree) !== resolve(opts.cwd)) {
      throw new Error(
        `该会话的工作目录（${worktree}）与当前目录（${opts.cwd}）不一致。` +
          `请先切换到会话目录再续接：\n  cd "${worktree}"\n` +
          `（会话绑定项目时，工具必须在原目录执行，否则看板与文件操作会分裂到两个目录）`,
      )
    }
  } else {
    const session = await createRemoteSession(endpoint, {
      title: 'cli-print',
      worktreePath: opts.cwd,
      agentType: 'print',
    })
    sessionId = session.id
    opts.onSessionCreated?.(session.id)
  }
  return streamRemoteChat(endpoint, {
    sessionId,
    message,
    permission: opts.permission,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    ...(opts.stderr ? { stderr: opts.stderr } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: opts.idleTimeoutMs } : {}),
  })
}

/** 列出全部会话（含 CLI 来源），供 `--continue last` 等解析。 */
async function listRemoteAllSessions(endpoint: ServeEndpoint): Promise<RemoteSession[]> {
  return remoteRequest<RemoteSession[]>(endpoint, 'GET', '/api/sessions?all=1')
}

export type { RemotePrintOptions }
export { listRemoteAllSessions, runRemotePrint }
