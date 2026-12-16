import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../../core/config.js'
import { runChatCommand } from '../commands/chat.js'
import type { CommandArgs } from '../parser.js'
import { runRemotePrint } from './remote-print.js'
import { runSessionsCommandRemote } from './remote-sessions.js'
import { discoverServe, remoteRequest } from './serve-client.js'

const TOKEN = 'fake-cli-token'

type SessionDto = {
  id: string
  title: string
  projectId: string | null
  worktreePath: string | null
  source: 'web' | 'cli' | null
  agentType: string | null
  updatedAt: number
  deletedAt?: number | null
}

type FakeState = {
  sessions: SessionDto[]
  chatBodies: Array<Record<string, unknown>>
  confirmations: Array<{ toolCallId: string; approved: boolean }>
  aborts: number
  deletedIds: string[]
  /** POST /api/sessions 的请求体（创建契约断言）。 */
  creationBodies: Array<Record<string, unknown>>
  /** POST /api/projects/from-directory 调用次数（CLI 会话创建不得替用户注册项目）。 */
  fromDirectoryCalls: number
  emptyTrashCalls: number
  restoreCalls: Array<{ id: string; body: Record<string, unknown> }>
  /** DELETE /api/sessions/:id/empty 的目标 id（斜杠命令空会话清理）。 */
  emptyDeletes: string[]
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function sse(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (c) => {
      raw += String(c)
    })
    req.on('end', () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {})
      } catch {
        resolve({})
      }
    })
  })
}

type ChatMode =
  | 'approve'
  | 'paused'
  | 'open'
  | 'heartbeat'
  | 'silent'
  /** 首个未带 confirmSegmentBreak 的请求返回 409 SEGMENT_BREAK_REQUIRED（与真实路由同型）。 */
  | 'segment-break'
  /** 每个聊天请求都返回 409 TRUST_REQUIRED（不得重试的 409 家族）。 */
  | 'trust-blocked'
  /** 权限请求后先发 permission_timeout（宽限期内仍接受答复），其余同 approve 流程。 */
  | 'permission-timeout'

type FakeServe = {
  dataDir: string
  state: FakeState
  setChatMode: (mode: ChatMode) => void
  /** approve 流程逐个请求确认的工具清单（缺省 ['write']；toolCallId = t1, t2…）。 */
  setPermissionTools: (tools: string[]) => void
  close: () => Promise<void>
}

async function startFakeServe(seed?: { sessions?: SessionDto[] }): Promise<FakeServe> {
  const dataDir = mkdtempSync(join(tmpdir(), 'c0de-cli-client-'))
  const state: FakeState = {
    sessions: seed?.sessions ?? [],
    chatBodies: [],
    confirmations: [],
    aborts: 0,
    deletedIds: [],
    creationBodies: [],
    fromDirectoryCalls: 0,
    emptyTrashCalls: 0,
    restoreCalls: [],
    emptyDeletes: [],
  }
  let mode: ChatMode = 'approve'
  let permissionTools: string[] = ['write']
  const pendingConfirms = new Map<string, (approved: boolean) => void>()
  // 假服务里的定时器统一登记，close 时清空（否则会拖到用例结束后才触发）。
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (ms: number, fn: () => void): void => {
    const t = setTimeout(() => {
      timers.delete(t)
      fn()
    }, ms)
    timers.add(t)
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/api/health') return json(res, { status: 'ok' })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return json(res, { error: { code: 'UNAUTHORIZED', message: 'bad token' } }, 401)
    }
    if (url.pathname === '/api/projects/from-directory' && req.method === 'POST') {
      state.fromDirectoryCalls += 1
      return json(res, { id: 'p1', name: 'proj', worktree: '/w' })
    }
    if (url.pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readJson(req)
      state.creationBodies.push(body)
      const session: SessionDto = {
        id: 's1',
        title: typeof body.title === 'string' ? body.title : 't',
        projectId: 'p1',
        // 与真实路由同口径：worktreePath 来自请求体（此前假服务凭空填 '/w'，
        // 掩盖了客户端从不发送该字段的缺陷）。
        worktreePath: typeof body.worktreePath === 'string' ? body.worktreePath : null,
        source: (body.source as 'cli' | 'web' | undefined) ?? null,
        agentType: (body.agentType as string | undefined) ?? null,
        updatedAt: Date.now(),
      }
      state.sessions.push(session)
      return json(res, session, 201)
    }
    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      return json(res, state.sessions)
    }
    // 静态路径必须先于 /:id 匹配（'deleted' 也是合法 [^/]+）。
    if (url.pathname === '/api/sessions/deleted' && req.method === 'DELETE') {
      state.emptyTrashCalls += 1
      return json(res, { ok: true, deleted: 2 })
    }
    const emptyMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/empty$/)
    if (emptyMatch && req.method === 'DELETE') {
      state.emptyDeletes.push(emptyMatch[1] as string)
      return json(res, { ok: true })
    }
    const sessionMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/)
    if (sessionMatch && req.method === 'GET') {
      const session = state.sessions.find((s) => s.id === sessionMatch[1])
      if (!session) {
        return json(res, { error: { code: 'NOT_FOUND', message: 'Session not found' } }, 404)
      }
      return json(res, session)
    }
    if (sessionMatch && req.method === 'DELETE') {
      state.deletedIds.push(sessionMatch[1] as string)
      res.writeHead(204)
      return res.end()
    }
    const restoreMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/restore$/)
    if (restoreMatch && req.method === 'POST') {
      const body = await readJson(req)
      state.restoreCalls.push({ id: restoreMatch[1] as string, body })
      return json(res, {
        ok: true,
        rebound: false,
        orphaned: true,
        recreatedProject: null,
        restoredAncestorCount: 1,
        crossedBatchAncestor: false,
        leftBehindDescendantCount: 2,
        adoptedCount: 0,
      })
    }
    if (url.pathname === '/api/tools/confirm' && req.method === 'POST') {
      const body = await readJson(req)
      const rec = {
        toolCallId: String(body.toolCallId ?? ''),
        approved: body.approved === true,
      }
      state.confirmations.push(rec)
      pendingConfirms.get(rec.toolCallId)?.(rec.approved)
      return json(res, { confirmed: true })
    }
    if (url.pathname === '/api/chat/abort' && req.method === 'POST') {
      state.aborts += 1
      return json(res, { aborted: true })
    }
    if (url.pathname === '/api/chat' && req.method === 'POST') {
      const body = await readJson(req)
      state.chatBodies.push(body)
      if (mode === 'segment-break' && body.confirmSegmentBreak !== true) {
        return json(
          res,
          { error: { code: 'SEGMENT_BREAK_REQUIRED', message: '切换模型将开启新段' } },
          409,
        )
      }
      if (mode === 'trust-blocked') {
        return json(res, { error: { code: 'TRUST_REQUIRED', message: '项目需要信任' } }, 409)
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (mode === 'paused') {
        sse(res, 'status_change', {
          _tag: 'status_change',
          status: { _tag: 'paused', pauseReason: 'budget exceeded' },
        })
        return // 保持连接：客户端应主动 abort 并断开
      }
      if (mode === 'open') {
        sse(res, 'text_delta', { _tag: 'text_delta', text: 'partial' })
        return // 保持连接：等待客户端 abort（ACP cancel 路径）
      }
      if (mode === 'silent') {
        return // 保持连接但不发任何字节：客户端空闲看门狗应触发
      }
      if (mode === 'heartbeat') {
        // 只发 SSE 注释行心跳（无 data，不产出事件）约 600ms 后才给结果——
        // 看门狗必须把心跳算作活动，否则长工具调用期间会被误判空闲。
        res.write(': ping\n\n')
        const beats = 12
        for (let i = 1; i <= beats; i++) {
          later(i * 50, () => {
            if (res.writableEnded) return
            if (i < beats) res.write(': ping\n\n')
            else {
              sse(res, 'text_delta', { _tag: 'text_delta', text: 'late' })
              sse(res, 'done', { _tag: 'done' })
              res.end()
            }
          })
        }
        return
      }
      // 权限问答：对 permissionTools 逐个发 permission_required，等客户端回传确认
      for (const [i, tool] of permissionTools.entries()) {
        const toolCallId = `t${i + 1}`
        const input = { path: 'a.txt' }
        sse(res, 'permission_required', { _tag: 'permission_required', toolCallId, tool, input })
        if (mode === 'permission-timeout') {
          // 服务端紧接着发超时提示（真实场景：该请求早已发出并超时，如经其他通道
          // 挂起）；pending 在宽限期内仍接受答复
          sse(res, 'permission_timeout', {
            _tag: 'permission_timeout',
            toolCallId,
            tool,
            input,
            timeoutAction: 'deny',
          })
        }
        const approved = await new Promise<boolean>((resolve) => {
          pendingConfirms.set(toolCallId, resolve)
          later(5000, () => resolve(false))
        })
        sse(res, 'tool_call_end', {
          _tag: 'tool_call_end',
          id: toolCallId,
          result: approved
            ? { _tag: 'success', output: 'ok' }
            : { _tag: 'deny', reason: 'User denied permission' },
        })
      }
      sse(res, 'text_delta', { _tag: 'text_delta', text: 'hello' })
      sse(res, 'done', { _tag: 'done' })
      return res.end()
    }
    json(
      res,
      { error: { code: 'NOT_FOUND', message: `no route ${req.method} ${url.pathname}` } },
      404,
    )
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  writeFileSync(
    join(dataDir, 'serve-info.json'),
    JSON.stringify({ pid: process.pid, port, host: '127.0.0.1' }),
  )
  writeFileSync(join(dataDir, 'cli-token'), TOKEN)

  return {
    dataDir,
    state,
    setChatMode: (m) => {
      mode = m
    },
    setPermissionTools: (tools) => {
      permissionTools = tools
    },
    close: async () => {
      for (const t of timers) clearTimeout(t)
      timers.clear()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

const session = (over: Partial<SessionDto> = {}): SessionDto => ({
  id: 's1',
  title: 'cli-print',
  projectId: 'p1',
  worktreePath: '/w',
  source: 'cli',
  agentType: 'print',
  updatedAt: Date.now(),
  ...over,
})

let prevDbDir: string | undefined
let prevAuthToken: string | undefined

beforeEach(() => {
  prevDbDir = process.env.C0DE_DB_DIR
  prevAuthToken = process.env.C0DE_AUTH_TOKEN
  delete process.env.C0DE_AUTH_TOKEN
})
afterEach(() => {
  if (prevDbDir === undefined) delete process.env.C0DE_DB_DIR
  else process.env.C0DE_DB_DIR = prevDbDir
  if (prevAuthToken === undefined) delete process.env.C0DE_AUTH_TOKEN
  else process.env.C0DE_AUTH_TOKEN = prevAuthToken
})

describe('discoverServe', () => {
  it('serve-info + 存活 pid + health 可达 → 返回端点与 CLI 凭据', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      expect(endpoint?.baseUrl).toContain('127.0.0.1')
      expect(endpoint?.token).toBe(TOKEN)
      // 凭据确实生效（假服务对非健康端点强制 401）
      const sessions = await remoteRequest<unknown[]>(endpoint as never, 'GET', '/api/sessions')
      expect(Array.isArray(sessions)).toBe(true)
    } finally {
      await fake.close()
    }
  })

  it('无 serve-info → null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-cli-none-'))
    process.env.C0DE_DB_DIR = dir
    try {
      expect(await discoverServe()).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pid 不存在 → null（不误连僵尸端点）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-cli-dead-'))
    process.env.C0DE_DB_DIR = dir
    writeFileSync(
      join(dir, 'serve-info.json'),
      JSON.stringify({ pid: 999_999, port: 1, host: '127.0.0.1' }),
    )
    try {
      expect(await discoverServe()).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('C0DE_AUTH_TOKEN（bootstrap）存在时仍取 cli-token：设备认证模式下 API 不接受 bootstrap token', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    process.env.C0DE_AUTH_TOKEN = 'bootstrap-token-from-serve-env'
    try {
      // 假服务只认 cli-token：凭 bootstrap 调用会 401
      const endpoint = await discoverServe()
      expect(endpoint?.token).toBe(TOKEN)
      const sessions = await remoteRequest<unknown[]>(endpoint as never, 'GET', '/api/sessions')
      expect(Array.isArray(sessions)).toBe(true)
    } finally {
      await fake.close()
    }
  })
})

// serve-info.host 是 serve 的监听地址，未必是 CLI 可连的地址：通配地址走回环、
// 裸 IPv6 加方括号、`localhost` 原样保留（改写成 127.0.0.1 在只解析到 ::1 的
// 机器上探活失败，客户端模式静默失效）。
describe('discoverServe — serve-info.host → 可连地址', () => {
  it.each([
    [undefined, '127.0.0.1'],
    ['0.0.0.0', '127.0.0.1'],
    ['::', '127.0.0.1'],
    ['[::]', '127.0.0.1'],
    ['localhost', 'localhost'],
    ['::1', '[::1]'],
    ['192.168.1.5', '192.168.1.5'],
  ])('host=%j → %s', async (host, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-cli-host-'))
    process.env.C0DE_DB_DIR = dir
    writeFileSync(
      join(dir, 'serve-info.json'),
      JSON.stringify({ pid: process.pid, port: 4321, host }),
    )
    const probed: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        probed.push(url)
        return new Response('{}', { status: 200 })
      }),
    )
    try {
      const endpoint = await discoverServe()
      expect(probed).toEqual([`http://${expected}:4321/api/health`])
      expect(endpoint?.baseUrl).toBe(`http://${expected}:4321`)
    } finally {
      vi.unstubAllGlobals()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('runRemotePrint（客户端 chat）', () => {
  it('approve-all：权限请求回传 approved=true，文本照常返回', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const text = await runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        permission: 'approve-all',
      })
      expect(text).toBe('hello')
      expect(fake.state.confirmations).toEqual([{ toolCallId: 't1', approved: true }])
      const body = fake.state.chatBodies[0]
      expect(body?.sessionId).toBe('s1')
      expect(body?.message).toBe('hi')
      // 新会话带一次性 CLI 语义
      expect(fake.state.sessions[0]?.source).toBe('cli')
      expect(fake.state.sessions[0]?.agentType).toBe('print')
      // 创建契约：worktreePath = 发起目录（工具执行目录 + --continue 目录校验依据）；
      // 不带 projectId、也不替用户注册项目（cwd 已注册与否由服务端判定）。
      expect(fake.state.creationBodies).toEqual([
        { title: 'cli-print', worktreePath: '/w', source: 'cli', agentType: 'print' },
      ])
      expect(fake.state.sessions[0]?.worktreePath).toBe('/w')
      expect(fake.state.fromDirectoryCalls).toBe(0)
    } finally {
      await fake.close()
    }
  })

  it('deny-all：权限请求回传 approved=false，run 继续返回文本', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const text = await runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        permission: 'deny-all',
      })
      expect(text).toBe('hello')
      expect(fake.state.confirmations).toEqual([{ toolCallId: 't1', approved: false }])
    } finally {
      await fake.close()
    }
  })

  it('--continue 会话目录不一致 → 拒绝（与本地同口径）', async () => {
    const fake = await startFakeServe({ sessions: [session({ worktreePath: '/other' })] })
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      await expect(
        runRemotePrint(endpoint as never, 'hi', {
          cwd: '/w',
          sessionId: 's1',
          permission: 'approve-all',
        }),
      ).rejects.toThrow(/工作目录/)
    } finally {
      await fake.close()
    }
  })

  it('外部 abort（ACP cancel）→ 向服务端发 abort 请求并抛出「已中止」', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('open')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const controller = new AbortController()
      const pending = runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        permission: 'approve-all',
        signal: controller.signal,
      })
      setTimeout(() => controller.abort(), 50)
      await expect(pending).rejects.toThrow('已中止')
      expect(fake.state.aborts).toBeGreaterThanOrEqual(1)
    } finally {
      await fake.close()
    }
  })

  it('服务端暂停（预算/权限超时）→ 中止 run 并如实报错', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('paused')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      await expect(
        runRemotePrint(endpoint as never, 'hi', { cwd: '/w', permission: 'approve-all' }),
      ).rejects.toThrow(/已暂停/)
      expect(fake.state.aborts).toBeGreaterThanOrEqual(1)
    } finally {
      await fake.close()
    }
  })

  it('空闲看门狗：只有心跳帧（无 data）时视为活动，不会误判断流', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('heartbeat')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      // 看门狗 300ms < 心跳持续 600ms：心跳若不计活动，第 300ms 就会被掐断
      const text = await runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        permission: 'approve-all',
        idleTimeoutMs: 300,
      })
      expect(text).toBe('late')
    } finally {
      await fake.close()
    }
  })

  it('空闲看门狗：服务端静默超过阈值 → 明确报超时（run 可能仍在服务端）', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('silent')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      await expect(
        runRemotePrint(endpoint as never, 'hi', {
          cwd: '/w',
          permission: 'approve-all',
          idleTimeoutMs: 200,
        }),
      ).rejects.toThrow(/等待服务端输出超时.*run 可能仍在服务端继续/)
    } finally {
      await fake.close()
    }
  })

  it('--allow 定向放行：名单内工具 approved=true，名单外 approved=false 并提示', async () => {
    const fake = await startFakeServe()
    fake.setPermissionTools(['read', 'write'])
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const err: string[] = []
      const text = await runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        permission: { allow: ['read'] },
        stderr: (s) => err.push(s),
      })
      expect(text).toBe('hello')
      expect(fake.state.confirmations).toEqual([
        { toolCallId: 't1', approved: true },
        { toolCallId: 't2', approved: false },
      ])
      expect(err.join('')).toContain('工具「write」需要确认，已拒绝')
      expect(err.join('')).not.toContain('工具「read」')
    } finally {
      await fake.close()
    }
  })

  it('permission_timeout：提示超时，答复仍照常送达（宽限期内服务端仍接受）', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('permission-timeout')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const err: string[] = []
      const text = await runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        permission: 'approve-all',
        stderr: (s) => err.push(s),
      })
      expect(text).toBe('hello')
      expect(err.join('')).toContain('权限确认已超时')
      expect(fake.state.confirmations).toEqual([{ toolCallId: 't1', approved: true }])
    } finally {
      await fake.close()
    }
  })

  it('SEGMENT_BREAK_REQUIRED → 自动确认一次后重发（CLI --model 是用户明示）', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('segment-break')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const text = await runRemotePrint(endpoint as never, 'hi', {
        cwd: '/w',
        model: 'other-model',
        permission: 'approve-all',
      })
      expect(text).toBe('hello')
      expect(fake.state.chatBodies).toHaveLength(2)
      expect(fake.state.chatBodies[0]).toMatchObject({ sessionId: 's1', model: 'other-model' })
      expect(fake.state.chatBodies[0]?.confirmSegmentBreak).toBeUndefined()
      expect(fake.state.chatBodies[1]).toMatchObject({ confirmSegmentBreak: true })
    } finally {
      await fake.close()
    }
  })

  it('其他 409（如 TRUST_REQUIRED）不重试：原样抛出服务端文案与错误码', async () => {
    const fake = await startFakeServe()
    fake.setChatMode('trust-blocked')
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      await expect(
        runRemotePrint(endpoint as never, 'hi', { cwd: '/w', permission: 'approve-all' }),
      ).rejects.toMatchObject({
        message: expect.stringContaining('项目需要信任'),
        status: 409,
        code: 'TRUST_REQUIRED',
      })
      expect(fake.state.chatBodies).toHaveLength(1)
    } finally {
      await fake.close()
    }
  })
})

describe('runChatCommand（客户端模式）', () => {
  function run(endpoint: unknown, message: string) {
    const out: string[] = []
    const err: string[] = []
    const promise = runChatCommand({
      args: { options: {}, positionals: [message] },
      config: DEFAULT_CONFIG,
      cwd: '/w',
      remote: endpoint as never,
      permission: 'deny-all',
      waterLevel: '服务端要求确认的工具将被拒绝',
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    })
    return { promise, out, err }
  }

  it('普通消息：会话保留，并提示一次性会话的续接途径', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const { promise, err } = run(endpoint, 'hi')
      await promise
      expect(fake.state.creationBodies).toHaveLength(1)
      expect(fake.state.emptyDeletes).toEqual([])
      expect(err.join('')).toContain('一次性会话')
    } finally {
      await fake.close()
    }
  })

  it('斜杠命令由服务端处理（未进模型）：清掉仅为承载命令创建的空会话，不提示「一次性会话」', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const { promise, err } = run(endpoint, '/help')
      await promise
      // 服务端要求 sessionId，会话仍会先创建；命令处理完即物理删除（不留 30 天空壳）
      expect(fake.state.creationBodies).toHaveLength(1)
      expect(fake.state.emptyDeletes).toEqual(['s1'])
      expect(err.join('')).not.toContain('一次性会话')
    } finally {
      await fake.close()
    }
  })
})

describe('runSessionsCommandRemote', () => {
  function args(options: Record<string, unknown>, positionals: string[]): CommandArgs {
    return { options, positionals }
  }

  it('list 输出 [cli]/[web] 与时间戳', async () => {
    const fake = await startFakeServe({
      sessions: [
        session({ id: 'a', title: 'A', source: 'cli', agentType: null }),
        session({ id: 'b', title: 'B', source: null, agentType: null }),
      ],
    })
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const out: string[] = []
      await runSessionsCommandRemote({
        args: args({}, ['list']),
        endpoint: endpoint as never,
        write: (s) => out.push(s),
      })
      const text = out.join('')
      expect(text).toContain('[cli] A')
      expect(text).toContain('[web] B')
      expect(text).toMatch(/id: a, updated \d{4}-/)
    } finally {
      await fake.close()
    }
  })

  it('delete 走 DELETE 并给出回收站文案', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const out: string[] = []
      await runSessionsCommandRemote({
        args: args({}, ['delete', 's9']),
        endpoint: endpoint as never,
        write: (s) => out.push(s),
      })
      expect(fake.state.deletedIds).toEqual(['s9'])
      expect(out.join('')).toContain('已删除会话 s9')
    } finally {
      await fake.close()
    }
  })

  it('restore 打印孤儿警告与连带还原计数', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const out: string[] = []
      await runSessionsCommandRemote({
        args: args({}, ['restore', 's1']),
        endpoint: endpoint as never,
        write: (s) => out.push(s),
      })
      const text = out.join('')
      expect(text).toContain('已恢复会话 s1')
      expect(text).toContain('未归属任何项目')
      expect(text).toContain('同时还原了 1 个父会话')
      expect(text).toContain('2 个分支仍留在回收站')
      expect(fake.state.restoreCalls[0]?.body).toEqual({})
    } finally {
      await fake.close()
    }
  })

  it('restore --project 是显式归属：projectId 与 restoreMode=current-project 一并发送（与本地「显式路径优先于 worktreePath」同口径）', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      const out: string[] = []
      await runSessionsCommandRemote({
        args: args({ project: process.cwd() }, ['restore', 's1']),
        endpoint: endpoint as never,
        write: (s) => out.push(s),
      })
      expect(fake.state.fromDirectoryCalls).toBe(1)
      // 不带 restoreMode 时服务端会先按会话 worktreePath 复活原项目、把 --project 当回落
      expect(fake.state.restoreCalls[0]?.body).toEqual({
        projectId: 'p1',
        restoreMode: 'current-project',
      })
      expect(out.join('')).toContain('已恢复会话 s1')
    } finally {
      await fake.close()
    }
  })

  it('purge --all 清空回收站（--yes 门禁保留）', async () => {
    const fake = await startFakeServe()
    process.env.C0DE_DB_DIR = fake.dataDir
    try {
      const endpoint = await discoverServe()
      await expect(
        runSessionsCommandRemote({
          args: args({ all: true }, ['purge']),
          endpoint: endpoint as never,
          write: () => {},
        }),
      ).rejects.toThrow(/--yes/)
      const out: string[] = []
      await runSessionsCommandRemote({
        args: args({ all: true, yes: true }, ['purge']),
        endpoint: endpoint as never,
        write: (s) => out.push(s),
      })
      expect(fake.state.emptyTrashCalls).toBe(1)
      expect(out.join('')).toContain('已清空回收站（永久删除 2 个会话）')
    } finally {
      await fake.close()
    }
  })
})
