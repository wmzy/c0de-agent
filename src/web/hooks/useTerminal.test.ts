import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockCreate = vi.fn()
const mockList = vi.fn()
const mockKill = vi.fn()
vi.mock('../services/terminal.js', () => ({
  terminalAPI: {
    list: () => mockList(),
    create: (params?: object) => mockCreate(params),
    get: vi.fn(),
    resize: vi.fn(),
    kill: (id: string) => mockKill(id),
  },
  terminalWsUrl: (id: string) => `ws://localhost/${id}`,
}))

import { reconcileSizes } from '@/hooks/terminal-persistence.js'
import { useTerminal } from '@/hooks/useTerminal.js'

function fakeInfo(id: string, projectId?: string) {
  return {
    id,
    pid: 1,
    title: 'sh',
    cols: 80,
    rows: 24,
    cwd: '/tmp',
    shell: '/bin/bash',
    ...(projectId !== undefined ? { projectId } : {}),
  }
}

function seedLayout(projectId: string, sessionIds: string[]) {
  const sessions = sessionIds.map((id) => ({ id, tabId: id }))
  const tabSplits: Record<string, { direction: 'horizontal'; sizes: number[] }> = {}
  for (const id of sessionIds) tabSplits[id] = { direction: 'horizontal', sizes: [1] }
  localStorage.setItem(
    `c0de-agent:terminalSessions:${projectId}`,
    JSON.stringify({
      sessions,
      tabSplits,
      activeTabId: sessionIds[0] ?? null,
      activePaneId: sessionIds[0] ?? null,
    }),
  )
}

beforeEach(() => {
  localStorage.clear()
  mockCreate.mockReset()
  mockList.mockReset()
  mockKill.mockReset()
  mockList.mockResolvedValue({ terminals: [] })
})

afterEach(() => {
  localStorage.clear()
})

describe('useTerminal 项目隔离', () => {
  it('createTerminal 将 projectId 传给后端', async () => {
    mockCreate.mockResolvedValue(fakeInfo('pty_1', 'projA'))
    const { result } = renderHook(() => useTerminal('projA'))

    await act(async () => {})

    await act(async () => {
      await result.current.createTerminal({ cwd: '/tmp' })
    })

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'projA', cwd: '/tmp' }),
    )
  })

  it('后端 projectId 为权威：localStorage 含 pty_A 但后端归属 projA，切到 projB 不恢复', async () => {
    seedLayout('projB', ['pty_A'])
    mockList.mockResolvedValue({ terminals: [fakeInfo('pty_A', 'projA')] })

    const { result } = renderHook(() => useTerminal('projB'))
    await act(async () => {})

    expect(result.current.sessions).toHaveLength(0)
    expect(result.current.restoring).toBe(false)
  })

  it('切到另一项目再切回，恢复原项目终端', async () => {
    seedLayout('projA', ['pty_A'])
    mockList.mockResolvedValue({ terminals: [fakeInfo('pty_A', 'projA')] })

    const { result, rerender } = renderHook(({ pid }) => useTerminal(pid), {
      initialProps: { pid: 'projA' },
    })
    await act(async () => {})
    expect(result.current.sessions).toHaveLength(1)

    rerender({ pid: 'projB' })
    await act(async () => {})
    expect(result.current.sessions).toHaveLength(0)

    rerender({ pid: 'projA' })
    await act(async () => {})

    expect(result.current.sessions).toHaveLength(1)
    expect(result.current.sessions[0]?.id).toBe('pty_A')
    expect(result.current.sessions[0]?.projectId).toBe('projA')
  })

  it('切到无终端记录的项目 open 为 false', async () => {
    const { result } = renderHook(() => useTerminal('newProj'))
    await act(async () => {})
    expect(result.current.open).toBe(false)
  })
})

describe('分屏布局变更必须反映到 tabs（渲染输入）', () => {
  it('setPaneSizes 后 tabs[].split.sizes 立即更新', async () => {
    mockCreate
      .mockResolvedValueOnce(fakeInfo('pty_1', 'projA'))
      .mockResolvedValueOnce(fakeInfo('pty_2', 'projA'))
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})

    await act(async () => {
      await result.current.createTerminal()
    })
    await act(async () => {
      await result.current.splitTerminal()
    })

    const tabId = result.current.tabs[0]?.id
    expect(tabId).toBeTruthy()
    expect(result.current.tabs[0]?.panes).toHaveLength(2)

    act(() => {
      result.current.setPaneSizes(tabId as string, [3, 1])
    })

    const sizes = result.current.tabs[0]?.split.sizes ?? []
    expect(sizes).toHaveLength(2)
    expect((sizes[0] ?? 0) / (sizes[1] ?? 1)).toBeCloseTo(3, 6)
  })

  it('setSplitDirection 后 tabs[].split.direction 立即更新', async () => {
    mockCreate.mockResolvedValueOnce(fakeInfo('pty_1', 'projA'))
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})

    await act(async () => {
      await result.current.createTerminal()
    })
    const tabId = result.current.tabs[0]?.id as string

    act(() => {
      result.current.setSplitDirection(tabId, 'vertical')
    })

    expect(result.current.tabs[0]?.split.direction).toBe('vertical')
  })
})

describe('终端分屏 sizes 归一化不变量', () => {
  const invariant = (sizes: number[], count: number): number[] => {
    const out = reconcileSizes(sizes, count)
    expect(out).toHaveLength(count)
    for (const v of out) {
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThan(0)
    }
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(count, 6)
    return out
  }

  it('NaN 与 Infinity 收敛为有限正值（不再产出 NaN flexGrow）', () => {
    invariant([Number.NaN], 1)
    invariant([Number.NaN, 2], 2)
    invariant([Number.POSITIVE_INFINITY, 1], 2)
    invariant([Number.NEGATIVE_INFINITY, 1], 2)
  })

  it('负值收敛为正值（不再产出负 flexGrow）', () => {
    invariant([-1, 2], 2)
    invariant([-5, -5], 2)
  })

  it('合法 sizes 保持相对比例（不误伤正常拖拽结果）', () => {
    const out = invariant([3, 1], 2)
    const [first = 0, second = 0] = out
    expect(first / second).toBeCloseTo(3, 6)
  })

  it('持久化 sizes 含非法项时渲染出的 pane 尺寸仍有限（端到端）', async () => {
    for (const [projectId, sizes] of [
      ['projNull', [null, 2]],
      ['projStr', ['2', '1']],
    ] as const) {
      localStorage.setItem(
        `c0de-agent:terminalSessions:${projectId}`,
        JSON.stringify({
          sessions: [
            { id: `${projectId}_a`, tabId: `${projectId}_t` },
            { id: `${projectId}_b`, tabId: `${projectId}_t` },
          ],
          tabSplits: { [`${projectId}_t`]: { direction: 'horizontal', sizes } },
          activeTabId: `${projectId}_t`,
          activePaneId: `${projectId}_a`,
        }),
      )
      mockList.mockResolvedValue({
        terminals: [fakeInfo(`${projectId}_a`, projectId), fakeInfo(`${projectId}_b`, projectId)],
      })

      const { result, unmount } = renderHook(() => useTerminal(projectId))
      await act(async () => {})

      const rendered = result.current.tabs[0]?.split.sizes ?? []
      expect(rendered, projectId).toHaveLength(2)
      for (const v of rendered) {
        expect(Number.isFinite(v), `${projectId}: ${JSON.stringify(rendered)}`).toBe(true)
        expect(v, `${projectId}: ${JSON.stringify(rendered)}`).toBeGreaterThan(0)
      }
      unmount()
      localStorage.clear()
    }
  })
})

describe('终端断线后的重连节奏', () => {
  class FakeSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSED = 3
    static instances: FakeSocket[] = []
    readyState = FakeSocket.CONNECTING
    onopen: (() => void) | null = null
    onclose: ((ev: { code: number }) => void) | null = null
    onerror: (() => void) | null = null
    onmessage: ((ev: MessageEvent) => void) | null = null
    closedByCaller = 0
    constructor() {
      FakeSocket.instances.push(this)
    }
    close() {
      this.closedByCaller += 1
    }
    open() {
      this.readyState = FakeSocket.OPEN
      this.onopen?.()
    }
    drop(code = 1006) {
      this.readyState = FakeSocket.CLOSED
      this.onclose?.({ code })
    }
  }

  const realWebSocket = globalThis.WebSocket
  const last = () => FakeSocket.instances[FakeSocket.instances.length - 1] as FakeSocket

  async function connected() {
    mockCreate.mockResolvedValue(fakeInfo('pty_1', 'projA'))
    const hook = renderHook(() => useTerminal('projA'))
    await act(async () => {})
    await act(async () => {
      await hook.result.current.createTerminal({ cwd: '/tmp' })
    })
    await act(async () => {
      hook.result.current.connect('pty_1')
    })
    await act(async () => {
      last().open()
    })
    return hook
  }

  beforeEach(() => {
    FakeSocket.instances = []
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.stubGlobal('WebSocket', realWebSocket)
  })

  it('服务端拒绝挂载（Terminal not found / 1008）后判停，不再反复重连', async () => {
    const { result } = await connected()
    expect(FakeSocket.instances).toHaveLength(1)

    await act(async () => {
      last().drop(1008)
    })

    expect(result.current.sessions[0]?.dead).toBe('unreachable')
    await act(async () => {
      result.current.connect('pty_1')
      vi.advanceTimersByTime(60_000)
    })
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('PTY 退出（markDead exited）后判停，退避中的重试被取消', async () => {
    const { result } = await connected()

    await act(async () => {
      last().drop()
    })
    await act(async () => {
      result.current.markDead('pty_1', 'exited', 0)
    })

    expect(result.current.sessions[0]?.dead).toBe('exited')
    expect(result.current.sessions[0]?.exitCode).toBe(0)
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('退避窗口内不接受抢跑重连（自动重连 effect 每次渲染都会调用 connect）', async () => {
    const { result } = await connected()

    await act(async () => {
      last().drop()
    })
    await act(async () => {
      result.current.connect('pty_1')
      result.current.connect('pty_1')
    })

    expect(FakeSocket.instances).toHaveLength(1)
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(FakeSocket.instances).toHaveLength(2)
  })

  it('连上就断的抖动链路退避会逐级拉长，次数耗尽后判死（不会无限打服务端）', async () => {
    const { result } = await connected()

    for (let i = 0; i < 12; i++) {
      await act(async () => {
        vi.advanceTimersByTime(30_000)
      })
      const socket = FakeSocket.instances[FakeSocket.instances.length - 1]
      if (!socket || result.current.sessions[0]?.dead) break
      await act(async () => {
        socket.open()
        socket.drop()
      })
    }

    expect(result.current.sessions[0]?.dead).toBe('unreachable')
    expect(FakeSocket.instances.length).toBeLessThanOrEqual(1 + 6 + 1)
    const count = FakeSocket.instances.length
    await act(async () => {
      vi.advanceTimersByTime(600_000)
    })
    expect(FakeSocket.instances).toHaveLength(count)
  })

  it('主动 disconnect 不触发重连（PTY 仍在，重连由打开面板时驱动）', async () => {
    const { result } = await connected()

    await act(async () => {
      result.current.disconnect('pty_1')
    })
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })

    expect(FakeSocket.instances).toHaveLength(1)
    expect(result.current.sessions[0]?.dead).toBeUndefined()
  })

  it('连稳过的连接断开后退避计数清零（下一次断线重新从第一档算）', async () => {
    const { result } = await connected()

    await act(async () => {
      last().drop()
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    await act(async () => {
      last().open()
    })
    expect(result.current.sessions[0]?.ws).toBeTruthy()
    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })

    await act(async () => {
      last().drop()
    })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(FakeSocket.instances).toHaveLength(3)
  })
})

describe('终端恢复失败不得抹掉磁盘上的布局', () => {
  it('list 失败：如实报错，且不把空布局写回 localStorage', async () => {
    seedLayout('projA', ['pty_A', 'pty_B'])
    mockList.mockRejectedValueOnce(new Error('db is locked'))

    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})
    await act(async () => {})

    expect(result.current.restoreError).toBe('db is locked')
    const raw = localStorage.getItem('c0de-agent:terminalSessions:projA')
    const parsed = JSON.parse(raw ?? '{}') as { sessions?: unknown[] }
    expect(parsed.sessions).toHaveLength(2)
  })

  it('list 失败抛 APIError 形态对象时，服务端 message 原样透出', async () => {
    seedLayout('projA', ['pty_A'])
    mockList.mockRejectedValueOnce({ status: 500, message: '终端服务不可达' })

    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})
    await act(async () => {})

    expect(result.current.restoreError).toBe('终端服务不可达')
  })

  it('重试成功后布局恢复、错误清除，磁盘内容仍完整', async () => {
    seedLayout('projA', ['pty_A', 'pty_B'])
    mockList.mockRejectedValueOnce(new Error('db is locked'))

    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})
    await act(async () => {})
    expect(result.current.restoreError).toBeTruthy()

    mockList.mockResolvedValueOnce({
      terminals: [fakeInfo('pty_A', 'projA'), fakeInfo('pty_B', 'projA')],
    })
    await act(async () => {
      result.current.retryRestore()
    })
    await act(async () => {})

    expect(result.current.restoreError).toBeNull()
    expect(result.current.sessions).toHaveLength(2)
    const parsed = JSON.parse(
      localStorage.getItem('c0de-agent:terminalSessions:projA') ?? '{}',
    ) as { sessions?: unknown[] }
    expect(parsed.sessions).toHaveLength(2)
  })
})

describe('useTerminal 新建/分屏失败', () => {
  it('createTerminal 失败：留下原因、不抛异常、不建出会话', async () => {
    mockCreate.mockRejectedValue(new Error('PTY 启动失败：no such shell'))
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})

    let returned: string | undefined = 'unset'
    await act(async () => {
      returned = await result.current.createTerminal({ cwd: '/tmp' })
    })

    expect(returned).toBeUndefined()
    expect(result.current.sessions).toHaveLength(0)
    expect(result.current.createError).toBe('新建终端失败：PTY 启动失败：no such shell')
  })

  it('splitTerminal 失败：同样给出原因，不改布局', async () => {
    mockList.mockResolvedValue({ terminals: [fakeInfo('pty_A', 'projA')] })
    seedLayout('projA', ['pty_A'])
    mockCreate.mockRejectedValue(new Error('PTY 启动失败：too many processes'))
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})
    expect(result.current.sessions).toHaveLength(1)
    const before = result.current.tabs[0]?.split.sizes

    await act(async () => {
      await result.current.splitTerminal({ direction: 'horizontal' })
    })

    expect(result.current.tabs[0]?.split.sizes).toEqual(before)
    expect(result.current.createError).toBe('分屏失败：PTY 启动失败：too many processes')
  })

  it('重试成功清掉失败原因', async () => {
    mockCreate.mockRejectedValueOnce(new Error('PTY 启动失败：boom'))
    mockCreate.mockResolvedValueOnce(fakeInfo('pty_1', 'projA'))
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})

    await act(async () => {
      await result.current.createTerminal({ cwd: '/tmp' })
    })
    expect(result.current.createError).toContain('boom')

    await act(async () => {
      await result.current.createTerminal({ cwd: '/tmp' })
    })

    expect(result.current.createError).toBeNull()
    expect(result.current.sessions).toHaveLength(1)
  })
})

describe('关闭终端失败不得把 pane 从布局里抹掉', () => {
  it('kill 失败（后端 500）：保留 pane、给出原因，磁盘布局不被写坏', async () => {
    mockList.mockResolvedValue({ terminals: [fakeInfo('pty_A', 'projA')] })
    seedLayout('projA', ['pty_A'])
    mockKill.mockRejectedValue({ status: 500, message: '服务不可达' })
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})
    expect(result.current.sessions).toHaveLength(1)

    let closed = true
    await act(async () => {
      closed = await result.current.closeTerminal('pty_A')
    })

    expect(closed).toBe(false)
    expect(result.current.sessions.map((s) => s.id)).toEqual(['pty_A'])
    expect(result.current.closeError).toContain('服务不可达')
    expect(result.current.closeError).toContain('仍在后台运行')
    const persisted = JSON.parse(
      localStorage.getItem('c0de-agent:terminalSessions:projA') ?? '{}',
    ) as { sessions?: { id: string }[] }
    expect(persisted.sessions?.map((s) => s.id)).toContain('pty_A')
  })

  it('PTY 已不存在（404）：按关闭成功处理，正常移除 pane 且不留失败原因', async () => {
    mockList.mockResolvedValue({ terminals: [fakeInfo('pty_A', 'projA')] })
    seedLayout('projA', ['pty_A'])
    mockKill.mockRejectedValue({ status: 404, message: 'Terminal not found' })
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})

    let closed = false
    await act(async () => {
      closed = await result.current.closeTerminal('pty_A')
    })

    expect(closed).toBe(true)
    expect(result.current.sessions).toHaveLength(0)
    expect(result.current.closeError).toBeNull()
  })

  it('失败后重试成功：清掉原因并移除 pane', async () => {
    mockList.mockResolvedValue({ terminals: [fakeInfo('pty_A', 'projA')] })
    seedLayout('projA', ['pty_A'])
    mockKill.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => useTerminal('projA'))
    await act(async () => {})

    await act(async () => {
      await result.current.closeTerminal('pty_A')
    })
    expect(result.current.closeError).toContain('boom')
    expect(result.current.sessions).toHaveLength(1)

    await act(async () => {
      await result.current.closeTerminal('pty_A')
    })

    expect(result.current.closeError).toBeNull()
    expect(result.current.sessions).toHaveLength(0)
  })
})
