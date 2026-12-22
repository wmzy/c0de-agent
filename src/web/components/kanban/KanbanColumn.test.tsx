import { DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KanbanColumn } from '@/components/kanban/KanbanColumn.js'
import type { KanbanCard, KanbanColumnDef } from '@/services/kanban.js'

const dragStartSpy = vi.fn()
const dragEndSpy = vi.fn()

function column(id: string, name: string): KanbanColumnDef {
  return { id, name }
}

function card(id: string, title: string, columnId: string): KanbanCard {
  return {
    id,
    boardId: 'board',
    title,
    description: null,
    columnId,
    priority: 'medium',
    position: 1000,
    labels: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function Harness({ children }: { children: React.ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  return (
    <DndContext sensors={sensors} onDragStart={dragStartSpy} onDragEnd={dragEndSpy}>
      {children}
    </DndContext>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('KanbanColumn 拖拽', () => {
  it('指针按下并移动后应触发 dragstart（激活器未被 onPointerDown 覆盖）', async () => {
    render(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[card('c1', '第一张卡', 'todo')]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={vi.fn()}
        />
      </Harness>,
    )

    const el = screen.getByTestId('kanban-card-c1')
    fireEvent.pointerDown(el, { bubbles: true, cancelable: true, isPrimary: true, button: 0 })
    fireEvent.pointerMove(document, { bubbles: true, clientX: 40, clientY: 40, isPrimary: true })

    expect(dragStartSpy).toHaveBeenCalled()

    fireEvent.pointerUp(document, { isPrimary: true, button: 0 })
    expect(dragEndSpy).toHaveBeenCalled()

    await new Promise((resolve) => setTimeout(resolve, 60))
  })
})

function KeyboardHarness({ children }: { children: React.ReactNode }) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  )
  return (
    <DndContext sensors={sensors} onDragStart={dragStartSpy} onDragEnd={dragEndSpy}>
      {children}
    </DndContext>
  )
}

describe('KanbanColumn 卡片的键盘可达性', () => {
  it('卡片上按回车打开编辑，且不会顺手启动一次拖拽', () => {
    const onCardClick = vi.fn()
    render(
      <KeyboardHarness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[card('c1', '第一张卡', 'todo')]}
          labels={[]}
          onCardClick={onCardClick}
          onQuickAdd={vi.fn()}
        />
      </KeyboardHarness>,
    )

    fireEvent.keyDown(screen.getByTestId('kanban-card-c1'), { key: 'Enter', code: 'Enter' })

    expect(onCardClick).toHaveBeenCalledTimes(1)
    expect(dragStartSpy).not.toHaveBeenCalled()
  })

  it('卡片上按空格同样打开编辑', () => {
    const onCardClick = vi.fn()
    render(
      <KeyboardHarness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[card('c1', '第一张卡', 'todo')]}
          labels={[]}
          onCardClick={onCardClick}
          onQuickAdd={vi.fn()}
        />
      </KeyboardHarness>,
    )

    fireEvent.keyDown(screen.getByTestId('kanban-card-c1'), { key: ' ', code: 'Space' })

    expect(onCardClick).toHaveBeenCalledTimes(1)
    expect(dragStartSpy).not.toHaveBeenCalled()
  })

  it('把手上的回车拾起卡片，且不打开编辑', () => {
    const onCardClick = vi.fn()
    render(
      <KeyboardHarness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[card('c1', '第一张卡', 'todo')]}
          labels={[]}
          onCardClick={onCardClick}
          onQuickAdd={vi.fn()}
        />
      </KeyboardHarness>,
    )

    fireEvent.keyDown(screen.getByTestId('kanban-card-handle-c1'), { key: 'Enter', code: 'Enter' })

    expect(dragStartSpy).toHaveBeenCalled()
    expect(onCardClick).not.toHaveBeenCalled()
  })

  it('未注册键盘传感器时不渲染拖拽把手', () => {
    render(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[card('c1', '第一张卡', 'todo')]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={vi.fn()}
        />
      </Harness>,
    )

    expect(screen.queryByTestId('kanban-card-handle-c1')).toBeNull()
  })
})

describe('KanbanColumn 快速新建的焦点', () => {
  it('展开快速新建后焦点落在标题输入框，可直接键入', () => {
    render(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={vi.fn()}
        />
      </Harness>,
    )

    fireEvent.click(screen.getByText('+ 新建卡片'))
    const input = screen.getByPlaceholderText('卡片标题…')
    expect(document.activeElement).toBe(input)
  })

  it('重渲染不抢走已移开的焦点', () => {
    const onQuickAdd = vi.fn(() => new Promise<void>(() => {}))
    const { rerender } = render(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={onQuickAdd}
        />
      </Harness>,
    )

    fireEvent.click(screen.getByText('+ 新建卡片'))
    const add = screen.getByText('添加')
    add.focus()
    expect(document.activeElement).toBe(add)

    rerender(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={onQuickAdd}
        />
      </Harness>,
    )
    expect(document.activeElement).toBe(screen.getByText('添加'))
  })
})

describe('KanbanColumn 快速新建的请求身份', () => {
  it('在途请求失败落在重开之后：新输入框不显示被放弃标题的错误', async () => {
    let rejectAdd: ((err: Error) => void) | undefined
    const onQuickAdd = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          rejectAdd = reject
        }),
    )
    render(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={onQuickAdd}
        />
      </Harness>,
    )

    fireEvent.click(screen.getByText('+ 新建卡片'))
    const input = screen.getByPlaceholderText('卡片标题…')
    fireEvent.change(input, { target: { value: '被放弃的标题' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(onQuickAdd).toHaveBeenCalledWith('被放弃的标题')

    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' })
    fireEvent.click(screen.getByText('+ 新建卡片'))
    const reopened = screen.getByPlaceholderText('卡片标题…') as HTMLInputElement
    expect(reopened.value).toBe('')

    rejectAdd?.(new Error('后端拒绝：被放弃的标题'))
    await waitFor(() => expect(screen.getByText('添加')).toBeTruthy())
    expect(screen.queryByTestId('quick-add-error-todo')).toBeNull()
  })

  it('当前输入框的请求失败仍就地显示原因', async () => {
    const onQuickAdd = vi.fn().mockRejectedValue(new Error('标题与现有卡片重复'))
    render(
      <Harness>
        <KanbanColumn
          column={column('todo', '待办')}
          cards={[]}
          labels={[]}
          onCardClick={vi.fn()}
          onQuickAdd={onQuickAdd}
        />
      </Harness>,
    )

    fireEvent.click(screen.getByText('+ 新建卡片'))
    const input = screen.getByPlaceholderText('卡片标题…')
    fireEvent.change(input, { target: { value: '有效标题' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })

    const box = await screen.findByTestId('quick-add-error-todo')
    expect(box.textContent).toContain('标题与现有卡片重复')
    expect((screen.getByPlaceholderText('卡片标题…') as HTMLInputElement).value).toBe('有效标题')
  })
})
