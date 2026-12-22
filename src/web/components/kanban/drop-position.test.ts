import { describe, expect, it } from 'vitest'
import { computeDropPosition } from '@/components/kanban/drop-position.js'
import type { KanbanCard } from '@/services/kanban.js'

function card(id: string, position: number, columnId = 'todo'): KanbanCard {
  return {
    id,
    boardId: 'board',
    title: id,
    description: null,
    columnId,
    priority: 'medium',
    position,
    labels: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function arrayMove<T>(items: T[], from: number, to: number): T[] {
  const next = [...items]
  const [moved] = next.splice(from, 1)
  if (moved !== undefined) next.splice(to, 0, moved)
  return next
}

function orderAfterDrop(
  cards: KanbanCard[],
  activeId: string,
  overId: string,
  targetColumnId = 'todo',
): string[] {
  const columnCards = cards
    .filter((c) => c.columnId === targetColumnId)
    .sort((a, b) => a.position - b.position)
  const position = computeDropPosition(columnCards, activeId, overId)
  const moved = cards.map((c) =>
    c.id === activeId ? { ...c, columnId: targetColumnId, position: position ?? c.position } : c,
  )
  return moved
    .filter((c) => c.columnId === targetColumnId)
    .sort((a, b) => a.position - b.position)
    .map((c) => c.id)
}

describe('computeDropPosition', () => {
  const abc = [card('A', 1000), card('B', 2000), card('C', 3000)]

  it('拖到紧邻下方卡片：落到其槽位（预览里该卡片上移让位）', () => {
    expect(orderAfterDrop(abc, 'A', 'B')).toEqual(['B', 'A', 'C'])
  })

  it('拖到下方隔一张卡片：落到其槽位（插到目标之后）', () => {
    expect(orderAfterDrop(abc, 'A', 'C')).toEqual(['B', 'C', 'A'])
  })

  it('拖到紧邻上方卡片：落到其槽位（该卡片下移让位）', () => {
    expect(orderAfterDrop(abc, 'C', 'B')).toEqual(['A', 'C', 'B'])
  })

  it('拖到上方隔一张卡片：落到其槽位（插到目标之前）', () => {
    expect(orderAfterDrop(abc, 'C', 'A')).toEqual(['C', 'A', 'B'])
  })

  it('同列任意 (active, over) 组合的落位等于 arrayMove 语义', () => {
    const ids = abc.map((c) => c.id)
    for (let from = 0; from < ids.length; from++) {
      for (let to = 0; to < ids.length; to++) {
        if (from === to) continue
        const activeId = ids[from] as string
        const overId = ids[to] as string
        expect(orderAfterDrop(abc, activeId, overId), `${activeId}→${overId}`).toEqual(
          arrayMove(ids, from, to),
        )
      }
    }
  })

  it('跨列落到卡片上：插到该卡片之前（该卡片及其后卡片让位）', () => {
    const target = [card('X', 1000, 'doing'), card('Y', 2000, 'doing'), card('Z', 3000, 'doing')]
    const board = [...abc, ...target]
    expect(orderAfterDrop(board, 'A', 'Y', 'doing')).toEqual(['X', 'A', 'Y', 'Z'])
    expect(orderAfterDrop(board, 'A', 'Z', 'doing')).toEqual(['X', 'Y', 'A', 'Z'])
  })

  it('落到自身：无位移（返回 null）', () => {
    expect(computeDropPosition(abc, 'B', 'B')).toBeNull()
  })

  it('position 落在相邻两张卡片之间（中点或列首/列尾半距）', () => {
    const aToB = computeDropPosition(abc, 'A', 'B')
    expect(aToB).toBeGreaterThan(2000)
    expect(aToB).toBeLessThan(3000)
    const cToA = computeDropPosition(abc, 'C', 'A')
    expect(cToA).toBeLessThan(1000)
  })
})
