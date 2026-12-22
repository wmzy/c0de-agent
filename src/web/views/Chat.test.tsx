import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TimelineRow } from '@/components/session/utils/timeline.js'
import { FileSelectionContext } from '@/contexts/FileSelectionContext.js'
import { FileReferenceProvider } from '@/contexts/ReferenceContext.js'
import { commandsAPI } from '@/services/commands.js'
import { permissionAPI } from '@/services/permission.js'
import { workflowsAPI } from '@/services/workflows.js'
import { Chat } from '@/views/Chat.js'
import { ChatHistoryError, ChatWelcome, EXAMPLE_TASKS } from '@/views/ChatView.js'

vi.mock('@/contexts/ConfigContext.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConfig: () => ({
    config: null,
    loading: false,
    warnings: [],
    scopes: { global: null, project: null },
    refresh: () => Promise.resolve(),
  }),
}))

vi.mock('@/services/commands.js', () => ({
  commandsAPI: { list: vi.fn().mockResolvedValue({ commands: [] }) },
  commandsRootKey: () => ['commands'],
}))

vi.mock('@/services/workflows.js', () => {
  const workflowsAPI = { list: vi.fn().mockResolvedValue({ workflows: [] }) }
  return {
    workflowsAPI,
    workflowsQueryOptions: (projectId?: string) => ({
      queryKey: ['workflows', projectId],
      queryFn: () => workflowsAPI.list(projectId),
    }),
  }
})

vi.mock('@/services/permission.js', () => ({
  permissionAPI: {
    getMode: vi.fn().mockResolvedValue({ mode: 'default' }),
    setMode: vi.fn().mockResolvedValue({ mode: 'auto' }),
    setSessionMode: vi
      .fn()
      .mockImplementation(async (sessionMode: string) => ({ mode: 'default', sessionMode })),
    removeAlwaysAllow: vi.fn().mockResolvedValue({ alwaysAllow: [] }),
  },
  broadcastModeChange: vi.fn(),
  subscribeModeChange: vi.fn(() => () => {}),
}))

afterEach(() => cleanup())

function renderChat(overrides: Record<string, unknown> = {}) {
  const handlers = {
    onSend: vi.fn(),
    onAbort: vi.fn(),
    onConfirm: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onSteer: vi.fn(),
  }
  const base = {
    timeline: [] as TimelineRow[],
    isStreaming: true,
    paused: false,
    usage: null,
    pendingPermission: null,
    ...handlers,
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (o: Record<string, unknown> = {}) => (
    <QueryClientProvider client={qc}>
      <FileSelectionContext.Provider
        value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
      >
        <Chat {...base} {...overrides} {...o} />
      </FileSelectionContext.Provider>
    </QueryClientProvider>
  )
  const { rerender } = render(tree())
  return { ...handlers, rerender: (o: Record<string, unknown>) => rerender(tree(o)) }
}

describe('Chat pause/resume/steer controls', () => {
  it('renders a pause button while streaming and not paused', () => {
    const h = renderChat()
    fireEvent.click(screen.getByTestId('pause'))
    expect(h.onPause).toHaveBeenCalledOnce()
  })

  it('renders a resume button when paused', () => {
    const h = renderChat({ paused: true })
    expect(screen.queryByTestId('pause')).toBeNull()
    fireEvent.click(screen.getByTestId('resume'))
    expect(h.onResume).toHaveBeenCalledOnce()
  })

  it('hides pause/resume while idle (not streaming)', () => {
    renderChat({ isStreaming: false })
    expect(screen.queryByTestId('pause')).toBeNull()
    expect(screen.queryByTestId('resume')).toBeNull()
  })

  it('发送失败全文完整可读，且以 alert 角色暴露给读屏', () => {
    const reason =
      '未找到名为「」的 AI 服务。已配置：dead。请检查拼写，或前往「设置 → Provider」添加该服务。'
    renderChat({ isStreaming: false, error: reason })
    const banner = screen.getByTestId('send-error')
    expect(banner.textContent).toContain('添加该服务')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.querySelector('span')?.textContent).toBe(reason)
  })

  it('发送失败时重试按钮与提示同处提示条（不再被挤在单行状态槽）', () => {
    renderChat({ isStreaming: false, error: 'LLM 请求失败', onRetry: vi.fn() })
    const banner = screen.getByTestId('send-error')
    expect(banner.contains(screen.getByTestId('retry'))).toBe(true)
  })

  it('暂停/恢复失败的原因以 alert 角色独占一条提示呈现', () => {
    renderChat({ controlError: '没有可暂停的运行——对话可能已经结束或尚未开始' })
    const banner = screen.getByTestId('control-error')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain('没有可暂停的运行')
    expect(screen.queryByTestId('send-error')).toBeNull()
  })

  it('没有控制失败时不渲染该提示条', () => {
    renderChat({ controlError: null })
    expect(screen.queryByTestId('control-error')).toBeNull()
  })

  it('终止失败的原因以 alert 角色独占一条提示，并自带「重新终止」', () => {
    const h = renderChat({
      isStreaming: false,
      abortError: '终止请求失败：boom。agent 可能仍在后台继续执行工具，请刷新确认后再继续。',
    })
    const banner = screen.getByTestId('abort-error')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain('终止请求失败')
    const retry = screen.getByTestId('abort-retry')
    expect(banner.contains(retry)).toBe(true)
    fireEvent.click(retry)
    expect(h.onAbort).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('send-error')).toBeNull()
  })

  it('终止成功时不渲染该提示条', () => {
    renderChat({ isStreaming: false, abortError: null })
    expect(screen.queryByTestId('abort-error')).toBeNull()
  })

  it('无错误时不渲染提示条', () => {
    renderChat({ isStreaming: false })
    expect(screen.queryByTestId('send-error')).toBeNull()
  })

  it('运行出错且非流式时展示重试按钮并回调 onRetry', () => {
    const onRetry = vi.fn()
    renderChat({ isStreaming: false, error: 'LLM 请求失败', onRetry })
    const btn = screen.getByTestId('retry')
    expect(btn.textContent).toBe('重试')
    fireEvent.click(btn)
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('流式中不展示重试按钮（避免与中止竞争）', () => {
    const onRetry = vi.fn()
    renderChat({ isStreaming: true, error: 'x', onRetry })
    expect(screen.queryByTestId('retry')).toBeNull()
  })

  it('重发在途（retryPending）时重试按钮禁用', () => {
    const onRetry = vi.fn()
    renderChat({ isStreaming: false, error: 'LLM 请求失败', onRetry, retryPending: true })
    const btn = screen.getByTestId('retry') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('流式态「追加指令」按钮注入 steering 文本，不走 onSend', () => {
    const h = renderChat()
    const editor = screen.getByTestId('composer-editor')
    editor.textContent = 'be concise'
    fireEvent.input(editor)
    fireEvent.click(screen.getByTestId('append'))
    expect(h.onSteer).toHaveBeenCalledWith('be concise')
    expect(h.onSend).not.toHaveBeenCalled()
  })

  it('流式态「发送」按钮变「终止」，点击触发 onAbort', () => {
    const h = renderChat()
    const sendBtn = screen.getByTestId('send')
    expect(sendBtn.textContent).toBe('终止')
    fireEvent.click(sendBtn)
    expect(h.onAbort).toHaveBeenCalledOnce()
  })

  it('非流式态「追加指令」按钮禁用，「发送」可点', () => {
    renderChat({ isStreaming: false })
    expect(screen.getByTestId('append')).toBeDisabled()
    expect(screen.getByTestId('send').textContent).toBe('发送')
  })
})

describe('Chat 首条消息在途（creating）', () => {
  it('创建中不展示中止/暂停，也不展示重试', () => {
    renderChat({ isStreaming: false, creating: true, error: 'x', onRetry: vi.fn() })
    expect(screen.queryByTestId('abort')).toBeNull()
    expect(screen.queryByTestId('pause')).toBeNull()
    expect(screen.queryByTestId('retry')).toBeNull()
  })

  it('创建中发送键显示「创建中…」且禁用，追加指令同样禁用', () => {
    renderChat({ isStreaming: false, creating: true })
    const send = screen.getByTestId('send')
    expect(send.textContent).toBe('创建中…')
    expect(send).toBeDisabled()
    expect(screen.getByTestId('append')).toBeDisabled()
  })

  it('创建中回车不会清空输入框（没有可执行的 steer 目标）', () => {
    const h = renderChat({ isStreaming: false, creating: true, onSteer: undefined })
    const editor = screen.getByTestId('composer-editor')
    editor.textContent = '补充：只看 web 目录'
    fireEvent.input(editor)
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(h.onSend).not.toHaveBeenCalled()
    expect(h.onAbort).not.toHaveBeenCalled()
    expect(editor.textContent).toBe('补充：只看 web 目录')
  })
})

describe('Chat permission mode toggle', () => {
  it('默认渲染未勾选的自动授权开关，仅显示中性说明', () => {
    renderChat()
    const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(screen.queryByTestId('permission-mode-warning')).toBeNull()
    expect(screen.getByTestId('permission-mode-hint').textContent).toBe(
      '工具执行前逐个确认（全局默认）',
    )
  })

  it('点击开关切换到 auto：调用 setMode 并显示警示 pill', () => {
    renderChat()
    fireEvent.click(screen.getByTestId('permission-mode-toggle'))
    expect(vi.mocked(permissionAPI.setMode)).toHaveBeenCalledWith('auto', undefined)
    const warn = screen.getByTestId('permission-mode-warning')
    expect(warn.textContent).toContain('自动授权已开启')
    expect(screen.queryByTestId('permission-mode-hint')).toBeNull()
  })

  it('服务端返回 auto（已保存配置）时默认勾选并显示警示 pill', async () => {
    vi.mocked(permissionAPI.getMode).mockResolvedValueOnce({ mode: 'auto' })
    renderChat()
    const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
    await waitFor(() => expect(toggle.checked).toBe(true))
    expect(screen.getByTestId('permission-mode-warning').textContent).toContain('自动授权已开启')
  })
})

describe('Chat 排队计数', () => {
  it('queuedCount > 0 时在 Composer 显示排队中条数', () => {
    renderChat({ queuedCount: 2 })
    expect(screen.getByTestId('queued-count').textContent).toBe('排队中 2 条')
  })

  it('queuedCount 为 0 时不显示排队提示', () => {
    renderChat({ queuedCount: 0 })
    expect(screen.queryByTestId('queued-count')).toBeNull()
  })
})

describe('Chat Plan 模式切换', () => {
  it('无 sessionId 时不显示 Plan 模式开关', () => {
    renderChat()
    expect(screen.queryByTestId('plan-mode-toggle')).toBeNull()
  })

  it('切换 Plan 模式调用 setSessionMode 并显示只读提示', async () => {
    renderChat({ sessionId: 's1' })
    const toggle = screen.getByTestId('plan-mode-toggle') as HTMLInputElement
    await waitFor(() => expect(permissionAPI.getMode).toHaveBeenCalledWith('s1'))
    fireEvent.click(toggle)
    expect(vi.mocked(permissionAPI.setSessionMode)).toHaveBeenCalledWith('plan', 's1')
    await waitFor(() => expect(toggle.checked).toBe(true))
    expect(toggle.parentElement?.textContent).toContain('只读规划')
  })

  it('切换失败时回滚并显示错误', async () => {
    vi.mocked(permissionAPI.setSessionMode).mockRejectedValueOnce(new Error('Plan 写入失败'))
    renderChat({ sessionId: 's1' })
    const toggle = screen.getByTestId('plan-mode-toggle') as HTMLInputElement
    await waitFor(() => expect(permissionAPI.getMode).toHaveBeenCalledWith('s1'))
    fireEvent.click(toggle)
    await waitFor(() =>
      expect(screen.getByTestId('plan-mode-error').textContent).toContain('Plan 写入失败'),
    )
    expect(toggle.checked).toBe(false)
  })

  it('服务端返回 plan 时默认勾选', async () => {
    vi.mocked(permissionAPI.getMode).mockResolvedValueOnce({
      mode: 'default',
      sessionMode: 'plan',
    })
    renderChat({ sessionId: 's1' })
    const toggle = screen.getByTestId('plan-mode-toggle') as HTMLInputElement
    await waitFor(() => expect(toggle.checked).toBe(true))
  })
})

describe('Chat 权限条读取/移除失败', () => {
  it('权限状态读不到时说出来，而不是谎报「工具执行前逐个确认」', async () => {
    vi.mocked(permissionAPI.getMode).mockRejectedValueOnce(new Error('断路器打开'))
    renderChat()

    await waitFor(() => expect(screen.getByTestId('permission-mode-error')).toBeInTheDocument())
    expect(screen.getByTestId('permission-mode-error').textContent).toContain('断路器打开')
    expect(screen.queryByTestId('permission-mode-hint')).toBeNull()
  })

  it('读取失败后点「重试」重新请求，成功即恢复真实状态', async () => {
    vi.mocked(permissionAPI.getMode)
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ mode: 'auto', alwaysAllow: ['bash'] } as never)
    renderChat()
    await waitFor(() => expect(screen.getByTestId('permission-mode-error')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('permission-mode-retry'))

    await waitFor(() => expect(screen.queryByTestId('permission-mode-error')).toBeNull())
    const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
    expect(toggle.checked).toBe(true)
    expect(screen.getByTestId('always-allow-chips').textContent).toContain('bash')
  })

  it('移除白名单失败时给出原因，chips 仍在（不再像死键）', async () => {
    vi.mocked(permissionAPI.getMode).mockResolvedValueOnce({
      mode: 'default',
      alwaysAllow: ['bash'],
    } as never)
    vi.mocked(permissionAPI.removeAlwaysAllow).mockRejectedValueOnce(new Error('服务端拒绝'))
    renderChat({ sessionId: 's1' })
    await waitFor(() => expect(screen.getByTestId('always-allow-chips')).toBeInTheDocument())

    fireEvent.click(screen.getByLabelText('移除 bash 的始终允许'))

    await waitFor(() => expect(screen.getByTestId('always-allow-error')).toBeInTheDocument())
    expect(screen.getByTestId('always-allow-error').textContent).toContain('服务端拒绝')
    expect(screen.getByTestId('always-allow-chips').textContent).toContain('bash')
  })
})

describe('Chat 权限底栏不沿用上一条会话的授权态', () => {
  it('切到读取失败的会话：不留上一条会话的 auto 警示与白名单 chips', async () => {
    vi.mocked(permissionAPI.getMode).mockResolvedValueOnce({
      mode: 'auto',
      alwaysAllow: ['bash'],
    } as never)
    const h = renderChat({ sessionId: 'A' })
    await waitFor(() => expect(screen.getByTestId('permission-mode-warning')).toBeInTheDocument())
    expect(screen.getByTestId('always-allow-chips').textContent).toContain('bash')

    vi.mocked(permissionAPI.getMode).mockRejectedValueOnce(new Error('断路器打开'))
    h.rerender({ sessionId: 'B' })

    await waitFor(() => expect(screen.getByTestId('permission-mode-error')).toBeInTheDocument())
    expect(screen.queryByTestId('permission-mode-warning')).toBeNull()
    expect(screen.queryByTestId('always-allow-chips')).toBeNull()
    const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
    expect(toggle.checked).toBe(false)
  })

  it('上一条会话迟到的读取结果不写进新会话', async () => {
    let resolveA: (v: unknown) => void = () => {}
    vi.mocked(permissionAPI.getMode).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveA = resolve
        }) as never,
    )
    const h = renderChat({ sessionId: 'A' })
    h.rerender({ sessionId: 'B' })
    await waitFor(() => expect(screen.getByTestId('permission-mode-hint')).toBeInTheDocument())

    resolveA({ mode: 'auto', alwaysAllow: ['bash'] })
    await act(async () => {})

    expect(screen.queryByTestId('permission-mode-warning')).toBeNull()
    expect(screen.queryByTestId('always-allow-chips')).toBeNull()
    const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
    expect(toggle.checked).toBe(false)
  })
})

describe('Chat 权限模式切换失败', () => {
  it('切换写入失败时回滚开关并说明原因、给重试', async () => {
    vi.mocked(permissionAPI.setMode).mockRejectedValueOnce(new Error('权限模式写入被拒绝'))
    renderChat()

    fireEvent.click(screen.getByTestId('permission-mode-toggle'))
    await waitFor(() => expect(screen.getByTestId('permission-mode-set-error')).toBeInTheDocument())

    expect(screen.getByTestId('permission-mode-set-error').textContent).toContain(
      '权限模式写入被拒绝',
    )
    await waitFor(() => {
      const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
      expect(toggle.checked).toBe(false)
    })
    expect(screen.queryByTestId('permission-mode-warning')).toBeNull()
  })

  it('切换失败回滚以服务端为准：他页已切 auto 时不得用闭包旧值盖回去', async () => {
    vi.mocked(permissionAPI.setMode).mockRejectedValueOnce(new Error('写入被拒绝'))
    vi.mocked(permissionAPI.getMode)
      .mockResolvedValueOnce({ mode: 'default' } as never)
      .mockResolvedValueOnce({ mode: 'auto' } as never)

    renderChat()
    await waitFor(() => {
      expect((screen.getByTestId('permission-mode-toggle') as HTMLInputElement).checked).toBe(false)
    })

    fireEvent.click(screen.getByTestId('permission-mode-toggle'))
    await waitFor(() => expect(screen.getByTestId('permission-mode-set-error')).toBeInTheDocument())
    await waitFor(() => {
      expect((screen.getByTestId('permission-mode-toggle') as HTMLInputElement).checked).toBe(true)
    })
  })

  it('重试重发目标模式，成功后错误行消失且开关停在目标模式', async () => {
    vi.mocked(permissionAPI.setMode)
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ mode: 'auto' } as never)
    renderChat()

    fireEvent.click(screen.getByTestId('permission-mode-toggle'))
    await waitFor(() => expect(screen.getByTestId('permission-mode-set-retry')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('permission-mode-set-retry'))

    await waitFor(() => expect(screen.queryByTestId('permission-mode-set-error')).toBeNull())
    expect(vi.mocked(permissionAPI.setMode).mock.calls).toEqual([
      ['auto', undefined],
      ['auto', undefined],
    ])
    const toggle = screen.getByTestId('permission-mode-toggle') as HTMLInputElement
    expect(toggle.checked).toBe(true)
  })
})

describe('slash 命令 popover 候选选择', () => {
  const TEST_COMMANDS = [
    { name: 'help', description: 'List available slash commands' },
    { name: 'compact', description: 'Manually trigger context compaction' },
    { name: 'model', description: 'Switch the current session model' },
    { name: 'clear', description: 'Clear session messages' },
    { name: 'config', description: 'View or set configuration' },
  ]

  afterEach(() => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] })
  })

  it('Enter 选择 popover 中高亮（过滤后）的命令，而非全列表同索引项', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/c'
    fireEvent.input(editor)

    const menu = await screen.findByTestId('slash-menu')
    const visibleNames = Array.from(menu.querySelectorAll('button strong')).map(
      (b) => b.textContent,
    )
    const activeName = menu.querySelector('.active strong')?.textContent ?? ''

    expect(visibleNames).not.toContain('/help')
    expect(activeName).not.toBe('/help')

    fireEvent.keyDown(editor, { key: 'Enter' })

    expect(editor.textContent).toContain(activeName.replace('/', ''))
    expect(editor.textContent).not.toMatch(/help/)
  })

  it('ArrowDown 导航后 Enter 选择导航到的项', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/c'
    fireEvent.input(editor)

    const menu = await screen.findByTestId('slash-menu')
    const visibleNames = Array.from(menu.querySelectorAll('button strong')).map(
      (b) => b.textContent,
    )
    expect(visibleNames.length).toBeGreaterThanOrEqual(2)

    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    const secondActive = menu.querySelector('.active strong')?.textContent ?? ''
    expect(secondActive).toBe(visibleNames[1])

    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(editor.textContent).toContain(secondActive.replace('/', ''))
  })

  it('Tab 关闭浮层、不插入候选、按键不被吞（Shift+Tab 同理）', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/c'
    fireEvent.input(editor)
    await screen.findByTestId('slash-menu')

    expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true)
    expect(editor.textContent).toBe('/c')
    expect(screen.queryByTestId('slash-menu')).toBeNull()

    editor.textContent = '/c'
    fireEvent.input(editor)
    await screen.findByTestId('slash-menu')

    expect(fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true })).toBe(true)
    expect(editor.textContent).toBe('/c')
  })
})

describe('composer 浮层无候选时不吞按键', () => {
  it('未匹配的斜杠命令（浮层无候选、未渲染菜单）时 Enter 仍然发送', () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({
      commands: [{ name: 'help', description: 'List available slash commands' }],
    })
    const h = renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/nosuchcmd'
    fireEvent.input(editor)
    expect(screen.queryByTestId('slash-menu')).toBeNull()

    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(h.onSend).toHaveBeenCalledOnce()
    expect(h.onSend.mock.calls[0]?.[0]?.text).toContain('/nosuchcmd')
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] })
  })

  it('斜杠命令列表尚未加载（候选为空）时 Enter 仍然发送', () => {
    vi.mocked(commandsAPI.list).mockReturnValue(new Promise(() => {}))
    const h = renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/h'
    fireEvent.input(editor)
    expect(screen.queryByTestId('slash-menu')).toBeNull()

    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(h.onSend).toHaveBeenCalledOnce()
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] })
  })

  it('浮层有候选时 Enter 仍插入候选而不是发送', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({
      commands: [
        { name: 'clear', description: 'Clear session messages' },
        { name: 'config', description: 'View or set configuration' },
      ],
    })
    const h = renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/c'
    fireEvent.input(editor)
    await screen.findByTestId('slash-menu')

    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(h.onSend).not.toHaveBeenCalled()
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] })
  })
})

describe('slash 子命令补全 popover', () => {
  const TEST_COMMANDS_WITH_SUBS = [
    { name: 'help', description: 'List available slash commands' },
    { name: 'compact', description: 'Manually trigger context compaction' },
    {
      name: 'workflow',
      description: 'Manage and run workflows',
      argsHint: '[list|run|show|create|edit] [name] [args]',
      subcommands: [
        { name: 'list', description: 'List available workflows' },
        { name: 'run', description: 'Run a workflow', usage: '<name> [args]' },
        { name: 'show', description: 'Show workflow source', usage: '<name>' },
        {
          name: 'create',
          description: 'Create a workflow from file',
          usage: '<name> --file <path>',
        },
        { name: 'edit', description: 'Edit workflow source', usage: '<name>' },
      ],
    },
  ]

  afterEach(() => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] })
  })

  it('输入 /workflow 后显示子命令 popover', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS_WITH_SUBS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow '
    fireEvent.input(editor)

    const menu = await screen.findByTestId('subcommand-menu')
    const items = Array.from(menu.querySelectorAll('button strong')).map((b) => b.textContent)
    expect(items).toContain('/workflow list')
    expect(items).toContain('/workflow run')
    expect(items).toContain('/workflow show')
  })

  it('输入 /workflow r 过滤出 run 子命令', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS_WITH_SUBS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow r'
    fireEvent.input(editor)

    const menu = await screen.findByTestId('subcommand-menu')
    const items = Array.from(menu.querySelectorAll('button strong')).map((b) => b.textContent)
    expect(items).toEqual(['/workflow run'])
  })

  it('Enter 选中子命令后插入 /workflow run ', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS_WITH_SUBS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow '
    fireEvent.input(editor)

    await screen.findByTestId('subcommand-menu')
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    fireEvent.keyDown(editor, { key: 'Enter' })

    expect(editor.textContent).toContain('workflow run')
  })

  it('无 subcommands 的命令不触发子命令 popover', async () => {
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: TEST_COMMANDS_WITH_SUBS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/help '
    fireEvent.input(editor)

    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('subcommand-menu')).toBeNull()
  })
})

describe('workflow run 补全 popover', () => {
  const TEST_WORKFLOWS = [
    {
      name: 'security-audit',
      description: '安全审计',
      argsHint: '[扫描目标]',
      phases: ['scan', 'verify', 'report'],
      source: 'builtin' as const,
    },
    {
      name: 'code-review',
      description: '代码审查',
      argsHint: '[目标]',
      phases: ['review'],
      source: 'builtin' as const,
    },
    {
      name: 'migration-check',
      description: '迁移检查',
      source: 'builtin' as const,
    },
  ]

  afterEach(() => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: [] })
  })

  it('输入 /workflow run 后显示 workflow 补全 popover', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: TEST_WORKFLOWS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow run '
    fireEvent.input(editor)

    const menu = await screen.findByTestId('workflow-menu')
    const names = Array.from(menu.querySelectorAll('button strong')).map((b) => b.textContent)
    expect(names).toContain('security-audit')
    expect(names).toContain('code-review')
    expect(names).toContain('migration-check')

    const texts = Array.from(menu.querySelectorAll('button')).map((b) => b.textContent ?? '')
    expect(texts.some((t) => t.includes('扫描目标'))).toBe(true)
    expect(texts.some((t) => t.includes('[目标]'))).toBe(true)
  })

  it('输入查询后 Enter 选择高亮的工作流名称', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: TEST_WORKFLOWS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow run sec'
    fireEvent.input(editor)

    const menu = await screen.findByTestId('workflow-menu')
    const activeName = menu.querySelector('.active strong')?.textContent ?? ''
    expect(activeName).toBe('security-audit')

    fireEvent.keyDown(editor, { key: 'Enter' })

    expect(editor.textContent).toMatch(/security-audit/)
    expect(editor.textContent).toMatch(/\/workflow\s+run/)
  })

  it('ArrowDown 导航后 Enter 选择导航到的工作流', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: TEST_WORKFLOWS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow run '
    fireEvent.input(editor)

    const menu = await screen.findByTestId('workflow-menu')
    const names = Array.from(menu.querySelectorAll('button strong')).map((b) => b.textContent)
    expect(names.length).toBeGreaterThanOrEqual(2)

    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    const secondActive = menu.querySelector('.active strong')?.textContent ?? ''
    expect(secondActive).toBe(names[1])

    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(editor.textContent).toContain(secondActive ?? '')
  })

  it('/workflow show/edit 子命令也触发补全', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: TEST_WORKFLOWS })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow show '
    fireEvent.input(editor)
    expect(await screen.findByTestId('workflow-menu')).toBeTruthy()

    editor.textContent = '/workflow show code-review '
    fireEvent.input(editor)
    expect(screen.queryByTestId('workflow-menu')).toBeNull()
  })

  it('项目工作流同名覆盖内置时展示「覆盖内置」徽标', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({
      workflows: [
        ...TEST_WORKFLOWS,
        {
          name: 'security-audit',
          description: 'custom override',
          source: 'project' as const,
          overrides: 'builtin' as const,
        },
      ],
    })
    renderChat({ isStreaming: false })
    const editor = screen.getByTestId('composer-editor')

    editor.textContent = '/workflow run '
    fireEvent.input(editor)

    const menu = await screen.findByTestId('workflow-menu')
    const texts = Array.from(menu.querySelectorAll('button')).map((b) => b.textContent ?? '')
    expect(texts.some((t) => t.includes('覆盖内置'))).toBe(true)
  })
})

describe('Chat view modes', () => {
  const oneRow = (text: string): TimelineRow[] => [
    {
      kind: 'message',
      message: {
        id: 'm1',
        sessionId: 's',
        role: 'assistant',
        content: [{ _tag: 'text', text }],
        tokenCount: 0,
        createdAt: 1,
      },
      ts: 1,
    },
  ]

  it('默认聊天模式，可切换到表格', () => {
    renderChat({ timeline: oneRow('hi') })
    expect(screen.getByTestId('view-chat').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTestId('table-view')).toBeNull()
    fireEvent.click(screen.getByTestId('view-table'))
    expect(screen.getByTestId('view-table').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('table-view')).toBeTruthy()
  })

  it('表格视图下时间线为空时仍渲染历史失败态与重试', () => {
    const onRetry = vi.fn()
    renderChat({
      timeline: [],
      emptyState: <ChatHistoryError message="数据库被占用" onRetry={onRetry} />,
    })

    fireEvent.click(screen.getByTestId('view-table'))
    expect(screen.queryByTestId('table-view')).toBeNull()

    const failure = screen.getByTestId('chat-history-error')
    expect(failure.textContent).toContain('数据库被占用')
    fireEvent.click(screen.getByTestId('chat-history-retry'))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('表格视图下有行时仍渲染表格（失败态不能顶掉正常内容）', () => {
    renderChat({
      timeline: oneRow('hi'),
      emptyState: <ChatHistoryError message="x" onRetry={vi.fn()} />,
    })
    fireEvent.click(screen.getByTestId('view-table'))
    expect(screen.getByTestId('table-view')).toBeTruthy()
    expect(screen.queryByTestId('chat-history-error')).toBeNull()
  })

  it('聊天/表格/原始 JSON 三态互斥切换', () => {
    renderChat()
    expect(screen.getByTestId('view-chat').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('view-table').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByTestId('view-json').getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(screen.getByTestId('view-json'))
    expect(screen.getByTestId('view-json').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('view-chat').getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(screen.getByTestId('view-table'))
    expect(screen.getByTestId('view-table').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('view-json').getAttribute('aria-pressed')).toBe('false')
  })

  it('原始 JSON 视图露出空壳消息的 JSON', () => {
    const timeline: TimelineRow[] = [
      {
        kind: 'message',
        message: {
          id: 'empty',
          sessionId: 's',
          role: 'assistant',
          content: [],
          tokenCount: 0,
          createdAt: 1,
        },
        ts: 1,
      },
    ]
    renderChat({ timeline })
    expect(screen.getByTestId('stream').textContent).not.toContain('"role"')
    fireEvent.click(screen.getByTestId('view-json'))
    expect(screen.getByTestId('stream').textContent).toContain('"role"')
  })
})

describe('Chat 消息流自动滚动', () => {
  const streamRow = (text: string): TimelineRow[] => [
    {
      kind: 'message',
      message: {
        id: 'a1',
        sessionId: 's',
        role: 'assistant',
        content: [{ _tag: 'text', text }],
        tokenCount: 0,
        createdAt: 1,
      },
      ts: 1,
    },
  ]

  it('贴底时内容增长即跟随（流式增量不改行数）', () => {
    const spy = vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(() => {})
    const { rerender } = renderChat({ timeline: streamRow('第一段') })
    spy.mockClear()
    rerender({ timeline: streamRow('第一段 + 流式新增的正文') })
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('用户上滚后给出「回到底部」入口，且内容增长不再把视图拽回底部', () => {
    const spy = vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(() => {})
    const { rerender } = renderChat({ timeline: streamRow('第一段') })
    expect(screen.queryByTestId('jump-to-bottom')).toBeNull()

    fireEvent.wheel(screen.getByTestId('stream'), { deltaY: -500 })
    const jump = screen.getByTestId('jump-to-bottom')
    spy.mockClear()
    rerender({ timeline: streamRow('第一段 + 继续增长的正文') })
    expect(spy).not.toHaveBeenCalled()

    fireEvent.click(jump)
    expect(screen.queryByTestId('jump-to-bottom')).toBeNull()
    spy.mockRestore()
  })
})

describe('Chat 空状态欢迎区', () => {
  function renderWelcomeChat(timeline: TimelineRow[] = []) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={qc}>
        <FileReferenceProvider>
          <FileSelectionContext.Provider
            value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
          >
            <Chat
              timeline={timeline}
              isStreaming={false}
              usage={null}
              pendingPermission={null}
              onSend={vi.fn()}
              onAbort={vi.fn()}
              onConfirm={vi.fn()}
              emptyState={<ChatWelcome />}
            />
          </FileSelectionContext.Provider>
        </FileReferenceProvider>
      </QueryClientProvider>,
    )
  }

  it('空会话时渲染欢迎区与示例卡片、能力提示', () => {
    renderWelcomeChat()
    expect(screen.getByTestId('chat-welcome')).toBeTruthy()
    expect(screen.getAllByTestId('welcome-card').length).toBe(EXAMPLE_TASKS.length)
    expect(screen.getByText('输入 / 查看命令，@ 引用文件')).toBeTruthy()
  })

  it('时间线有消息时不渲染欢迎区', () => {
    const timeline: TimelineRow[] = [
      {
        kind: 'message',
        message: {
          id: 'm1',
          sessionId: 's',
          role: 'user',
          content: [{ _tag: 'text', text: 'hi' }],
          tokenCount: 0,
          createdAt: 1,
        },
        ts: 1,
      },
    ]
    renderWelcomeChat(timeline)
    expect(screen.queryByTestId('chat-welcome')).toBeNull()
    expect(screen.queryByTestId('welcome-card')).toBeNull()
  })

  it('点击示例卡片把示例文本填入 composer 并聚焦', () => {
    renderWelcomeChat()
    fireEvent.click(screen.getAllByTestId('welcome-card')[0] as HTMLElement)

    const editor = screen.getByTestId('composer-editor')
    expect(editor.textContent).toContain(EXAMPLE_TASKS[0]?.prompt ?? '')
    expect(document.activeElement).toBe(editor)
  })
})
