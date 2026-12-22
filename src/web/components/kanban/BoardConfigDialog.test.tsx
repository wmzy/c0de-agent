import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardConfigDialog } from '@/components/kanban/BoardConfigDialog.js'
import type { KanbanBoard, KanbanCard, KanbanLabelDef } from '@/services/kanban.js'
import { kanbanAPI } from '@/services/kanban.js'

vi.mock('@/services/kanban.js', () => ({
  kanbanAPI: {
    updateBoard: vi.fn(),
  },
  kanbanKey: (projectId: string) => ['kanban', projectId],
  kanbanRootKey: () => ['kanban'],
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const LABELS: KanbanLabelDef[] = [
  { id: 'lbl-bug', name: 'bug', color: '#ef4444' },
  { id: 'lbl-ux', name: 'ux', color: '#3b82f6' },
]

function card(id: string, labels: string[]): KanbanCard {
  return {
    id,
    boardId: 'board',
    title: id,
    description: null,
    columnId: 'todo',
    priority: 'medium',
    position: 1000,
    labels,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function renderDialog(cards: KanbanCard[], onClose: () => void = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <BoardConfigDialog
        projectId="p1"
        columns={[{ id: 'todo', name: '待办' }]}
        labels={LABELS}
        cards={cards}
        onClose={onClose}
      />
    </QueryClientProvider>,
  )
}

async function escDialog() {
  const dialog = document.querySelector('dialog')
  if (!dialog) throw new Error('面板未渲染')
  fireEvent(dialog, new Event('cancel'))
  await new Promise((r) => setTimeout(r, 20))
  return dialog as HTMLDialogElement
}

describe('BoardConfigDialog 删除标签的影响面', () => {
  it('行内显示标签被多少张卡片使用', () => {
    renderDialog([card('c1', ['lbl-bug']), card('c2', ['lbl-bug', 'lbl-ux'])])
    expect(screen.getByText('2 卡在用')).toBeTruthy()
    expect(screen.getByText('1 卡在用')).toBeTruthy()
  })

  it('有卡片在用的标签：首次点击删除只给确认条，不改变提交内容', async () => {
    renderDialog([card('c1', ['lbl-bug']), card('c2', ['lbl-bug'])])
    fireEvent.click(screen.getByTestId('label-delete-lbl-bug'))

    const confirm = screen.getByTestId('label-delete-confirm-lbl-bug')
    expect(confirm.textContent).toContain('2 张卡片')
    expect(confirm.textContent).toContain('会被清除')
    expect(screen.getByTestId('label-delete-lbl-bug')).toBeTruthy()

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(kanbanAPI.updateBoard).toHaveBeenCalled())
    const patch = vi.mocked(kanbanAPI.updateBoard).mock.calls[0]?.[1]
    expect(patch?.labels?.map((l) => l.id)).toEqual(['lbl-bug', 'lbl-ux'])
  })

  it('确认删除后保存：该标签才从提交的 labels 里消失', async () => {
    renderDialog([card('c1', ['lbl-bug'])])
    fireEvent.click(screen.getByTestId('label-delete-lbl-bug'))
    fireEvent.click(screen.getByTestId('label-delete-confirm-ok-lbl-bug'))
    expect(screen.queryByTestId('label-delete-confirm-lbl-bug')).toBeNull()

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(kanbanAPI.updateBoard).toHaveBeenCalled())
    const patch = vi.mocked(kanbanAPI.updateBoard).mock.calls[0]?.[1]
    expect(patch?.labels?.map((l) => l.id)).toEqual(['lbl-ux'])
  })

  it('取消确认则标签保留', async () => {
    renderDialog([card('c1', ['lbl-bug'])])
    fireEvent.click(screen.getByTestId('label-delete-lbl-bug'))
    fireEvent.click(screen.getByTestId('label-delete-confirm-cancel-lbl-bug'))
    expect(screen.queryByTestId('label-delete-confirm-lbl-bug')).toBeNull()

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(kanbanAPI.updateBoard).toHaveBeenCalled())
    const patch = vi.mocked(kanbanAPI.updateBoard).mock.calls[0]?.[1]
    expect(patch?.labels?.map((l) => l.id)).toEqual(['lbl-bug', 'lbl-ux'])
  })

  it('未被任何卡片使用的标签仍可一次点击删除（不打扰）', async () => {
    renderDialog([card('c1', ['lbl-bug'])])
    expect(screen.getByText('未使用')).toBeTruthy()
    fireEvent.click(screen.getByTestId('label-delete-lbl-ux'))
    expect(screen.queryByTestId('label-delete-confirm-lbl-ux')).toBeNull()

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(kanbanAPI.updateBoard).toHaveBeenCalled())
    const patch = vi.mocked(kanbanAPI.updateBoard).mock.calls[0]?.[1]
    expect(patch?.labels?.map((l) => l.id)).toEqual(['lbl-bug'])
  })
})

describe('BoardConfigDialog 保存期间不可关闭', () => {
  it('请求在飞：Esc / ✕ / 取消都不关面板，面板里的提示不随之消失', async () => {
    let finishSave: () => void = () => {}
    vi.mocked(kanbanAPI.updateBoard).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve({} as KanbanBoard)
        }) as ReturnType<typeof kanbanAPI.updateBoard>,
    )
    const onClose = vi.fn()
    renderDialog([card('c1', [])], onClose)

    fireEvent.click(screen.getByTitle('该列中仍有卡片，需先移动或删除卡片'))
    expect(screen.getByTestId('board-config-error').textContent).toContain('无法删除')

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(kanbanAPI.updateBoard).toHaveBeenCalled())

    const dialog = await escDialog()
    const closeBtn = screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement
    const cancelBtn = screen.getByText('取消') as HTMLButtonElement
    fireEvent.click(closeBtn)
    fireEvent.click(cancelBtn)

    expect(onClose).not.toHaveBeenCalled()
    expect(dialog.open).toBe(true)
    expect(closeBtn.disabled).toBe(true)
    expect(cancelBtn.disabled).toBe(true)
    expect(screen.getByTestId('board-config-error').textContent).toContain('无法删除')

    finishSave()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('保存失败：原因留在面板里可见，此时 Esc / 取消又能关掉', async () => {
    vi.mocked(kanbanAPI.updateBoard).mockRejectedValue(new Error('列名不能为空'))
    const onClose = vi.fn()
    renderDialog([], onClose)

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() =>
      expect(screen.getByTestId('board-config-error').textContent).toContain('列名不能为空'),
    )

    expect((screen.getByText('取消') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByText('取消'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('board-config-error').textContent).toContain('列名不能为空')
  })

  it('失败后 Esc 也能关（与取消同一出口）', async () => {
    vi.mocked(kanbanAPI.updateBoard).mockRejectedValue(new Error('列名不能为空'))
    const onClose = vi.fn()
    renderDialog([], onClose)

    fireEvent.click(screen.getByText('保存'))
    await waitFor(() =>
      expect(screen.getByTestId('board-config-error').textContent).toContain('列名不能为空'),
    )

    await escDialog()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
