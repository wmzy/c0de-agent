import type { KanbanCard } from '@/services/kanban.js'

const POSITION_GAP = 1000

export function computeDropPosition(
  columnCards: KanbanCard[],
  activeCardId: string,
  overCardId: string,
): number | null {
  if (activeCardId === overCardId) return null
  const overIdx = columnCards.findIndex((c) => c.id === overCardId)
  const overCard = columnCards[overIdx]
  if (!overCard) return null
  const activeIdx = columnCards.findIndex((c) => c.id === activeCardId)

  const others = columnCards.filter((c) => c.id !== activeCardId)
  const overIdxInOthers = others.findIndex((c) => c.id === overCardId)
  if (overIdxInOthers === -1) return null
  const insertIdx = activeIdx !== -1 && activeIdx < overIdx ? overIdxInOthers + 1 : overIdxInOthers

  if (activeIdx !== -1 && insertIdx === activeIdx) return null

  const prev = others[insertIdx - 1]
  const next = others[insertIdx]
  if (prev && next) return (prev.position + next.position) / 2
  if (prev) return prev.position + POSITION_GAP
  if (next) return next.position - POSITION_GAP / 2
  return POSITION_GAP
}

export { POSITION_GAP }
