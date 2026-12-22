import { css } from '@linaria/core'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useState } from 'react'
import { Dialog, useDialogDismiss } from '@/components/Dialog.js'
import { DialogInlineError } from '@/components/DialogInlineError.js'
import {
  colorSwatch,
  createLabelDraft,
  DEFAULT_LABEL_COLOR,
} from '@/components/kanban/labelShared.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import { generateId } from '@/hooks/id.js'
import {
  type KanbanCard,
  type KanbanColumnDef,
  type KanbanLabelDef,
  kanbanAPI,
  kanbanKey,
} from '@/services/kanban.js'
import { btnDanger } from '@/styles/tokens.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const sectionTitle = css`
  font-size: 13px;
  font-weight: 600;
  color: var(--haze-color-text-secondary);
  margin-bottom: 4px;
`

const row = css`
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
`

const rowInput = css`
  flex: 1;
  min-height: auto;
  padding: 4px 8px;
  font-size: 13px;
`

const rowBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 8px;
  font-size: 12px;
`

const rowMeta = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  flex-shrink: 0;
`

const dangerTone = css`
  color: var(--haze-color-danger);
  border: 1px solid color-mix(in srgb, var(--haze-color-danger) 45%, transparent);
  background: color-mix(in srgb, var(--haze-color-danger) 8%, transparent);
`

const confirmBar = css`
  ${dangerTone};
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0 0 6px;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 12px;
`

const errorBar = css`
  ${dangerTone};
  font-size: 12px;
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 6px;
`

const addBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 12px;
  font-size: 12px;
  align-self: flex-start;
`

const actions = css`
  display: flex;
  justify-content: flex-end;
  gap: 8px;
`

type BoardConfigDialogProps = {
  projectId: string
  columns: KanbanColumnDef[]
  labels: KanbanLabelDef[]
  cards: KanbanCard[]
  onClose: () => void
}

export function BoardConfigDialog({
  projectId,
  columns: initColumns,
  labels: initLabels,
  cards,
  onClose,
}: BoardConfigDialogProps) {
  const qc = useQueryClient()
  const [columns, setColumns] = useState<KanbanColumnDef[]>(initColumns)
  const [labels, setLabels] = useState<KanbanLabelDef[]>(initLabels)
  const [newColumnName, setNewColumnName] = useState('')
  const [newLabelName, setNewLabelName] = useState('')
  const [newLabelColor, setNewLabelColor] = useState(DEFAULT_LABEL_COLOR)
  const [error, setError] = useState<string | null>(null)
  const [confirmLabelId, setConfirmLabelId] = useState<string | null>(null)

  const saveMutation = useMutation({
    mutationFn: () =>
      kanbanAPI.updateBoard(projectId, {
        columns,
        labels,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: kanbanKey(projectId) })
      onClose()
    },
    onError: (e: unknown) => {
      setError(messageOfOr(e, '保存失败'))
    },
  })

  const busy = saveMutation.isPending
  const dismiss = useDialogDismiss(onClose, busy)

  const addColumn = () => {
    if (!newColumnName.trim()) return
    setColumns((prev) => [...prev, { id: generateId(), name: newColumnName.trim() }])
    setNewColumnName('')
  }
  const updateColumnName = (id: string, name: string) => {
    setColumns((prev) => prev.map((c) => (c.id === id ? { ...c, name } : c)))
  }
  const removeColumn = (id: string) => {
    const count = cards.filter((c) => c.columnId === id).length
    if (count > 0) {
      setError(`该列中仍有 ${count} 张卡片，无法删除。请先移动或删除这些卡片。`)
      return
    }
    setError(null)
    setColumns((prev) => prev.filter((c) => c.id !== id))
  }

  const addLabel = () => {
    const draft = createLabelDraft(newLabelName, newLabelColor)
    if (!draft) return
    setLabels((prev) => [...prev, draft])
    setNewLabelName('')
  }
  const updateLabel = (id: string, patch: Partial<KanbanLabelDef>) => {
    setLabels((prev) => prev.map((l) => (l.id === id ? { ...l, name: l.name, ...patch } : l)))
  }
  const removeLabel = (id: string) => {
    setError(null)
    setLabels((prev) => prev.filter((l) => l.id !== id))
  }

  return (
    <Dialog
      onClose={dismiss}
      closeDisabled={busy}
      title="看板设置"
      width="min(560px, 92vw)"
      testId="board-config-overlay"
      footer={
        <div className={actions}>
          <Button
            onClick={dismiss}
            disabled={busy}
            style={{ minHeight: 'auto', minWidth: 'auto', padding: '6px 12px', fontSize: 12 }}
            variant="ghost"
          >
            取消
          </Button>
          <Button
            variant="solid"
            onClick={() => saveMutation.mutate()}
            disabled={busy}
            style={{ minHeight: 'auto', minWidth: 'auto', padding: '6px 12px', fontSize: 12 }}
          >
            保存
          </Button>
        </div>
      }
    >
      {error && (
        <div className={errorBar} data-testid="board-config-error">
          {error}
        </div>
      )}
      <div>
        <div className={sectionTitle}>列</div>
        {columns.map((col) => (
          <div key={col.id} className={row}>
            <SyncedInput
              className={rowInput}
              value={col.name}
              aria-label={`列名：${col.name}`}
              onChange={(v) => updateColumnName(col.id, v)}
            />
            <span className={rowMeta}>{cards.filter((c) => c.columnId === col.id).length} 卡</span>
            <Button
              className={`${btnDanger} ${rowBtn}`}
              variant="outline"
              onClick={() => removeColumn(col.id)}
              title={
                cards.some((c) => c.columnId === col.id)
                  ? '该列中仍有卡片，需先移动或删除卡片'
                  : '删除该列'
              }
            >
              删除
            </Button>
          </div>
        ))}
        <div className={row}>
          <SyncedInput
            className={rowInput}
            placeholder="新列名…"
            aria-label="新列名"
            value={newColumnName}
            onChange={(v) => setNewColumnName(v)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return
              if (e.key === 'Enter') addColumn()
            }}
          />
          <button type="button" className={addBtn} onClick={addColumn}>
            + 添加列
          </button>
        </div>
      </div>

      <div>
        <div className={sectionTitle}>标签</div>
        {labels.map((l) => {
          const usage = cards.filter((c) => (c.labels ?? []).includes(l.id)).length
          return (
            <div key={l.id}>
              <div className={row}>
                <SyncedInput
                  type="color"
                  className={colorSwatch}
                  value={l.color}
                  aria-label={`标签颜色：${l.name}`}
                  onChange={(v) => updateLabel(l.id, { color: v })}
                />
                <SyncedInput
                  className={rowInput}
                  value={l.name}
                  aria-label={`标签名：${l.name}`}
                  onChange={(v) => updateLabel(l.id, { name: v })}
                />
                <span className={rowMeta}>{usage > 0 ? `${usage} 卡在用` : '未使用'}</span>
                <Button
                  className={`${btnDanger} ${rowBtn}`}
                  variant="outline"
                  onClick={() => {
                    setError(null)
                    if (usage > 0) setConfirmLabelId(l.id)
                    else removeLabel(l.id)
                  }}
                  title={
                    usage > 0
                      ? `该标签正被 ${usage} 张卡片使用，删除并保存后会被清除`
                      : '删除该标签'
                  }
                  data-testid={`label-delete-${l.id}`}
                >
                  删除
                </Button>
              </div>
              {confirmLabelId === l.id && (
                <div
                  className={confirmBar}
                  role="alert"
                  data-testid={`label-delete-confirm-${l.id}`}
                >
                  <span>
                    「{l.name}」正被 {usage} 张卡片使用；保存后这些卡片上的该标签会被清除。
                  </span>
                  <Button
                    className={rowBtn}
                    variant="solid"
                    onClick={() => {
                      removeLabel(l.id)
                      setConfirmLabelId(null)
                    }}
                    data-testid={`label-delete-confirm-ok-${l.id}`}
                  >
                    确认删除
                  </Button>
                  <Button
                    className={rowBtn}
                    variant="ghost"
                    onClick={() => setConfirmLabelId(null)}
                    data-testid={`label-delete-confirm-cancel-${l.id}`}
                  >
                    取消
                  </Button>
                </div>
              )}
            </div>
          )
        })}
        <div className={row}>
          <SyncedInput
            type="color"
            className={colorSwatch}
            value={newLabelColor}
            aria-label="新标签颜色"
            onChange={(v) => setNewLabelColor(v)}
          />
          <SyncedInput
            className={rowInput}
            placeholder="新标签名…"
            aria-label="新标签名"
            value={newLabelName}
            onChange={(v) => setNewLabelName(v)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return
              if (e.key === 'Enter') addLabel()
            }}
          />
          <button type="button" className={addBtn} onClick={addLabel}>
            + 添加标签
          </button>
        </div>
      </div>

      {saveMutation.isError && (
        <DialogInlineError testId="board-config-save-error">
          保存失败：{messageOf(saveMutation.error)}
        </DialogInlineError>
      )}
    </Dialog>
  )
}
