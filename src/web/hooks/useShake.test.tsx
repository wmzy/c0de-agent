import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useShake } from '@/hooks/useShake.js'
import { sessionAPI } from '@/services/session.js'
import type { ShakeRegionView } from '@/types/index.js'

vi.mock('@/services/session.js', () => ({
  sessionAPI: { shakePreview: vi.fn(), shakeApply: vi.fn() },
  sessionMessagesKey: (id: string) => ['session', id, 'messages'],
  sessionArchivesPrefix: (id: string) => ['session', id, 'archives'],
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

const region: ShakeRegionView = {
  id: 'r1',
  kind: 'toolResult',
  messageId: 'm1',
  messageIndex: 1,
  partIndex: 0,
  tokens: 42,
  label: 'tool_result',
  preview: '…',
  placeholder: '…',
  isAfterProtectWindow: true,
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(() => useShake('s1', [], qc), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  })
}

beforeEach(() => {
  vi.mocked(sessionAPI.shakePreview).mockReset()
  vi.mocked(sessionAPI.shakeApply).mockReset()
})

describe('useShake 失败反馈', () => {
  it('预览失败时给出原因且不进入 Shake 模式', async () => {
    vi.mocked(sessionAPI.shakePreview).mockRejectedValue(new Error('数据库被占用'))
    const { result } = setup()

    await act(async () => {
      await result.current.handleShakeOpen()
    })

    expect(result.current.shakeMode).toBe(false)
    expect(result.current.shakeError).toBe('数据库被占用')
  })

  it('预览失败后重试成功会清掉错误并打开 Shake', async () => {
    vi.mocked(sessionAPI.shakePreview).mockRejectedValueOnce(new Error('boom'))
    const { result } = setup()
    await act(async () => {
      await result.current.handleShakeOpen()
    })
    expect(result.current.shakeError).toBe('boom')

    vi.mocked(sessionAPI.shakePreview).mockResolvedValueOnce({ regions: [region] })
    await act(async () => {
      await result.current.handleShakeOpen()
    })

    expect(result.current.shakeError).toBeNull()
    expect(result.current.shakeMode).toBe(true)
    expect(result.current.shakeSelected.has('r1')).toBe(true)
  })

  it('提交失败时保留抖动模式与选择，只把原因说出来', async () => {
    vi.mocked(sessionAPI.shakePreview).mockResolvedValue({ regions: [region] })
    vi.mocked(sessionAPI.shakeApply).mockRejectedValue({ message: '会话已归档' })
    const { result } = setup()
    await act(async () => {
      await result.current.handleShakeOpen()
    })

    act(() => {
      result.current.shakeMutation.mutate({ sessionId: 's1', regionIds: ['r1'] })
    })

    await waitFor(() => expect(result.current.shakeError).toBe('会话已归档'))
    expect(result.current.shakeMode).toBe(true)
    expect(result.current.shakeSelected.has('r1')).toBe(true)
  })

  it('切换会话时清掉上一条会话的 Shake 状态', async () => {
    vi.mocked(sessionAPI.shakePreview).mockResolvedValue({ regions: [region] })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useShake(sessionId, [], qc),
      {
        initialProps: { sessionId: 's1' },
        wrapper: ({ children }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      },
    )
    await act(async () => {
      await result.current.handleShakeOpen()
    })
    expect(result.current.shakeMode).toBe(true)
    expect(result.current.shakeRegions).toHaveLength(1)

    rerender({ sessionId: 's2' })

    expect(result.current.shakeMode).toBe(false)
    expect(result.current.shakeRegions).toHaveLength(0)
    expect(result.current.shakeSelected.size).toBe(0)
    expect(result.current.shakeError).toBeNull()
  })

  it('退出 Shake 模式会清掉上一次的失败原因', async () => {
    vi.mocked(sessionAPI.shakePreview).mockRejectedValue(new Error('boom'))
    const { result } = setup()
    await act(async () => {
      await result.current.handleShakeOpen()
    })
    expect(result.current.shakeError).toBe('boom')

    act(() => {
      result.current.exitShakeMode()
    })
    expect(result.current.shakeError).toBeNull()
  })

  it('预览在途时切会话：迟到的结果不写进新会话', async () => {
    let resolvePreview: (v: { regions: ShakeRegionView[] }) => void = () => {}
    vi.mocked(sessionAPI.shakePreview).mockReturnValue(
      new Promise((resolve) => {
        resolvePreview = resolve
      }),
    )
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useShake(sessionId, [], qc),
      {
        initialProps: { sessionId: 's1' },
        wrapper: ({ children }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      },
    )

    let opening: Promise<void> = Promise.resolve()
    act(() => {
      opening = result.current.handleShakeOpen()
    })
    rerender({ sessionId: 's2' })
    await act(async () => {
      resolvePreview({ regions: [region] })
      await opening
    })

    expect(result.current.shakeMode).toBe(false)
    expect(result.current.shakeRegions).toHaveLength(0)

    let rejectPreview: (e: unknown) => void = () => {}
    vi.mocked(sessionAPI.shakePreview).mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectPreview = reject
      }),
    )
    let opening2: Promise<void> = Promise.resolve()
    act(() => {
      opening2 = result.current.handleShakeOpen()
    })
    rerender({ sessionId: 's3' })
    await act(async () => {
      rejectPreview(new Error('数据库被占用'))
      await opening2
    })
    expect(result.current.shakeError).toBeNull()
  })
})
