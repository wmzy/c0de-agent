import { resolve } from 'node:path'
import {
  createRemoteSession,
  fetchRemoteSession,
  type RemoteChatControls,
  type RemoteSession,
  remoteRequest,
  type ServeEndpoint,
  streamRemoteChat,
} from './serve-client.js'

type RemotePrintOptions = RemoteChatControls & {
  cwd: string
  sessionId?: string
  onSessionCreated?: (sessionId: string) => void
}

async function runRemotePrint(
  endpoint: ServeEndpoint,
  message: string,
  opts: RemotePrintOptions,
): Promise<string> {
  let sessionId = opts.sessionId
  if (sessionId) {
    const existing = await fetchRemoteSession(endpoint, sessionId)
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

async function listRemoteAllSessions(endpoint: ServeEndpoint): Promise<RemoteSession[]> {
  return remoteRequest<RemoteSession[]>(endpoint, 'GET', '/api/sessions?all=1')
}

export type { RemotePrintOptions }
export { listRemoteAllSessions, runRemotePrint }
