import { css } from '@linaria/core'
import { empty, OpToolShell } from '@/components/session/tools/OpToolShell.js'
import { ToolInlineError } from '@/components/session/tools/toolError.js'
import {
  type BoardLike,
  ShapeNotice,
  str,
  type ToolViewProps,
  wellFormedBoard,
} from '@/components/session/tools/toolShape.js'

type KanbanInput = {
  op?: string
  title?: string
  id?: string
  columnId?: string
  priority?: string
}

const PRIORITY_DOT: Record<string, string> = {
  high: '🔴',
  medium: '🟡',
  low: '⚪',
}

const boardStyle = css`
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const colHeader = css`
  font-size: 11px;
  font-weight: 600;
  color: var(--haze-color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-top: 4px;
`

const cardRow = css`
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 1px 0;
  font-size: 12px;
  line-height: 1.4;
`

const detail = css`
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  margin-bottom: 4px;
`

function BoardView({ board, unreadable = false }: { board: BoardLike; unreadable?: boolean }) {
  if (board.cards.length === 0) {
    return unreadable ? null : <div className={empty}>看板为空</div>
  }
  const colIds = new Set(board.columns.map((c) => c.id))
  const orphans = board.cards.filter((c) => !colIds.has(c.columnId))
  return (
    <div className={boardStyle}>
      {board.columns.map((col) => {
        const cards = board.cards.filter((c) => c.columnId === col.id)
        if (cards.length === 0) return null
        return (
          <div key={col.id}>
            <div className={colHeader}>
              {col.name} ({cards.length})
            </div>
            {cards.map((card) => (
              <div key={card.id} className={cardRow}>
                <span>{PRIORITY_DOT[card.priority] ?? '⚪'}</span>
                <span>{card.title}</span>
              </div>
            ))}
          </div>
        )
      })}
      {orphans.length > 0 && (
        <div>
          <div className={colHeader}>未归属列 ({orphans.length})</div>
          <div className={detail}>引用了已不存在的列，移动或删除前不显示在列内</div>
          {orphans.map((card) => (
            <div key={card.id} className={cardRow}>
              <span>{PRIORITY_DOT[card.priority] ?? '⚪'}</span>
              <span>{card.title}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function KanbanToolView({ input, output, status }: ToolViewProps) {
  const i = (input ?? {}) as KanbanInput
  return (
    <OpToolShell
      tool="kanban"
      input={input}
      output={output}
      status={status}
      opPrefix="kanban/"
      runningText="执行中…看板内容随执行结果返回"
    >
      {(op) => {
        let board: BoardLike | null = null
        let dropped = 0
        let malformed = false
        if (output?._tag === 'success') {
          const meta = output.metadata as { board?: unknown } | undefined
          if (meta?.board !== undefined && meta?.board !== null) {
            const parsed = wellFormedBoard(meta.board)
            board = parsed.value
            dropped = parsed.dropped
            malformed = parsed.malformed
          }
        }

        const title = str(i.title)
        const columnId = str(i.columnId)
        const cardId = str(i.id)
        let detailText = ''
        if (op === 'add' && title) detailText = `新建: ${title}`
        else if (op === 'move' && columnId) detailText = `移动到: ${columnId}`
        else if (op === 'delete' && cardId) detailText = `删除: ${cardId.slice(0, 8)}`

        return (
          <>
            <ToolInlineError output={output} tool="kanban" />
            {detailText && <div className={detail}>{detailText}</div>}
            {board && <BoardView board={board} unreadable={dropped > 0 || malformed} />}
            {board && (dropped > 0 || malformed) && <ShapeNotice dropped={dropped} />}
          </>
        )
      }}
    </OpToolShell>
  )
}
