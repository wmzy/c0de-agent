import { describe, expect, it } from 'vitest'
import type { KanbanPriority } from '../../shared/types/kanban.js'
import { formatBoardSummary } from './kanban.js'

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function board(description: string | null) {
  return {
    columns: [{ id: 'todo', name: 'todo' }],
    cards: [
      {
        id: 'abc12345-0000-4000-8000-000000000000',
        title: 'Demo card',
        columnId: 'todo',
        priority: 'medium' as KanbanPriority,
        description,
      },
    ],
  }
}

describe('formatBoardSummary', () => {
  it('renders card preview for short descriptions', () => {
    const out = formatBoardSummary(board('short desc'))
    expect(out).toContain('short desc')
    expect(out).toContain('[abc12345]')
  })

  it('truncates long descriptions with ellipsis', () => {
    const out = formatBoardSummary(board('x'.repeat(200)))
    expect(out).toContain(`${'x'.repeat(77)}…`)
  })

  it('never splits surrogate pairs at the preview boundary', () => {
    const out = formatBoardSummary(board(`${'x'.repeat(76)}😀zzz`))
    expect(LONE_SURROGATE_RE.test(out)).toBe(false)
    expect(out).toContain(`${'x'.repeat(76)}…`)
  })
})
