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
import { sseDataPayloads } from '../../shared/utils/sse.js'
import { errorMessage } from '../../shared/utils/string.js'

/** 运行中的 serve 端点。token 缺省 = 服务端关闭了认证。 */
type ServeEndpoint = { baseUrl: string; token?: string }

/** CLI 对权限请求的处理策略（远程模式下由服务端交互式 checker 发出请求）。 */
type RemotePermissionPolicy = 'approve-all' | 'deny-all' | { allow: string[] }

/** 进程存活检查（POSIX signal 0；EPERM 表示存在但无权限）。 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 把监听地址转换为 CLI 可连的 host：0.0.0.0/:: 走回环。`localhost` 原样保留——
 *  serve 绑定的就是这个名字，改写成 127.0.0.1 在只解析到 ::1 的机器上探活失败。 */
function connectHost(host: string | undefined): string {
  if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1'
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

/**
 * 探测运行中的 serve：serve-info 存在、pid 存活、/api/health 可达。
 * 凭据优先取 cli-token（随 serve 进程发放，对该服务恒有效）；C0DE_AUTH_TOKEN
 * 只作回退（旧版服务不写 cli-token）。不能反过来：默认设备认证模式下
 * C0DE_AUTH_TOKEN 是 bootstrap token，API 并不接受——而热更新后的新实例与
 * Web 终端都带着这个环境变量，先取它会拿到一张恒 401 的凭据。
 */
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

/** 远程错误是否为指定 HTTP 状态（404 = 目标不存在/已被处理，调用点据此归一为「未命中」）。 */
function isRemoteStatus(err: unknown, status: number): boolean {
  return (err as RemoteApiError).status === status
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

type RemoteChatOptions = {
  sessionId: string
  message: string
  model?: string
  permission: RemotePermissionPolicy
  onEvent?: (event: AgentEvent) => void
  stderr?: (line: string) => void
  signal?: AbortSignal
  /** 流空闲超时（服务端心跳间隔 30s；默认 90s）。 */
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

  /** 通知服务端中止本次 run（外部中止与协议层主动中止共用的善后；失败不打断本地退出路径）。 */
  const abortRemoteRun = async (): Promise<void> => {
    await remoteRequest(endpoint, 'POST', '/api/chat/abort', {
      sessionId: opts.sessionId,
    }).catch(() => {})
  }

  async function sendPermission(toolCallId: string, approved: boolean): Promise<void> {
    try {
      await remoteRequest(endpoint, 'POST', '/api/tools/confirm', { toolCallId, approved })
    } catch (err) {
      // 404 = 请求已被处理（超时/其他客户端），无需打断流。
      if (isRemoteStatus(err, 404)) return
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
    // 空闲看门狗按字节活动重置：服务端心跳帧（注释行，无 data）不产出事件，
    // 但长工具调用期间只有心跳——按 payload 重置会把它误判成空闲。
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
        // 预算超支/权限超时暂停：CLI 无「恢复」交互，继续等待只会挂死连接。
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
    // 协议层主动中止（预算/权限暂停）的原因优先于「连接中断」判定。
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

/** /api/projects 端点返回的项目最小形状。 */
type RemoteProject = { id: string; name: string | null; worktree: string }

/**
 * 注册/解析目录为项目（POST /api/projects/from-directory：未注册则创建），返回项目。
 * 只用于用户显式动作（`c0de trust`、`c0de sessions --project`）——CLI 会话创建
 * 不替用户注册项目，见 createRemoteSession。
 */
async function resolveRemoteProject(
  endpoint: ServeEndpoint,
  directory: string,
): Promise<RemoteProject> {
  return remoteRequest<RemoteProject>(endpoint, 'POST', '/api/projects/from-directory', {
    directory,
  })
}

/**
 * 创建 CLI 会话（source='cli'；agentType='print' = 一次性临时会话语义）。
 * worktreePath 是工具执行目录，与本地 print/acp 落盘 deps.cwd 同口径；服务端
 * 只在该目录已注册为项目时绑定 projectId（本地 getByDirectory 同口径）——
 * `cd ~ && c0de chat` 不得把 home 变成侧栏项目。
 */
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

/** 读取会话（404 → 与本地 requireContinuableSession 同文案）。 */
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
