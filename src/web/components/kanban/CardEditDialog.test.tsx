import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CardEditDialog } from '@/components/kanban/CardEditDialog.js'
import type { KanbanLabelDef } from '@/services/kanban.js'
import { kanbanAPI } from '@/services/kanban.js'

vi.mock('@/services/kanban.js', () => ({
  kanbanAPI: {
    updateBoard: vi.fn(),
    updateCard: vi.fn(),
    deleteCard: vi.fn(),
  },
  kanbanKey: (projectId: string) => ['kanban', projectId],
  kanbanRootKey: () => ['kanban'],
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const BOARD_LABELS: KanbanLabelDef[] = [
  { id: 'lbl-bug', name: 'bug', color: '#ef4444' },
  { id: 'lbl-ux', name: 'ux', color: '#3b82f6' },
]

function renderDialog(initialLabels: string[] = ['lbl-bug'], onClose: () => void = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <CardEditDialog
        projectId="p1"
        cardId="card-1"
        initialTitle="卡片甲"
        initialDescription={null}
        initialPriority="medium"
        initialLabels={initialLabels}
        boardLabels={BOARD_LABELS}
        onClose={onClose}
      />
    </QueryClientProvider>,
  )
}

describe('CardEditDialog 标签作用域', () => {
  it('已持久化标签没有删除入口（原本会连带删掉其它卡片的同一标签）', () => {
    renderDialog()
    expect(screen.queryByLabelText('删除标签 bug')).toBeNull()
    expect(screen.queryByLabelText('删除标签 ux')).toBeNull()
  })

  it('取消勾选标签只改本卡片，不触发 updateBoard', async () => {
    vi.mocked(kanbanAPI.updateCard).mockResolvedValue({} as never)
    renderDialog(['lbl-bug', 'lbl-ux'])

    fireEvent.click(screen.getByRole('button', { name: 'bug' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(kanbanAPI.updateCard).toHaveBeenCalledTimes(1))
    expect(vi.mocked(kanbanAPI.updateCard).mock.calls[0]?.[2]).toMatchObject({
      labels: ['lbl-ux'],
    })
    expect(kanbanAPI.updateBoard).not.toHaveBeenCalled()
  })

  it('新增标签后保存，发给看板的 labels 是超集（不会少掉任何原有标签）', async () => {
    vi.mocked(kanbanAPI.updateBoard).mockResolvedValue({} as never)
    vi.mocked(kanbanAPI.updateCard).mockResolvedValue({} as never)
    renderDialog(['lbl-bug'])

    fireEvent.change(screen.getByLabelText('新标签名'), { target: { value: 'docs' } })
    fireEvent.click(screen.getByRole('button', { name: '+ 添加' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(kanbanAPI.updateBoard).toHaveBeenCalledTimes(1))
    const sent = vi.mocked(kanbanAPI.updateBoard).mock.calls[0]?.[1] as {
      labels: KanbanLabelDef[]
    }
    for (const id of ['lbl-bug', 'lbl-ux']) {
      expect(sent.labels.map((l) => l.id)).toContain(id)
    }
    expect(sent.labels.map((l) => l.name)).toContain('docs')
  })

  it('刚添加、尚未保存的标签可以撤销', () => {
    renderDialog()
    fireEvent.change(screen.getByLabelText('新标签名'), { target: { value: 'docs' } })
    fireEvent.click(screen.getByRole('button', { name: '+ 添加' }))
    expect(screen.getByRole('button', { name: 'docs' })).toBeTruthy()

    fireEvent.click(screen.getByLabelText('移除新标签 docs（尚未保存）'))
    expect(screen.queryByRole('button', { name: 'docs' })).toBeNull()
  })
})

describe('CardEditDialog 在飞期间不可关闭', () => {
  it('保存在飞时「取消」不关弹窗（失败原因不会被连带丢掉）', async () => {
    vi.mocked(kanbanAPI.updateCard).mockImplementation(() => new Promise(() => {}))
    const onClose = vi.fn()
    renderDialog(['lbl-bug'], onClose)

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(kanbanAPI.updateCard).toHaveBeenCalledTimes(1))

    const cancel = screen.getByRole('button', { name: '取消' }) as HTMLButtonElement
    expect(cancel.disabled).toBe(true)
    fireEvent.click(cancel)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('card-edit-overlay')).toBeTruthy()
  })

  it('保存失败时原因留在弹窗内并以 role=alert 播报', async () => {
    vi.mocked(kanbanAPI.updateCard).mockRejectedValue(new Error('卡片不存在'))
    const onClose = vi.fn()
    renderDialog(['lbl-bug'], onClose)

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())

    expect(screen.getByRole('alert').textContent).toContain('卡片不存在')
    expect(screen.getByTestId('card-edit-overlay')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
