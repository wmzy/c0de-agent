import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TodoPanel } from '@/components/TodoPanel.js'
import { kanbanAPI } from '@/services/kanban.js'
import { type TodoOpResult, todoAPI } from '@/services/todo.js'

vi.mock('@/services/todo.js', () => ({
  todoAPI: { get: vi.fn(), exec: vi.fn() },
  todoKey: (sessionId: string) => ['todo', sessionId],
}))

vi.mock('@/services/kanban.js', () => ({
  kanbanAPI: { addCard: vi.fn() },
  kanbanRootKey: () => ['kanban'],
}))

beforeEach(() => {
  vi.mocked(todoAPI.get).mockResolvedValue({
    phases: [{ name: '阶段', tasks: [{ content: '任务A', status: 'pending' }] }],
  })
  vi.mocked(kanbanAPI.addCard).mockImplementation(
    async (_pid: string, input: { title: string; columnId?: string }) => {
      if (input.columnId !== undefined && input.columnId !== 'first-column') {
        throw new Error(`列 "${input.columnId}" 不存在，无法创建卡片。可用列：first-column`)
      }
      return {
        id: 'card-1',
        boardId: 'b1',
        title: input.title,
        description: null,
        columnId: input.columnId ?? 'first-column',
        priority: 'medium' as const,
        position: 1000,
        labels: [],
        createdAt: '',
        updatedAt: '',
      }
    },
  )
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderPanel() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <TodoPanel sessionId="s1" projectId="p1" />
    </QueryClientProvider>,
  )
}

describe('TodoPanel 导出到看板', () => {
  it('看板没有 todo 列时导出仍成功（目标列交给看板决定）', async () => {
    renderPanel()

    await waitFor(() => {
      expect(screen.getByText('任务A')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('todo-export-kanban'))

    await waitFor(() => {
      expect(screen.getByTestId('todo-export-result')).toHaveTextContent('已导出 1 个任务到看板')
    })
    expect(screen.queryByText(/导出到看板失败/)).toBeNull()
    expect(vi.mocked(kanbanAPI.addCard)).toHaveBeenCalledWith('p1', { title: '任务A' })
  })
})

describe('TodoPanel 新增任务行的可访问名称', () => {
  it('「任务描述」与「阶段」两个输入框都有非空可访问名称', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    renderPanel()
    fireEvent.click(await screen.findByText('暂无任务，点击添加'))

    const task = await screen.findByLabelText('任务描述')
    const phase = screen.getByLabelText('阶段（可选）')
    expect(task).toBeInTheDocument()
    expect(phase).toBeInTheDocument()

    for (const el of [task, phase]) {
      expect((el as HTMLElement).getAttribute('aria-label')?.trim().length ?? 0).toBeGreaterThan(0)
    }
  })
})

describe('TodoPanel 新增任务失败时的输入', () => {
  it('服务端拒绝时任务文本留在输入框里，原因也可见', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    vi.mocked(todoAPI.exec).mockRejectedValue(new Error('待办服务不可用'))
    renderPanel()
    fireEvent.click(await screen.findByText('暂无任务，点击添加'))

    const input = (await screen.findByLabelText('任务描述')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '补一条回归测试' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('待办服务不可用')
    expect((screen.getByLabelText('任务描述') as HTMLInputElement).value).toBe('补一条回归测试')
  })

  it('执行器以 200 + Errors 行拒绝时，输入留着、原因可见、列表不动', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    vi.mocked(todoAPI.exec).mockResolvedValue({
      phases: [{ name: 'Tasks', tasks: [{ content: '补一条回归测试', status: 'in_progress' }] }],
      output: 'Errors: Task "补一条回归测试" already exists\nOverall: 0/1 done, 1 open.',
    })
    renderPanel()
    fireEvent.click(await screen.findByText('＋ 添加任务'))

    const input = (await screen.findByLabelText('任务描述')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '补一条回归测试' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    expect(await screen.findByText(/already exists/)).toBeInTheDocument()
    expect((screen.getByLabelText('任务描述') as HTMLInputElement).value).toBe('补一条回归测试')
  })

  it('服务端受理后才清空输入（成功路径回归）', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    vi.mocked(todoAPI.exec).mockResolvedValue({
      phases: [{ name: 'Tasks', tasks: [{ content: '补一条回归测试', status: 'pending' }] }],
      output: 'added',
    })
    renderPanel()
    fireEvent.click(await screen.findByText('暂无任务，点击添加'))

    const input = (await screen.findByLabelText('任务描述')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '补一条回归测试' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => {
      expect((screen.getByLabelText('任务描述') as HTMLInputElement).value).toBe('')
    })
    expect(vi.mocked(todoAPI.exec).mock.calls[0]?.[1]).toMatchObject({
      op: 'append',
      items: ['补一条回归测试'],
    })
  })
})

describe('TodoPanel 待办读失败态', () => {
  it('读失败时显示原因与重试入口，且不谎报「暂无任务」', async () => {
    vi.mocked(todoAPI.get).mockRejectedValue(new Error('todo 后端炸了'))
    renderPanel()

    const err = await screen.findByTestId('todo-load-error')
    expect(err).toHaveAttribute('role', 'alert')
    expect(err.textContent).toContain('todo 后端炸了')
    expect(screen.queryByText('暂无任务，点击添加')).toBeNull()
    expect(screen.getByTestId('todo-retry')).toBeInTheDocument()
  })

  it('摘要栏在读失败时说「读取失败」而不是「暂无任务」，点它是重试', async () => {
    vi.mocked(todoAPI.get).mockRejectedValue(new Error('boom'))
    renderPanel()

    const bar = await screen.findByText('读取失败，点此重试')
    fireEvent.click(bar)

    await waitFor(() => {
      expect(vi.mocked(todoAPI.get).mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('读失败时「导出到看板」不谎报「没有可导出的未完成任务」', async () => {
    vi.mocked(todoAPI.get).mockRejectedValue(new Error('boom'))
    renderPanel()

    await screen.findByTestId('todo-load-error')
    fireEvent.click(screen.getByTestId('todo-export-kanban'))

    expect(await screen.findByText(/待办读取失败，无法导出/)).toBeInTheDocument()
    expect(screen.queryByText('没有可导出的未完成任务')).toBeNull()
    expect(kanbanAPI.addCard).not.toHaveBeenCalled()
  })

  it('真实空态仍是「暂无任务，点击添加」（与失败态区分）', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    renderPanel()

    expect(await screen.findByText('暂无任务，点击添加')).toBeInTheDocument()
    expect(screen.queryByTestId('todo-load-error')).toBeNull()
  })
})

describe('TodoPanel 已有任务后的新增入口', () => {
  it('清单非空时点「＋ 添加任务」能打开新增行并提交', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({
      phases: [{ name: '阶段', tasks: [{ content: '任务A', status: 'pending' }] }],
    })
    vi.mocked(todoAPI.exec).mockResolvedValue({
      phases: [
        {
          name: '阶段',
          tasks: [
            { content: '任务A', status: 'pending' },
            { content: '手动补一条', status: 'pending' },
          ],
        },
      ],
      output: 'added',
    })
    renderPanel()

    await screen.findByText('任务A')
    expect(screen.queryByLabelText('任务描述')).toBeNull()

    fireEvent.click(screen.getByTestId('todo-add-task'))
    const input = (await screen.findByLabelText('任务描述')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '手动补一条' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => {
      expect(vi.mocked(todoAPI.exec)).toHaveBeenCalledWith('s1', {
        op: 'append',
        phase: '阶段',
        items: ['手动补一条'],
      })
    })
  })

  it('折叠状态下也能打开新增行', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({
      phases: [{ name: '阶段', tasks: [{ content: '任务A', status: 'pending' }] }],
    })
    renderPanel()

    await screen.findByText('任务A')
    fireEvent.click(screen.getByText('本会话待办'))
    expect(screen.queryByLabelText('任务描述')).toBeNull()

    fireEvent.click(screen.getByTestId('todo-add-task'))
    expect(await screen.findByLabelText('任务描述')).toBeInTheDocument()
  })
})

describe('TodoPanel 会话级状态与缓存回写按会话收口', () => {
  function renderFor(sessionId = 's1') {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const ui = (sid: string) => (
      <QueryClientProvider client={qc}>
        <TodoPanel sessionId={sid} projectId="p1" />
      </QueryClientProvider>
    )
    const view = render(ui(sessionId))
    return { qc, switchTo: (sid: string) => view.rerender(ui(sid)) }
  }

  it('切到另一条会话后，上一条会话没提交的新增文本不在新会话里', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    const { switchTo } = renderFor('s1')

    fireEvent.click(await screen.findByTestId('todo-add-task'))
    fireEvent.change(await screen.findByLabelText('任务描述'), { target: { value: 'A 的私活' } })

    switchTo('s2')

    expect(screen.queryByLabelText('任务描述')).toBeNull()
    fireEvent.click(await screen.findByTestId('todo-add-task'))
    expect((await screen.findByLabelText('任务描述')) as HTMLInputElement).toHaveValue('')
  })

  it('在途 exec 的结果只写回原会话，不污染当前会话的待办', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    let settle: (v: TodoOpResult) => void = () => {}
    vi.mocked(todoAPI.exec).mockImplementation(
      () =>
        new Promise<TodoOpResult>((res) => {
          settle = res
        }),
    )
    const { qc, switchTo } = renderFor('s1')

    fireEvent.click(await screen.findByTestId('todo-add-task'))
    fireEvent.change(await screen.findByLabelText('任务描述'), { target: { value: 'A 的任务' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => expect(vi.mocked(todoAPI.exec).mock.calls.length).toBe(1))
    switchTo('s2')
    await act(async () => {
      settle({
        phases: [{ name: 'Tasks', tasks: [{ content: 'A 的任务', status: 'in_progress' }] }],
        output: 'added',
      })
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(qc.getQueryData(['todo', 's1'])).toMatchObject({
        phases: [{ tasks: [{ content: 'A 的任务' }] }],
      }),
    )
    expect(screen.getByTestId('todo-panel')).toHaveTextContent('暂无任务')
    expect(qc.getQueryData(['todo', 's2'])).toEqual({ phases: [] })
  })

  it('在途失败的原因不写到别的会话面板上', async () => {
    vi.mocked(todoAPI.get).mockResolvedValue({ phases: [] })
    let fail: (e: Error) => void = () => {}
    vi.mocked(todoAPI.exec).mockImplementation(
      () =>
        new Promise<TodoOpResult>((_res, rej) => {
          fail = rej
        }),
    )
    const { switchTo } = renderFor('s1')

    fireEvent.click(await screen.findByTestId('todo-add-task'))
    fireEvent.change(await screen.findByLabelText('任务描述'), { target: { value: 'A 的任务' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => expect(vi.mocked(todoAPI.exec).mock.calls.length).toBe(1))
    switchTo('s2')
    await act(async () => {
      fail(new Error('待办服务不可用'))
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByTestId('todo-panel')).toHaveTextContent('暂无任务'))
    expect(screen.queryByText(/待办服务不可用/)).toBeNull()
  })
})
