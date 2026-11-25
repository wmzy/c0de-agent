import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
  emptyTrashCalls: number
  restoreCalls: Array<{ id: string; body: Record<string, unknown> }>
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

type ChatMode = 'approve' | 'paused' | 'open'

type FakeServe = {
  dataDir: string
  state: FakeState
  setChatMode: (mode: ChatMode) => void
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
    emptyTrashCalls: 0,
    restoreCalls: [],
  }
  let mode: ChatMode = 'approve'
  const pendingConfirms = new Map<string, (approved: boolean) => void>()

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/api/health') return json(res, { status: 'ok' })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return json(res, { error: { code: 'UNAUTHORIZED', message: 'bad token' } }, 401)
    }
    if (url.pathname === '/api/projects/from-directory' && req.method === 'POST') {
      return json(res, { id: 'p1', name: 'proj', worktree: '/w' })
    }
    if (url.pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readJson(req)
      const session: SessionDto = {
        id: 's1',
        title: typeof body.title === 'string' ? body.title : 't',
        projectId: 'p1',
        worktreePath: '/w',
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
      sse(res, 'permission_required', {
        _tag: 'permission_required',
        toolCallId: 't1',
        tool: 'write',
        input: { path: 'a.txt' },
      })
      const approved = await new Promise<boolean>((resolve) => {
        pendingConfirms.set('t1', resolve)
        setTimeout(() => resolve(false), 5000)
      })
      sse(res, 'tool_call_end', {
        _tag: 'tool_call_end',
        id: 't1',
        result: approved
          ? { _tag: 'success', output: 'ok' }
          : { _tag: 'deny', reason: 'User denied permission' },
      })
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
    close: async () => {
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
