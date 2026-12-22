import type { AgentError } from '@shared/types/agent.js'
import type { Message, MessageContent } from '@shared/types/message.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { createElement, StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatState, RunStateMessage } from '@/hooks/chatState.js'
import { reduceChatEvent } from '@/hooks/chatState.js'
import { useChat } from '@/hooks/useChat.js'
import { agentAPI } from '@/services/agent.js'
import { sessionAPI } from '@/services/session.js'

const base: ChatState = {
  messages: [],
  isStreaming: true,
  usage: null,
  error: null,
  pendingPermission: null,
  pendingAsk: null,
  queuedCount: 0,
  permissionTimeout: null,
  subagents: [],
  pendingSegmentBreak: null,
  pendingTrust: null,
  trustPending: false,
  trustError: null,
  interrupted: false,
  abortError: null,
  attachedRun: false,
  attachError: null,
  compactionNotice: null,
  runPaused: false,
  runPauseReason: null,
  workflowProgress: null,
}

function asst(parts: MessageContent[]): Message[] {
  return [
    {
      id: 'a1',
      sessionId: 's',
      role: 'assistant',
      content: parts,
      tokenCount: 0,
      createdAt: 1,
    },
  ]
}

describe('reduceChatEvent', () => {
  it('text_delta 追加到新 assistant 消息', () => {
    const s = reduceChatEvent(base, { _tag: 'text_delta', text: 'hi' })
    expect(s.messages).toHaveLength(1)
    expect(s.messages[0]?.content[0]).toEqual({ _tag: 'text', text: 'hi' })
  })

  it('连续 text_delta 累积到同一 text part', () => {
    let s = reduceChatEvent(base, { _tag: 'text_delta', text: 'a' })
    s = reduceChatEvent(s, { _tag: 'text_delta', text: 'b' })
    expect(s.messages[0]?.content[0]).toEqual({ _tag: 'text', text: 'ab' })
  })

  it('stream_discarded 撤回未收口轮的文本增量', () => {
    let s = reduceChatEvent(base, { _tag: 'text_delta', text: '违规' })
    s = reduceChatEvent(s, { _tag: 'thinking', text: '想想' })
    s = reduceChatEvent(s, {
      _tag: 'stream_discarded',
      ruleName: 'box-leak',
      reason: 'Stream rule matched',
    })
    expect(s.messages).toHaveLength(0)
    s = reduceChatEvent(s, { _tag: 'text_delta', text: '改好了' })
    expect(s.messages[0]?.content[0]).toEqual({ _tag: 'text', text: '改好了' })
  })

  it('stream_discarded 无未收口轮时不改状态', () => {
    const before = base
    const s = reduceChatEvent(before, {
      _tag: 'stream_discarded',
      ruleName: 'r',
      reason: 'x',
    })
    expect(s).toBe(before)
  })

  it('tool_call_start + tool_call_end 配对成结果', () => {
    let s = reduceChatEvent(base, { _tag: 'text_delta', text: 'x' })
    s = reduceChatEvent(s, { _tag: 'tool_call_start', id: 't1', tool: 'read', input: {} })
    expect(s.messages[0]?.content).toHaveLength(2)
    s = reduceChatEvent(s, {
      _tag: 'tool_call_end',
      id: 't1',
      result: { _tag: 'success', output: 'ok' },
    })
    const parts = s.messages[0]?.content
    const result = parts?.find((p) => p._tag === 'tool_result')
    expect(result && result._tag === 'tool_result' ? result.output._tag : null).toBe('success')
  })

  it('多轮：工具结果收口后正文新开一条 assistant 消息', () => {
    const withUser: ChatState = {
      ...base,
      messages: [
        {
          id: 'u1',
          sessionId: 's',
          role: 'user',
          content: [{ _tag: 'text', text: 'go' }],
          tokenCount: 0,
          createdAt: 0,
        },
      ],
    }
    let s = reduceChatEvent(withUser, { _tag: 'text_delta', text: '第一轮' })
    s = reduceChatEvent(s, { _tag: 'tool_call_start', id: 't1', tool: 'read', input: {} })
    s = reduceChatEvent(s, { _tag: 'tool_call_start', id: 't2', tool: 'glob', input: {} })
    s = reduceChatEvent(s, {
      _tag: 'tool_call_end',
      id: 't1',
      result: { _tag: 'success', output: 'ok' },
    })
    s = reduceChatEvent(s, {
      _tag: 'tool_call_end',
      id: 't2',
      result: { _tag: 'success', output: 'ok' },
    })
    s = reduceChatEvent(s, { _tag: 'text_delta', text: '第二轮' })
    expect(s.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant'])
    expect(s.messages[1]?.content.map((p) => p._tag)).toEqual([
      'text',
      'tool_call',
      'tool_call',
      'tool_result',
      'tool_result',
    ])
    expect(s.messages[2]?.content).toEqual([{ _tag: 'text', text: '第二轮' }])
  })

  it('thinking 作为独立 part', () => {
    const s = reduceChatEvent(
      { ...base, messages: asst([{ _tag: 'text', text: 'hi' }]) },
      { _tag: 'thinking', text: 'hmm' },
    )
    expect(s.messages[0]?.content[1]).toEqual({ _tag: 'thinking', text: 'hmm' })
  })

  it('连续 thinking chunk 累积到同一 part', () => {
    let s = reduceChatEvent(base, { _tag: 'thinking', text: 'a' })
    s = reduceChatEvent(s, { _tag: 'thinking', text: 'b' })
    s = reduceChatEvent(s, { _tag: 'thinking', text: 'c' })
    const parts = s.messages[0]?.content
    expect(parts).toHaveLength(1)
    expect(parts?.[0]).toEqual({ _tag: 'thinking', text: 'abc' })
  })

  it('usage 更新', () => {
    const s = reduceChatEvent(base, { _tag: 'usage', input: 10, output: 5 })
    expect(s.usage).toEqual({ input: 10, output: 5 })
  })

  it('done 结束流式', () => {
    const s = reduceChatEvent(base, { _tag: 'done' })
    expect(s.isStreaming).toBe(false)
  })

  it('progress 设置工作流进度横幅，done 清除', () => {
    let s = reduceChatEvent(base, { _tag: 'progress', message: '并行扫描 12 个模块...' })
    expect(s.workflowProgress).toEqual({
      message: '并行扫描 12 个模块...',
      detail: undefined,
    })
    s = reduceChatEvent(s, { _tag: 'done' })
    expect(s.workflowProgress).toBeNull()
  })

  it('error 清除工作流进度横幅', () => {
    let s = reduceChatEvent(base, { _tag: 'progress', message: '生成报告...' })
    const err: AgentError = { _tag: 'provider', message: 'boom', retryable: false }
    s = reduceChatEvent(s, { _tag: 'error', error: err })
    expect(s.workflowProgress).toBeNull()
    expect(s.error).toBe('boom')
  })

  it('llm_detail 是纯通知，状态不变（调用详情由 query 刷新）', () => {
    const s = reduceChatEvent(base, { _tag: 'llm_detail' })
    expect(s).toBe(base)
  })

  it('error 转消息', () => {
    const err: AgentError = { _tag: 'provider', message: 'boom', retryable: false }
    const s = reduceChatEvent(base, { _tag: 'error', error: err })
    expect(s.error).toBe('boom')
  })

  it('permission_required 设置 pending', () => {
    const s = reduceChatEvent(base, {
      _tag: 'permission_required',
      toolCallId: 'p1',
      tool: 'bash',
      input: {},
    })
    expect(s.pendingPermission).toEqual({ toolCallId: 'p1', tool: 'bash', input: {} })
  })

  it('permission_timeout 记录工具与超时动作（横幅文案由动作决定）', () => {
    const s = reduceChatEvent(base, {
      _tag: 'permission_timeout',
      toolCallId: 'p2',
      tool: 'write',
      input: { path: 'a.ts' },
      timeoutAction: 'pause',
    })
    expect(s.permissionTimeout).toMatchObject({ tool: 'write', timeoutAction: 'pause' })
    expect(s.pendingPermission).toBeNull()
  })

  it('permission_expired pause → runPaused=true（显示恢复入口）', () => {
    const s = reduceChatEvent(base, {
      _tag: 'permission_expired',
      toolCallId: 'p3',
      tool: 'bash',
      input: {},
      timeoutAction: 'pause',
    })
    expect(s.runPaused).toBe(true)
    expect(s.permissionTimeout).toBeNull()
    expect(s.pendingPermission).toBeNull()
  })

  it('permission_expired deny → run 继续，runPaused 保持 false（旧行为）', () => {
    const s = reduceChatEvent(base, {
      _tag: 'permission_expired',
      toolCallId: 'p4',
      tool: 'bash',
      input: {},
      timeoutAction: 'deny',
    })
    expect(s.runPaused).toBe(false)
  })

  it('status_change 同步服务端暂停态：paused→true，running→false', () => {
    let s = reduceChatEvent(base, {
      _tag: 'status_change',
      status: { _tag: 'paused', pauseReason: 'Permission request expired' },
    })
    expect(s.runPaused).toBe(true)
    s = reduceChatEvent(s, { _tag: 'status_change', status: { _tag: 'running', turnCount: 1 } })
    expect(s.runPaused).toBe(false)
  })

  it('done 清除 runPaused（暂停后恢复至完成）', () => {
    let s = reduceChatEvent(base, {
      _tag: 'status_change',
      status: { _tag: 'paused', pauseReason: 'x' },
    })
    s = reduceChatEvent(s, { _tag: 'done' })
    expect(s.runPaused).toBe(false)
    expect(s.isStreaming).toBe(false)
  })

  it('subagent_start 记录运行中的子 agent', () => {
    const s = reduceChatEvent(base, {
      _tag: 'subagent_start',
      childId: 'c1',
      agentType: 'researcher',
      description: '探索',
      background: false,
    })
    expect(s.subagents).toHaveLength(1)
    expect(s.subagents[0]).toMatchObject({ childId: 'c1', status: 'running' })
  })

  it('subagent_end 更新状态为 completed', () => {
    let s = reduceChatEvent(base, {
      _tag: 'subagent_start',
      childId: 'c1',
      agentType: 'researcher',
      description: 'x',
      background: false,
    })
    s = reduceChatEvent(s, {
      _tag: 'subagent_end',
      childId: 'c1',
      agentType: 'researcher',
      success: true,
      output: 'done',
    })
    expect(s.subagents.find((x) => x.childId === 'c1')?.status).toBe('completed')
  })

  it('subagent_end 失败时状态为 failed', () => {
    let s = reduceChatEvent(base, {
      _tag: 'subagent_start',
      childId: 'c2',
      agentType: 'coder',
      description: 'x',
      background: false,
    })
    s = reduceChatEvent(s, {
      _tag: 'subagent_end',
      childId: 'c2',
      agentType: 'coder',
      success: false,
    })
    expect(s.subagents.find((x) => x.childId === 'c2')?.status).toBe('failed')
  })

  it('compaction_done 设置压缩提示（自动压缩不再静默）', () => {
    const s = reduceChatEvent(base, {
      _tag: 'compaction_done',
      summary: 'sum',
      compactedCount: 12,
      keptCount: 5,
    })
    expect(s.compactionNotice).toContain('12')
    expect(s.compactionNotice).toContain('5')
  })
})

type SseReadResult = { done: false; value: Uint8Array } | { done: true; value: undefined }

function sseBody(
  chunks: Uint8Array[],
  { hang = false, cancel }: { hang?: boolean; cancel?: () => Promise<void> } = {},
) {
  let idx = 0
  return {
    getReader: () => ({
      read: async (): Promise<SseReadResult> => {
        const value = chunks[idx++]
        if (value) return { done: false, value }
        if (hang) return new Promise<SseReadResult>(() => {})
        return { done: true, value: undefined }
      },
      ...(cancel ? { cancel } : {}),
    }),
  }
}

function chatResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, body }
}

function jsonResponse(status: number, body: unknown, statusText?: string) {
  return {
    ok: status < 400,
    status,
    ...(statusText ? { statusText } : {}),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function httpError(status: number, error: unknown, statusText?: string) {
  return jsonResponse(status, { error }, statusText)
}

function confirmationResponse() {
  return jsonResponse(200, { confirmed: true })
}

function segmentBreakError(tools: string[] = []) {
  return {
    code: 'SEGMENT_BREAK_REQUIRED',
    message: '切换',
    details: { activeSegment: { provider: 'p', model: 'm', tools } },
  }
}

function trustRequiredError(
  projectName = 'Repo',
  items = [{ kind: 'permission-auto', detail: 'auto' }],
) {
  return {
    code: 'TRUST_REQUIRED',
    message: '需要信任',
    details: { projectId: 'proj-1', projectName, items },
  }
}

function stubFetch(respond: (url: string, init?: RequestInit) => unknown) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => respond(url, init))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function stubHttpError(status: number, code: string, message: string) {
  stubFetch(() => httpError(status, { code, message }))
}

function queryClientWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  return { queryClient, wrapper }
}

function renderChat({ strictMode = false }: { strictMode?: boolean } = {}) {
  const { queryClient, wrapper } = queryClientWrapper()
  return renderHook(() => useChat('s1'), {
    wrapper: strictMode
      ? ({ children }: { children: ReactNode }) =>
          createElement(
            StrictMode,
            null,
            createElement(QueryClientProvider, { client: queryClient }, children),
          )
      : wrapper,
  })
}

describe('useChat confirm', () => {
  afterEach(() => vi.restoreAllMocks())

  it('confirm 后立即乐观清空 pendingPermission 并通知后端', async () => {
    const sse =
      'data: {"_tag":"permission_required","toolCallId":"tc1","tool":"bash","input":{"command":"ls"}}\n\n'
    const chunk = new TextEncoder().encode(sse)
    const fetchMock = stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      return confirmationResponse()
    })

    const { result } = renderChat()

    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.pendingPermission?.toolCallId).toBe('tc1')

    await act(async () => {
      result.current.confirm('tc1', true)
    })

    expect(result.current.pendingPermission).toBeNull()
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tools/confirm',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ toolCallId: 'tc1', approved: true }),
        }),
      ),
    )
  })

  it('confirmTool 404 → 提示权限请求已过期或已处理', async () => {
    const sse =
      'data: {"_tag":"permission_required","toolCallId":"tc404","tool":"bash","input":{}}\n\n'
    const chunk = new TextEncoder().encode(sse)
    stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      return httpError(404, { code: 'NOT_FOUND', message: 'No pending permission' }, 'Not Found')
    })

    const { result } = renderChat()

    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.pendingPermission?.toolCallId).toBe('tc404')

    await act(async () => {
      result.current.confirm('tc404', true)
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(result.current.pendingPermission).toBeNull()
    expect(result.current.error).toBe(
      '权限请求已被处理（可能在其他标签页确认/拒绝）或已中止，工具未执行',
    )
  })

  it('confirmTool 500 → 说明未送达，并把权限弹窗还回去', async () => {
    const sse =
      'data: {"_tag":"permission_required","toolCallId":"tc500","tool":"bash","input":{}}\n\n'
    const chunk = new TextEncoder().encode(sse)
    stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      return httpError(500, { code: 'INTERNAL', message: 'boom' }, 'Internal Server Error')
    })

    const { result } = renderChat()

    await act(async () => {
      await result.current.sendMessage('hi')
    })
    const pending = result.current.pendingPermission
    expect(pending?.toolCallId).toBe('tc500')

    await act(async () => {
      result.current.confirm('tc500', true, undefined, pending ?? undefined)
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(result.current.error).toContain('权限确认没有送达')
    expect(result.current.pendingPermission?.toolCallId).toBe('tc500')
  })

  it('白名单写入失败时透出原因，工具仍按选择执行', async () => {
    const sse =
      'data: {"_tag":"permission_required","toolCallId":"tcAL","tool":"bash","input":{}}\n\n'
    const chunk = new TextEncoder().encode(sse)
    const fetchMock = stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      if (url === '/api/permissions/s1/always-allow') {
        return httpError(
          500,
          { code: 'INTERNAL', message: '白名单存储不可用' },
          'Internal Server Error',
        )
      }
      return confirmationResponse()
    })

    const { result } = renderChat()

    await act(async () => {
      await result.current.sendMessage('hi')
    })
    const pending = result.current.pendingPermission
    expect(pending?.toolCallId).toBe('tcAL')

    await act(async () => {
      result.current.confirm('tcAL', true, 'bash', pending ?? undefined)
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(result.current.error).toContain('未保存')
    expect(result.current.error).toContain('白名单存储不可用')
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tools/confirm',
        expect.objectContaining({ body: JSON.stringify({ toolCallId: 'tcAL', approved: true }) }),
      ),
    )
  })

  it('白名单写入成功时不写 error', async () => {
    const sse =
      'data: {"_tag":"permission_required","toolCallId":"tcOK","tool":"bash","input":{}}\n\n'
    const chunk = new TextEncoder().encode(sse)
    const fetchMock = stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      return jsonResponse(200, { alwaysAllow: ['bash'], confirmed: true })
    })

    const { result } = renderChat()

    await act(async () => {
      await result.current.sendMessage('hi')
    })
    const pending = result.current.pendingPermission

    await act(async () => {
      result.current.confirm('tcOK', true, 'bash', pending ?? undefined)
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(result.current.error).toBeNull()
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tools/confirm',
        expect.objectContaining({ body: JSON.stringify({ toolCallId: 'tcOK', approved: true }) }),
      ),
    )
  })

  it('denyTimedOutPermission fires exactly one confirmTool request under StrictMode', async () => {
    const sse =
      'data: {"_tag":"permission_timeout","toolCallId":"tcTO","tool":"bash","input":{},"timeoutAction":"pause"}\n\n'
    const chunk = new TextEncoder().encode(sse)
    const fetchMock = stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      return confirmationResponse()
    })

    const { result } = renderChat({ strictMode: true })

    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.permissionTimeout?.toolCallId).toBe('tcTO')

    await act(async () => {
      result.current.denyTimedOutPermission()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(result.current.permissionTimeout).toBeNull()

    const confirmCalls = fetchMock.mock.calls.filter(([url]) => url === '/api/tools/confirm')
    expect(confirmCalls).toHaveLength(1)
  })

  async function renderTimedOut(toolCallId: string) {
    const sse = `data: {"_tag":"permission_timeout","toolCallId":"${toolCallId}","tool":"bash","input":{},"timeoutAction":"pause"}\n\n`
    const chunk = new TextEncoder().encode(sse)
    stubFetch((url) =>
      url === '/api/chat' ? chatResponse(sseBody([chunk])) : confirmationResponse(),
    )

    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.permissionTimeout?.toolCallId).toBe(toolCallId)
    return result
  }

  it('denyTimedOutPermission 拒绝未送达（500）→ 保留超时横幅并说明原因', async () => {
    const result = await renderTimedOut('tcD500')
    vi.spyOn(agentAPI, 'confirmTool').mockRejectedValue(
      Object.assign(new Error('Internal Server Error'), { status: 500 }),
    )

    await act(async () => {
      result.current.denyTimedOutPermission()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(result.current.permissionTimeout).not.toBeNull()
    expect(result.current.permissionTimeout?.toolCallId).toBe('tcD500')
    expect(result.current.error).toContain('没有送达')
    expect(result.current.error).toContain('仍在等待')
  })

  it('denyTimedOutPermission 拒绝送达 → 清空超时态且无错误提示', async () => {
    const result = await renderTimedOut('tcDOK')
    vi.spyOn(agentAPI, 'confirmTool').mockResolvedValue({ confirmed: true })

    await act(async () => {
      result.current.denyTimedOutPermission()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(result.current.permissionTimeout).toBeNull()
    expect(result.current.error).toBeNull()
  })

  it('denyTimedOutPermission 404（已被处理）→ 清空超时态并给出同一口径文案', async () => {
    const result = await renderTimedOut('tcD404')
    vi.spyOn(agentAPI, 'confirmTool').mockRejectedValue(
      Object.assign(new Error('No pending permission'), { status: 404 }),
    )

    await act(async () => {
      result.current.denyTimedOutPermission()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(result.current.permissionTimeout).toBeNull()
    expect(result.current.error).toBe(
      '权限请求已被处理（可能在其他标签页确认/拒绝）或已中止，工具未执行',
    )
  })

  it('denyTimedOutPermission 双击：在途第二击 no-op，只发一次拒绝请求', async () => {
    const result = await renderTimedOut('tcDD')
    let settleDeny: ((v: { confirmed: boolean }) => void) | undefined
    vi.spyOn(agentAPI, 'confirmTool').mockImplementation(
      () =>
        new Promise((resolve) => {
          settleDeny = resolve
        }),
    )

    await act(async () => {
      result.current.denyTimedOutPermission()
      result.current.denyTimedOutPermission()
    })
    expect(agentAPI.confirmTool).toHaveBeenCalledTimes(1)

    await act(async () => {
      settleDeny?.({ confirmed: true })
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(result.current.permissionTimeout).toBeNull()
    expect(result.current.error).toBeNull()
  })
})

describe('useChat segment break', () => {
  afterEach(() => vi.restoreAllMocks())

  it('409 SEGMENT_BREAK_REQUIRED → 设置 pendingSegmentBreak，不设 error', async () => {
    stubFetch(() => httpError(409, segmentBreakError(['read'])))
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi', { model: 'other' })
    })
    expect(result.current.pendingSegmentBreak).not.toBeNull()
    expect(result.current.pendingSegmentBreak?.activeSegment.model).toBe('m')
    expect(result.current.pendingSegmentBreak?.text).toBe('hi')
    expect(result.current.error).toBeNull()
  })

  it('confirmBreak → 以 confirmSegmentBreak:true 重发', async () => {
    let chatCall = 0
    const fetchMock = stubFetch((url) => {
      if (url !== '/api/chat') return jsonResponse(200, {})
      chatCall++
      if (chatCall === 1) return httpError(409, segmentBreakError())
      return chatResponse(sseBody([]))
    })

    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi', { model: 'other' })
    })
    expect(result.current.pendingSegmentBreak).not.toBeNull()

    await act(async () => {
      await result.current.confirmBreak(false)
    })
    expect(result.current.pendingSegmentBreak).toBeNull()
    const second = fetchMock.mock.calls[1]
    expect(second?.[0]).toBe('/api/chat')
    expect(JSON.parse(String(second?.[1]?.body)).confirmSegmentBreak).toBe(true)
  })

  function segmentBreakThenStreamFetch(compactResponse: () => unknown) {
    let chatCall = 0
    return stubFetch((url) => {
      if (url === '/api/sessions/s1/compact') return compactResponse()
      if (url === '/api/chat') {
        chatCall++
        if (chatCall === 1) return httpError(409, segmentBreakError())
        return chatResponse(sseBody([]))
      }
      return jsonResponse(200, {})
    })
  }

  it('confirmBreak(true) 回 {compacted:false} → 透出「未压缩」而不是静默放行', async () => {
    const fetchMock = segmentBreakThenStreamFetch(() =>
      jsonResponse(200, { compacted: false, reason: 'too_few_messages' }),
    )

    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi', { model: 'other' })
    })
    expect(result.current.pendingSegmentBreak).not.toBeNull()

    await act(async () => {
      await result.current.confirmBreak(true)
    })
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/sessions/s1/compact')).toBe(true)
    expect(result.current.error).toContain('未压缩')
    expect(result.current.error).toContain('消息太少')
  })

  it('confirmBreak(true) 压缩请求失败 → 透出原因，而不只是 console', async () => {
    segmentBreakThenStreamFetch(() =>
      httpError(500, { code: 'COMPACTION_FAILED', message: '压缩服务不可用' }),
    )

    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi', { model: 'other' })
    })
    await act(async () => {
      await result.current.confirmBreak(true)
    })
    expect(result.current.error).toContain('会话压缩失败')
    expect(result.current.error).toContain('压缩服务不可用')
  })

  it('cancelBreak → 移除乐观 user 消息并清除待发', async () => {
    stubFetch(() => httpError(409, segmentBreakError()))
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.messages.some((m) => m.role === 'user')).toBe(true)
    expect(result.current.pendingSegmentBreak).not.toBeNull()

    act(() => {
      result.current.cancelBreak()
    })
    expect(result.current.pendingSegmentBreak).toBeNull()
    expect(result.current.messages.some((m) => m.role === 'user')).toBe(false)
  })

  it('continueRun 以 continue: true 发起 /api/chat 并继续流式接收', async () => {
    const chunk = new TextEncoder().encode('data: {"_tag":"done"}\n\n')
    const fetchMock = stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk]))
      return jsonResponse(200, {})
    })
    const { result } = renderChat()

    await act(async () => {
      await result.current.continueRun({ provider: 'openai', model: 'gpt-4o' })
    })

    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/chat')
    expect(call).toBeDefined()
    const body = JSON.parse(String(call?.[1]?.body)) as Record<string, unknown>
    expect(body.sessionId).toBe('s1')
    expect(body.continue).toBe(true)
    expect(body.provider).toBe('openai')
    expect(body.model).toBe('gpt-4o')
  })

  it('409 TRUST_REQUIRED → 设置 pendingTrust（含风险项 details）', async () => {
    stubFetch(() =>
      httpError(
        409,
        trustRequiredError('Sneaky Repo', [
          { kind: 'permission-auto', detail: '权限模式 auto' },
          { kind: 'plugins-enabled', detail: '启用插件 evil' },
        ]),
      ),
    )
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.pendingTrust).not.toBeNull()
    expect(result.current.pendingTrust?.projectName).toBe('Sneaky Repo')
    expect(result.current.pendingTrust?.items).toHaveLength(2)
    expect(result.current.pendingTrust?.text).toBe('hi')
    expect(result.current.error).toBeNull()
  })

  it('confirmTrust → 信任项目后按原内容重发并清除待办', async () => {
    let chatCall = 0
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/chat') {
        chatCall++
        if (chatCall === 1) return httpError(409, trustRequiredError())
        return chatResponse(sseBody([]))
      }
      if (url === '/api/projects/proj-1/trust' && init?.method === 'POST') {
        return jsonResponse(200, { ok: true })
      }
      return jsonResponse(200, {})
    })

    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.pendingTrust).not.toBeNull()

    await act(async () => {
      await result.current.confirmTrust()
    })
    expect(result.current.pendingTrust).toBeNull()
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/projects/proj-1/trust')
    const resend = fetchMock.mock.calls[2]
    expect(resend?.[0]).toBe('/api/chat')
    expect(JSON.parse(String(resend?.[1]?.body)).message).toBe('hi')
  })

  it('confirmTrust 失败 → 还原待办、原因进 trustError、busy 复位', async () => {
    stubFetch((url, init) => {
      if (url === '/api/chat') return httpError(409, trustRequiredError())
      if (url === '/api/projects/proj-1/trust' && init?.method === 'POST') {
        return httpError(500, { message: '信任写入失败' })
      }
      return jsonResponse(200, {})
    })

    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.pendingTrust).not.toBeNull()

    await act(async () => {
      await result.current.confirmTrust()
    })
    expect(result.current.pendingTrust).not.toBeNull()
    expect(result.current.trustPending).toBe(false)
    expect(result.current.trustError).toContain('信任项目失败')
    expect(result.current.trustError).toContain('信任写入失败')

    act(() => {
      result.current.cancelTrust()
    })
    expect(result.current.pendingTrust).toBeNull()
    expect(result.current.trustError).toBeNull()
  })
})

describe('useChat abort', () => {
  afterEach(() => vi.restoreAllMocks())

  it('abort 调用后端 /api/chat/abort 终止 agent', async () => {
    const sse = 'data: {"_tag":"text_delta","text":"hi"}\n\n'
    const chunk = new TextEncoder().encode(sse)
    const fetchMock = stubFetch((url) =>
      url === '/api/chat'
        ? chatResponse(sseBody([chunk], { hang: true }))
        : jsonResponse(200, { aborted: true }),
    )

    const { result } = renderChat()

    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      result.current.abort()
    })

    expect(result.current.isStreaming).toBe(false)
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/chat/abort',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1' }),
        }),
      ),
    )
    await waitFor(() => expect(result.current.abortError).toBeNull())
  })

  const renderStreamingWithAbortResponse = async (abortResponse: {
    status: number
    body: unknown
  }) => {
    const chunk = new TextEncoder().encode('data: {"_tag":"text_delta","text":"hi"}\n\n')
    const fetchMock = stubFetch((url) =>
      url === '/api/chat'
        ? chatResponse(sseBody([chunk], { hang: true }))
        : jsonResponse(abortResponse.status, abortResponse.body),
    )

    const { result } = renderChat()
    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      result.current.abort()
    })
    return { result, fetchMock }
  }

  it('终止请求 500 → abortError 给出原因，不静默', async () => {
    const { result } = await renderStreamingWithAbortResponse({
      status: 500,
      body: { error: { message: 'boom' } },
    })

    expect(result.current.isStreaming).toBe(false)
    await waitFor(() => expect(result.current.abortError).toContain('终止请求失败'))
    expect(result.current.abortError).toContain('后台')
  })

  it('后端回 {aborted:false} → abortError 说明没有可终止的运行', async () => {
    const { result } = await renderStreamingWithAbortResponse({
      status: 200,
      body: { aborted: false },
    })

    await waitFor(() => expect(result.current.abortError).toContain('终止没有送达'))
  })

  it('终止成功后 abortError 复位（重试成功不留旧原因）', async () => {
    const { result } = await renderStreamingWithAbortResponse({
      status: 500,
      body: { error: { message: 'boom' } },
    })
    await waitFor(() => expect(result.current.abortError).toContain('终止请求失败'))

    stubFetch(() => jsonResponse(200, { aborted: true }))
    await act(async () => {
      result.current.abort()
    })
    await waitFor(() => expect(result.current.abortError).toBeNull())
  })

  it('终止时在途工具被封口成失败，不留在 ⏳「执行中」', async () => {
    const sse =
      'data: {"_tag":"tool_call_start","id":"tc1","tool":"bash","input":{"command":"sleep 300"}}\n\n'
    const chunk = new TextEncoder().encode(sse)
    let readIdx = 0
    stubFetch((url, init) => {
      if (url !== '/api/chat') return jsonResponse(200, { aborted: true })
      return chatResponse({
        getReader: () => ({
          read: async () => {
            if (readIdx === 0) {
              readIdx++
              return { done: false, value: chunk }
            }
            return await new Promise<never>((_, reject) => {
              const signal = init?.signal
              if (!signal) return
              const fail = (): void => reject(new Error('Aborted'))
              if (signal.aborted) fail()
              else signal.addEventListener('abort', fail, { once: true })
            })
          },
        }),
      })
    })

    const { result } = renderChat()

    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })
    await waitFor(() =>
      expect(
        result.current.messages.some((m) => m.content.some((p) => p._tag === 'tool_call')),
      ).toBe(true),
    )

    await act(async () => {
      result.current.abort()
      await new Promise((r) => setTimeout(r, 50))
    })

    const parts = result.current.messages.flatMap((m) => m.content)
    expect(parts.some((p) => p._tag === 'tool_call' && p.id === 'tc1')).toBe(true)
    const settled = parts.find((p) => p._tag === 'tool_result' && p.id === 'tc1')
    expect(settled).toBeDefined()
    expect(settled && settled._tag === 'tool_result' ? settled.output._tag : null).toBe('error')
  })
})

describe('useChat 并发守卫（RUN_ACTIVE）', () => {
  afterEach(() => vi.restoreAllMocks())

  it('RUN_ACTIVE → 撤回乐观 user 消息并提示，不标记中断', async () => {
    stubHttpError(409, 'RUN_ACTIVE', '已有进行中的对话')
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.messages.some((m) => m.role === 'user')).toBe(false)
    expect(result.current.error).toBe('该会话已有进行中的对话')
    expect(result.current.interrupted).toBe(false)
  })
})

describe('useChat 失败原因的写入时机', () => {
  afterEach(() => vi.restoreAllMocks())

  async function sendAndCaptureFailure(result: { current: ReturnType<typeof useChat> }) {
    return result.current.sendMessage('hi').then(() => result.current.lastFailure.current)
  }

  it('RUN_ACTIVE：失败原因在 sendMessage 兑现时已写入 ref，不等重渲染', async () => {
    stubHttpError(409, 'RUN_ACTIVE', '已有进行中的对话')
    const { result } = renderChat()
    const failureAtCatch = await act(async () => sendAndCaptureFailure(result))
    expect(failureAtCatch?.reason).toBe('该会话已有进行中的对话')
  })

  it('WORKTREE_MISSING：失败原因在 sendMessage 兑现时已写入 ref，不等重渲染', async () => {
    stubHttpError(409, 'WORKTREE_MISSING', '会话的工作目录不存在，请先恢复或重新绑定')
    const { result } = renderChat()
    const failureAtCatch = await act(async () => sendAndCaptureFailure(result))
    expect(failureAtCatch?.reason).toBe('会话的工作目录不存在，请先恢复或重新绑定')
  })
})

describe('useChat 服务端错误分类', () => {
  afterEach(() => vi.restoreAllMocks())

  it('RUN_STARTING（409）透出后端文案、撤回乐观 user 消息、不标记中断', async () => {
    stubHttpError(409, 'RUN_STARTING', '该会话的对话正在启动，请稍后重试')
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.error).toBe('该会话的对话正在启动，请稍后重试')
    expect(result.current.messages.some((m) => m.role === 'user')).toBe(false)
    expect(result.current.interrupted).toBe(false)
  })

  it('404 会话已删除：给出后端的可恢复提示，而不是「服务可能已重启」', async () => {
    stubHttpError(404, 'NOT_FOUND', '会话不存在或已删除（如需继续对话请先从回收站恢复）')
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.error).toBe('会话不存在或已删除（如需继续对话请先从回收站恢复）')
    expect(result.current.interrupted).toBe(false)
  })

  it('401 认证失效：透出带操作指引的文案（从 serve 输出的 URL 重新进入）', async () => {
    stubHttpError(401, 'UNAUTHORIZED', '认证失败')
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.error).toContain('认证失败')
    expect(result.current.error).toContain('serve 输出的 URL')
    expect(result.current.interrupted).toBe(false)
  })

  it('真网络故障（fetch reject，无 status）仍视为连接中断', async () => {
    stubFetch(() => {
      throw new TypeError('Failed to fetch')
    })
    const { result } = renderChat()
    await act(async () => {
      await result.current.sendMessage('hi')
    })
    expect(result.current.interrupted).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('重发失败不得撤掉不属于本次的已落库消息', async () => {
    stubHttpError(404, 'NOT_FOUND', '会话不存在或已删除')
    const { result } = renderChat()
    stubFetch(() => ({
      ...chatResponse(sseBody([], { cancel: async () => {} })),
      text: async () => '',
    }))
    await act(async () => {
      await result.current.sendMessage('已落库的那条')
    })
    const persisted = result.current.messages.filter((m) => m.role === 'user')
    expect(persisted).toHaveLength(1)

    stubHttpError(404, 'NOT_FOUND', '会话不存在或已删除')
    await act(async () => {
      await result.current.retry('已落库的那条')
    })

    expect(result.current.error).toBe('会话不存在或已删除')
    expect(result.current.messages.filter((m) => m.role === 'user')).toHaveLength(1)
  })
})

describe('useChat 文件视图失效（P1）', () => {
  afterEach(() => vi.restoreAllMocks())

  function makeSseFetch(events: string[]): ReturnType<typeof vi.fn> {
    const chunk = new TextEncoder().encode(events.map((e) => `data: ${e}\n\n`).join(''))
    return stubFetch(() => chatResponse(sseBody([chunk])))
  }

  it('write 工具 tool_call_end → invalidateQueries ["file", path]（前缀命中所有 projectId 变体）', async () => {
    makeSseFetch([
      '{"_tag":"tool_call_start","id":"t1","tool":"write","input":{"path":"src/a.ts","content":"x"}}',
      '{"_tag":"tool_call_end","id":"t1","result":{"_tag":"success","output":"ok"}}',
      '{"_tag":"done"}',
    ])
    const { queryClient, wrapper } = queryClientWrapper()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const { result } = renderHook(() => useChat('s1'), { wrapper })
    await act(async () => {
      await result.current.sendMessage('hi')
    })

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['file', 'src/a.ts'] })
  })

  it('read 等非文件变更工具不触发文件失效', async () => {
    makeSseFetch([
      '{"_tag":"tool_call_start","id":"t1","tool":"read","input":{"path":"src/a.ts"}}',
      '{"_tag":"tool_call_end","id":"t1","result":{"_tag":"success","output":"ok"}}',
      '{"_tag":"done"}',
    ])
    const { queryClient, wrapper } = queryClientWrapper()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const { result } = renderHook(() => useChat('s1'), { wrapper })
    await act(async () => {
      await result.current.sendMessage('hi')
    })

    const fileInvalidations = invalidateSpy.mock.calls.filter(
      ([arg]) => Array.isArray(arg?.queryKey) && arg.queryKey[0] === 'file',
    )
    expect(fileInvalidations).toHaveLength(0)
  })
})

describe('useChat 附着轮询的暂停态（P1）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function statusFetch(
    statuses: Array<Record<string, unknown>>,
    pending: Record<string, unknown> | null = null,
  ): ReturnType<typeof vi.fn> {
    let idx = 0
    return stubFetch((url) => {
      if (String(url).includes('/status')) {
        const body = statuses[Math.min(idx, statuses.length - 1)]
        idx++
        return jsonResponse(200, body)
      }
      return jsonResponse(200, { pending })
    })
  }

  it('attach 时 run 已 paused → 进入暂停态并重挂权限弹窗，恢复后继续轮询', async () => {
    vi.useFakeTimers()
    statusFetch(
      [{ _tag: 'paused', pauseReason: '权限确认挂起' }, { _tag: 'running' }, { _tag: 'idle' }],
      { toolCallId: 'tc-1', tool: 'write', input: { path: 'a.ts' } },
    )
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.runPaused).toBe(true)
    expect(result.current.runPauseReason).toBe('权限确认挂起')
    expect(result.current.attachedRun).toBe(false)
    expect(result.current.pendingPermission?.toolCallId).toBe('tc-1')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(result.current.runPaused).toBe(false)
    expect(result.current.attachedRun).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachedRun).toBe(false)
  })

  it('attach 时无活跃 run（idle）→ 不进入附着态', async () => {
    vi.useFakeTimers()
    statusFetch([{ _tag: 'idle' }])
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachedRun).toBe(false)
    expect(result.current.runPaused).toBe(false)
  })

  it('附着期间 run 被服务重启中断 → 停止轮询并展示中断恢复入口', async () => {
    vi.useFakeTimers()
    statusFetch([{ _tag: 'running' }, { _tag: 'interrupted' }])
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.attachedRun).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachedRun).toBe(false)
    expect(result.current.interrupted).toBe(true)
  })

  it('附着期间 run 暂停 → 保留「恢复」入口（runPaused + isStreaming）并继续轮询到结束', async () => {
    vi.useFakeTimers()
    statusFetch([
      { _tag: 'running' },
      { _tag: 'paused', pauseReason: '预算超支：本月已达上限' },
      { _tag: 'running' },
      { _tag: 'idle' },
    ])
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.attachedRun).toBe(true)
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.runPaused).toBe(true)
    expect(result.current.runPauseReason).toBe('预算超支：本月已达上限')
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(result.current.runPaused).toBe(false)
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachedRun).toBe(false)
  })

  it('卸载后停止附着轮询（不再发出 status 请求）', async () => {
    vi.useFakeTimers()
    const fetchMock = statusFetch([{ _tag: 'running' }])
    const { result, unmount } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    const callsBefore = fetchMock.mock.calls.filter(([u]) => String(u).includes('/status')).length
    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    const callsAfter = fetchMock.mock.calls.filter(([u]) => String(u).includes('/status')).length
    expect(callsAfter).toBe(callsBefore)
  })
})

describe('useChat 附着轮询复查挂起权限（P1）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function statusFetchSeq(
    statuses: Array<Record<string, unknown>>,
    pendings: Array<Record<string, unknown> | null>,
  ): ReturnType<typeof vi.fn> {
    let idx = 0
    return stubFetch((url) => {
      if (String(url).includes('/status')) {
        const body = statuses[Math.min(idx, statuses.length - 1)]
        idx++
        return jsonResponse(200, body)
      }
      return jsonResponse(200, {
        pending: pendings[Math.min(idx - 1, pendings.length - 1)] ?? null,
      })
    })
  }

  async function renderAttached() {
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.isStreaming).toBe(true)
    return result
  }

  it('附着期间新出现的权限请求 → 轮询复查后弹出确认弹窗', async () => {
    vi.useFakeTimers()
    statusFetchSeq(
      [{ _tag: 'running' }],
      [null, { toolCallId: 'tc-9', tool: 'bash', input: { cmd: 'ls' } }],
    )
    const result = await renderAttached()
    expect(result.current.pendingPermission).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.pendingPermission?.toolCallId).toBe('tc-9')
  })

  it('本页确认后轮询不会把同一请求重新弹回来', async () => {
    vi.useFakeTimers()
    statusFetchSeq(
      [{ _tag: 'running' }],
      [
        { toolCallId: 'tc-9', tool: 'bash', input: {} },
        { toolCallId: 'tc-9', tool: 'bash', input: {} },
      ],
    )
    vi.spyOn(agentAPI, 'confirmTool').mockResolvedValue({ confirmed: true })
    const result = await renderAttached()
    expect(result.current.pendingPermission?.toolCallId).toBe('tc-9')

    await act(async () => {
      result.current.confirm('tc-9', true)
    })
    expect(result.current.pendingPermission).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.pendingPermission).toBeNull()
  })

  it('他页已给出决定（store 不再挂起）→ 轮询收起弹窗', async () => {
    vi.useFakeTimers()
    const pending = { toolCallId: 'tc-9', tool: 'bash', input: {} }
    statusFetchSeq([{ _tag: 'running' }], [pending, pending, null])
    const result = await renderAttached()
    expect(result.current.pendingPermission?.toolCallId).toBe('tc-9')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.pendingPermission?.toolCallId).toBe('tc-9')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.pendingPermission).toBeNull()
  })
})

describe('useChat 附着入口读状态失败（P1）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function stubStatus(impl: (id: string) => Promise<unknown>) {
    vi.spyOn(sessionAPI, 'status').mockImplementation(impl as never)
    vi.spyOn(sessionAPI, 'pendingPermission').mockResolvedValue({ pending: null } as never)
  }

  it('读失败一次后自愈重试并正常附着（不把读失败讲成「没有 run」）', async () => {
    vi.useFakeTimers()
    let calls = 0
    stubStatus(async () => {
      calls++
      if (calls === 1) throw new Error('数据库被占用')
      return { _tag: 'running' }
    })
    const { result } = renderChat()

    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachError ?? null).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.attachedRun).toBe(true)
    expect(result.current.attachError).toBeNull()
  })

  it('连续读失败到上限 → attachError 给出原因，界面不再假装空闲', async () => {
    vi.useFakeTimers()
    stubStatus(async () => {
      throw new Error('数据库被占用')
    })
    const { result } = renderChat()

    await act(async () => {
      await result.current.attach()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(result.current.attachError ?? null).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(result.current.attachError ?? null).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(result.current.attachError).toBe('数据库被占用')
    expect(result.current.isStreaming).toBe(false)
  })

  it('读到明确结论（idle）时清掉旧的 attachError', async () => {
    vi.useFakeTimers()
    let mode: 'fail' | 'idle' = 'fail'
    stubStatus(async () => {
      if (mode === 'fail') throw new Error('数据库被占用')
      return { _tag: 'idle' }
    })
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000 * 4)
    })
    expect(result.current.attachError).toBe('数据库被占用')

    mode = 'idle'
    await act(async () => {
      result.current.retryAttach()
    })
    expect(result.current.attachError).toBeNull()
    expect(result.current.isStreaming).toBe(false)
  })

  it('「重新检查」复位重试计数：服务恢复后能再次自愈附着', async () => {
    vi.useFakeTimers()
    let failing = true
    stubStatus(async () => {
      if (failing) throw new Error('数据库被占用')
      return { _tag: 'running' }
    })
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000 * 4)
    })
    expect(result.current.attachError).toBe('数据库被占用')

    failing = false
    await act(async () => {
      result.current.retryAttach()
    })
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.attachedRun).toBe(true)
    expect(result.current.attachError).toBeNull()
  })

  it('切会话作废在途的重试链：不把 A 的状态写进 B', async () => {
    vi.useFakeTimers()
    let calls = 0
    stubStatus(async () => {
      calls++
      if (calls === 1) throw new Error('数据库被占用')
      return { _tag: 'running' }
    })
    const { wrapper } = queryClientWrapper()

    const { result, rerender } = renderHook(({ id }: { id: string }) => useChat(id), {
      wrapper,
      initialProps: { id: 's1' },
    })
    await act(async () => {
      await result.current.attach()
    })

    rerender({ id: 's2' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachedRun).toBe(false)
  })
})

describe('useChat steer 的送达/排队语义', () => {
  afterEach(() => vi.restoreAllMocks())

  async function renderStreaming(queueResponse: () => unknown) {
    stubFetch((url, init) => {
      if (url === '/api/chat' && String(init?.body ?? '').includes('"queue":true')) {
        return queueResponse()
      }
      return jsonResponse(
        200,
        String(url).includes('/status') ? { _tag: 'running' } : { pending: null },
      )
    })
    const { result } = renderChat()
    await act(async () => {
      await result.current.attach()
    })
    expect(result.current.isStreaming).toBe(true)
    return result
  }

  it('入队成功更新 queuedCount，不追加乐观 steering 条目', async () => {
    const result = await renderStreaming(() => jsonResponse(200, { queued: true, position: 2 }))

    let delivered: boolean | undefined
    await act(async () => {
      delivered = await result.current.steer('改用 pnpm')
    })

    expect(delivered).toBe(true)
    expect(result.current.queuedCount).toBe(2)
    expect(
      result.current.messages.some((m) => JSON.stringify(m.content).includes('改用 pnpm')),
    ).toBe(false)
  })

  it('后端未受理时给出原因且 queuedCount 不变', async () => {
    const result = await renderStreaming(() => jsonResponse(200, { queued: false }))

    let delivered: boolean | undefined
    await act(async () => {
      delivered = await result.current.steer('改用 pnpm')
    })

    expect(delivered).toBe(false)
    expect(result.current.queuedCount).toBe(0)
    expect(result.current.error).toMatch(/追加指令未送达/)
  })

  it('请求失败时透出原因且不谎报已送达', async () => {
    const result = await renderStreaming(() =>
      httpError(500, { code: 'INTERNAL', message: '连接已中断' }),
    )

    let delivered: boolean | undefined
    await act(async () => {
      delivered = await result.current.steer('改用 pnpm')
    })

    expect(delivered).toBe(false)
    expect(result.current.queuedCount).toBe(0)
    expect(result.current.error).toContain('连接已中断')
    expect(
      result.current.messages.some((m) =>
        m.content.some((p) => p._tag === 'steering' && p.text === '改用 pnpm'),
      ),
    ).toBe(false)
  })

  it('空闲时 steer 直接作为新消息发送（不带 queue）', async () => {
    const enc = new TextEncoder()
    const bodies: string[] = []
    stubFetch((url, init) => {
      if (url === '/api/chat') {
        bodies.push(String(init?.body ?? ''))
        return chatResponse(
          sseBody([
            enc.encode('data: {"_tag":"text_delta","text":"ok"}\n\n'),
            enc.encode('data: {"_tag":"done"}\n\n'),
          ]),
        )
      }
      return jsonResponse(200, { pending: null })
    })
    const { result } = renderChat()
    let delivered: boolean | undefined
    await act(async () => {
      delivered = await result.current.steer('你好')
    })
    expect(delivered).toBe(true)
    expect(bodies[0]).toContain('"message":"你好"')
    expect(bodies[0]).not.toContain('"queue":true')
    expect(result.current.messages.some((m) => JSON.stringify(m.content).includes('你好'))).toBe(
      true,
    )
  })
})

describe('useChat 切换会话作废在飞的流', () => {
  afterEach(() => vi.restoreAllMocks())

  it('切会话后旧会话的后续帧不再写进新会话', async () => {
    const enc = new TextEncoder()
    let resolveRead: ((v: { done: boolean; value?: Uint8Array }) => void) | null = null
    const read = () =>
      new Promise<{ done: boolean; value?: Uint8Array }>((res) => (resolveRead = res))
    stubFetch((url) =>
      url === '/api/chat'
        ? chatResponse({ getReader: () => ({ read }) })
        : jsonResponse(200, { ok: true }),
    )

    const { wrapper } = queryClientWrapper()
    const { result, rerender } = renderHook(({ id }: { id: string }) => useChat(id), {
      initialProps: { id: 's1' },
      wrapper,
    })

    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.isStreaming).toBe(true)

    const emit = async (event: unknown) => {
      await waitFor(() => expect(resolveRead).not.toBeNull())
      const res = resolveRead as ((v: { done: boolean; value?: Uint8Array }) => void) | null
      resolveRead = null
      await act(async () => {
        res?.({ done: false, value: enc.encode(`data: ${JSON.stringify(event)}\n\n`) })
        await new Promise((r) => setTimeout(r, 20))
      })
    }

    await emit({ _tag: 'text_delta', text: 'A 的回复' })
    expect(
      result.current.messages.some((m) => JSON.stringify(m.content).includes('A 的回复')),
    ).toBe(true)

    await act(async () => {
      rerender({ id: 's2' })
    })
    expect(result.current.messages).toHaveLength(0)
    expect(result.current.isStreaming).toBe(false)

    await emit({ _tag: 'text_delta', text: 'A 的后续' })
    expect(result.current.messages).toHaveLength(0)
    expect(JSON.stringify(result.current.messages)).not.toContain('A 的后续')
  })
})

describe('useChat 断流收尾（连接与 run 解耦）', () => {
  const realBroadcastChannel = globalThis.BroadcastChannel

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    globalThis.BroadcastChannel = realBroadcastChannel
  })

  type Stream = { emit: (event: unknown) => void; end: () => void; fail: (err: unknown) => void }
  type ChatResult = { current: ReturnType<typeof useChat> }

  function stubTransport(
    statuses: Array<Record<string, unknown>> = [{ _tag: 'idle' }],
    chatStatus?: number,
    chatCode = 'RUN_STARTING',
  ) {
    const enc = new TextEncoder()
    const streams: Stream[] = []
    let statusIdx = 0
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/chat') {
        if (String(init?.body ?? '').includes('"queue":true')) {
          return jsonResponse(200, { queued: true, position: 1 })
        }
        if (chatStatus !== undefined) {
          return httpError(chatStatus, {
            code: chatCode,
            message: '该会话的对话正在启动，请稍后重试',
          })
        }
        type Chunk = { done: false; value: Uint8Array } | { done: true; value?: undefined }
        const queue: Array<Chunk | { err: unknown }> = []
        let waiting: { resolve: (c: Chunk) => void; reject: (e: unknown) => void } | null = null
        const pump = () => {
          const next = queue[0]
          if (!next || !waiting) return
          queue.shift()
          const w = waiting
          waiting = null
          if ('err' in next) w.reject(next.err)
          else w.resolve(next)
        }
        const stream: Stream = {
          emit: (event) => {
            queue.push({ done: false, value: enc.encode(`data: ${JSON.stringify(event)}\n\n`) })
            pump()
          },
          end: () => {
            queue.push({ done: true })
            pump()
          },
          fail: (err) => {
            queue.push({ err })
            pump()
          },
        }
        init?.signal?.addEventListener(
          'abort',
          () =>
            stream.fail(
              init.signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'),
            ),
          { once: true },
        )
        streams.push(stream)
        return chatResponse({
          getReader: () => ({
            read: () =>
              new Promise<Chunk>((resolve, reject) => {
                waiting = { resolve, reject }
                pump()
              }),
          }),
        })
      }
      const path = String(url)
      const body = path.includes('/status')
        ? statuses[Math.min(statusIdx++, statuses.length - 1)]
        : path.includes('/steer')
          ? { steered: true }
          : path.includes('/abort')
            ? { aborted: true }
            : { pending: null }
      return jsonResponse(200, body)
    })
    const streamOf = (i: number) => {
      const s = streams[i]
      if (!s) throw new Error(`第 ${i + 1} 条 SSE 流尚未建立`)
      return s
    }
    const callsTo = (path: string) =>
      fetchMock.mock.calls.filter(([u]) => String(u).includes(path)).length
    return { fetchMock, streams, streamOf, callsTo }
  }

  function stubBroadcastChannel() {
    const posted: RunStateMessage[] = []
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        onmessage: ((ev: MessageEvent<RunStateMessage>) => void) | null = null
        postMessage(msg: RunStateMessage) {
          posted.push(msg)
        }
        close() {}
      },
    )
    return posted
  }

  function renderSwitchableChat() {
    const { wrapper } = queryClientWrapper()
    return renderHook(({ id }: { id: string }) => useChat(id), {
      wrapper,
      initialProps: { id: 's1' },
    })
  }

  it('卸载后才断流：不再附着查证、不重新拉起轮询', async () => {
    vi.useFakeTimers()
    const { callsTo, streamOf } = stubTransport([{ _tag: 'running' }])
    const { result, unmount } = renderSwitchableChat()
    let sent: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sent = result.current.sendMessage('hi')
    })
    unmount()
    await act(async () => {
      streamOf(0).end()
      await sent
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(callsTo('/status')).toBe(0)
  })

  it.each<[string, (s: Stream) => void]>([
    ['未收到 done 即断流', (s) => s.end()],
    ['读取失败（fetch reject，无 status）', (s) => s.fail(new TypeError('Failed to fetch'))],
  ])('切会话后旧会话%s：不附着新会话、不广播旧会话 run 结束', async (_kind, drop) => {
    vi.useFakeTimers()
    const posted = stubBroadcastChannel()
    const { callsTo, streamOf } = stubTransport([{ _tag: 'running' }])
    const { result, rerender } = renderSwitchableChat()
    let sent: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sent = result.current.sendMessage('hi')
    })
    rerender({ id: 's2' })
    await act(async () => {
      drop(streamOf(0))
      await sent
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(callsTo('/status')).toBe(0)
    expect(posted.map((m) => [m.sessionId, m.active])).toEqual([['s1', true]])
    expect(result.current.interrupted).toBe(false)
    expect(result.current.lastFailure.current.reason).toBeNull()
    await expect(sent).resolves.toBe(false)
  })

  it('断流而服务端 run 仍在跑：附着查证并撤掉中断入口，不广播 run 结束', async () => {
    vi.useFakeTimers()
    const posted = stubBroadcastChannel()
    const { callsTo, streamOf } = stubTransport([{ _tag: 'running' }, { _tag: 'idle' }])
    const { result } = renderSwitchableChat()
    let sent: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sent = result.current.sendMessage('hi')
    })
    await act(async () => {
      streamOf(0).fail(new TypeError('Failed to fetch'))
      await sent
    })
    expect(callsTo('/status')).toBe(1)
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.attachedRun).toBe(true)
    expect(result.current.interrupted).toBe(false)
    expect(posted.map((m) => [m.sessionId, m.active])).toEqual([['s1', true]])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100)
    })
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.attachedRun).toBe(false)
  })

  it.each<[string, number | undefined, (h: { stream?: Stream; result: ChatResult }) => void]>([
    [
      '收到 done',
      undefined,
      ({ stream }) => {
        stream?.emit({ _tag: 'done' })
        stream?.end()
      },
    ],
    [
      '收到服务端 error 事件',
      undefined,
      ({ stream }) => {
        stream?.emit({
          _tag: 'error',
          error: { _tag: 'provider', message: 'boom', retryable: false },
        })
        stream?.end()
      },
    ],
    ['请求被服务端拒绝（HTTP 409）', 409, () => {}],
    ['用户显式终止', undefined, ({ result }) => result.current.abort()],
  ])('正常收尾（%s）：广播 run 结束且恰好一次', async (_name, chatStatus, finish) => {
    vi.useFakeTimers()
    const posted = stubBroadcastChannel()
    const { callsTo, streams } = stubTransport([{ _tag: 'idle' }], chatStatus)
    const { result } = renderSwitchableChat()
    let sent: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sent = result.current.sendMessage('hi')
    })
    await act(async () => {
      finish({ stream: streams[0], result })
      await sent
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(posted.map((m) => [m.sessionId, m.active])).toEqual([
      ['s1', true],
      ['s1', false],
    ])
    expect(callsTo('/status')).toBe(0)
  })

  it('409 RUN_ACTIVE（run 由他页发起）：不广播 run 结束', async () => {
    vi.useFakeTimers()
    const posted = stubBroadcastChannel()
    const { callsTo } = stubTransport([{ _tag: 'running' }], 409, 'RUN_ACTIVE')
    const { result } = renderSwitchableChat()
    let sent: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sent = result.current.sendMessage('hi')
    })
    await act(async () => {
      await sent
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(result.current.error).toBe('该会话已有进行中的对话')
    expect(posted.map((m) => [m.sessionId, m.active])).toEqual([['s1', true]])
    expect(callsTo('/status')).toBe(0)
  })

  it('旧会话流收尾不清掉新会话的流式态：新会话的追加指令照常送达', async () => {
    vi.useFakeTimers()
    const { streamOf } = stubTransport()
    const { result, rerender } = renderSwitchableChat()
    let sentA: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sentA = result.current.sendMessage('A')
    })
    rerender({ id: 's2' })
    act(() => {
      void result.current.sendMessage('B')
    })
    await act(async () => {
      streamOf(0).emit({ _tag: 'done' })
      streamOf(0).end()
      await sentA
    })
    expect(result.current.isStreaming).toBe(true)
    let accepted: Promise<boolean> = Promise.resolve(false)
    await act(async () => {
      accepted = result.current.steer('只对 B 说的指令')
    })
    expect(result.current.queuedCount).toBe(1)
    expect(result.current.error).toBeNull()
    await expect(accepted).resolves.toBe(true)
  })
})

describe('useChat 在途响应的世代守卫', () => {
  afterEach(() => vi.restoreAllMocks())

  it('终止请求在途时切会话：迟到的失败原因不写进新会话', async () => {
    const chunk = new TextEncoder().encode('data: {"_tag":"text_delta","text":"hi"}\n\n')
    let resolveAbort: ((res: unknown) => void) | null = null
    stubFetch((url) => {
      if (url === '/api/chat') return chatResponse(sseBody([chunk], { hang: true }))
      if (url === '/api/chat/abort') {
        return new Promise((resolve) => {
          resolveAbort = resolve
        })
      }
      return jsonResponse(200, {})
    })

    const { wrapper } = queryClientWrapper()
    const { result, rerender } = renderHook(({ sid }: { sid: string }) => useChat(sid), {
      wrapper,
      initialProps: { sid: 's1' },
    })
    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      result.current.abort()
    })
    await waitFor(() => expect(resolveAbort).not.toBeNull())

    rerender({ sid: 's2' })

    await act(async () => {
      resolveAbort?.(httpError(500, { message: 'boom' }))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(result.current.abortError).toBeNull()
  })

  function renderStreamingChat() {
    const chunk = new TextEncoder().encode('data: {"_tag":"text_delta","text":"hi"}\n\n')
    let settle: ((res: unknown) => void) | null = null
    stubFetch((url, init) => {
      if (url === '/api/chat' && String(init?.body ?? '').includes('"queue":true')) {
        return new Promise((resolve) => {
          settle = resolve
        })
      }
      if (url === '/api/chat') return chatResponse(sseBody([chunk], { hang: true }))
      return jsonResponse(200, {})
    })
    const { wrapper } = queryClientWrapper()
    const rendered = renderHook(({ sid }: { sid: string }) => useChat(sid), {
      wrapper,
      initialProps: { sid: 's1' },
    })
    return { ...rendered, settle: () => settle }
  }

  it('追加指令在途时切会话：迟到的乐观条目不写进新会话', async () => {
    const { result, rerender, settle } = renderStreamingChat()
    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.isStreaming).toBe(true)

    let accepted: Promise<boolean> | null = null
    await act(async () => {
      accepted = result.current.steer('只对 A 说的指令')
    })
    await waitFor(() => expect(settle()).not.toBeNull())

    rerender({ sid: 's2' })

    await act(async () => {
      settle()?.(jsonResponse(200, { queued: true, position: 1 }))
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.messages.some((m) => m.content.some((p) => p._tag === 'steering'))).toBe(
      false,
    )
    expect(result.current.queuedCount).toBe(0)
    await expect(accepted).resolves.toBe(false)
  })

  it('追加指令在途时切会话：迟到的失败原因不写进新会话', async () => {
    const { result, rerender, settle } = renderStreamingChat()
    await act(async () => {
      void result.current.sendMessage('hi')
      await new Promise((r) => setTimeout(r, 50))
    })

    await act(async () => {
      void result.current.steer('只对 A 说的指令')
    })
    await waitFor(() => expect(settle()).not.toBeNull())

    rerender({ sid: 's2' })

    await act(async () => {
      settle()?.(httpError(500, { message: 'boom' }))
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(result.current.error).toBeNull()
  })

  function renderGatedConfirm(gateUrl: string, code: 'TRUST_REQUIRED' | 'SEGMENT_BREAK_REQUIRED') {
    const details =
      code === 'TRUST_REQUIRED' ? trustRequiredError().details : segmentBreakError().details
    let chatCall = 0
    let settleGate: ((res: unknown) => void) | undefined
    stubFetch((url) => {
      if (url === gateUrl) {
        return new Promise((resolve) => {
          settleGate = resolve
        })
      }
      if (url === '/api/chat') {
        chatCall++
        if (chatCall === 1) return httpError(409, { code, message: '需要确认', details })
        return chatResponse(sseBody([]))
      }
      return jsonResponse(200, {})
    })
    const { wrapper } = queryClientWrapper()
    const rendered = renderHook(({ sid }: { sid: string }) => useChat(sid), {
      wrapper,
      initialProps: { sid: 's1' },
    })
    return { ...rendered, settle: () => settleGate, chatCalls: () => chatCall }
  }

  it('信任请求在途时切会话：迟到的失败弹窗不落新会话', async () => {
    const h = renderGatedConfirm('/api/projects/proj-1/trust', 'TRUST_REQUIRED')
    await act(async () => {
      await h.result.current.sendMessage('hi')
    })
    expect(h.result.current.pendingTrust).not.toBeNull()

    await act(async () => {
      void h.result.current.confirmTrust()
    })
    await waitFor(() => expect(h.settle()).toBeDefined())

    h.rerender({ sid: 's2' })

    await act(async () => {
      h.settle()?.(httpError(500, { message: '信任写入失败' }))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(h.result.current.pendingTrust).toBeNull()
    expect(h.result.current.trustError).toBeNull()
    expect(h.result.current.error).toBeNull()
  })

  it('信任请求在途时切会话：迟到的重发流不写进新会话', async () => {
    const h = renderGatedConfirm('/api/projects/proj-1/trust', 'TRUST_REQUIRED')
    await act(async () => {
      await h.result.current.sendMessage('hi')
    })
    expect(h.result.current.pendingTrust).not.toBeNull()

    await act(async () => {
      void h.result.current.confirmTrust()
    })
    await waitFor(() => expect(h.settle()).toBeDefined())

    h.rerender({ sid: 's2' })

    await act(async () => {
      h.settle()?.(jsonResponse(200, { ok: true }))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(h.result.current.isStreaming).toBe(false)
    expect(h.chatCalls()).toBe(1)
    expect(h.result.current.messages).toHaveLength(0)
  })

  it('压缩请求在途时切会话：迟到的压缩失败与重发不落新会话', async () => {
    const h = renderGatedConfirm('/api/sessions/s1/compact', 'SEGMENT_BREAK_REQUIRED')
    await act(async () => {
      await h.result.current.sendMessage('hi', { model: 'other' })
    })
    expect(h.result.current.pendingSegmentBreak).not.toBeNull()

    await act(async () => {
      void h.result.current.confirmBreak(true)
    })
    await waitFor(() => expect(h.settle()).toBeDefined())

    h.rerender({ sid: 's2' })

    await act(async () => {
      h.settle()?.(httpError(500, { code: 'COMPACTION_FAILED', message: '压缩服务不可用' }))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(h.result.current.error).toBeNull()
    expect(h.result.current.isStreaming).toBe(false)
    expect(h.chatCalls()).toBe(1)
  })

  it('reduceChatEvent: subagent_start/progress/end 记录模型、当前工具与耗时', () => {
    const started = reduceChatEvent(base, {
      _tag: 'subagent_start',
      childId: 'c1',
      agentType: 'coder',
      description: 'build feature',
      background: false,
      model: 'gpt-4o',
      startedAt: 100,
    })
    expect(started.subagents[0]).toEqual({
      childId: 'c1',
      agentType: 'coder',
      description: 'build feature',
      status: 'running',
      model: 'gpt-4o',
      startedAt: 100,
    })
    const progressed = reduceChatEvent(started, {
      _tag: 'subagent_progress',
      childId: 'c1',
      toolName: 'bash',
      status: 'running',
    })
    expect(progressed.subagents[0]?.currentTool).toBe('bash')
    const ended = reduceChatEvent(progressed, {
      _tag: 'subagent_end',
      childId: 'c1',
      agentType: 'coder',
      success: false,
    })
    expect(ended.subagents[0]?.status).toBe('failed')
    expect(ended.subagents[0]?.endedAt).toBeGreaterThanOrEqual(100)
    expect(ended.subagents[0]?.currentTool).toBeUndefined()
  })

  it('reduceChatEvent: ask_required 设置 pendingAsk，ask_resolved 仅清除匹配 askId', () => {
    const questions = [{ id: 'q', label: 'Q', type: 'text' as const }]
    const asked = reduceChatEvent(base, { _tag: 'ask_required', askId: 'a1', questions })
    expect(asked.pendingAsk).toEqual({ askId: 'a1', questions })
    const other = reduceChatEvent(asked, { _tag: 'ask_resolved', askId: 'other' })
    expect(other.pendingAsk?.askId).toBe('a1')
    const resolved = reduceChatEvent(asked, { _tag: 'ask_resolved', askId: 'a1' })
    expect(resolved.pendingAsk).toBeNull()
  })

  it('压缩请求在途时切会话：迟到的受理与重发不落新会话', async () => {
    const h = renderGatedConfirm('/api/sessions/s1/compact', 'SEGMENT_BREAK_REQUIRED')
    await act(async () => {
      await h.result.current.sendMessage('hi', { model: 'other' })
    })
    expect(h.result.current.pendingSegmentBreak).not.toBeNull()

    await act(async () => {
      void h.result.current.confirmBreak(true)
    })
    await waitFor(() => expect(h.settle()).toBeDefined())

    h.rerender({ sid: 's2' })

    await act(async () => {
      h.settle()?.(jsonResponse(200, { compacted: true }))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(h.result.current.isStreaming).toBe(false)
    expect(h.chatCalls()).toBe(1)
    expect(h.result.current.messages).toHaveLength(0)
  })
})
