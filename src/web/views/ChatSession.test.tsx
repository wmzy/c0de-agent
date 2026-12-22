import { createRoutes, MemoryRouter, TypedLink, useMatched, View } from '@native-router/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftStorageKey } from '@/composer/draft.js'
import { ConfigProvider } from '@/contexts/ConfigContext.js'
import { FileSelectionContext } from '@/contexts/FileSelectionContext.js'
import { failedSendReason } from '@/hooks/failedSendReason.js'
import type { AppPaths } from '@/routes.js'
import { sessionAPI } from '@/services/session.js'
import { storageGet, storageSet } from '@/utils/storage.js'
import { ChatSession } from '@/views/ChatSession.js'

let currentUi: ReactNode = null
function TestView() {
  return currentUi
}
const testRoutes = createRoutes({
  children: [
    { path: '/projects/:projectId', component: () => TestView },
    { path: '/projects/:projectId/sessions/:sessionId', component: () => TestView },
  ],
})

const mockUseMessages = vi.fn()
vi.mock('@/hooks/useSession.js', () => ({
  useMessages: () => mockUseMessages(),
  invalidateSessionLists: () => Promise.resolve(),
}))

const mockUseChatState = {
  messages: [],
  isStreaming: false,
  error: null,
  usage: null,
  pendingPermission: null,
  pendingAsk: null,
  queuedCount: 0,
  permissionTimeout: null,
  subagents: [],
  workflowProgress: null,
  attachedRun: false,
  attachError: null as string | null,
  runPaused: false,
  runPauseReason: null as string | null,
  interrupted: false,
  pendingTrust: null,
  lastFailure: { current: { reason: null as string | null, gate: null as null | 'trust' } },
  sendMessage: vi.fn().mockResolvedValue(true),
  abort: vi.fn(),
  confirm: vi.fn(),
  steer: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  clearRunPaused: vi.fn(() => {
    mockUseChatState.runPaused = false
    mockUseChatState.runPauseReason = null
  }),
  reopenPermission: vi.fn(),
  denyTimedOutPermission: vi.fn(),
  attach: vi.fn().mockResolvedValue(undefined),
  retryAttach: vi.fn(),
  resetPaused: vi.fn(),
  trustAndRetry: vi.fn(),
  clearError: vi.fn(),
  clearInterrupted: vi.fn(),
}
vi.mock('@/hooks/useChat.js', () => ({ useChat: () => mockUseChatState }))

const mockAgentResume = vi.hoisted(() => vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)))
vi.mock('@/hooks/useAgent.js', () => ({
  useAgent: () => ({
    pause: vi.fn(),
    resume: mockAgentResume,
    resetPaused: vi.fn(),
    paused: false,
    busy: false,
    error: null,
  }),
}))

const mockUseShake = {
  shakeContextValue: {},
  shakeMode: false,
  handleShakeOpen: vi.fn(),
  shakeToggle: vi.fn(),
  shakeRegions: [] as unknown[],
  shakeSelected: new Set<string>(),
  exitShakeMode: vi.fn(),
  shakePending: false,
  shakeMutation: { isPending: false, mutate: vi.fn() },
}
vi.mock('@/hooks/useShake.js', () => ({ useShake: () => mockUseShake }))

vi.mock('@/hooks/useRetryResume.js', () => ({
  useRetryResume: () => ({ handleResume: vi.fn(), handleRetryLast: vi.fn(), resendPending: false }),
}))

vi.mock('@/hooks/useComposerDefaults.js', () => ({
  useComposerDefaults: () => ({
    selection: { provider: '', model: '' },
    setSelection: vi.fn(),
    enabledTools: null,
    setEnabledTools: vi.fn(),
    agentName: 'default',
    setAgentName: vi.fn(),
  }),
}))

vi.mock('@/services/session.js', () => {
  const sessionAPI = {
    get: vi.fn().mockResolvedValue({ id: 's1', projectId: 'p1', metadata: {} }),
    messages: vi.fn(),
    search: vi.fn(),
    llmDetails: vi.fn().mockResolvedValue([]),
    purgeEmpty: vi.fn(),
    exportSession: vi.fn(),
    branches: vi.fn().mockResolvedValue([]),
    rebind: vi.fn(),
    status: vi.fn().mockResolvedValue({ _tag: 'idle' }),
    pendingPermission: vi.fn().mockResolvedValue({ pending: null }),
    abort: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    steer: vi.fn(),
    open: vi.fn().mockResolvedValue(undefined),
    todo: vi.fn().mockResolvedValue([]),
    llmSummary: vi.fn().mockResolvedValue([]),
  }
  return {
    sessionAPI,
    sessionMetaKey: (id: string) => ['session', id, 'meta'],
    llmDetailsKey: (id: string) => ['session', id, 'llm-details'],
    sessionTreeKey: () => ['sessions', 'tree'],
    sessionArchivesPrefix: (id: string) => ['session', id, 'archives'],
    sessionArchivesKey: (id: string, q: string) => ['session', id, 'archives', q],
    sessionMetaQueryOptions: (id: string) => ({
      queryKey: ['session', id, 'meta'],
      queryFn: () => sessionAPI.get(id),
    }),
    llmDetailsQueryOptions: (id: string) => ({
      queryKey: ['session', id, 'llm-details'],
      queryFn: () => sessionAPI.llmDetails(id),
    }),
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
  }
})

vi.mock('@/services/agent.js', () => {
  const agentAPI = {
    listAgents: vi.fn().mockResolvedValue({ agents: [] }),
    activeSubagents: vi.fn().mockResolvedValue({ active: [] }),
  }
  return {
    agentAPI,
    agentsQueryOptions: () => ({
      queryKey: ['agents'],
      queryFn: () => agentAPI.listAgents(),
    }),
    agentsKey: () => ['agents'],
  }
})

vi.mock('@/services/provider.js', () => {
  const providerAPI = {
    capabilities: vi.fn().mockResolvedValue({ supportsVision: true }),
    list: vi.fn().mockResolvedValue({ providers: [], defaultProvider: '' }),
  }
  return {
    providerAPI,
    providersQueryOptions: (projectId?: string) => ({
      queryKey: ['providers', projectId],
      queryFn: () => providerAPI.list(projectId),
    }),
    capabilitiesKey: (projectId: string | undefined, provider: string, model: string) => [
      'capabilities',
      projectId,
      provider,
      model,
    ],
  }
})

vi.mock('@/services/commands.js', () => ({
  commandsAPI: { list: vi.fn().mockResolvedValue({ commands: [] }) },
  commandsRootKey: () => ['commands'],
}))

vi.mock('@/services/config.js', () => ({
  configAPI: {
    get: vi
      .fn()
      .mockResolvedValue({ config: { providers: [{ name: 'mock' }] }, warnings: [], scopes: {} }),
  },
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
    setMode: vi.fn(),
    removeAlwaysAllow: vi.fn(),
  },
  broadcastModeChange: vi.fn(),
  subscribeModeChange: vi.fn(() => () => {}),
}))

const refetch = vi.fn().mockResolvedValue({ data: [] })

async function renderSession(ui: ReactNode = <ChatSession projectId="p1" sessionId="s1" />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  currentUi = ui
  const view = render(
    <MemoryRouter routes={testRoutes} initialEntries={['/projects/p1/sessions/s1']}>
      <QueryClientProvider client={qc}>
        <ConfigProvider>
          <FileSelectionContext.Provider
            value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
          >
            <View />
          </FileSelectionContext.Provider>
        </ConfigProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
  await act(async () => {})
  return view
}

function seededMessages() {
  return [{ id: 'm1', role: 'user', content: [], createdAt: 1 }]
}

function stubMessages(data: unknown[]) {
  mockUseMessages.mockReturnValue({ data, isLoading: false, isError: false, error: null, refetch })
}

function SessionFromRoute() {
  const { params } = useMatched()
  return <ChatSession projectId={params.projectId ?? 'p1'} sessionId={params.sessionId ?? 's1'} />
}

function sessionSwitchingUi() {
  return (
    <>
      <SessionFromRoute />
      <TypedLink<AppPaths>
        to="/projects/:projectId/sessions/:sessionId"
        params={{ projectId: 'p1', sessionId: 's2' }}
        data-testid="to-s2"
      >
        切会话
      </TypedLink>
    </>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ChatSession — 历史消息加载失败', () => {
  it('加载失败时显示错误与重试按钮，不退化成欢迎页', async () => {
    mockUseMessages.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: { message: '数据库被占用，请稍后重试' },
      refetch,
    })
    await renderSession()

    await waitFor(() => {
      expect(screen.getByTestId('chat-history-error')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('chat-welcome')).toBeNull()
    expect(screen.getByTestId('chat-history-error').textContent).toContain('数据库被占用')
    expect(screen.getByTestId('chat-history-retry')).toBeInTheDocument()
  })

  it('点击重试触发 refetch', async () => {
    mockUseMessages.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: { message: '加载失败' },
      refetch,
    })
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('chat-history-retry')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('chat-history-retry'))
    expect(refetch).toHaveBeenCalled()
  })

  it('历史加载成功但为空时显示欢迎页（正常空会话）', async () => {
    stubMessages([])
    await renderSession()
    await waitFor(() => {
      expect(screen.getByTestId('chat-welcome')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('chat-history-error')).toBeNull()
  })
})

describe('ChatSession — 调用明细（llm-details）读取失败', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
  })

  it('失败时说明原因并给重试，不把「读不到」渲染成「没有调用」', async () => {
    vi.mocked(sessionAPI.llmDetails).mockRejectedValue({ message: '调用明细表暂不可用' })
    await renderSession()

    await waitFor(() => expect(screen.getByTestId('llm-details-error')).toBeInTheDocument())
    expect(screen.getByTestId('llm-details-error').textContent).toContain('调用明细表暂不可用')
    expect(screen.getByTestId('llm-details-error').textContent).toContain('不是本次会话没有调用')
    expect(screen.getByTestId('llm-details-retry')).toBeInTheDocument()
  })

  it('点击重试重新拉取调用明细', async () => {
    vi.mocked(sessionAPI.llmDetails).mockRejectedValue({ message: '调用明细表暂不可用' })
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('llm-details-retry')).toBeInTheDocument())
    expect(sessionAPI.llmDetails).toHaveBeenCalledTimes(1)

    vi.mocked(sessionAPI.llmDetails).mockResolvedValue([])
    fireEvent.click(screen.getByTestId('llm-details-retry'))

    await waitFor(() => expect(sessionAPI.llmDetails).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByTestId('llm-details-error')).toBeNull())
  })

  it('读取成功时不渲染该失败行', async () => {
    vi.mocked(sessionAPI.llmDetails).mockResolvedValue([])
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('composer-editor')).toBeInTheDocument())
    expect(screen.queryByTestId('llm-details-error')).toBeNull()
  })
})

describe('ChatSession — 首条消息失败的空会话治理', () => {
  async function sendFirstMessage() {
    const editor = screen.getByTestId('composer-editor')
    editor.textContent = '第一条消息'
    fireEvent.input(editor)
    fireEvent.keyDown(editor, { key: 'Enter' })
  }

  beforeEach(() => {
    stubMessages([])
    vi.mocked(sessionAPI.messages).mockResolvedValue([])
    mockUseChatState.sendMessage.mockResolvedValue(false)
    mockUseChatState.lastFailure.current = { reason: null, gate: null }
  })

  it('失败等待用户决策（未信任项目）时不清空会话——弹窗必须留在原地', async () => {
    mockUseChatState.lastFailure.current = {
      reason: '项目「p1」的项目配置（.c0de/config.json）包含需要你确认的风险项',
      gate: 'trust',
    }
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('composer-editor')).toBeInTheDocument())

    await sendFirstMessage()

    await waitFor(() => expect(mockUseChatState.sendMessage).toHaveBeenCalled())
    expect(sessionAPI.purgeEmpty).not.toHaveBeenCalled()
  })

  it('普通首条失败仍清空会话，并把服务端原因（而非兜底文案）带回草稿页', async () => {
    mockUseChatState.lastFailure.current = {
      reason: '未找到名为「prov-x」的 AI 服务。已配置：mock。',
      gate: null,
    }
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('composer-editor')).toBeInTheDocument())

    await sendFirstMessage()

    await waitFor(() => expect(sessionAPI.purgeEmpty).toHaveBeenCalled())
    expect(failedSendReason.take('p1')?.reason).toBe(
      '未找到名为「prov-x」的 AI 服务。已配置：mock。',
    )
  })

  it('首条失败清空会话后，会话草稿键随之清退（还原分支落回的快照不滞留）', async () => {
    mockUseChatState.lastFailure.current = { reason: '与服务的连接中断，消息未发出。', gate: null }
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('composer-editor')).toBeInTheDocument())
    storageSet(
      draftStorageKey('s:s1'),
      JSON.stringify({
        prompt: [{ type: 'text', start: 0, end: 5, content: '第一条消息' }],
        images: [],
      }),
    )

    await sendFirstMessage()

    await waitFor(() => expect(sessionAPI.purgeEmpty).toHaveBeenCalled())
    await waitFor(() => {
      expect(storageGet(draftStorageKey('s:s1'))).toBeNull()
    })
  })
})

describe('ChatSession — 孤儿会话归属', () => {
  it('归属失败时给出后端原因，按钮恢复可点', async () => {
    vi.mocked(sessionAPI.get).mockResolvedValue({
      id: 's1',
      projectId: null,
      metadata: {},
    } as unknown as Awaited<ReturnType<typeof sessionAPI.get>>)
    vi.mocked(sessionAPI.rebind).mockRejectedValue(new Error('项目已被删除'))
    stubMessages([])
    await renderSession()

    const btn = await screen.findByRole('button', { name: '归属到当前项目' })
    fireEvent.click(btn)

    const err = await screen.findByTestId('orphan-rebind-error')
    expect(err.getAttribute('role')).toBe('alert')
    expect(err.textContent).toContain('项目已被删除')
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByTestId('orphan-session-banner')).toBeTruthy()
  })

  it('从孤儿会话切到正常会话后，横幅不再跟过来', async () => {
    vi.mocked(sessionAPI.get).mockImplementation(
      async (id: string) =>
        ({ id, projectId: id === 's1' ? null : 'p1', metadata: {} }) as Awaited<
          ReturnType<typeof sessionAPI.get>
        >,
    )
    stubMessages([])
    await renderSession(sessionSwitchingUi())
    await screen.findByTestId('orphan-session-banner')

    fireEvent.click(screen.getByTestId('to-s2'))

    await waitFor(() => expect(sessionAPI.get).toHaveBeenCalledWith('s2'))
    await waitFor(() => expect(screen.queryByTestId('orphan-session-banner')).toBeNull())
  })

  it('归属成功后退掉错误并收起横幅', async () => {
    vi.mocked(sessionAPI.get).mockResolvedValue({
      id: 's1',
      projectId: null,
      metadata: {},
    } as unknown as Awaited<ReturnType<typeof sessionAPI.get>>)
    vi.mocked(sessionAPI.rebind)
      .mockRejectedValueOnce(new Error('服务重启中'))
      .mockResolvedValue(undefined as unknown as Awaited<ReturnType<typeof sessionAPI.rebind>>)
    stubMessages([])
    await renderSession()

    const btn = await screen.findByRole('button', { name: '归属到当前项目' })
    fireEvent.click(btn)
    await screen.findByTestId('orphan-rebind-error')

    fireEvent.click(btn)
    await waitFor(() => expect(screen.queryByTestId('orphan-rebind-error')).toBeNull())
  })
})

describe('ChatSession — 导出反馈闭环', () => {
  it('导出失败时显示原因，按钮恢复可点', async () => {
    let rejectExport: (err: Error) => void = () => {}
    vi.mocked(sessionAPI.exportSession).mockReturnValue(
      new Promise((_, reject) => {
        rejectExport = reject
      }),
    )
    stubMessages([])
    await renderSession()

    const btn = await screen.findByTestId('export-button')
    fireEvent.click(btn)
    const strip = await screen.findByTestId('export-strip-snapshots')
    fireEvent.click(strip)
    await waitFor(() => expect((strip as HTMLButtonElement).disabled).toBe(true))
    fireEvent.click(strip)
    expect(sessionAPI.exportSession).toHaveBeenCalledTimes(1)

    await act(async () => {
      rejectExport(new Error('数据库被占用'))
    })

    const err = await screen.findByTestId('export-dialog-error')
    expect(err.getAttribute('role')).toBe('alert')
    expect(err.textContent).toContain('数据库被占用')
    await waitFor(() => expect((strip as HTMLButtonElement).disabled).toBe(false))
  })

  it('导出失败后重试成功，错误条消失', async () => {
    vi.mocked(sessionAPI.exportSession)
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({
        version: 1,
        session: { title: 's' },
        messages: [],
      } as unknown as Awaited<ReturnType<typeof sessionAPI.exportSession>>)
    stubMessages([])
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await renderSession()

    fireEvent.click(await screen.findByTestId('export-button'))
    fireEvent.click(await screen.findByTestId('export-strip-snapshots'))
    await screen.findByTestId('export-dialog-error')

    fireEvent.click(await screen.findByTestId('export-strip-snapshots'))
    await waitFor(() => expect(screen.queryByTestId('export-dialog')).toBeNull())
    expect(sessionAPI.exportSession).toHaveBeenCalledTimes(2)
  })

  it('导出弹窗把快照策略做成两个具名按钮，默认项不含快照', async () => {
    stubMessages([])
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.mocked(sessionAPI.exportSession).mockResolvedValue({
      version: 1,
      session: { title: 's' },
      messages: [],
    } as unknown as Awaited<ReturnType<typeof sessionAPI.exportSession>>)
    await renderSession()

    fireEvent.click(await screen.findByTestId('export-button'))
    await waitFor(() =>
      expect((screen.getByTestId('export-strip-snapshots') as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByTestId('export-include-snapshots'))
    await waitFor(() =>
      expect(sessionAPI.exportSession).toHaveBeenCalledWith('s1', { includeSnapshots: true }),
    )
  })

  it('有派生分支时在同一个弹窗里说明，不再追弹第二个原生 confirm', async () => {
    vi.mocked(sessionAPI.branches).mockResolvedValue([
      { id: 'b1', projectId: 'p1', title: '子会话' },
    ] as unknown as Awaited<ReturnType<typeof sessionAPI.branches>>)
    stubMessages([])
    await renderSession()

    fireEvent.click(await screen.findByTestId('export-button'))
    await waitFor(() =>
      expect(screen.getByTestId('export-dialog').textContent).toContain('1 个派生分支'),
    )
    expect(sessionAPI.exportSession).not.toHaveBeenCalled()
  })

  it('派生分支数量读取失败：不谎报「内容完整」，给出原因与重试并放行导出', async () => {
    vi.mocked(sessionAPI.branches).mockRejectedValue(new Error('连接超时'))
    stubMessages([])
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.mocked(sessionAPI.exportSession).mockResolvedValue({
      version: 1,
      session: { title: 's' },
      messages: [],
    } as unknown as Awaited<ReturnType<typeof sessionAPI.exportSession>>)
    await renderSession()

    fireEvent.click(await screen.findByTestId('export-button'))
    const note = await screen.findByTestId('export-branch-note')
    await waitFor(() => expect(note.textContent).toContain('无法确认派生分支数量'))
    expect(note.textContent).toContain('连接超时')
    expect(note.textContent).not.toContain('导出内容：本会话的全部消息与归档')

    const strip = screen.getByTestId('export-strip-snapshots') as HTMLButtonElement
    await waitFor(() => expect(strip.disabled).toBe(false))

    vi.mocked(sessionAPI.branches).mockResolvedValue(
      [] as unknown as Awaited<ReturnType<typeof sessionAPI.branches>>,
    )
    fireEvent.click(screen.getByTestId('export-branch-retry'))
    await waitFor(() =>
      expect(screen.getByTestId('export-branch-note').textContent).toContain(
        '导出内容：本会话的全部消息与归档',
      ),
    )
  })
})

describe('ChatSession — 导出弹窗与归档面板的会话作用域', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
    vi.mocked(sessionAPI.branches).mockResolvedValue([
      { id: 'b1' },
      { id: 'b2' },
    ] as unknown as Awaited<ReturnType<typeof sessionAPI.branches>>)
  })

  it('切会话关掉导出弹窗：A 的分支结论不得留给 B', async () => {
    await renderSession(sessionSwitchingUi())
    fireEvent.click(await screen.findByTestId('export-button'))
    await waitFor(() =>
      expect(screen.getByTestId('export-branch-note').textContent).toContain('2 个派生分支'),
    )

    fireEvent.click(screen.getByTestId('to-s2'))
    await waitFor(() => expect(screen.queryByTestId('export-dialog')).toBeNull())
  })

  it('切会话关掉归档面板', async () => {
    await renderSession(sessionSwitchingUi())
    fireEvent.click(await screen.findByTestId('archive-button'))
    await screen.findByTestId('archive-panel')

    fireEvent.click(screen.getByTestId('to-s2'))
    await waitFor(() => expect(screen.queryByTestId('archive-panel')).toBeNull())
  })

  it('上一条会话迟到的分支数不写进新会话', async () => {
    type Branches = Awaited<ReturnType<typeof sessionAPI.branches>>
    let resolveS1: ((v: Branches) => void) | null = null
    vi.mocked(sessionAPI.branches).mockImplementation((id: string) =>
      id === 's1'
        ? new Promise<Branches>((resolve) => {
            resolveS1 = resolve
          })
        : Promise.resolve([] as unknown as Branches),
    )
    await renderSession(sessionSwitchingUi())

    fireEvent.click(await screen.findByTestId('export-button'))
    await waitFor(() =>
      expect(screen.getByTestId('export-branch-note').textContent).toContain('正在检查派生分支'),
    )

    fireEvent.click(screen.getByTestId('to-s2'))
    await waitFor(() => expect(screen.queryByTestId('export-dialog')).toBeNull())
    fireEvent.click(await screen.findByTestId('export-button'))
    await waitFor(() =>
      expect(screen.getByTestId('export-branch-note').textContent).toContain(
        '导出内容：本会话的全部消息与归档',
      ),
    )

    await act(async () => {
      resolveS1?.([{ id: 'b1' }, { id: 'b2' }] as unknown as Branches)
      await Promise.resolve()
    })
    expect(screen.getByTestId('export-branch-note').textContent).toContain(
      '导出内容：本会话的全部消息与归档',
    )
  })

  it('导出在飞时切会话：不把「导出中…」与失败原因落到新会话', async () => {
    let rejectExport: (err: Error) => void = () => {}
    vi.mocked(sessionAPI.exportSession).mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectExport = reject
      }),
    )
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await renderSession(sessionSwitchingUi())

    fireEvent.click(await screen.findByTestId('export-button'))
    fireEvent.click(await screen.findByTestId('export-strip-snapshots'))
    await waitFor(() =>
      expect((screen.getByTestId('export-strip-snapshots') as HTMLButtonElement).textContent).toBe(
        '导出中…',
      ),
    )

    fireEvent.click(screen.getByTestId('to-s2'))
    await act(async () => {
      rejectExport(new Error('数据库被占用'))
      await Promise.resolve()
    })

    expect(screen.queryByTestId('export-dialog')).toBeNull()
    expect(screen.queryByTestId('export-dialog-error')).toBeNull()
  })
})

describe('ChatSession — 冷启动状态检查失败', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
  })

  it('检查失败时说明原因，不静默当作正常结束', async () => {
    vi.mocked(sessionAPI.status).mockRejectedValueOnce({ message: '数据库被占用' })
    await renderSession()

    await waitFor(() => expect(screen.getByTestId('cold-start-error')).toBeInTheDocument())
    expect(screen.getByTestId('cold-start-error').textContent).toContain('数据库被占用')
    expect(screen.queryByTestId('interrupt-banner')).toBeNull()
  })

  it('点击「重新检查」后拿到 interrupted 并显示恢复入口，告警消失', async () => {
    vi.mocked(sessionAPI.status).mockRejectedValueOnce({ message: '数据库被占用' })
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('cold-start-error')).toBeInTheDocument())

    vi.mocked(sessionAPI.status).mockResolvedValueOnce({ _tag: 'interrupted' })
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }))

    await waitFor(() => expect(screen.getByTestId('interrupt-banner')).toBeInTheDocument())
    expect(screen.queryByTestId('cold-start-error')).toBeNull()
  })

  it('切会话后，上一条会话迟到的状态检查不写进新会话', async () => {
    type StatusResult = Awaited<ReturnType<typeof sessionAPI.status>>
    let resolveA: ((v: StatusResult) => void) | null = null
    vi.mocked(sessionAPI.status).mockImplementation((id: string) =>
      id === 's1'
        ? new Promise<StatusResult>((resolve) => {
            resolveA = resolve
          })
        : Promise.resolve({ _tag: 'idle' } as StatusResult),
    )
    await renderSession(sessionSwitchingUi())
    await waitFor(() => expect(sessionAPI.status).toHaveBeenCalledWith('s1'))

    fireEvent.click(screen.getByTestId('to-s2'))
    await waitFor(() => expect(sessionAPI.status).toHaveBeenCalledWith('s2'))

    await act(async () => {
      resolveA?.({ _tag: 'interrupted' })
      await Promise.resolve()
    })

    expect(screen.queryByTestId('interrupt-banner')).toBeNull()
    expect(screen.queryByTestId('cold-start-error')).toBeNull()
  })
})

describe('ChatSession — 附着入口读状态失败', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
    mockUseChatState.attachError = null
    mockUseChatState.isStreaming = false
  })

  it('给出原因与重新检查，而不是看起来空闲', async () => {
    mockUseChatState.attachError = '数据库被占用'
    await renderSession()

    const banner = await screen.findByTestId('attach-error')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain('数据库被占用')
    expect(banner.textContent).toContain('进行中的对话')

    fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
    expect(mockUseChatState.retryAttach).toHaveBeenCalled()
  })

  it('已经在流式时不再叠这条告警（结论已确定，运行态横幅优先）', async () => {
    mockUseChatState.attachError = '数据库被占用'
    mockUseChatState.isStreaming = true
    await renderSession()

    expect(screen.queryByTestId('attach-error')).toBeNull()
  })
})

describe('ChatSession — 会话信息读取失败', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
  })

  it('失败时说明原因并给重试，而不是静默失去归属校验与孤儿入口', async () => {
    vi.mocked(sessionAPI.get).mockRejectedValue({ message: '会话表不可用' })
    await renderSession()

    await waitFor(() => expect(screen.getByTestId('session-meta-error')).toBeInTheDocument())
    expect(screen.getByTestId('session-meta-error').textContent).toContain('会话表不可用')
    expect(screen.getByTestId('session-meta-retry')).toBeInTheDocument()
  })

  it('点击重试重新拉取会话信息', async () => {
    vi.mocked(sessionAPI.get).mockRejectedValue({ message: '会话表不可用' })
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('session-meta-retry')).toBeInTheDocument())
    const callsBeforeRetry = vi.mocked(sessionAPI.get).mock.calls.length

    vi.mocked(sessionAPI.get).mockResolvedValue({
      id: 's1',
      projectId: 'p1',
      metadata: {},
    } as never)
    fireEvent.click(screen.getByTestId('session-meta-retry'))

    await waitFor(() =>
      expect(vi.mocked(sessionAPI.get).mock.calls.length).toBeGreaterThan(callsBeforeRetry),
    )
    await waitFor(() => expect(screen.queryByTestId('session-meta-error')).toBeNull())
  })

  it('读取成功时不渲染该失败行', async () => {
    vi.mocked(sessionAPI.get).mockResolvedValue({
      id: 's1',
      projectId: 'p1',
      metadata: {},
    } as never)
    await renderSession()
    await waitFor(() => expect(screen.getByTestId('composer-editor')).toBeInTheDocument())
    expect(screen.queryByTestId('session-meta-error')).toBeNull()
  })
})

describe('ChatSession — Shake 提交在途锁', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
    mockUseShake.shakeMode = true
    mockUseShake.shakeRegions = [{ id: 'r1', tokens: 10 }]
    mockUseShake.shakeSelected = new Set(['r1'])
    mockUseShake.shakeMutation.isPending = false
  })

  afterEach(() => {
    mockUseShake.shakeMode = false
    mockUseShake.shakeRegions = []
    mockUseShake.shakeSelected = new Set<string>()
    mockUseShake.shakeMutation.isPending = false
  })

  it('请求在飞时提交按钮禁用，并显示在途态', async () => {
    mockUseShake.shakeMutation.isPending = true
    await renderSession()

    const btn = await screen.findByTestId('shake-submit')
    expect((btn as HTMLButtonElement).disabled).toBe(true)
    expect(btn.textContent).toContain('提交中')
  })

  it('未在途且已选区域时可提交（不能一律禁用）', async () => {
    await renderSession()

    const btn = await screen.findByTestId('shake-submit')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    expect(btn.textContent).toContain('提交 Shake')
  })
})

describe('ChatSession — 恢复失败时保留暂停横幅', () => {
  beforeEach(() => {
    stubMessages(seededMessages())
    mockUseChatState.runPaused = true
    mockUseChatState.isStreaming = true
    mockUseChatState.runPauseReason = '权限确认超时：该工具已被自动拒绝，对话已暂停。'
  })

  afterEach(() => {
    mockUseChatState.runPaused = false
    mockUseChatState.runPauseReason = null
    mockUseChatState.isStreaming = false
  })

  it('resume 未生效时横幅与「恢复」按钮都留在屏幕上', async () => {
    mockAgentResume.mockResolvedValue(false)
    await renderSession()
    await screen.findByTestId('run-paused-banner')

    fireEvent.click(within(screen.getByTestId('run-paused-banner')).getByRole('button'))
    await act(async () => {})
    cleanup()
    await renderSession()

    expect(within(screen.getByTestId('run-paused-banner')).getByRole('button')).toBeInTheDocument()
  })

  it('冷启动暂停横幅：resume 未生效时横幅与「继续对话」都留着', async () => {
    vi.mocked(sessionAPI.status).mockResolvedValue({ _tag: 'paused' } as never)
    mockAgentResume.mockResolvedValue(false)
    mockUseChatState.runPaused = false
    mockUseChatState.isStreaming = false
    await renderSession()
    await screen.findByTestId('paused-banner')

    fireEvent.click(screen.getByRole('button', { name: '继续对话' }))
    await act(async () => {})

    expect(screen.getByTestId('paused-banner')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('paused-banner')).getByRole('button', { name: '继续对话' }),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('resume')).toBeNull()
  })

  it('resume 生效后撤下横幅（不能永远挂着）', async () => {
    mockAgentResume.mockResolvedValue(true)
    await renderSession()
    await screen.findByTestId('run-paused-banner')

    fireEvent.click(within(screen.getByTestId('run-paused-banner')).getByRole('button'))
    await act(async () => {})
    cleanup()
    await renderSession()

    expect(screen.queryByTestId('run-paused-banner')).toBeNull()
  })
})
