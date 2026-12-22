import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type KanbanBoardWithCards, kanbanAPI } from '@/services/kanban.js'
import { KanbanView } from '@/views/KanbanView.js'

vi.mock('@/services/kanban.js', () => ({
  kanbanAPI: {
    get: vi.fn(),
    addCard: vi.fn(),
    updateCard: vi.fn(),
    importBoard: vi.fn(),
  },
  kanbanKey: (projectId: string) => ['kanban', projectId],
  kanbanRootKey: () => ['kanban'],
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderBoard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <KanbanView projectId="p1" />
    </QueryClientProvider>,
  )
}

async function renderFailed() {
  const view = renderBoard()
  await screen.findByTestId('kanban-load-error')
  return view
}

describe('KanbanView 读失败态', () => {
  it('展示后端 message 而非 [object Object]，并给出重试入口', async () => {
    vi.mocked(kanbanAPI.get).mockRejectedValue({
      status: 500,
      code: 'X',
      message: '看板服务不可用',
    })
    await renderFailed()

    const box = screen.getByTestId('kanban-load-error')
    expect(box.textContent).toContain('看板加载失败')
    expect(box.textContent).toContain('看板服务不可用')
    expect(box.textContent).not.toContain('[object Object]')
    expect(screen.getByTestId('kanban-retry')).toBeInTheDocument()
  })

  it('网络异常（真正的 Error）也展示其 message', async () => {
    vi.mocked(kanbanAPI.get).mockRejectedValue(new TypeError('Failed to fetch'))
    await renderFailed()

    const box = screen.getByTestId('kanban-load-error')
    expect(box.textContent).toContain('Failed to fetch')
    expect(box.textContent).not.toContain('[object Object]')
  })

  it('失败态不得渲染看板主体（避免把读不到当成空看板）', async () => {
    vi.mocked(kanbanAPI.get).mockRejectedValue({ status: 500, message: 'boom' })
    await renderFailed()

    expect(screen.getByTestId('kanban-load-error')).toBeInTheDocument()
    expect(screen.queryByTestId('kanban-view')).toBeNull()
  })

  it('点击重试重新拉取看板', async () => {
    vi.mocked(kanbanAPI.get).mockRejectedValue({ status: 500, message: 'boom' })
    await renderFailed()

    vi.mocked(kanbanAPI.get).mockClear()
    fireEvent.click(screen.getByTestId('kanban-retry'))
    expect(kanbanAPI.get).toHaveBeenCalledWith('p1')
  })

  it('重试成功后从失败态恢复到看板主体', async () => {
    vi.mocked(kanbanAPI.get).mockRejectedValueOnce({ status: 500, message: 'boom' })
    await renderFailed()

    vi.mocked(kanbanAPI.get).mockResolvedValueOnce({
      id: 'b1',
      projectId: 'p1',
      columns: [{ id: 'col1', name: '待办' }],
      labels: [],
      cards: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    fireEvent.click(screen.getByTestId('kanban-retry'))

    expect(await screen.findByTestId('kanban-view')).toBeInTheDocument()
    expect(screen.queryByTestId('kanban-load-error')).toBeNull()
  })
})
describe('KanbanView 横向溢出与键盘可达', () => {
  const boardOf = (columns: number) => ({
    id: 'b1',
    projectId: 'p1',
    columns: Array.from({ length: columns }, (_, i) => ({ id: `col${i}`, name: `列${i}` })),
    labels: [],
    cards: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  async function renderWithColumns(columns: number) {
    vi.mocked(kanbanAPI.get).mockResolvedValue(boardOf(columns))
    renderBoard()
    return screen.findByTestId('kanban-view')
  }

  it('看板列容器可聚焦且有可读名称（键盘用户需能滚动到后面的列）', async () => {
    await renderWithColumns(5)
    const board = document.querySelector('[aria-label="看板列，可横向滚动"]')
    expect(board).not.toBeNull()
    expect(board).toHaveAttribute('tabindex', '0')
  })

  it('焦点落到列内控件时把它横向滚入视口（不依赖引擎默认行为）', async () => {
    await renderWithColumns(5)
    const board = document.querySelector('[aria-label="看板列，可横向滚动"]') as HTMLElement
    const target = board.querySelector('button') as HTMLElement
    const scrollSpy = vi.spyOn(target, 'scrollIntoView')

    target.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))

    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })

  it('焦点来自容器外部时不劫持滚动（外层页面聚焦不该搅动看板）', async () => {
    vi.mocked(kanbanAPI.get).mockResolvedValue(boardOf(5))
    const { container } = renderBoard()
    await screen.findByTestId('kanban-view')

    const outside = document.createElement('button')
    outside.textContent = '外部按钮'
    container.appendChild(outside)
    const scrollSpy = vi.spyOn(outside, 'scrollIntoView')

    outside.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(scrollSpy).not.toHaveBeenCalled()
    outside.remove()
  })

  it('溢出时提示可横向滚动', async () => {
    const stub = (scrollWidth: number, clientWidth: number) => {
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
        configurable: true,
        get: () => scrollWidth,
      })
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get: () => clientWidth,
      })
    }
    stub(1472, 1280)
    try {
      await renderWithColumns(5)
      expect(await screen.findByTestId('kanban-scroll-hint')).toHaveTextContent('共 5 列')
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth')
      Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
    }
  })

  it('不溢出时不显示滚动提示（提示是条件性的，不是常驻说明）', async () => {
    const stub = (scrollWidth: number, clientWidth: number) => {
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
        configurable: true,
        get: () => scrollWidth,
      })
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get: () => clientWidth,
      })
    }
    stub(1472, 1600)
    try {
      await renderWithColumns(5)
      await screen.findByRole('region', { name: '看板列，可横向滚动' })
      expect(screen.queryByTestId('kanban-scroll-hint')).toBeNull()
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth')
      Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
    }
  })
})

describe('KanbanView 键盘拖拽', () => {
  const boardOf = (): KanbanBoardWithCards => ({
    id: 'b1',
    projectId: 'p1',
    columns: [
      { id: 'col1', name: '待办' },
      { id: 'col2', name: '进行中' },
    ],
    labels: [],
    cards: [
      {
        id: 'c1',
        boardId: 'b1',
        columnId: 'col1',
        title: '卡片一',
        description: null,
        position: 0,
        priority: 'medium',
        labels: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'c2',
        boardId: 'b1',
        columnId: 'col1',
        title: '卡片二',
        description: null,
        position: 1,
        priority: 'medium',
        labels: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  async function renderBoardWithCards() {
    vi.mocked(kanbanAPI.get).mockResolvedValue(boardOf())
    renderBoard()
    await screen.findByTestId('kanban-view')
    await screen.findByTestId('kanban-card-c1')
  }

  it('拖拽把手可被键盘拾起并产生拖拽播报（此前空格完全无效）', async () => {
    await renderBoardWithCards()

    const live = document.querySelector('[id^="DndLiveRegion"]') as HTMLElement
    expect(live.textContent).toBe('')

    fireEvent.keyDown(screen.getByTestId('kanban-card-handle-c1'), { key: ' ', code: 'Space' })

    await waitFor(() => {
      expect(live.textContent).toMatch(/Draggable item/)
    })
    expect(live.textContent).toContain('c1')
  })
})

describe('KanbanView 快速新建失败态', () => {
  const board = {
    id: 'b1',
    projectId: 'p1',
    columns: [{ id: 'col1', name: '待办' }],
    labels: [],
    cards: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  async function openQuickAdd() {
    vi.mocked(kanbanAPI.get).mockResolvedValue(board)
    renderBoard()
    await screen.findByTestId('kanban-view')
    fireEvent.click(screen.getByText('+ 新建卡片'))
    const input = screen.getByPlaceholderText('卡片标题…')
    fireEvent.change(input, { target: { value: '修复登录' } })
    return input as HTMLInputElement
  }

  it('失败时就地给出后端原因，并保留标题供重试', async () => {
    vi.mocked(kanbanAPI.addCard).mockRejectedValue({
      status: 500,
      code: 'DB_LOCKED',
      message: '看板数据库被占用',
    })
    const input = await openQuickAdd()

    fireEvent.keyDown(input, { key: 'Enter' })

    const box = await screen.findByTestId('quick-add-error-col1')
    expect(box.textContent).toContain('看板数据库被占用')
    expect(box.textContent).not.toContain('[object Object]')
    expect(kanbanAPI.addCard).toHaveBeenCalledWith('p1', {
      title: '修复登录',
      columnId: 'col1',
    })
    expect(screen.getByPlaceholderText('卡片标题…')).toBeInTheDocument()
    expect(input.value).toBe('修复登录')
  })

  it('重新编辑标题时清掉上一轮的失败提示', async () => {
    vi.mocked(kanbanAPI.addCard).mockRejectedValue({ status: 500, message: '看板数据库被占用' })
    const input = await openQuickAdd()
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByTestId('quick-add-error-col1')

    fireEvent.change(input, { target: { value: '修复登录 v2' } })

    expect(screen.queryByTestId('quick-add-error-col1')).toBeNull()
  })

  it('成功后仍然清空并收起输入框（不改变既有成功路径）', async () => {
    vi.mocked(kanbanAPI.addCard).mockResolvedValue({
      id: 'c1',
      boardId: 'b1',
      title: '修复登录',
      description: null,
      columnId: 'col1',
      priority: 'medium',
      position: 0,
      labels: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const input = await openQuickAdd()

    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(screen.queryByPlaceholderText('卡片标题…')).toBeNull())
    expect(screen.getByText('+ 新建卡片')).toBeInTheDocument()
  })
})

describe('卡片编辑弹窗 选择态可被读屏获取', () => {
  const boardWithCard: KanbanBoardWithCards = {
    id: 'b1',
    projectId: 'p1',
    columns: [{ id: 'col1', name: '待办' }],
    labels: [
      { id: 'l1', name: '前端', color: '#4a9eff' },
      { id: 'l2', name: '后端', color: '#e5484d' },
    ],
    cards: [
      {
        id: 'c1',
        boardId: 'b1',
        title: '修复登录',
        description: null,
        columnId: 'col1',
        priority: 'medium',
        position: 0,
        labels: ['l1'],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  async function openEditor() {
    vi.mocked(kanbanAPI.get).mockResolvedValue(boardWithCard)
    renderBoard()
    await screen.findByTestId('kanban-card-c1')
    fireEvent.click(screen.getByTestId('kanban-card-c1'))
    return screen.findByRole('dialog', { name: '编辑卡片' })
  }

  it('优先级分组具名，且当前档位以 aria-pressed 表达', async () => {
    await openEditor()

    expect(screen.getByRole('group', { name: '优先级' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '中' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '高' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '低' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('切换档位后 aria-pressed 跟着换档，且互斥（同一时刻仅一项为 true）', async () => {
    await openEditor()

    fireEvent.click(screen.getByRole('button', { name: '低' }))

    expect(screen.getByRole('button', { name: '低' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '中' })).toHaveAttribute('aria-pressed', 'false')
    const pressed = ['高', '中', '低'].filter(
      (label) =>
        screen.getByRole('button', { name: label }).getAttribute('aria-pressed') === 'true',
    )
    expect(pressed).toEqual(['低'])
  })

  it('标签 chip 逐个暴露选中态（多选，不是互斥单选）', async () => {
    await openEditor()

    expect(screen.getByRole('button', { name: '前端' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '后端' })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('button', { name: '后端' }))

    expect(screen.getByRole('button', { name: '后端' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '前端' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('看板页的一级标题', () => {
  it('页面有且只有一个 h1，即看板标题', async () => {
    const board: KanbanBoardWithCards = {
      id: 'b1',
      projectId: 'p1',
      columns: [],
      labels: [],
      cards: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    vi.mocked(kanbanAPI.get).mockResolvedValue(board)
    renderBoard()

    await waitFor(() => expect(screen.getByTestId('kanban-view')).toBeInTheDocument())
    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]?.textContent).toContain('看板')
  })
})

describe('KanbanView 导入整板：不可撤销覆盖需逐字确认', () => {
  const boardWithCards: KanbanBoardWithCards = {
    id: 'b1',
    projectId: 'p1',
    columns: [{ id: 'col1', name: '待办' }],
    labels: [],
    cards: [
      {
        id: 'c1',
        boardId: 'b1',
        title: '现有卡片 1',
        description: null,
        columnId: 'col1',
        priority: 'medium',
        position: 0,
        labels: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'c2',
        boardId: 'b1',
        title: '现有卡片 2',
        description: null,
        columnId: 'col1',
        priority: 'medium',
        position: 1,
        labels: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  const pickImportFile = async (payload: unknown) => {
    const file = new File([JSON.stringify(payload)], 'backup.json', { type: 'application/json' })
    fireEvent.change(screen.getByTestId('kanban-import-input'), { target: { files: [file] } })
    return screen.findByTestId('danger-confirm-dialog')
  }

  async function renderWithBoard() {
    vi.mocked(kanbanAPI.get).mockResolvedValue(boardWithCards)
    renderBoard()
    await screen.findByTestId('kanban-view')
  }

  it('选中文件先弹站内逐字确认，未确认前绝不导入', async () => {
    await renderWithBoard()

    const dialog = await pickImportFile({ cards: [{}, {}, {}] })

    expect(dialog.textContent).toContain('2 张卡片')
    expect(dialog.textContent).toContain('3 张卡片')
    expect(kanbanAPI.importBoard).not.toHaveBeenCalled()
    expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(true)
  })

  it('逐字输入「覆盖」后才执行导入', async () => {
    await renderWithBoard()
    const payload = { cards: [{}, {}, {}] }
    await pickImportFile(payload)

    fireEvent.change(screen.getByTestId('danger-confirm-input'), { target: { value: '覆盖' } })
    const btn = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement
    expect(btn.disabled).toBe(false)

    vi.mocked(kanbanAPI.importBoard).mockResolvedValue({ ok: true, cardCount: 3 })
    fireEvent.click(btn)

    await waitFor(() => expect(kanbanAPI.importBoard).toHaveBeenCalledWith('p1', payload))
  })

  it('关闭确认弹窗不导入（放弃这次覆盖）', async () => {
    await renderWithBoard()
    await pickImportFile({ cards: [{}] })

    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    await waitFor(() => expect(screen.queryByTestId('danger-confirm-dialog')).toBeNull())
    expect(kanbanAPI.importBoard).not.toHaveBeenCalled()
  })
})
