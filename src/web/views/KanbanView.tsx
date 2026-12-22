import {
  closestCorners,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { css } from '@linaria/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ChangeEvent, useCallback, useRef, useState } from 'react'
import { DangerConfirmDialog } from '@/components/DangerConfirmDialog.js'
import { BoardConfigDialog } from '@/components/kanban/BoardConfigDialog.js'
import { CardEditDialog } from '@/components/kanban/CardEditDialog.js'
import { computeDropPosition, POSITION_GAP } from '@/components/kanban/drop-position.js'
import { KanbanColumn } from '@/components/kanban/KanbanColumn.js'
import {
  type KanbanBoardWithCards,
  type KanbanCard,
  kanbanAPI,
  kanbanKey,
} from '@/services/kanban.js'
import { ellipsisCss } from '@/styles/shared.js'
import { downloadJson } from '@/utils/download.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { LoadError } from '@/views/_shared/errorState.js'

const view = css`
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
`

const header = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  flex-shrink: 0;
`

const headerTitle = css`
  font-size: 15px;
  font-weight: 600;
  /* h1 的浏览器默认 margin 会把这行工具条撑变形，收回与原 span 一致 */
  margin: 0;
`

const headerHint = css`
  ${ellipsisCss}
  flex: 1;
  margin-left: 12px;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const configBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 12px;
  font-size: 12px;
`

const boardArea = css`
  display: flex;
  gap: 12px;
  padding: 12px;
  overflow-x: auto;
  overflow-y: hidden;
  flex: 1;
  min-height: 0;
  &:focus-visible {
    outline: 2px solid var(--haze-color-primary);
    outline-offset: -2px;
  }
`

const scrollHint = css`
  flex-shrink: 0;
  padding: 6px 16px 0;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const loading = css`
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--haze-color-text-secondary);
  font-size: 14px;
`

const errorFill = css`
  height: 100%;
`

const ioErrorBar = css`
  padding: 6px 12px;
  color: var(--haze-color-danger);
  font-size: 12px;
  overflow-wrap: anywhere;
`

type KanbanViewProps = {
  projectId: string
}

function useOverflowX() {
  const [overflowing, setOverflowing] = useState(false)
  const teardownRef = useRef<(() => void) | null>(null)

  const ref = useCallback((el: HTMLElement | null) => {
    teardownRef.current?.()
    teardownRef.current = null
    if (!el) return

    const measure = () => setOverflowing(el.scrollWidth - el.clientWidth > 1)

    const resizeObserver = new ResizeObserver(measure)
    const watchChildren = () => {
      for (const child of el.children) resizeObserver.observe(child)
    }
    watchChildren()
    measure()

    const mutationObserver = new MutationObserver(() => {
      watchChildren()
      measure()
    })
    mutationObserver.observe(el, { childList: true })

    teardownRef.current = () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
  }, [])

  return { ref, overflowing }
}

function handleBoardFocus(e: React.FocusEvent<HTMLDivElement>) {
  const board = e.currentTarget
  const target = e.target
  if (!(target instanceof HTMLElement) || !board.contains(target)) return
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function KanbanView({ projectId }: KanbanViewProps) {
  const qc = useQueryClient()
  const [editingCard, setEditingCard] = useState<KanbanCard | null>(null)
  const [showConfig, setShowConfig] = useState(false)
  const [ioError, setIoError] = useState<string | null>(null)
  const [pendingImport, setPendingImport] = useState<{ data: unknown; cardCount: number } | null>(
    null,
  )
  const fileInputRef = useRef<HTMLInputElement>(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const {
    data: board,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: kanbanKey(projectId),
    queryFn: () => kanbanAPI.get(projectId),
  })

  const { ref: boardRef, overflowing } = useOverflowX()

  const moveMutation = useMutation({
    mutationFn: ({
      cardId,
      columnId,
      position,
    }: {
      cardId: string
      columnId: string
      position?: number
    }) => kanbanAPI.updateCard(projectId, cardId, { columnId, position }),
    onMutate: async ({ cardId, columnId, position }) => {
      await qc.cancelQueries({ queryKey: kanbanKey(projectId) })
      const previous = qc.getQueryData<KanbanBoardWithCards>(kanbanKey(projectId))
      if (previous) {
        const targetPositions = previous.cards
          .filter((c) => c.columnId === columnId && c.id !== cardId)
          .map((c) => c.position)
        const nextPosition =
          position ??
          (targetPositions.length > 0 ? Math.max(...targetPositions) + POSITION_GAP : POSITION_GAP)
        qc.setQueryData<KanbanBoardWithCards>(kanbanKey(projectId), {
          ...previous,
          cards: previous.cards.map((c) =>
            c.id === cardId ? { ...c, columnId, position: nextPosition } : c,
          ),
        })
      }
      return { previous }
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        qc.setQueryData(kanbanKey(projectId), context.previous)
      }
      setIoError(`移动卡片失败，卡片已回到原位置：${messageOf(err)}`)
    },
    onSettled: () => qc.invalidateQueries({ queryKey: kanbanKey(projectId) }),
  })

  const addMutation = useMutation({
    mutationFn: ({ title, columnId }: { title: string; columnId: string }) =>
      kanbanAPI.addCard(projectId, { title, columnId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: kanbanKey(projectId) }),
  })

  const handleQuickAdd = (title: string, columnId: string) =>
    addMutation.mutateAsync({ title, columnId }).then(() => undefined)

  const handleDragOver = (_e: DragOverEvent) => {}

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return

    if (!board) return
    const activeCard = board.cards.find((c) => c.id === active.id)
    if (!activeCard) return

    const overId = String(over.id)
    const overCard = board.cards.find((c) => c.id === overId)
    const targetColumnId = overCard ? overCard.columnId : overId

    let position: number | undefined
    if (overCard) {
      const columnCards = board.cards
        .filter((c) => c.columnId === overCard.columnId)
        .sort((a, b) => a.position - b.position)
      const dropPosition = computeDropPosition(columnCards, activeCard.id, overCard.id)
      if (dropPosition === null) return
      position = dropPosition
    }

    moveMutation.mutate({ cardId: activeCard.id, columnId: targetColumnId, position })
  }

  const handleExport = async () => {
    setIoError(null)
    try {
      const data = await kanbanAPI.exportBoard(projectId)
      downloadJson(`kanban-${projectId}.json`, data)
    } catch (err) {
      setIoError(messageOfOr(err, '导出失败'))
    }
  }

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setIoError(null)
    try {
      const data = JSON.parse(await file.text()) as unknown
      const cards = (data as { cards?: unknown }).cards
      const cardCount = Array.isArray(cards) ? cards.length : 0
      setPendingImport({ data, cardCount })
    } catch (err) {
      setIoError(messageOfOr(err, '导入失败'))
    }
  }

  const confirmImport = async () => {
    const pending = pendingImport
    if (!pending) return
    setPendingImport(null)
    setIoError(null)
    try {
      await kanbanAPI.importBoard(projectId, pending.data)
      await qc.invalidateQueries({ queryKey: kanbanKey(projectId) })
    } catch (err) {
      setIoError(messageOfOr(err, '导入失败'))
    }
  }

  if (isLoading) {
    return (
      <div className={view}>
        <div className={loading}>加载看板…</div>
      </div>
    )
  }

  if (isError || !board) {
    const message = error ? messageOf(error) : null
    return (
      <div className={view}>
        <LoadError
          center
          className={errorFill}
          title="看板加载失败"
          detail={message ?? '无法读取看板数据。'}
          onRetry={() => refetch()}
          retryTestId="kanban-retry"
          testId="kanban-load-error"
        />
      </div>
    )
  }

  return (
    <div className={view} data-testid="kanban-view">
      <div className={header}>
        <h1 className={headerTitle}>📋 看板</h1>
        <span
          className={headerHint}
          title="项目级任务看板，与聊天页的 agent 待办（TodoPanel）相互独立：看板由你手动维护，也可让 agent 用 kanban 工具操作"
        >
          项目级任务看板 · 独立于会话内的 agent 待办
        </span>
        <button
          type="button"
          className={configBtn}
          onClick={() => setShowConfig(true)}
          data-testid="kanban-config-btn"
        >
          ⚙️ 设置
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => void handleImportFile(e)}
          data-testid="kanban-import-input"
        />
        <button
          type="button"
          className={configBtn}
          onClick={() => void handleExport()}
          data-testid="kanban-export-btn"
        >
          ⬇ 导出
        </button>
        <button
          type="button"
          className={configBtn}
          onClick={() => fileInputRef.current?.click()}
          data-testid="kanban-import-btn"
        >
          ⬆ 导入
        </button>
      </div>
      {ioError && (
        <div className={ioErrorBar} data-testid="kanban-io-error" role="alert">
          {ioError}
        </div>
      )}
      {overflowing && (
        <p className={scrollHint} data-testid="kanban-scroll-hint">
          共 {board.columns.length} 列，可横向滚动查看后面的列
        </p>
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
      >
        <section
          className={boardArea}
          ref={boardRef}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动区域进 Tab 序是 WAI-ARIA scrollable-region 模式——屏幕阅读器用户靠 Tab 聚焦它再用方向键滚动，键盘用户靠它滚动到后续列（实测第 5 列在 1280px 视口外 173px）
          tabIndex={0}
          aria-label="看板列，可横向滚动"
          onFocus={handleBoardFocus}
        >
          {board.columns.map((col) => {
            const colCards = board.cards
              .filter((c) => c.columnId === col.id)
              .sort((a, b) => a.position - b.position)
            return (
              <KanbanColumn
                key={col.id}
                column={col}
                cards={colCards}
                labels={board.labels}
                onCardClick={(c) => setEditingCard(c)}
                onQuickAdd={(title) => handleQuickAdd(title, col.id)}
              />
            )
          })}
        </section>
      </DndContext>

      {editingCard && (
        <CardEditDialog
          key={editingCard.id}
          projectId={projectId}
          cardId={editingCard.id}
          initialTitle={editingCard.title}
          initialDescription={editingCard.description}
          initialPriority={editingCard.priority}
          initialLabels={editingCard.labels}
          boardLabels={board.labels}
          onClose={() => setEditingCard(null)}
        />
      )}

      {showConfig && (
        <BoardConfigDialog
          projectId={projectId}
          columns={board.columns}
          labels={board.labels}
          cards={board.cards}
          onClose={() => setShowConfig(false)}
        />
      )}

      {pendingImport && (
        <DangerConfirmDialog
          open
          title="导入看板"
          description={
            `导入将替换当前看板的列、标签与全部卡片：现有 ${board.cards.length} 张卡片将被覆盖` +
            `（导入 ${pendingImport.cardCount} 张卡片），且不可撤销。`
          }
          confirmWord="覆盖"
          confirmLabel="覆盖导入"
          onConfirm={() => void confirmImport()}
          onClose={() => setPendingImport(null)}
        />
      )}
    </div>
  )
}
