import { readCliToken } from '../../server/cli-token.js'
import { readServeInfo, resolveDbDir } from '../../server/server.js'
import { createApiClient, ApiError as SharedApiError } from '../../shared/api-client.js'
import type { AgentEvent } from '../../shared/types/agent.js'
import { sseDataPayloads } from '../../shared/utils/sse.js'
import { errorMessage } from '../../shared/utils/string.js'

type ServeEndpoint = { baseUrl: string; token?: string }

type RemotePermissionPolicy = 'approve-all' | 'deny-all' | { allow: string[] }

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function connectHost(host: string | undefined): string {
  if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1'
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

async function discoverServe(): Promise<ServeEndpoint | null> {
  const dataDir = resolveDbDir()
  const info = readServeInfo(dataDir)
  if (!info) return null
  if (!isProcessAlive(info.pid)) return null
  const baseUrl = `http://${connectHost(info.host)}:${info.port}`
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) })
    if (!res.ok) return null
  } catch {
    return null
  }
  const token = readCliToken(dataDir) ?? process.env.C0DE_AUTH_TOKEN
  return token ? { baseUrl, token } : { baseUrl }
}

type RemoteApiError = Error & { status?: number; code?: string }

function withAuthHint(status: number, message: string): string {
  if (status !== 401) return message
  return (
    message +
    '（服务认证失败：未找到有效的本机 CLI 凭据。请确认 c0de serve 为本次更新后的版本并重启；' +
    '或在数据目录检查 cli-token 文件权限。）'
  )
}

function makeRemoteError(status: number, text: string): RemoteApiError {
  let code: string | undefined
  let message = text || `HTTP ${status}`
  try {
    const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } }
    if (typeof parsed.error?.message === 'string') message = parsed.error.message
    if (typeof parsed.error?.code === 'string') code = parsed.error.code
  } catch {}
  const err = new Error(withAuthHint(status, message)) as RemoteApiError
  err.status = status
  if (code) err.code = code
  return err
}

function clientFor(endpoint: ServeEndpoint, timeoutMs?: number | null) {
  return createApiClient({
    baseUrl: endpoint.baseUrl,
    getToken: () => endpoint.token,
    retries: 0,
    timeoutMs: timeoutMs === undefined ? 30_000 : timeoutMs,
  })
}

function isRemoteStatus(err: unknown, status: number): boolean {
  return (err as RemoteApiError).status === status
}

async function remoteRequest<T>(
  endpoint: ServeEndpoint,
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
  path: string,
  body?: unknown,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  try {
    return await clientFor(endpoint, opts.timeoutMs ?? 30_000).request<T>(path, {
      method,
      ...(body !== undefined ? { body } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      timeoutMs: opts.timeoutMs ?? 30_000,
    })
  } catch (err) {
    if (err instanceof SharedApiError) {
      const remote = new Error(withAuthHint(err.status, err.message)) as RemoteApiError
      remote.status = err.status
      if (err.code) remote.code = err.code
      throw remote
    }
    throw err
  }
}

export type RemoteChatControls = {
  model?: string
  permission: RemotePermissionPolicy
  onEvent?: (event: AgentEvent) => void
  stderr?: (line: string) => void
  signal?: AbortSignal
  idleTimeoutMs?: number
}

type RemoteChatOptions = RemoteChatControls & {
  sessionId: string
  message: string
  confirmSegmentBreak?: boolean
}

async function streamRemoteChat(endpoint: ServeEndpoint, opts: RemoteChatOptions): Promise<string> {
  const stderr = opts.stderr ?? ((s: string) => process.stderr.write(s))
  const body: Record<string, unknown> = {
    sessionId: opts.sessionId,
    message: opts.message,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.confirmSegmentBreak === true ? { confirmSegmentBreak: true } : {}),
  }
  const controller = new AbortController()
  const onExternalAbort = (): void => controller.abort()
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort()
    else opts.signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const aborted = (): boolean => opts.signal?.aborted === true

  let text = ''
  let terminalError: string | null = null
  let protocolError: Error | null = null
  let doneReceived = false
  let idleTimedOut = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const idleTimeoutMs = opts.idleTimeoutMs ?? 90_000
  const resetIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      controller.abort()
    }, idleTimeoutMs)
  }

  const abortRemoteRun = async (): Promise<void> => {
    await remoteRequest(endpoint, 'POST', '/api/chat/abort', {
      sessionId: opts.sessionId,
    }).catch(() => {})
  }

  async function sendPermission(toolCallId: string, approved: boolean): Promise<void> {
    try {
      await remoteRequest(endpoint, 'POST', '/api/tools/confirm', { toolCallId, approved })
    } catch (err) {
      if (isRemoteStatus(err, 404)) return
      throw new Error(`权限确认未能送达服务端：${errorMessage(err)}`)
    }
  }

  resetIdle()
  try {
    const res = await clientFor(endpoint, null).fetchRaw('/api/chat', {
      method: 'POST',
      body,
      signal: controller.signal,
      timeoutMs: null,
    })
    if (!res.ok) {
      const raw = await res.text()
      const err = makeRemoteError(res.status, raw)
      if (err.code === 'SEGMENT_BREAK_REQUIRED' && opts.confirmSegmentBreak !== true) {
        return streamRemoteChat(endpoint, { ...opts, confirmSegmentBreak: true })
      }
      throw err
    }
    if (!res.body) throw new Error('服务未返回聊天流')
    const activity = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        resetIdle()
        c.enqueue(chunk)
      },
    })
    for await (const data of sseDataPayloads(res.body.pipeThrough(activity))) {
      let event: AgentEvent
      try {
        event = JSON.parse(data) as AgentEvent
      } catch {
        continue
      }
      if (event._tag === 'text_delta') text += event.text
      else if (event._tag === 'done') doneReceived = true
      else if (event._tag === 'error') {
        if (event.error._tag === 'unexpected') terminalError = event.error.message
        if (event.error._tag === 'aborted') terminalError = '已中止'
      } else if (event._tag === 'status_change' && event.status._tag === 'paused') {
        protocolError = new Error(
          `服务端已暂停本次 run（${event.status.pauseReason}）。CLI 无恢复交互，已中止；` +
            '可打开 Web 界面恢复继续，或调整服务端配置后重试。',
        )
        controller.abort()
        await abortRemoteRun()
        throw protocolError
      } else if (event._tag === 'permission_required') {
        const approved =
          opts.permission === 'approve-all' ||
          (typeof opts.permission === 'object' && opts.permission.allow.includes(event.tool))
        await sendPermission(event.toolCallId, approved)
        if (!approved) {
          stderr(
            `[c0de] 工具「${event.tool}」需要确认，已拒绝` +
              '（加 -y 全量放行 / --allow <工具>；或停止 serve 后用交互确认）\n',
          )
        }
      } else if (event._tag === 'permission_timeout') {
        stderr('[c0de] 权限确认已超时（服务端仍在等待宽限期内的答复）\n')
      }
      opts.onEvent?.(event)
    }
  } catch (err) {
    if (protocolError) throw protocolError
    if (aborted()) {
      await abortRemoteRun()
      throw new Error('已中止')
    }
    if (controller.signal.aborted && !doneReceived) {
      const cause = idleTimedOut
        ? `等待服务端输出超时（${Math.round(idleTimeoutMs / 100) / 10}s 无任何活动，已断开）`
        : `与服务的连接中断（${errorMessage(err)}）`
      throw new Error(
        `${cause}。run 可能仍在服务端继续；` +
          `可打开 Web 界面查看，或用 c0de chat --continue ${opts.sessionId} 重试。`,
      )
    }
    throw err
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
    opts.signal?.removeEventListener('abort', onExternalAbort)
  }
  if (aborted()) {
    await abortRemoteRun()
    throw new Error('已中止')
  }
  if (terminalError) throw new Error(terminalError)
  if (!doneReceived) {
    throw new Error(
      `聊天流未正常结束。run 可能仍在服务端继续；可打开 Web 界面查看，` +
        `或用 c0de chat --continue ${opts.sessionId} 重试。`,
    )
  }
  return text
}

type RemoteSession = {
  id: string
  title: string
  projectId: string | null
  worktreePath?: string | null
  source?: 'web' | 'cli' | null
  agentType?: string | null
  updatedAt: number
  deletedAt?: number | null
}

type RemoteProject = { id: string; name: string | null; worktree: string }

async function resolveRemoteProject(
  endpoint: ServeEndpoint,
  directory: string,
): Promise<RemoteProject> {
  return remoteRequest<RemoteProject>(endpoint, 'POST', '/api/projects/from-directory', {
    directory,
  })
}

async function createRemoteSession(
  endpoint: ServeEndpoint,
  input: { title: string; worktreePath: string; agentType?: 'print' },
): Promise<RemoteSession> {
  return remoteRequest<RemoteSession>(endpoint, 'POST', '/api/sessions', {
    title: input.title,
    worktreePath: input.worktreePath,
    source: 'cli',
    ...(input.agentType ? { agentType: input.agentType } : {}),
  })
}

async function fetchRemoteSession(endpoint: ServeEndpoint, id: string): Promise<RemoteSession> {
  try {
    return await remoteRequest<RemoteSession>(endpoint, 'GET', `/api/sessions/${id}`)
  } catch (err) {
    if (isRemoteStatus(err, 404)) {
      throw new Error(`会话不存在或已删除：${id}`)
    }
    throw err
  }
}

const requireServeForAcp = async (): Promise<ServeEndpoint> => {
  const endpoint = await discoverServe()
  if (!endpoint) throw new Error('serve 已停止运行；ACP 客户端模式无法继续。请重启 c0de serve。')
  return endpoint
}

export type {
  RemoteApiError,
  RemoteChatOptions,
  RemotePermissionPolicy,
  RemoteProject,
  RemoteSession,
  ServeEndpoint,
}
export {
  createRemoteSession,
  discoverServe,
  fetchRemoteSession,
  isRemoteStatus,
  remoteRequest,
  requireServeForAcp,
  resolveRemoteProject,
  streamRemoteChat,
}
