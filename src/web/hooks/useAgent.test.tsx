import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgent } from '@/hooks/useAgent.js'
import { agentAPI } from '@/services/agent.js'

vi.mock('@/services/agent.js', () => ({
  agentAPI: {
    abort: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    steer: vi.fn(),
    confirmTool: vi.fn(),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useAgent 暂停/恢复', () => {
  it('服务端回 {paused:false} 时不翻转暂停态，并给出原因', async () => {
    vi.mocked(agentAPI.pause).mockResolvedValue({ paused: false })
    const { result } = renderHook(() => useAgent('s1'))

    await act(async () => {
      await result.current.pause()
    })

    expect(result.current.paused).toBe(false)
    expect(result.current.error).toContain('没有可暂停的运行')
  })

  it('服务端回 {paused:true} 时才翻转暂停态', async () => {
    vi.mocked(agentAPI.pause).mockResolvedValue({ paused: true })
    const { result } = renderHook(() => useAgent('s1'))

    await act(async () => {
      await result.current.pause()
    })

    expect(result.current.paused).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('请求失败时原因可见且不抛未处理 rejection', async () => {
    vi.mocked(agentAPI.pause).mockRejectedValue(new Error('服务未启动'))
    const { result } = renderHook(() => useAgent('s1'))

    await act(async () => {
      await expect(result.current.pause()).resolves.toBeUndefined()
    })

    expect(result.current.error).toBe('服务未启动')
    expect(result.current.paused).toBe(false)
    expect(result.current.busy).toBe(false)
  })

  it('恢复失败时保持暂停态并给出原因', async () => {
    vi.mocked(agentAPI.pause).mockResolvedValue({ paused: true })
    vi.mocked(agentAPI.resume).mockResolvedValue({ resumed: false })
    const { result } = renderHook(() => useAgent('s1'))

    await act(async () => {
      await result.current.pause()
    })
    expect(result.current.paused).toBe(true)

    await act(async () => {
      await result.current.resume()
    })

    expect(result.current.paused).toBe(true)
    expect(result.current.error).toContain('没有可恢复的运行')
  })

  it('resume() 把「是否真的恢复」回传给调用点（失败与未受理都回假）', async () => {
    const { result } = renderHook(() => useAgent('s1'))
    let ok: boolean | undefined

    vi.mocked(agentAPI.resume).mockRejectedValue(new Error('服务未启动'))
    await act(async () => {
      ok = await result.current.resume()
    })
    expect(ok).toBeFalsy()

    vi.mocked(agentAPI.resume).mockResolvedValue({ resumed: false })
    await act(async () => {
      ok = await result.current.resume()
    })
    expect(ok).toBeFalsy()

    vi.mocked(agentAPI.resume).mockResolvedValue({ resumed: true })
    await act(async () => {
      ok = await result.current.resume()
    })
    expect(ok).toBe(true)
  })

  it('下一次操作开始时清掉上一次的旧原因', async () => {
    vi.mocked(agentAPI.pause).mockRejectedValueOnce(new Error('服务未启动'))
    const { result } = renderHook(() => useAgent('s1'))

    await act(async () => {
      await result.current.pause()
    })
    expect(result.current.error).toBe('服务未启动')

    vi.mocked(agentAPI.pause).mockResolvedValue({ paused: true })
    await act(async () => {
      await result.current.pause()
    })
    expect(result.current.error).toBeNull()
  })
})

describe('useAgent 切会话复位', () => {
  it('切会话后清掉上一条会话的失败原因与暂停态', async () => {
    vi.mocked(agentAPI.pause).mockResolvedValue({ paused: true })
    const { result, rerender } = renderHook(({ sid }) => useAgent(sid), {
      initialProps: { sid: 's1' },
    })

    await act(async () => {
      await result.current.pause()
    })
    expect(result.current.paused).toBe(true)

    rerender({ sid: 's2' })

    expect(result.current.paused).toBe(false)
    expect(result.current.error).toBeNull()
    expect(result.current.busy).toBe(false)
  })

  it('切会话后清掉上一条会话的红条', async () => {
    vi.mocked(agentAPI.pause).mockRejectedValue(new Error('没有可暂停的运行'))
    const { result, rerender } = renderHook(({ sid }) => useAgent(sid), {
      initialProps: { sid: 's1' },
    })

    await act(async () => {
      await result.current.pause()
    })
    expect(result.current.error).toBe('没有可暂停的运行')

    rerender({ sid: 's2' })
    expect(result.current.error).toBeNull()
  })

  it('在飞的暂停响应在切会话后不得写进新会话', async () => {
    let resolvePause: (v: { paused: boolean }) => void = () => {}
    vi.mocked(agentAPI.pause).mockReturnValue(
      new Promise((r) => {
        resolvePause = r
      }),
    )
    const { result, rerender } = renderHook(({ sid }) => useAgent(sid), {
      initialProps: { sid: 's1' },
    })

    let pending: Promise<void> | undefined
    act(() => {
      pending = result.current.pause()
    })
    expect(result.current.busy).toBe(true)

    rerender({ sid: 's2' })

    await act(async () => {
      resolvePause({ paused: true })
      await pending
    })

    expect(result.current.paused).toBe(false)
    expect(result.current.error).toBeNull()
    expect(result.current.busy).toBe(false)
  })

  it('在飞的暂停失败在切会话后不得把红条挂到新会话', async () => {
    let rejectPause: (e: unknown) => void = () => {}
    vi.mocked(agentAPI.pause).mockReturnValue(
      new Promise((_r, rej) => {
        rejectPause = rej
      }),
    )
    const { result, rerender } = renderHook(({ sid }) => useAgent(sid), {
      initialProps: { sid: 's1' },
    })

    let pending: Promise<void> | undefined
    act(() => {
      pending = result.current.pause()
    })

    rerender({ sid: 's2' })
    await act(async () => {
      rejectPause(new Error('服务未启动'))
      await pending
    })

    expect(result.current.error).toBeNull()
    expect(result.current.busy).toBe(false)
  })
})
