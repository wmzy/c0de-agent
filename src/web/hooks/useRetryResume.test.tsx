import { QueryClient } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChatActions, ChatState } from '@/hooks/chatState.js'
import { useRetryResume } from '@/hooks/useRetryResume.js'
import { sessionAPI } from '@/services/session.js'

vi.mock('@/services/session.js', () => ({
  sessionAPI: { messages: vi.fn(), get: vi.fn() },
  sessionMetaKey: (id: string) => ['session', id, 'meta'],
  sessionMessagesKey: (id: string) => ['session', id, 'messages'],
  sessionsRootKey: () => ['sessions'],
  deletedSessionsKey: (projectId?: string) =>
    projectId ? ['sessions', 'deleted', projectId] : ['sessions', 'deleted'],
  deletedOrphansKey: () => ['sessions', 'deleted', 'orphans'],
  deletedOrphansCountKey: () => ['sessions', 'deleted', 'orphans-count'],
  sessionSearchKey: (projectId: string, q: string, includeDeleted: boolean) => [
    'sessions',
    'search',
    projectId,
    q,
    includeDeleted,
  ],
}))

const userMessage = {
  id: 'm1',
  sessionId: 's1',
  role: 'user' as const,
  content: [{ _tag: 'text' as const, text: '跑一下测试' }],
  tokenCount: 1,
  createdAt: 1,
}

function fakeChat() {
  return {
    messages: [],
    isStreaming: false,
    usage: null,
    error: null,
    pendingPermission: null,
    permissionTimeout: null,
    subagents: [],
    pendingSegmentBreak: null,
    pendingTrust: null,
    interrupted: false,
    attachedRun: false,
    compactionNotice: null,
    runPaused: false,
    runPauseReason: null,
    workflowProgress: null,
    retry: vi.fn().mockResolvedValue(true),
    continueRun: vi.fn().mockResolvedValue(true),
    reset: vi.fn(),
    clearInterrupted: vi.fn(),
  } as unknown as ChatState & ChatActions
}

function setup() {
  const chat = fakeChat()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onResumeStart = vi.fn()
  const view = renderHook(() =>
    useRetryResume({
      sessionId: 's1',
      chat,
      qc,
      selection: { provider: 'openai', model: 'gpt-4o' },
      agentName: 'primary',
      onResumeStart,
    }),
  )
  return { chat, view, onResumeStart }
}

describe('useRetryResume 重发防重入', () => {
  it('重发在途时重复点击只发起一次重试', async () => {
    let release!: (msgs: unknown) => void
    vi.mocked(sessionAPI.messages).mockImplementation(
      () => new Promise((resolve) => (release = resolve)) as never,
    )
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)

    const { chat, view } = setup()
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => {
      first = view.result.current.handleRetryLast()
      second = view.result.current.handleRetryLast()
    })
    expect(view.result.current.resendPending).toBe(true)
    await act(async () => {
      release([userMessage])
      await Promise.all([first, second])
    })

    expect(sessionAPI.messages).toHaveBeenCalledTimes(1)
    expect(chat.retry).toHaveBeenCalledTimes(1)
    expect(view.result.current.resendPending).toBe(false)
  })

  it('上一次重发结束后可以再次重试', async () => {
    vi.mocked(sessionAPI.messages).mockResolvedValue([userMessage] as never)
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)

    const { chat, view } = setup()
    await act(async () => {
      await view.result.current.handleRetryLast()
    })
    await act(async () => {
      await view.result.current.handleRetryLast()
    })

    expect(chat.retry).toHaveBeenCalledTimes(2)
    expect(view.result.current.resendPending).toBe(false)
  })

  it('恢复对话同样受防重入保护，起点回调只执行一次', async () => {
    let release!: (msgs: unknown) => void
    vi.mocked(sessionAPI.messages).mockImplementation(
      () => new Promise((resolve) => (release = resolve)) as never,
    )
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)

    const { chat, view, onResumeStart } = setup()
    await act(async () => {
      const first = view.result.current.handleResume()
      const second = view.result.current.handleResume()
      release([userMessage])
      await Promise.all([first, second])
    })

    expect(onResumeStart).toHaveBeenCalledTimes(1)
    expect(chat.reset).toHaveBeenCalledTimes(1)
    expect(chat.retry).not.toHaveBeenCalled()
    expect(chat.continueRun).toHaveBeenCalledTimes(1)
    expect(chat.continueRun).toHaveBeenCalledWith({
      provider: 'openai',
      model: 'gpt-4o',
      agent: 'primary',
    })
  })
})

describe('useRetryResume 失败反馈', () => {
  it('重载消息失败时保留恢复入口，并给出失败原因', async () => {
    vi.mocked(sessionAPI.messages).mockRejectedValue(
      Object.assign(new Error('会话不存在'), { status: 404 }),
    )

    const { chat, view, onResumeStart } = setup()
    await act(async () => {
      await view.result.current.handleResume()
    })

    expect(view.result.current.resendError).toContain('恢复对话失败')
    expect(view.result.current.resendError).toContain('会话不存在')
    expect(onResumeStart).not.toHaveBeenCalled()
    expect(chat.clearInterrupted).not.toHaveBeenCalled()
    expect(chat.reset).not.toHaveBeenCalled()
    expect(view.result.current.resendPending).toBe(false)
  })

  it('发流失败时给出原因（重载成功、发流请求被拒）', async () => {
    vi.mocked(sessionAPI.messages).mockResolvedValue([userMessage] as never)
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)
    const { chat, view } = setup()
    vi.mocked(chat.continueRun).mockRejectedValueOnce(new Error('该会话已有进行中的对话'))

    await act(async () => {
      await view.result.current.handleResume()
    })

    expect(view.result.current.resendError).toContain('恢复对话失败')
    expect(view.result.current.resendError).toContain('已有进行中的对话')
  })

  it('恢复对话直接以 continue 续跑，不要求存在可重发的用户消息', async () => {
    vi.mocked(sessionAPI.messages).mockResolvedValue([] as never)
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)

    const { chat, view, onResumeStart } = setup()
    await act(async () => {
      await view.result.current.handleResume()
    })

    expect(onResumeStart).toHaveBeenCalledTimes(1)
    expect(chat.continueRun).toHaveBeenCalledTimes(1)
    expect(chat.retry).not.toHaveBeenCalled()
    expect(view.result.current.resendError).toBeNull()
  })

  it('重试失败同样有原因，且再次点击会清掉上一条错误', async () => {
    vi.mocked(sessionAPI.messages).mockRejectedValueOnce(new Error('network down'))
    const { view } = setup()

    await act(async () => {
      await view.result.current.handleRetryLast()
    })
    expect(view.result.current.resendError).toContain('重试失败')

    vi.mocked(sessionAPI.messages).mockResolvedValue([userMessage] as never)
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)
    await act(async () => {
      await view.result.current.handleRetryLast()
    })
    expect(view.result.current.resendError).toBeNull()
  })

  it('切换会话时清掉上一条会话的失败原因', async () => {
    const chat = fakeChat()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useRetryResume({
          sessionId,
          chat,
          qc,
          selection: { provider: 'openai', model: 'gpt-4o' },
          agentName: 'primary',
          onResumeStart: vi.fn(),
        }),
      { initialProps: { sessionId: 's1' } },
    )
    vi.mocked(sessionAPI.messages).mockRejectedValueOnce(new Error('network down'))
    await act(async () => {
      await result.current.handleRetryLast()
    })
    expect(result.current.resendError).toContain('network down')

    rerender({ sessionId: 's2' })

    expect(result.current.resendError).toBeNull()
  })

  it('可手动关闭错误提示', async () => {
    vi.mocked(sessionAPI.messages).mockRejectedValue(new Error('boom'))
    const { view } = setup()
    await act(async () => {
      await view.result.current.handleRetryLast()
    })
    expect(view.result.current.resendError).not.toBeNull()

    act(() => {
      view.result.current.clearResendError()
    })
    expect(view.result.current.resendError).toBeNull()
  })
})

describe('useRetryResume 切会话后的在途重发', () => {
  function renderWithSessionId(initial: string) {
    const chat = fakeChat()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const onResumeStart = vi.fn()
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useRetryResume({
          sessionId,
          chat,
          qc,
          selection: { provider: 'openai', model: 'gpt-4o' },
          agentName: 'primary',
          onResumeStart,
        }),
      { initialProps: { sessionId: initial } },
    )
    return { chat, qc, onResumeStart, result, rerender }
  }

  it('恢复对话在 /messages 在途时切会话：不消费入口、不 reset、不写缓存、不重发', async () => {
    let release!: (msgs: unknown) => void
    vi.mocked(sessionAPI.messages).mockImplementation(
      () => new Promise((resolve) => (release = resolve)) as never,
    )
    vi.mocked(sessionAPI.get).mockResolvedValue({ metadata: {} } as never)

    const { chat, qc, onResumeStart, result, rerender } = renderWithSessionId('s1')
    const setQueryData = vi.spyOn(qc, 'setQueryData')
    let pending!: Promise<void>
    act(() => {
      pending = result.current.handleResume()
    })
    rerender({ sessionId: 's2' })
    await act(async () => {
      release([userMessage])
      await pending
    })

    expect(onResumeStart).not.toHaveBeenCalled()
    expect(chat.clearInterrupted).not.toHaveBeenCalled()
    expect(chat.reset).not.toHaveBeenCalled()
    expect(setQueryData).not.toHaveBeenCalled()
    expect(chat.retry).not.toHaveBeenCalled()
    expect(chat.continueRun).not.toHaveBeenCalled()
    expect(result.current.resendPending).toBe(false)
  })

  it('重试在 /sessions/:id 在途时切会话：不向新会话发流', async () => {
    vi.mocked(sessionAPI.messages).mockResolvedValue([userMessage] as never)
    let releaseGet!: (s: unknown) => void
    vi.mocked(sessionAPI.get).mockImplementation(
      () => new Promise((resolve) => (releaseGet = resolve)) as never,
    )

    const { chat, result, rerender } = renderWithSessionId('s1')
    let pending!: Promise<void>
    act(() => {
      pending = result.current.handleRetryLast()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionAPI.get).toHaveBeenCalledTimes(1)
    rerender({ sessionId: 's2' })
    await act(async () => {
      releaseGet({ metadata: {} })
      await pending
    })

    expect(chat.retry).not.toHaveBeenCalled()
  })

  it('失败在切会话后才落地：红条不挂到新会话', async () => {
    let rejectMessages!: (e: Error) => void
    vi.mocked(sessionAPI.messages).mockImplementation(
      () => new Promise((_resolve, reject) => (rejectMessages = reject)) as never,
    )

    const { result, rerender } = renderWithSessionId('s1')
    let pending!: Promise<void>
    act(() => {
      pending = result.current.handleRetryLast()
    })
    rerender({ sessionId: 's2' })
    await act(async () => {
      rejectMessages(new Error('network down'))
      await pending
    })

    expect(result.current.resendError).toBeNull()
    expect(result.current.resendPending).toBe(false)
  })
})
