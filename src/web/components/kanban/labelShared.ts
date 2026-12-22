import { css } from '@linaria/core'
import { KANBAN_LABEL_COLORS } from '@shared/types/kanban.js'
import { generateId } from '@/hooks/id.js'
import type { KanbanLabelDef } from '@/services/kanban.js'

export const DEFAULT_LABEL_COLOR: string = KANBAN_LABEL_COLORS[0] ?? '#ef4444'

export const colorSwatch = css`
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: 1px solid var(--haze-color-border);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
  background: none;
`

export function createLabelDraft(name: string, color: string): KanbanLabelDef | null {
  const trimmed = name.trim()
  if (!trimmed) return null
  return { id: generateId(), name: trimmed, color }
}
