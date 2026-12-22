import type { Session } from '@shared/types/message.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftStorageKey } from '@/composer/draft.js'
import { kanbanAPI } from '@/services/kanban.js'
import { sessionAPI } from '@/services/session.js'
import type { SessionTreeNode } from '@/types/index.js'
import { storageGet, storageSet } from '@/utils/storage.js'
import { RecycleBin } from '@/views/RecycleBin.js'
import { SessionList } from '@/views/SessionList.js'

const hoisted = vi.hoisted(() => ({
  tree: [] as unknown[],
  projectsQuery: null as null | (() => { data?: unknown; isError?: boolean; error?: unknown }),
  treeQuery: {
    data: [] as unknown[] | undefined,
    isLoading: false,
    isError: false,
    error: null as unknown,
    refetch: () => {},
  },
  deleted: {
    data: [] as unknown[] | undefined,
    isLoading: false,
    isError: false,
    error: null as unknown,
    refetch: () => {},
  },
  restoreMut: { mutate: vi.fn(), isPending: false },
  orphans: { data: [] as Session[] } as {
    data: Session[] | undefined
    isLoading?: boolean
    isError?: boolean
    error?: unknown
    refetch?: () => void
  },
  deleteMutate: undefined as
    | ((id: string, opts?: { onSuccess?: () => void; onError?: (e: unknown) => void }) => void)
    | undefined,
  deleteMut: { isPending: false },
  orphanCount: {
    data: { count: 0 } as { count: number } | undefined,
  } as {
    data: { count: number } | undefined
    isError?: boolean
    error?: unknown
    refetch?: () => void
  },
}))

vi.mock('@/hooks/useSession.js', () => ({
  useSessionTree: () => {
    if (hoisted.treeQuery.isError) return hoisted.treeQuery
    return { ...hoisted.treeQuery, data: hoisted.tree }
  },
  useDeleteSession: () => ({
    mutate: (id: string, opts?: { onSuccess?: () => void; onError?: (e: unknown) => void }) =>
      hoisted.deleteMutate?.(id, opts),
    isPending: hoisted.deleteMut.isPending,
  }),
  useProjects: () =>
    hoisted.projectsQuery
      ? hoisted.projectsQuery()
      : { data: [{ id: 'p1', name: 'proj', worktree: '/tmp/proj' }] },
  useDeletedSessions: () => hoisted.deleted,
  useDeletedOrphansCount: () => hoisted.orphanCount,
  useDeletedOrphans: () => hoisted.orphans,
  useRestoreSession: () => hoisted.restoreMut,
  invalidateSessionLists: () => Promise.resolve(),
}))

vi.mock('@/services/session.js', () => ({
  sessionAPI: {
    search: vi.fn(),
    rename: vi.fn(),
    importSession: vi.fn(),
    touchOrphansSeen: vi.fn().mockResolvedValue({ ok: true, touched: 0 }),
  },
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

vi.mock('@/services/kanban.js', () => ({
  kanbanAPI: {
    deletedBoards: vi.fn().mockResolvedValue({ boards: [] }),
    destroyDeletedBoard: vi.fn(),
    restoreDeletedBoard: vi.fn(),
    restoreDeletedBoardToOriginal: vi.fn(),
  },
  kanbanKey: (projectId: string) => ['kanban', projectId],
  deletedKanbanKey: () => ['kanban', 'deleted'],
  kanbanRootKey: () => ['kanban'],
}))

const EMPTY_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheRead: 0,
  cost: 0,
  unknownCostCalls: 0,
  calls: 0,
}

function makeSession(id: string, title: string, projectId: string | null = 'p1'): Session {
  return {
    id,
    title,
    projectId,
    parentId: null,
    branchPoint: null,
    metadata: {},
    agentType: null,
    worktreePath: null,
    source: 'web',
    deletedAt: null,
    createdAt: 0,
    updatedAt: 0,
  }
}

function node(session: Session, children: SessionTreeNode[] = []): SessionTreeNode {
  return { session, children, usage: EMPTY_USAGE }
}

const ROOT = makeSession('root-id', 'hit-root')
const CHILD = makeSession('child-id', 'child')
const GRANDCHILD = makeSession('grandchild-id', 'grandchild')
const OUTSIDE = makeSession('outside-id', 'outside-tree')

beforeEach(() => {
  hoisted.tree = [node(ROOT, [node(CHILD, [node(GRANDCHILD)])])]
  hoisted.orphans = { data: [] }
  hoisted.deleteMutate = undefined
  hoisted.deleteMut.isPending = false
  hoisted.restoreMut.isPending = false
  hoisted.deleted = {
    data: [],
    isLoading: false,
    isError: false,
    error: null,
    refetch: () => {},
  }
  hoisted.orphanCount = {
    data: { count: 0 },
    isError: false,
    error: null,
    refetch: () => {},
  }
  hoisted.treeQuery = {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: () => {},
  }
  hoisted.projectsQuery = null
  vi.mocked(sessionAPI.search).mockResolvedValue({
    results: [
      { session: GRANDCHILD, matchedBy: 'content' },
      { session: OUTSIDE, matchedBy: 'content' },
    ],
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderList() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <SessionList projectId="p1" activeId={null} onSelect={vi.fn()} onNewSession={vi.fn()} />
    </QueryClientProvider>,
  )
}

async function searchFor(text: string) {
  fireEvent.change(screen.getByTestId('session-search'), { target: { value: text } })
  await waitFor(
    () => {
      expect(vi.mocked(sessionAPI.search)).toHaveBeenCalledWith(text, 'p1')
    },
    { timeout: 2000 },
  )
}

describe('SessionList 会话搜索', () => {
  it('树中已展示的深层后代不再重复出现在「消息内容匹配」区', async () => {
    renderList()
    await searchFor('hit')

    expect(screen.getByTestId('node-root-id')).toBeInTheDocument()
    expect(screen.getByTestId('node-grandchild-id')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByTestId('content-match-outside-id')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('content-match-grandchild-id')).toBeNull()
  })

  it('单字符查询也会真正发起服务端搜索（不静默丢弃）', async () => {
    renderList()
    fireEvent.change(screen.getByTestId('session-search'), { target: { value: '独' } })

    await waitFor(
      () => {
        expect(vi.mocked(sessionAPI.search)).toHaveBeenCalledWith('独', 'p1')
      },
      { timeout: 2000 },
    )
    await waitFor(() => {
      expect(screen.getByTestId('content-match-outside-id')).toBeInTheDocument()
    })
    expect(screen.queryByText('无匹配会话')).toBeNull()
  })

  it('搜索在飞时报「搜索中…」，不谎报「无匹配会话」', async () => {
    let resolve: (v: unknown) => void = () => {}
    vi.mocked(sessionAPI.search).mockReturnValue(
      new Promise((r) => {
        resolve = r
      }) as never,
    )
    renderList()
    fireEvent.change(screen.getByTestId('session-search'), { target: { value: '检查' } })

    await waitFor(() => {
      expect(screen.getByText('搜索中…')).toBeInTheDocument()
    })
    expect(screen.queryByText('无匹配会话')).toBeNull()

    resolve({ results: [{ session: OUTSIDE, matchedBy: 'content' }] })
    await waitFor(() => {
      expect(screen.getByTestId('content-match-outside-id')).toBeInTheDocument()
    })
    expect(screen.queryByText('搜索中…')).toBeNull()
  })

  it('搜索失败：给出原因与重试入口，不谎报「无匹配会话」', async () => {
    vi.mocked(sessionAPI.search).mockRejectedValue(new Error('数据库被占用，请稍后重试'))
    renderList()
    fireEvent.change(screen.getByTestId('session-search'), { target: { value: '检查' } })

    const bar = await screen.findByTestId('session-search-error')
    expect(bar.getAttribute('role')).toBe('alert')
    expect(bar.textContent).toContain('会话搜索失败')
    expect(bar.textContent).toContain('数据库被占用，请稍后重试')
    expect(screen.queryByText('无匹配会话')).toBeNull()
    expect(screen.getByTestId('session-search-retry')).toBeInTheDocument()
  })

  it('搜索命中未绑定项目的 CLI 会话时仍然列出它，不报「无匹配会话」', async () => {
    vi.mocked(sessionAPI.search).mockResolvedValue({ results: [] })
    const cliHit = {
      ...makeSession('cli-hit', 'cli 迁移脚本', null),
      source: 'cli' as const,
    }
    const cliOther = {
      ...makeSession('cli-other', 'cli 无关会话', null),
      source: 'cli' as const,
    }
    hoisted.tree = [node(ROOT), node(cliHit), node(cliOther)]
    renderList()

    fireEvent.change(screen.getByTestId('session-search'), { target: { value: '迁移' } })

    await waitFor(() => {
      expect(screen.getByTestId('node-cli-hit')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('node-cli-other')).toBeNull()
    expect(screen.queryByText('无匹配会话')).toBeNull()
  })

  it('真的没有匹配时才是「无匹配会话」', async () => {
    vi.mocked(sessionAPI.search).mockResolvedValue({ results: [] })
    renderList()
    fireEvent.change(screen.getByTestId('session-search'), { target: { value: '不存在的词' } })

    await waitFor(() => {
      expect(screen.getByText('无匹配会话')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('session-search-error')).toBeNull()
  })
})

describe('SessionList 侧栏的地标与标题', () => {
  it('侧栏是具名 navigation 地标，标题是 h1', async () => {
    renderList()
    await waitFor(() => expect(screen.getByTestId('session-search')).toBeInTheDocument())

    const landmark = screen.getByRole('navigation', { name: '会话' })
    expect(landmark.contains(screen.getByTestId('session-search'))).toBe(true)
    expect(landmark.contains(screen.getByTestId('cli-session-hint'))).toBe(true)

    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]?.textContent).toBe('会话')
  })
})

describe('SessionList 重命名失败原因', () => {
  async function renameTo(newTitle: string): Promise<void> {
    fireEvent.click(screen.getByTestId('rename-root-id'))
    const form = await screen.findByTestId('rename-form-root-id')
    fireEvent.change(screen.getByLabelText('重命名会话 hit-root'), { target: { value: newTitle } })
    fireEvent.submit(form)
  }

  it('下一次重命名（无论成败）先清掉旧原因，不再常驻假失败', async () => {
    vi.mocked(sessionAPI.rename)
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ ok: true, title: '改名成功' } as never)
    renderList()
    await waitFor(() => expect(screen.getByTestId('node-root-id')).toBeInTheDocument())

    await renameTo('第一次改名')
    await waitFor(() => {
      expect(screen.getByTestId('rename-error')).toHaveTextContent('重命名失败：网络中断')
    })

    await renameTo('第二次改名成功')
    await waitFor(() => {
      expect(screen.queryByTestId('rename-error')).toBeNull()
    })
    expect(sessionAPI.rename).toHaveBeenLastCalledWith('root-id', '第二次改名成功')
  })
})

describe('SessionList 切项目', () => {
  function Switchable() {
    const [projectId, setProjectId] = useState('p1')
    const qc = useMemo(
      () =>
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        }),
      [],
    )
    return (
      <QueryClientProvider client={qc}>
        <SessionList
          projectId={projectId}
          activeId={null}
          onSelect={vi.fn()}
          onNewSession={vi.fn()}
        />
        <button type="button" data-testid="switch-project" onClick={() => setProjectId('p2')}>
          switch
        </button>
      </QueryClientProvider>
    )
  }

  it('换项目后搜索词清空，新项目的会话按自己的标题全量展示', async () => {
    const P2 = makeSession('p2-root', 'p2 会话', 'p2')
    render(<Switchable />)
    fireEvent.change(screen.getByTestId('session-search'), { target: { value: 'hit' } })
    await waitFor(() => expect(screen.getByTestId('node-root-id')).toBeInTheDocument())

    hoisted.tree = [node(P2)]
    fireEvent.click(screen.getByTestId('switch-project'))

    await waitFor(() => {
      expect((screen.getByTestId('session-search') as HTMLInputElement).value).toBe('')
    })
    expect(screen.getByTestId('node-p2-root')).toBeInTheDocument()
  })

  it('换项目后删除确认弹窗一并关闭，不会把上一个项目的会话带走', async () => {
    const sent: string[] = []
    hoisted.deleteMutate = (id: string) => sent.push(id)
    render(<Switchable />)
    await waitFor(() => expect(screen.getByTestId('delete-root-id')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('delete-root-id'))
    expect(screen.getByTestId('delete-session-dialog')).toBeInTheDocument()

    hoisted.tree = [node(makeSession('p2-root', 'p2 会话', 'p2'))]
    fireEvent.click(screen.getByTestId('switch-project'))

    await waitFor(() => expect(screen.queryByTestId('delete-session-dialog')).toBeNull())
    expect(screen.queryByTestId('delete-session-confirm')).toBeNull()
    expect(sent).toEqual([])
  })
})

describe('RecycleBin 读失败态', () => {
  function renderTrash() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>,
    )
  }

  it('APIError 展示后端 message，而不是 [object Object]', () => {
    hoisted.deleted = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, code: 'DB_LOCKED', message: '数据库被占用，请稍后重试' },
      refetch: () => {},
    }
    renderTrash()
    const bar = screen.getByTestId('trash-load-error')
    expect(bar.textContent).toContain('数据库被占用，请稍后重试')
    expect(bar.textContent).not.toContain('[object Object]')
  })

  it('非 APIError（网络异常）仍展示 Error.message', () => {
    hoisted.deleted = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new TypeError('Failed to fetch'),
      refetch: () => {},
    }
    renderTrash()
    const bar = screen.getByTestId('trash-load-error')
    expect(bar.textContent).toContain('Failed to fetch')
    expect(bar.textContent).not.toContain('[object Object]')
  })

  it('读失败不得伪装成「回收站为空」，且提供重试入口', () => {
    hoisted.deleted = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, message: 'boom' },
      refetch: () => {},
    }
    renderTrash()
    expect(screen.getByTestId('trash-load-error')).toBeInTheDocument()
    expect(screen.queryByTestId('trash-empty')).toBeNull()
    expect(screen.getByTestId('trash-retry')).toBeInTheDocument()
  })

  it('重试按钮回调 refetch', () => {
    const refetch = vi.fn()
    hoisted.deleted = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, message: 'boom' },
      refetch,
    }
    renderTrash()
    fireEvent.click(screen.getByTestId('trash-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('未归属项目会话计数读失败：给原因与重试，不把整组吃掉', () => {
    const refetch = vi.fn()
    hoisted.orphanCount = {
      data: undefined,
      isError: true,
      error: { status: 500, message: '孤儿计数炸了' },
      refetch,
    }
    renderTrash()
    const bar = screen.getByTestId('orphan-count-error')
    expect(bar.textContent).toContain('未归属项目会话读取失败')
    expect(bar.textContent).toContain('孤儿计数炸了')
    expect(screen.queryByTestId('orphan-trash-header')).toBeNull()
    fireEvent.click(screen.getByTestId('orphan-count-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('未归属看板读失败：给原因与重试，不静默消失', async () => {
    vi.mocked(kanbanAPI.deletedBoards).mockRejectedValueOnce(new Error('看板炸了'))
    renderTrash()
    await waitFor(() => {
      expect(screen.getByTestId('orphan-kanban-error')).toBeInTheDocument()
    })
    const bar = screen.getByTestId('orphan-kanban-error')
    expect(bar.textContent).toContain('未归属看板读取失败')
    expect(bar.textContent).toContain('看板炸了')
    expect(screen.queryByTestId('orphan-kanban-header')).toBeNull()
    expect(screen.getByTestId('orphan-kanban-retry')).toBeInTheDocument()
  })

  it('未归属项目会话列表读失败：给原因与重试，且不启动保留倒计时', () => {
    const refetch = vi.fn()
    hoisted.orphanCount = { data: { count: 3 }, isError: false, error: null, refetch: vi.fn() }
    hoisted.orphans = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, message: '孤儿列表炸了' },
      refetch,
    }
    renderTrash()
    fireEvent.click(screen.getByTestId('orphan-trash-toggle'))
    const bar = screen.getByTestId('orphan-list-error')
    expect(bar.textContent).toContain('孤儿列表炸了')
    expect(screen.queryByTestId('orphan-list-loading')).toBeNull()
    fireEvent.click(screen.getByTestId('orphan-list-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sessionAPI.touchOrphansSeen)).not.toHaveBeenCalled()
  })

  it('未归属项目会话列表拿到后标记「已看到」启动保留期', () => {
    hoisted.orphanCount = { data: { count: 1 }, isError: false, error: null, refetch: vi.fn() }
    hoisted.orphans = { data: [makeSession('orphan-1', '孤儿', null)] }
    renderTrash()
    fireEvent.click(screen.getByTestId('orphan-trash-toggle'))
    expect(screen.getByTestId('orphan-orphan-1')).toBeInTheDocument()
    expect(vi.mocked(sessionAPI.touchOrphansSeen)).toHaveBeenCalledTimes(1)
  })
})

describe('SessionList 读失败态', () => {
  it('读失败不得伪装成「该项目下暂无会话」，且展示后端 message 与重试入口', () => {
    hoisted.treeQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, code: 'DB_LOCKED', message: '数据库被占用，请稍后重试' },
      refetch: () => {},
    }
    renderList()
    const bar = screen.getByTestId('sessions-load-error')
    expect(bar.textContent).toContain('数据库被占用，请稍后重试')
    expect(bar.textContent).not.toContain('[object Object]')
    expect(screen.queryByText('该项目下暂无会话')).toBeNull()
    expect(screen.getByTestId('sessions-retry')).toBeInTheDocument()
  })

  it('重试按钮回调 refetch', () => {
    const refetch = vi.fn()
    hoisted.treeQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, message: 'boom' },
      refetch,
    }
    renderList()
    fireEvent.click(screen.getByTestId('sessions-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('读失败且未切到回收站时，不得把回收站渲染出来', () => {
    hoisted.treeQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { status: 500, message: 'boom' },
      refetch: () => {},
    }
    renderList()

    expect(screen.getByTestId('sessions-load-error')).toBeInTheDocument()
    expect(screen.queryByTestId('trash-empty')).toBeNull()
    expect(screen.queryByText('清空回收站')).toBeNull()

    fireEvent.click(screen.getByTestId('recycle-toggle'))
    expect(screen.getByTestId('trash-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('sessions-load-error')).toBeNull()
  })

  it('正常状态下仍展示会话树，不显示错误态', () => {
    hoisted.treeQuery = {
      data: undefined,
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    renderList()
    expect(screen.queryByTestId('sessions-load-error')).toBeNull()
    expect(screen.getByText(ROOT.title)).toBeInTheDocument()
  })
})

describe('RecycleBin 搜索', () => {
  function renderTrashSearch() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>,
    )
  }

  it('单字符查询发起服务端搜索，且列表只列命中项', async () => {
    const hit = makeSession('hit-id', '命中标题')
    hoisted.deleted = {
      data: [makeSession('other-id', '别的会话'), hit],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    vi.mocked(sessionAPI.search).mockResolvedValue({
      results: [{ session: hit, matchedBy: 'title' }],
    })
    renderTrashSearch()

    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '命' } })
    await waitFor(
      () => {
        expect(vi.mocked(sessionAPI.search)).toHaveBeenCalledWith('命', 'p1', true)
      },
      { timeout: 2000 },
    )
    await waitFor(() => {
      expect(screen.getByText('命中标题')).toBeInTheDocument()
    })
    expect(screen.queryByText('别的会话')).toBeNull()
  })

  it('搜索失败：给出原因与重试入口，不谎报「无匹配会话」', async () => {
    hoisted.deleted = {
      data: [makeSession('old-id', '旧会话')],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    vi.mocked(sessionAPI.search).mockRejectedValue(
      Object.assign(new Error('数据库被占用，请稍后重试'), { status: 500, code: 'DB_LOCKED' }),
    )
    renderTrashSearch()

    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '查不到的词' } })
    await waitFor(() => expect(screen.getByTestId('trash-search-error')).toBeInTheDocument(), {
      timeout: 2000,
    })
    const bar = screen.getByTestId('trash-search-error')
    expect(bar.getAttribute('role')).toBe('alert')
    expect(bar.textContent).toContain('回收站搜索失败')
    expect(bar.textContent).toContain('数据库被占用，请稍后重试')
    expect(screen.queryByText(/没有匹配/)).toBeNull()
    expect(screen.getByTestId('trash-search-retry')).toBeInTheDocument()
  })

  it('搜索重试后成功：改显命中项', async () => {
    const hit = makeSession('hit-id', '命中标题')
    hoisted.deleted = {
      data: [makeSession('other-id', '别的会话'), hit],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    vi.mocked(sessionAPI.search).mockRejectedValueOnce(new Error('boom'))
    renderTrashSearch()

    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '命' } })
    await waitFor(() => expect(screen.getByTestId('trash-search-error')).toBeInTheDocument(), {
      timeout: 2000,
    })
    vi.mocked(sessionAPI.search).mockResolvedValue({
      results: [{ session: hit, matchedBy: 'title' }],
    })
    fireEvent.click(screen.getByTestId('trash-search-retry'))
    await waitFor(() => {
      expect(screen.getByText('命中标题')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('trash-search-error')).toBeNull()
  })

  it('真的没有匹配时才说「没有匹配」，且口径限定在本项目', async () => {
    hoisted.deleted = {
      data: [makeSession('old-id', '旧会话')],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    vi.mocked(sessionAPI.search).mockResolvedValue({ results: [] })
    renderTrashSearch()

    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '不存在的词' } })
    await waitFor(() => {
      expect(screen.getByText(/本项目回收站内没有匹配「不存在的词」的会话/)).toBeInTheDocument()
    })
    expect(screen.queryByTestId('trash-search-error')).toBeNull()
  })

  it('恢复在途禁用：连点两次只发一次请求', async () => {
    hoisted.deleted = {
      data: [makeSession('old-id', '旧会话')],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const ui = (
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>
    )
    const { rerender } = render(ui)
    const btn = await screen.findByTestId('restore-old-id')

    hoisted.restoreMut.mutate.mockImplementation(() => {
      hoisted.restoreMut.isPending = true
    })
    fireEvent.click(btn)
    expect(hoisted.restoreMut.mutate).toHaveBeenCalledTimes(1)
    rerender(ui)

    await waitFor(() => expect(screen.getByTestId('restore-old-id')).toBeDisabled())
    fireEvent.click(screen.getByTestId('restore-old-id'))
    expect(hoisted.restoreMut.mutate).toHaveBeenCalledTimes(1)
  })
})

describe('RecycleBin 未归属项目分组的空态与搜索口径', () => {
  function renderTrash() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>,
    )
  }

  it('本项目无条目但有未归属会话时不说「回收站为空」', () => {
    hoisted.deleted = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphanCount = {
      data: { count: 2 },
      isError: false,
      error: null,
      refetch: () => {},
    }
    renderTrash()

    expect(screen.queryByTestId('trash-empty')).toBeNull()
    expect(screen.getByTestId('trash-project-empty')).toHaveTextContent('本项目回收站为空')
    expect(screen.getByTestId('trash-project-empty')).toHaveTextContent('2 条会话在下方')
    expect(screen.getByTestId('orphan-trash-header')).toBeInTheDocument()
  })

  it('三组数据都为空时才是「回收站为空」', () => {
    renderTrash()
    expect(screen.getByTestId('trash-empty')).toHaveTextContent('回收站为空')
    expect(screen.queryByTestId('trash-project-empty')).toBeNull()
  })

  it('未归属计数读不到时不谎称回收站为空', () => {
    hoisted.orphanCount = {
      data: undefined,
      isError: true,
      error: new Error('孤儿计数后端炸了'),
      refetch: () => {},
    }
    renderTrash()

    expect(screen.queryByTestId('trash-empty')).toBeNull()
    expect(screen.getByTestId('orphan-count-error')).toHaveTextContent('孤儿计数后端炸了')
  })

  it('本项目无条目时搜索框仍然在，并说清未归属分组不在搜索范围内', async () => {
    hoisted.deleted = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphanCount = {
      data: { count: 1 },
      isError: false,
      error: null,
      refetch: () => {},
    }
    renderTrash()

    expect(screen.getByTestId('trash-search')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '孤儿标题' } })
    await waitFor(() => expect(screen.getByTestId('orphan-search-hint')).toBeInTheDocument(), {
      timeout: 2000,
    })
    expect(screen.getByTestId('orphan-search-hint')).toHaveTextContent('未归属项目')
  })

  it('展开未归属分组后，搜索词在组内按标题过滤', async () => {
    hoisted.deleted = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphanCount = {
      data: { count: 2 },
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphans = {
      data: [
        makeSession('orph-1', '未归属会话甲', null),
        makeSession('orph-2', '未归属会话乙', null),
      ],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    vi.mocked(sessionAPI.search).mockResolvedValue({ results: [] })
    renderTrash()

    fireEvent.click(screen.getByTestId('orphan-trash-toggle'))
    expect(screen.getByTestId('orphan-orph-1')).toBeInTheDocument()
    expect(screen.getByTestId('orphan-orph-2')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '乙' } })
    await waitFor(() => {
      expect(screen.queryByTestId('orphan-orph-1')).toBeNull()
    })
    expect(screen.getByTestId('orphan-orph-2')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('trash-search'), { target: { value: '不存在的词' } })
    await waitFor(() => {
      expect(screen.getByTestId('orphan-search-empty')).toHaveTextContent('不存在的词')
    })
  })
})

describe('RecycleBin 恢复结果提示', () => {
  function renderTrash() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>,
    )
  }

  beforeEach(() => {
    hoisted.deleted = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphanCount = {
      data: { count: 1 },
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphans = {
      data: [makeSession('orphan-1', '孤儿会话', null)],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
  })

  it('孤儿「恢复到当前项目」连带还原父会话时，提示写明计数与归属', () => {
    hoisted.restoreMut.mutate.mockImplementationOnce(
      (_v: unknown, opts?: { onSuccess?: (d: unknown) => void }) => {
        opts?.onSuccess?.({ ok: true, restoredAncestorCount: 1, adoptedCount: 2 })
      },
    )
    renderTrash()
    fireEvent.click(screen.getByTestId('orphan-trash-toggle'))
    fireEvent.click(screen.getByTestId('restore-orphan-orphan-1'))
    const notice = screen.getByTestId('restore-notice')
    expect(notice.textContent).toContain('已连带还原 1 个父会话')
    expect(notice.textContent).toContain('连带还原的 2 个会话已一并归属')
  })

  it('孤儿「恢复并重建原项目」有滞留分支时，提示写明可单独恢复', () => {
    hoisted.restoreMut.mutate.mockImplementationOnce(
      (_v: unknown, opts?: { onSuccess?: (d: unknown) => void }) => {
        opts?.onSuccess?.({ ok: true, leftBehindDescendantCount: 2 })
      },
    )
    renderTrash()
    fireEvent.click(screen.getByTestId('orphan-trash-toggle'))
    fireEvent.click(screen.getByTestId('restore-orphan-recreate-orphan-1'))
    expect(screen.getByTestId('restore-notice').textContent).toContain('另有 2 个分支未随本次恢复')
  })
})

describe('RecycleBin 未归属看板彻底删除', () => {
  const boards = [{ id: 'board-1', projectName: '已删项目', projectId: 'p1', cardCount: 3 }]

  function renderTrashBoards() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>,
    )
  }

  it('彻底删除看板先逐字确认，失败原因不静默且不误用原生 confirm', async () => {
    hoisted.deleted = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    vi.mocked(kanbanAPI.deletedBoards).mockResolvedValue({ boards } as never)
    vi.mocked(kanbanAPI.destroyDeletedBoard).mockRejectedValue(
      new Error('看板正在被使用，请稍后重试'),
    )

    renderTrashBoards()

    await waitFor(() => {
      expect(screen.getByTestId('remove-orphan-kanban-board-1')).toBeInTheDocument()
    })

    const confirmSpy = vi.fn(() => true)
    const origConfirm = window.confirm
    window.confirm = confirmSpy as unknown as typeof window.confirm
    try {
      fireEvent.click(screen.getByTestId('remove-orphan-kanban-board-1'))
      const confirmBtn = (await screen.findByTestId('danger-confirm-btn')) as HTMLButtonElement
      expect(confirmBtn.disabled).toBe(true)
      expect(kanbanAPI.destroyDeletedBoard).not.toHaveBeenCalled()
      expect(confirmSpy).not.toHaveBeenCalled()

      fireEvent.change(screen.getByTestId('danger-confirm-input'), {
        target: { value: '已删项目' },
      })
      expect(confirmBtn.disabled).toBe(false)
      fireEvent.click(confirmBtn)
    } finally {
      window.confirm = origConfirm
    }

    await waitFor(() => {
      expect(screen.getByTestId('restore-error')).toBeInTheDocument()
    })
    const bar = screen.getByTestId('restore-error')
    expect(bar.textContent).toContain('彻底删除看板失败')
    expect(bar.textContent).toContain('看板正在被使用，请稍后重试')
  })
})

describe('RecycleBin 彻底删除的影响面', () => {
  const orphanRoot = makeSession('orphan-root', '孤儿根会话', null)
  const orphanChild = {
    ...makeSession('orphan-child', '孤儿子会话', null),
    parentId: 'orphan-root',
  }
  const orphanGrandchild = {
    ...makeSession('orphan-grandchild', '孤儿孙会话', null),
    parentId: 'orphan-child',
  }

  function renderTrash() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={qc}>
        <RecycleBin projectId="p1" />
      </QueryClientProvider>,
    )
  }

  it('孤儿根会话的确认框写出派生后代数（此前恒为 0）', async () => {
    hoisted.deleted = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphans = { data: [orphanRoot, orphanChild, orphanGrandchild] }
    hoisted.orphanCount = { data: { count: 3 } }

    renderTrash()
    fireEvent.click(screen.getByTestId('orphan-trash-toggle'))
    await waitFor(() => {
      expect(screen.getByTestId('remove-orphan-orphan-root')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('remove-orphan-orphan-root'))

    expect(screen.getByText(/及其 2 个派生会话/)).toBeInTheDocument()
  })

  it('项目内会话的计数照旧（同一套索引，两种分组各自取数）', async () => {
    const projectRoot = { ...makeSession('proj-root', '项目根会话'), deletedAt: 1 }
    const projectChild = {
      ...makeSession('proj-child', '项目子会话'),
      parentId: 'proj-root',
      deletedAt: 1,
    }
    hoisted.deleted = {
      data: [projectRoot, projectChild],
      isLoading: false,
      isError: false,
      error: null,
      refetch: () => {},
    }
    hoisted.orphans = { data: [orphanRoot, orphanChild, orphanGrandchild] }
    hoisted.orphanCount = { data: { count: 3 } }

    renderTrash()
    await waitFor(() => {
      expect(screen.getByTestId('remove-forever-proj-root')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('remove-forever-proj-root'))

    expect(screen.getByText(/及其 1 个派生会话/)).toBeInTheDocument()
  })
})

describe('SessionList 删除会话的影响面', () => {
  const P_ROOT = makeSession('p-root', '父任务')
  const F1 = { ...makeSession('f1', 'alpha 分支'), parentId: 'p-root' }
  const F2 = { ...makeSession('f2', 'unique 分支'), parentId: 'p-root' }
  const F3 = { ...makeSession('f3', 'gamma 分支'), parentId: 'p-root' }

  function stubConfirm(): { calls: string[]; restore: () => void } {
    const calls: string[] = []
    const orig = window.confirm
    window.confirm = ((msg?: string) => {
      calls.push(String(msg))
      return false
    }) as typeof window.confirm
    return { calls, restore: () => (window.confirm = orig) }
  }

  it('搜索过滤时仍写出真实的派生后代数（此前按过滤后的树算成 0）', () => {
    const confirm = stubConfirm()
    try {
      hoisted.tree = [node(P_ROOT, [node(F1), node(F2), node(F3)])]
      renderList()
      fireEvent.change(screen.getByTestId('session-search'), { target: { value: 'unique' } })
      expect(screen.getByTestId('delete-p-root')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('delete-p-root'))
      expect(confirm.calls).toHaveLength(0)
      expect(screen.getByTestId('delete-session-detail').textContent).toContain('其 3 个派生会话')
    } finally {
      confirm.restore()
    }
  })

  it('未归属项目的 CLI 会话删除也写出派生后代数（此前恒为 0）', () => {
    const confirm = stubConfirm()
    try {
      const cliRoot = { ...makeSession('cli-root', 'cli 父会话', null), source: 'cli' as const }
      const cliChild = {
        ...makeSession('cli-child', 'cli 子会话', null),
        source: 'cli' as const,
        parentId: 'cli-root',
      }
      hoisted.tree = [node(cliRoot, [node(cliChild)])]
      renderList()
      expect(screen.getByTestId('delete-cli-root')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('delete-cli-root'))
      expect(confirm.calls).toHaveLength(0)
      expect(screen.getByTestId('delete-session-detail').textContent).toContain('其 1 个派生会话')
    } finally {
      confirm.restore()
    }
  })

  it('删除在途禁用：连点两次只发一次请求', () => {
    const sent: string[] = []
    hoisted.deleteMutate = (id) => {
      sent.push(id)
      hoisted.deleteMut.isPending = true
    }
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const ui = () => (
      <QueryClientProvider client={qc}>
        <SessionList projectId="p1" activeId={null} onSelect={vi.fn()} onNewSession={vi.fn()} />
      </QueryClientProvider>
    )
    const { rerender } = render(ui())
    fireEvent.click(screen.getByTestId('delete-root-id'))
    expect(sent).toEqual([])
    fireEvent.click(screen.getByTestId('delete-session-confirm'))
    expect(sent).toEqual(['root-id'])

    rerender(ui())
    const btn = screen.getByTestId('delete-session-confirm')
    expect(btn).toBeDisabled()
    fireEvent.click(btn)
    expect(sent).toEqual(['root-id'])
    expect(screen.queryByTestId('delete-error')).toBeNull()
  })

  it('删除成功后清退该会话的草稿键，不动其他作用域', () => {
    try {
      storageSet(
        draftStorageKey('s:root-id'),
        JSON.stringify({
          prompt: [{ type: 'text', start: 0, end: 2, content: '未发送的草稿' }],
          images: [],
        }),
      )
      storageSet(
        draftStorageKey('p:p1'),
        JSON.stringify({
          prompt: [{ type: 'text', start: 0, end: 4, content: '草稿页的项目草稿' }],
          images: [],
        }),
      )
      hoisted.deleteMutate = (id, opts) => {
        expect(id).toBe('root-id')
        opts?.onSuccess?.()
      }
      renderList()
      fireEvent.click(screen.getByTestId('delete-root-id'))
      fireEvent.click(screen.getByTestId('delete-session-confirm'))

      expect(storageGet(draftStorageKey('s:root-id'))).toBeNull()
      expect(storageGet(draftStorageKey('p:p1'))).not.toBeNull()
    } finally {
      localStorage.removeItem(draftStorageKey('s:root-id'))
      localStorage.removeItem(draftStorageKey('p:p1'))
    }
  })
})

describe('SessionList 导入会话的权限态确认', () => {
  const withPermissions = {
    version: 1,
    session: {
      title: '带权限的会话',
      metadata: { permissionMode: 'auto', alwaysAllow: ['bash'] },
    },
    messages: [],
  }

  function importFile(payload: unknown) {
    const file = { text: () => Promise.resolve(JSON.stringify(payload)) } as unknown as File
    const input = screen.getByTestId('session-import-input') as HTMLInputElement
    fireEvent.change(input, { target: { files: [file] } })
  }

  it('含权限态时改用站内弹窗，不再弹原生 confirm；未确认前不导入', async () => {
    const confirmSpy = vi.fn(() => true)
    const orig = window.confirm
    window.confirm = confirmSpy as unknown as typeof window.confirm
    try {
      renderList()
      importFile(withPermissions)

      await waitFor(() =>
        expect(screen.getByTestId('import-permissions-dialog')).toBeInTheDocument(),
      )
      expect(confirmSpy).not.toHaveBeenCalled()
      expect(vi.mocked(sessionAPI.importSession)).not.toHaveBeenCalled()
      expect(screen.getByTestId('import-permissions-detail').textContent).toContain(
        '自动授权模式（auto）',
      )
      expect((screen.getByTestId('import-permissions-migrate') as HTMLInputElement).checked).toBe(
        false,
      )
      expect(document.activeElement).toBe(screen.getByTestId('import-permissions-migrate'))
    } finally {
      window.confirm = orig
    }
  })

  it('不勾选即继续导入 → 权限不随迁（默认安全侧）', async () => {
    renderList()
    importFile(withPermissions)
    await waitFor(() => expect(screen.getByTestId('import-permissions-dialog')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('import-permissions-continue'))
    await waitFor(() => expect(vi.mocked(sessionAPI.importSession)).toHaveBeenCalled())
    expect(vi.mocked(sessionAPI.importSession).mock.calls[0]?.[2]).toEqual({
      importPermissions: false,
    })
  })

  it('显式勾选后继续导入 → 权限随迁', async () => {
    renderList()
    importFile(withPermissions)
    await waitFor(() => expect(screen.getByTestId('import-permissions-dialog')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('import-permissions-migrate'))
    fireEvent.click(screen.getByTestId('import-permissions-continue'))
    await waitFor(() => expect(vi.mocked(sessionAPI.importSession)).toHaveBeenCalled())
    expect(vi.mocked(sessionAPI.importSession).mock.calls[0]?.[2]).toEqual({
      importPermissions: true,
    })
  })

  it('不含权限态的导出文件直接导入，不打扰用户', async () => {
    renderList()
    importFile({ version: 1, session: { title: '干净会话', metadata: {} }, messages: [] })

    await waitFor(() => expect(vi.mocked(sessionAPI.importSession)).toHaveBeenCalled())
    expect(screen.queryByTestId('import-permissions-dialog')).toBeNull()
    expect(vi.mocked(sessionAPI.importSession).mock.calls[0]?.[2]).toEqual({
      importPermissions: false,
    })
  })
})

describe('SessionList 导入时项目列表读不到', () => {
  const fromOtherProject = {
    version: 1,
    session: { title: '来自 B 的会话', projectId: 'p2', worktreePath: '/tmp/projB' },
    messages: [],
  }

  function importFile(payload: unknown) {
    const file = { text: () => Promise.resolve(JSON.stringify(payload)) } as unknown as File
    const input = screen.getByTestId('session-import-input') as HTMLInputElement
    fireEvent.change(input, { target: { files: [file] } })
  }

  beforeEach(() => {
    vi.mocked(sessionAPI.importSession).mockResolvedValue({
      sessionId: 'imported-s1',
      flattened: false,
      permissionsMigrated: false,
    } as never)
  })

  it('中止导入并给出真实原因，不把会话静默绑到当前项目', async () => {
    hoisted.projectsQuery = () => ({
      data: undefined,
      isError: true,
      error: new Error('项目列表读取失败'),
    })
    renderList()
    importFile(fromOtherProject)

    await waitFor(() => expect(screen.getByTestId('import-error')).toBeInTheDocument())
    expect(screen.getByTestId('import-error').textContent).toContain('项目列表读取失败')
    expect(vi.mocked(sessionAPI.importSession)).not.toHaveBeenCalled()
    expect(screen.queryByTestId('import-target-dialog')).toBeNull()
  })

  it('导出文件不带原项目归属时照常导入（没有可匹配的目标，不该拦）', async () => {
    hoisted.projectsQuery = () => ({
      data: undefined,
      isError: true,
      error: new Error('项目列表读取失败'),
    })
    renderList()
    importFile({ version: 1, session: { title: '匿名会话', metadata: {} }, messages: [] })

    await waitFor(() => expect(vi.mocked(sessionAPI.importSession)).toHaveBeenCalled())
    expect(screen.queryByTestId('import-error')).toBeNull()
  })
})
