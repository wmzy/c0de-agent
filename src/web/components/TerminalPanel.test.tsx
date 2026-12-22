import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalPanel } from '@/components/TerminalPanel.js'
import type { TerminalSession, UseTerminalReturn } from '@/hooks/useTerminal.js'

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    buffer = {
      active: {
        type: 'normal',
        baseY: 0,
        cursorY: 0,
        length: 0,
        getLine: () => null,
      },
    }
    parser = { registerOscHandler: () => ({ dispose: () => {} }) }
    loadAddon() {}
    open() {}
    write() {}
    focus() {}
    dispose() {}
    getSelection() {
      return ''
    }
    onData() {
      return { dispose: () => {} }
    }
    onResize() {
      return { dispose: () => {} }
    }
    onSelectionChange() {
      return { dispose: () => {} }
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

afterEach(() => {
  cleanup()
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
})

function makePane(overrides: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id: 'p1',
    pid: 1,
    title: 'a',
    cols: 80,
    rows: 24,
    cwd: '/tmp',
    shell: '/bin/bash',
    ws: null,
    connecting: false,
    tabId: 't1',
    ...overrides,
  }
}

function makeTerminal(direction: 'horizontal' | 'vertical' = 'horizontal'): UseTerminalReturn {
  const panes: TerminalSession[] = [makePane(), makePane({ id: 'p2', pid: 2, title: 'b' })]
  return {
    sessions: panes,
    tabs: [{ id: 't1', panes, split: { direction, sizes: [1, 1] } }],
    activeTabId: 't1',
    activePaneId: 'p1',
    height: 240,
    open: true,
    restoring: false,
    restoreError: null,
    retryRestore: () => {},
    createError: null,
    clearCreateError: () => {},
    closeError: null,
    clearCloseError: () => {},
    setActiveTabId: () => {},
    setActivePaneId: () => {},
    createTerminal: async () => 'p3',
    splitTerminal: async () => undefined,
    connect: () => {},
    markDead: () => {},
    disconnect: () => {},
    closeTerminal: async () => true,
    resize: async () => {},
    getWebSocket: () => null,
    setSplitDirection: () => {},
    setPaneSizes: () => {},
    toggleOpen: () => {},
    setHeight: () => {},
    minHeight: 100,
    maxHeight: 800,
    minPaneFlex: 0.15,
  }
}

function makeMultiTabTerminal(): UseTerminalReturn {
  const panes: TerminalSession[] = [
    makePane({ shell: '/bin/zsh' }),
    makePane({ id: 'p2', pid: 2, title: 'b', tabId: 't2' }),
  ]
  return {
    ...makeTerminal(),
    sessions: panes,
    tabs: [
      {
        id: 't1',
        panes: [panes[0] as TerminalSession],
        split: { direction: 'horizontal', sizes: [1] },
      },
      {
        id: 't2',
        panes: [panes[1] as TerminalSession],
        split: { direction: 'horizontal', sizes: [1] },
      },
    ],
    activeTabId: 't1',
    activePaneId: 'p1',
  }
}

describe('TerminalPanel 标签栏的无障碍结构', () => {
  it('关闭按钮不是标签按钮的后代（无嵌套交互控件）', () => {
    render(<TerminalPanel projectId="p1" terminal={makeMultiTabTerminal()} />)
    const tabBtn = screen.getByRole('button', { name: '终端标签 zsh' })
    const closeBtn = screen.getByRole('button', { name: '关闭终端标签 zsh' })

    expect(tabBtn.contains(closeBtn)).toBe(false)
  })

  it('标签用 aria-pressed 表达选中态，方向键在 toolbar 内切换活动标签', async () => {
    const setActiveTabId = vi.fn()
    render(
      <TerminalPanel projectId="p1" terminal={{ ...makeMultiTabTerminal(), setActiveTabId }} />,
    )
    const [first, second] = screen.getAllByRole('button', { name: /^终端标签 / })

    expect(first?.getAttribute('aria-pressed')).toBe('true')
    expect(second?.getAttribute('aria-pressed')).toBe('false')

    await fireEvent.keyDown(first as HTMLElement, { key: 'ArrowRight' })
    expect(setActiveTabId).toHaveBeenCalledWith('t2')

    await fireEvent.keyDown(first as HTMLElement, { key: 'End' })
    expect(setActiveTabId).toHaveBeenCalledWith('t2')

    await fireEvent.keyDown(first as HTMLElement, { key: 'Home' })
    expect(setActiveTabId).toHaveBeenCalledWith('t1')
  })
})

describe('TerminalPanel 分隔条拖拽的全局光标', () => {
  it('拖拽结束后复原 body 光标与文本选择（不残留 col-resize/user-select:none）', async () => {
    render(<TerminalPanel projectId="p1" terminal={makeTerminal()} />)
    const divider = screen.getByLabelText('调整分屏大小')

    await fireEvent.pointerDown(divider, { clientX: 10, clientY: 10 })
    expect(document.body.style.cursor).toBe('col-resize')
    expect(document.body.style.userSelect).toBe('none')

    await fireEvent.pointerUp(document)
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
  })

  it('拖拽前的既有内联样式被复原（不是被拖拽值覆盖）', async () => {
    document.body.style.cursor = 'wait'
    render(<TerminalPanel projectId="p1" terminal={makeTerminal('vertical')} />)
    const divider = screen.getByLabelText('调整分屏大小')

    await fireEvent.pointerDown(divider, { clientX: 10, clientY: 10 })
    expect(document.body.style.cursor).toBe('row-resize')

    await fireEvent.pointerUp(document)
    expect(document.body.style.cursor).toBe('wait')
    expect(document.body.style.userSelect).toBe('')
  })
})

describe('TerminalPanel 打开面板时自动创建首个终端', () => {
  function emptyTerminal(createTerminal: UseTerminalReturn['createTerminal']): UseTerminalReturn {
    return {
      ...makeTerminal(),
      sessions: [],
      tabs: [],
      activeTabId: null,
      activePaneId: null,
      createTerminal,
    }
  }

  it('切换项目后为新项目重新自动创建', async () => {
    const createTerminal = vi.fn(async () => 'new-pane')
    const terminal = emptyTerminal(createTerminal)
    const { rerender } = render(<TerminalPanel terminal={terminal} cwd="/a" projectId="A" />)
    await waitFor(() => expect(createTerminal).toHaveBeenCalledTimes(1))
    expect(createTerminal).toHaveBeenLastCalledWith({ cwd: '/a' })

    rerender(<TerminalPanel terminal={terminal} cwd="/a" projectId="A" />)
    await waitFor(() => expect(createTerminal).toHaveBeenCalledTimes(1))

    rerender(<TerminalPanel terminal={terminal} cwd="/b" projectId="B" />)
    await waitFor(() => expect(createTerminal).toHaveBeenCalledTimes(2))
    expect(createTerminal).toHaveBeenLastCalledWith({ cwd: '/b' })
  })

  it('cwd 未就绪时不创建，就绪后补建', async () => {
    const createTerminal = vi.fn(async () => 'new-pane')
    const terminal = emptyTerminal(createTerminal)
    const { rerender } = render(<TerminalPanel terminal={terminal} cwd={undefined} projectId="B" />)
    expect(createTerminal).not.toHaveBeenCalled()

    rerender(<TerminalPanel terminal={terminal} cwd="/b" projectId="B" />)
    await waitFor(() => expect(createTerminal).toHaveBeenCalledTimes(1))
    expect(createTerminal).toHaveBeenLastCalledWith({ cwd: '/b' })
  })

  it('项目目录读失败时给出原因与重试；恢复后空态按钮照常可用', async () => {
    const createTerminal = vi.fn(async () => 'new-pane')
    const terminal = emptyTerminal(createTerminal)
    const retry = vi.fn()
    const { rerender } = render(
      <TerminalPanel
        terminal={terminal}
        cwd={undefined}
        projectId="p1"
        cwdLoadError={{ message: '项目服务暂时不可用', retry }}
      />,
    )

    const alert = screen.getByTestId('terminal-cwd-error')
    expect(alert.textContent).toContain('项目服务暂时不可用')
    fireEvent.click(screen.getByTestId('terminal-cwd-retry'))
    expect(retry).toHaveBeenCalledTimes(1)

    rerender(<TerminalPanel terminal={terminal} cwd="/repo" projectId="p1" cwdLoadError={null} />)
    await waitFor(() => expect(screen.queryByTestId('terminal-cwd-error')).toBeNull())
    fireEvent.click(screen.getByText('新建终端'))
    expect(createTerminal).toHaveBeenLastCalledWith({ cwd: '/repo' })
  })
})

describe('TerminalPanel 空态「新建终端」的恢复门控', () => {
  function emptyTerminal(
    createTerminal: UseTerminalReturn['createTerminal'],
    restoring: boolean,
  ): UseTerminalReturn {
    return {
      ...makeTerminal(),
      sessions: [],
      tabs: [],
      activeTabId: null,
      activePaneId: null,
      restoring,
      createTerminal,
    }
  }

  it('恢复进行中按钮禁用且点击不创建；恢复完成后（仍无终端）恢复可用', async () => {
    const createTerminal = vi.fn(async () => 'new-pane')
    const { rerender } = render(
      <TerminalPanel terminal={emptyTerminal(createTerminal, true)} cwd="/a" projectId="A" />,
    )

    const btn = screen.getByText('新建终端').closest('button') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(createTerminal).not.toHaveBeenCalled()

    rerender(
      <TerminalPanel terminal={emptyTerminal(createTerminal, false)} cwd="/a" projectId="A" />,
    )
    const btnAfter = screen.getByText('新建终端').closest('button') as HTMLButtonElement
    expect(btnAfter.disabled).toBe(false)
    const callsBefore = createTerminal.mock.calls.length
    fireEvent.click(btnAfter)
    expect(createTerminal.mock.calls.length).toBe(callsBefore + 1)
    expect(createTerminal).toHaveBeenLastCalledWith({ cwd: '/a' })
  })
})

describe('TerminalPanel pane 连接状态', () => {
  function makeFakeWs() {
    const handlers: ((ev: MessageEvent) => void)[] = []
    return {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      readyState: 1,
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') handlers.push(fn)
      },
      removeEventListener(_type: string, fn: (ev: MessageEvent) => void) {
        const i = handlers.indexOf(fn)
        if (i >= 0) handlers.splice(i, 1)
      },
      dispatch(data: string) {
        for (const fn of [...handlers]) fn({ data } as MessageEvent)
      },
    }
  }
  function single(pane: Partial<TerminalSession>, overrides: Partial<UseTerminalReturn> = {}) {
    const full = makePane(pane)
    return {
      ...makeTerminal(),
      sessions: [full],
      tabs: [{ id: 't1', panes: [full], split: { direction: 'horizontal' as const, sizes: [1] } }],
      activeTabId: 't1',
      activePaneId: 'p1',
      ...overrides,
    }
  }

  it('PTY 退出后状态条说明退出码，并给出「新建终端」出口', () => {
    render(<TerminalPanel projectId="p1" terminal={single({ dead: 'exited', exitCode: 130 })} />)

    const status = screen.getByTestId('terminal-pane-status')
    expect(status.textContent).toContain('进程已退出')
    expect(status.textContent).toContain('130')
    expect(within(status).getByRole('button', { name: '新建终端' })).toBeTruthy()
  })

  it('连接被服务端拒绝时说明重连失败（不谎称仍在连接）', () => {
    render(<TerminalPanel projectId="p1" terminal={single({ dead: 'unreachable' })} />)

    expect(screen.getByTestId('terminal-pane-status').textContent).toContain('重连失败')
  })

  it('退避重连期间状态条说明正在连接，不显示成可用终端', () => {
    render(<TerminalPanel projectId="p1" terminal={single({ connecting: true })} />)

    expect(screen.getByTestId('terminal-pane-status').textContent).toContain('正在连接')
  })

  it('连接正常时不显示状态条', () => {
    render(
      <TerminalPanel projectId="p1" terminal={single({ connecting: true, ws: {} as WebSocket })} />,
    )

    expect(screen.queryByTestId('terminal-pane-status')).toBeNull()
  })

  it('已判终态的 pane 不再自动重连（PTY 已不存在，重连必然失败）', () => {
    const connect = vi.fn()
    render(<TerminalPanel projectId="p1" terminal={single({ dead: 'unreachable' }, { connect })} />)

    expect(connect).not.toHaveBeenCalled()
  })

  it('可用的 pane 仍会自动连接', () => {
    const connect = vi.fn()
    render(<TerminalPanel projectId="p1" terminal={single({}, { connect })} />)

    expect(connect).toHaveBeenCalledWith('p1')
  })

  it('退出控制帧把 pane 判为终态（PTY 已退出）', () => {
    const markDead = vi.fn()
    const ws = makeFakeWs()
    render(
      <TerminalPanel
        projectId="p1"
        terminal={single(
          { connecting: false, ws: ws as unknown as WebSocket },
          { markDead, getWebSocket: () => ws as unknown as WebSocket },
        )}
      />,
    )

    ws.dispatch('{"type":"exit","exitCode":0}')

    expect(markDead).toHaveBeenCalledWith('p1', 'exited', 0)
  })

  it('挂载被拒（error 控制帧）把 pane 判为连接失效', () => {
    const markDead = vi.fn()
    const ws = makeFakeWs()
    render(
      <TerminalPanel
        projectId="p1"
        terminal={single(
          { ws: ws as unknown as WebSocket },
          { markDead, getWebSocket: () => ws as unknown as WebSocket },
        )}
      />,
    )

    ws.dispatch('{"type":"error","message":"Terminal not found"}')

    expect(markDead).toHaveBeenCalledWith('p1', 'unreachable')
  })
})

describe('TerminalPanel 新建/分屏失败提示', () => {
  it('有终端时分屏失败也能看到原因，并可关闭', () => {
    const clearCreateError = vi.fn()
    const terminal: UseTerminalReturn = {
      ...makeTerminal(),
      createError: '分屏失败：PTY 启动失败：too many processes',
      clearCreateError,
    }
    render(<TerminalPanel terminal={terminal} cwd="/a" projectId="A" />)

    const alert = screen.getByTestId('terminal-create-error')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain('分屏失败：PTY 启动失败：too many processes')

    fireEvent.click(screen.getByTestId('terminal-create-error-dismiss'))
    expect(clearCreateError).toHaveBeenCalled()
  })

  it('没有失败时不渲染失败条', () => {
    render(<TerminalPanel terminal={makeTerminal()} cwd="/a" projectId="A" />)
    expect(screen.queryByTestId('terminal-create-error')).toBeNull()
    expect(screen.queryByTestId('terminal-close-error')).toBeNull()
  })
})

describe('TerminalPanel 关闭终端失败提示', () => {
  it('kill 失败时在面板里说明原因，pane 仍在（× 就是重试入口）', () => {
    const clearCloseError = vi.fn()
    const terminal: UseTerminalReturn = {
      ...makeTerminal(),
      closeError: '关闭终端失败：服务不可达，该终端仍在后台运行',
      clearCloseError,
    }
    render(<TerminalPanel terminal={terminal} cwd="/a" projectId="A" />)

    const alert = screen.getByTestId('terminal-close-error')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain('仍在后台运行')

    fireEvent.click(screen.getByTestId('terminal-close-error-dismiss'))
    expect(clearCloseError).toHaveBeenCalled()
  })
})
