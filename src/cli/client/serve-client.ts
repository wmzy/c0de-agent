// src/cli/client/serve-client.ts
// CLI 客户端模式的传输层：探测运行中的 `c0de serve`、携带本机 CLI 凭据发
// REST 请求、消费聊天 SSE，并把权限请求按策略回传。
//
// 触发条件：`c0de serve` 在数据目录写入 serve-info.json（pid/port/host）与
// cli-token（认证开启时）。命令在打开持久库之前先 discoverServe()——命中即
// 走客户端模式，避开 PGLite 单写者互斥；未命中走本地模式（旧行为）。

import { readCliToken } from '../../server/cli-token.js'
import { readServeInfo, resolveDbDir } from '../../server/server.js'
import type { AgentEvent } from '../../shared/types/agent.js'
import { errorMessage } from '../../shared/utils/string.js'

/** 运行中的 serve 端点。token 缺省 = 服务端关闭了认证。 */
type ServeEndpoint = { baseUrl: string; token?: string }

/** CLI 对权限请求的处理策略（远程模式下由服务端交互式 checker 发出请求）。 */
type RemotePermissionPolicy = 'approve-all' | 'deny-all' | { allow: string[] }

type DiscoverOptions = {
  dataDir?: string
  probeTimeoutMs?: number
  fetchFn?: typeof fetch
}

/** 进程存活检查（POSIX signal 0；EPERM 表示存在但无权限）。 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 把监听地址转换为 CLI 可连的 host：0.0.0.0/:: 走回环。 */
function connectHost(host: string | undefined): string {
  if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1'
  if (host === 'localhost') return '127.0.0.1'
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

/**
 * 探测运行中的 serve：serve-info 存在、pid 存活、/api/health 可达。
 * 凭据优先取 C0DE_AUTH_TOKEN（与服务端同一环境变量语义），否则读 cli-token。
 */
async function discoverServe(opts: DiscoverOptions = {}): Promise<ServeEndpoint | null> {
  const dataDir = opts.dataDir ?? resolveDbDir()
  const info = readServeInfo(dataDir)
  if (!info) return null
  if (!isProcessAlive(info.pid)) return null
  const baseUrl = `http://${connectHost(info.host)}:${info.port}`
  const doFetch = opts.fetchFn ?? fetch
  try {
    const res = await doFetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(opts.probeTimeoutMs ?? 1000),
    })
    if (!res.ok) return null
  } catch {
    return null
  }
  const token = process.env.C0DE_AUTH_TOKEN ?? readCliToken(dataDir)
  return token ? { baseUrl, token } : { baseUrl }
}

/** 远程 API 错误：带 HTTP 状态与错误码，消息取服务端文案。 */
type RemoteApiError = Error & { status?: number; code?: string }

function makeRemoteError(status: number, text: string): RemoteApiError {
  let code: string | undefined
  let message = text || `HTTP ${status}`
  try {
    const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } }
    if (typeof parsed.error?.message === 'string') message = parsed.error.message
    if (typeof parsed.error?.code === 'string') code = parsed.error.code
  } catch {
    // 非 JSON 响应：保留原文
  }
  if (status === 401) {
    message +=
      '（服务认证失败：未找到有效的本机 CLI 凭据。请确认 c0de serve 为本次更新后的版本并重启；' +
      '或在数据目录检查 cli-token 文件权限。）'
  }
  const err = new Error(message) as RemoteApiError
  err.status = status
  if (code) err.code = code
  return err
}

/** 带 Bearer 凭据的 JSON 请求（30s 超时；204 返回 undefined）。 */
async function remoteRequest<T>(
  endpoint: ServeEndpoint,
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
  path: string,
  body?: unknown,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const res = await fetch(`${endpoint.baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(endpoint.token ? { Authorization: `Bearer ${endpoint.token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal,
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  if (!res.ok) throw makeRemoteError(res.status, text)
  return (text.length > 0 ? JSON.parse(text) : undefined) as T
}

// ── SSE（聊天流） ───────────────────────────────────────────

type SseFrame = { event: string; data: string }

/** 从缓冲区切出完整 SSE 帧（服务端以 `\n\n` 分隔；兼容 `\r\n`）。 */
function consumeSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n')
  const frames: SseFrame[] = []
  let rest = normalized
  for (;;) {
    const sep = rest.indexOf('\n\n')
    if (sep < 0) break
    const raw = rest.slice(0, sep)
    rest = rest.slice(sep + 2)
    let event = 'message'
    let data = ''
    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trimStart()
    }
    if (data.length > 0) frames.push({ event, data })
  }
  return { frames, rest }
}

type RemoteChatOptions = {
  sessionId: string
  message: string
  model?: string
  permission: RemotePermissionPolicy
  onEvent?: (event: AgentEvent) => void
  stderr?: (line: string) => void
  signal?: AbortSignal
  /** 流空闲超时（补齐服务端 30s 心跳；默认 90s）。 */
  idleTimeoutMs?: number
  /** 段切换需要确认时自动确认一次（CLI 的 --model 即用户明示）。 */
  confirmSegmentBreak?: boolean
}

/** 向运行中的服务发起聊天并消费 SSE；返回拼接的助手文本。 */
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
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const resetIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => controller.abort(), opts.idleTimeoutMs ?? 90_000)
  }

  async function sendPermission(toolCallId: string, approved: boolean): Promise<void> {
    try {
      await remoteRequest(endpoint, 'POST', '/api/tools/confirm', { toolCallId, approved })
    } catch (err) {
      // 404 = 请求已被处理（超时/其他客户端），无需打断流。
      if ((err as RemoteApiError).status === 404) return
      throw new Error(`权限确认未能送达服务端：${errorMessage(err)}`)
    }
  }

  resetIdle()
  try {
    const res = await fetch(`${endpoint.baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(endpoint.token ? { Authorization: `Bearer ${endpoint.token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      const raw = await res.text()
      const err = makeRemoteError(res.status, raw)
      // 模型/工具切换触发段边界确认：CLI --model 是用户显式选择，自动确认一次。
      if (err.code === 'SEGMENT_BREAK_REQUIRED' && opts.confirmSegmentBreak !== true) {
        return streamRemoteChat(endpoint, { ...opts, confirmSegmentBreak: true })
      }
      throw err
    }
    if (!res.body) throw new Error('服务未返回聊天流')
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        buffer += decoder.decode()
        break
      }
      resetIdle()
      buffer += decoder.decode(value, { stream: true })
      const parsed = consumeSseFrames(buffer)
      buffer = parsed.rest
      for (const frame of parsed.frames) {
        let event: AgentEvent
        try {
          event = JSON.parse(frame.data) as AgentEvent
        } catch {
          continue
        }
        if (event._tag === 'text_delta') text += event.text
        else if (event._tag === 'done') doneReceived = true
        else if (event._tag === 'error') {
          if (event.error._tag === 'unexpected') terminalError = event.error.message
          if (event.error._tag === 'aborted') terminalError = '已中止'
        } else if (event._tag === 'status_change' && event.status._tag === 'paused') {
          // 预算超支/权限超时暂停：CLI 无「恢复」交互，继续等待只会挂死连接。
          protocolError = new Error(
            `服务端已暂停本次 run（${event.status.pauseReason}）。CLI 无恢复交互，已中止；` +
              '可打开 Web 界面恢复继续，或调整服务端配置后重试。',
          )
          controller.abort()
          await remoteRequest(endpoint, 'POST', '/api/chat/abort', {
            sessionId: opts.sessionId,
          }).catch(() => {})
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
    }
  } catch (err) {
    // 协议层主动中止（预算/权限暂停）的原因优先于「连接中断」判定。
    if (protocolError) throw protocolError
    if (aborted() || (controller.signal.aborted && !doneReceived)) {
      if (aborted()) {
        await remoteRequest(endpoint, 'POST', '/api/chat/abort', {
          sessionId: opts.sessionId,
        }).catch(() => {})
        throw new Error('已中止')
      }
      throw new Error(
        `与服务的连接中断（${errorMessage(err)}）。run 可能仍在服务端继续；` +
          `可打开 Web 界面查看，或用 c0de chat --continue ${opts.sessionId} 重试。`,
      )
    }
    throw err
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
    opts.signal?.removeEventListener('abort', onExternalAbort)
  }
  if (aborted()) {
    await remoteRequest(endpoint, 'POST', '/api/chat/abort', {
      sessionId: opts.sessionId,
    }).catch(() => {})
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

// ── 资源辅助 ───────────────────────────────────────────────

/** 会话 DTO 的最小形状（服务端返回完整 Session）。 */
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

/** 把目录注册/解析为项目（与服务端 /from-directory 同语义），返回 projectId。 */
async function resolveRemoteProjectId(endpoint: ServeEndpoint, directory: string): Promise<string> {
  const project = await remoteRequest<{ id: string }>(
    endpoint,
    'POST',
    '/api/projects/from-directory',
    {
      directory,
    },
  )
  return project.id
}

/** 创建会话（source='cli'；agentType='print' = 一次性临时会话语义）。 */
async function createRemoteSession(
  endpoint: ServeEndpoint,
  input: { title: string; projectId: string; agentType?: 'print' },
): Promise<RemoteSession> {
  return remoteRequest<RemoteSession>(endpoint, 'POST', '/api/sessions', {
    title: input.title,
    projectId: input.projectId,
    source: 'cli',
    ...(input.agentType ? { agentType: input.agentType } : {}),
  })
}

/** 读取会话（404 → 与本地 requireContinuableSession 同文案）。 */
async function fetchRemoteSession(endpoint: ServeEndpoint, id: string): Promise<RemoteSession> {
  try {
    return await remoteRequest<RemoteSession>(endpoint, 'GET', `/api/sessions/${id}`)
  } catch (err) {
    if ((err as RemoteApiError).status === 404) {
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
  RemoteSession,
  ServeEndpoint,
}
export {
  consumeSseFrames,
  createRemoteSession,
  discoverServe,
  fetchRemoteSession,
  isProcessAlive,
  makeRemoteError,
  remoteRequest,
  requireServeForAcp,
  resolveRemoteProjectId,
  streamRemoteChat,
}
