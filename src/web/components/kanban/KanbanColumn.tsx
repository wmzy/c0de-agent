import { useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { css } from '@linaria/core'
import { Button } from 'haze-ui'
import { useCallback, useState } from 'react'
import { SyncedInput } from '@/components/SyncedControls.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import type {
  KanbanCard as KanbanCardType,
  KanbanLabelDef,
  KanbanPriority,
} from '@/services/kanban.js'
import { messageOfOr } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const PRIORITY_COLORS: Record<KanbanPriority, string> = {
  high: 'var(--haze-color-danger)',
  medium: '#eab308',
  low: 'var(--haze-color-text-secondary)',
}

const card = css`
  background: var(--haze-color-bg-subtle);
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  padding: 8px 10px;
  cursor: grab;
  transition: border-color 0.15s, box-shadow 0.15s;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: auto;

  &:hover {
    border-color: var(--haze-color-text-secondary);
  }
  &:active {
    cursor: grabbing;
  }
`

const cardDragging = css`
  opacity: 0.5;
  border-color: var(--haze-color-primary);
  box-shadow: 0 0 12px color-mix(in srgb, var(--haze-color-primary) 30%, transparent);
`

const cardHeader = css`
  display: flex;
  align-items: flex-start;
  gap: 6px;
`

const priorityDot = css`
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  margin-top: 6px;
`

const cardTitle = css`
  font-size: 13px;
  line-height: 1.4;
  flex: 1;
  word-break: break-word;
`

const cardDragHandle = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: -4px -6px -4px 0;
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  cursor: grab;
  font-size: 12px;
  line-height: 1;
  border-radius: 4px;
  touch-action: none;

  &:hover {
    color: var(--haze-color-text);
  }
  &:active {
    cursor: grabbing;
  }
`

const labelsRow = css`
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
`

const labelTag = css`
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.4;
`

const labelDot = css`
  width: 6px;
  height: 6px;
  border-radius: 50%;
`

type CardProps = {
  card: KanbanCardType
  labels: KanbanLabelDef[]
  onClick: () => void
}

function DraggableCard({ card: c, labels, onClick }: CardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: c.id,
    data: { columnId: c.columnId, type: 'card' },
  })

  const {
    onPointerDown: activateDrag,
    onKeyDown: activateDragByKey,
    ...restListeners
  } = listeners ?? {}
  const keyboardDraggable = Boolean(activateDragByKey)

  const style = {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    transition,
  }

  const cardLabels = c.labels
    .map((id) => labels.find((l) => l.id === id))
    .filter((l): l is KanbanLabelDef => !!l)

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dnd-kit draggable role is set via attributes spread
    <div
      ref={setNodeRef}
      style={style}
      className={`${card} ${isDragging ? cardDragging : ''}`}
      {...attributes}
      {...restListeners}
      onClick={(e) => {
        if (!isDragging) {
          e.stopPropagation()
          onClick()
        }
      }}
      onPointerDown={(e) => {
        activateDrag?.(e)
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        if (isDragging) {
          activateDragByKey?.(e)
          return
        }
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') {
          e.preventDefault()
          e.stopPropagation()
          onClick()
        }
      }}
      data-testid={`kanban-card-${c.id}`}
    >
      <div className={cardHeader}>
        <span
          className={priorityDot}
          style={{ background: PRIORITY_COLORS[c.priority] }}
          title={`优先级: ${c.priority}`}
        />
        <span className={cardTitle}>{c.title}</span>
        {keyboardDraggable && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            className={cardDragHandle}
            onKeyDown={(e) => activateDragByKey?.(e)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`移动卡片：${c.title}。回车或空格拾起，方向键移动，再按一次放下，Esc 取消`}
            data-testid={`kanban-card-handle-${c.id}`}
          >
            <span aria-hidden="true">⠿</span>
          </button>
        )}
      </div>
      {cardLabels.length > 0 && (
        <div className={labelsRow}>
          {cardLabels.map((l) => (
            <span
              key={l.id}
              className={labelTag}
              style={{
                color: l.color,
                background: `color-mix(in srgb, ${l.color} 15%, transparent)`,
              }}
            >
              <span className={labelDot} style={{ background: l.color }} />
              {l.name}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

const column = css`
  display: flex;
  flex-direction: column;
  width: 280px;
  min-width: 280px;
  height: 100%;
  background: var(--haze-color-bg);
  border-radius: 8px;
  border: 1px solid var(--haze-color-border);
  overflow: hidden;
`

const columnHeader = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--haze-color-border);
  flex-shrink: 0;
`

const columnName = css`
  font-size: 12px;
  font-weight: 600;
  color: var(--haze-color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
`

const columnCount = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  background: var(--haze-color-bg-subtle);
  border-radius: 3px;
  padding: 1px 6px;
  font-variant-numeric: tabular-nums;
`

const columnBody = css`
  flex: 1;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
`

const columnDropActive = css`
  background: color-mix(in srgb, var(--haze-color-primary) 8%, var(--haze-color-bg));
`

const addCardBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 8px;
  font-size: 12px;
  text-align: left;
  color: var(--haze-color-text-secondary);
  background: transparent;
  border: 1px dashed var(--haze-color-border);
  border-radius: 4px;
  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const quickAddRow = css`
  display: flex;
  gap: 4px;
`

const quickAddInput = css`
  flex: 1;
  min-height: auto;
  padding: 4px 8px;
  font-size: 13px;
`

const quickAddBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 10px;
  font-size: 12px;
`

const quickAddError = css`
  margin-top: 4px;
  font-size: 12px;
  color: var(--haze-color-danger);
  word-break: break-word;
`

type ColumnProps = {
  column: { id: string; name: string }
  cards: KanbanCardType[]
  labels: KanbanLabelDef[]
  onCardClick: (card: KanbanCardType) => void
  onQuickAdd: (title: string) => Promise<void>
}

export function KanbanColumn({ column: col, cards, labels, onCardClick, onQuickAdd }: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: col.id,
    data: { columnId: col.id, type: 'column' },
  })

  const [isAdding, setIsAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const addGuard = useScopeGuard()

  const focusQuickAddInput = useCallback((el: HTMLInputElement | null) => {
    el?.focus()
  }, [])

  const submit = async () => {
    const t = draft.trim()
    if (!t || pending) return
    addGuard.invalidate()
    const attempt = addGuard.token()
    setPending(true)
    setAddError(null)
    try {
      await onQuickAdd(t)
      if (addGuard.stale(attempt)) return
      setDraft('')
      setIsAdding(false)
    } catch (err) {
      if (addGuard.stale(attempt)) return
      setAddError(messageOfOr(err, '新建卡片失败，请重试'))
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      ref={setNodeRef}
      className={`${column} ${isOver ? columnDropActive : ''}`}
      data-column-id={col.id}
    >
      <div className={columnHeader}>
        <span className={columnName}>{col.name}</span>
        <span className={columnCount}>{cards.length}</span>
      </div>
      <div className={columnBody}>
        <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          {cards.map((c) => (
            <DraggableCard key={c.id} card={c} labels={labels} onClick={() => onCardClick(c)} />
          ))}
        </SortableContext>

        {isAdding ? (
          <div>
            <div className={quickAddRow}>
              <SyncedInput
                className={quickAddInput}
                ref={focusQuickAddInput}
                value={draft}
                onChange={(v) => {
                  setDraft(v)
                  if (addError) setAddError(null)
                }}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return
                  if (e.key === 'Enter') void submit()
                  if (e.key === 'Escape') {
                    setIsAdding(false)
                    setDraft('')
                    setAddError(null)
                  }
                }}
                placeholder="卡片标题…"
              />
              <Button
                className={quickAddBtn}
                onClick={() => void submit()}
                variant="solid"
                disabled={pending}
              >
                {pending ? '添加中…' : '添加'}
              </Button>
            </div>
            {addError && (
              <div className={quickAddError} role="alert" data-testid={`quick-add-error-${col.id}`}>
                {addError}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            className={addCardBtn}
            onClick={() => {
              addGuard.invalidate()
              setAddError(null)
              setIsAdding(true)
            }}
          >
            + 新建卡片
          </button>
        )}
      </div>
    </div>
  )
}
