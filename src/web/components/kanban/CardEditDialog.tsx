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
import { SyncedInput, SyncedTextarea } from '@/components/SyncedControls.js'
import {
  type KanbanLabelDef,
  type KanbanPriority,
  kanbanAPI,
  kanbanKey,
} from '@/services/kanban.js'
import { btnDanger } from '@/styles/tokens.js'
import { messageOf } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const field = css`
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const fieldSet = css`
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
`

const label = css`
  font-size: 12px;
  font-weight: 500;
  color: var(--haze-color-text-secondary);
  min-height: auto;
  display: block;
  padding: 0;
`

const titleInput = css`
  font-size: 15px;
  font-weight: 500;
  min-height: auto;
  padding: 6px 10px;
`

const descTextarea = css`
  min-height: auto;
  font-size: 13px;
  resize: vertical;
  min-height: 80px;
`

const priorityRow = css`
  display: flex;
  gap: 6px;
`

const priorityBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 12px;
  font-size: 12px;
  border-radius: 4px;
`

const prioritySelectedHigh = css`
  background: var(--haze-color-danger);
  border-color: var(--haze-color-danger);
  color: var(--c0de-danger-on-solid, #fff);

  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--haze-color-danger);
    border-color: var(--haze-color-danger);
    color: var(--c0de-danger-on-solid, #fff);
  }
`

const prioritySelectedMedium = css`
  background: var(--haze-color-warning, #eab308);
  border-color: var(--haze-color-warning, #eab308);
  color: var(--c0de-warning-on-solid, #fff);

  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--haze-color-warning, #eab308);
    border-color: var(--haze-color-warning, #eab308);
    color: var(--c0de-warning-on-solid, #fff);
  }
`

const prioritySelectedLow = css`
  background: var(--haze-color-text-secondary);
  border-color: var(--haze-color-text-secondary);
  color: var(--c0de-primary-on-solid, #fff);

  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--haze-color-text-secondary);
    border-color: var(--haze-color-text-secondary);
    color: var(--c0de-primary-on-solid, #fff);
  }
`

const labelsGrid = css`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
`

const labelChip = css`
  display: inline-flex;
  align-items: stretch;
  border-radius: 4px;
  font-size: 12px;
  overflow: hidden;
  border: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
`

const labelChipSelected = css`
  border-color: currentColor;
`

const labelChipMain = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 4px 3px 8px;
  border: none;
  background: none;
  cursor: pointer;
  font-size: 12px;
  color: inherit;
  min-height: auto;
  min-width: auto;
  &:hover {
    filter: brightness(1.1);
  }
`

const labelChipDel = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 6px 3px 2px;
  border: none;
  background: none;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  color: var(--haze-color-text-secondary);
  min-height: auto;
  min-width: auto;
  &:hover {
    color: var(--haze-color-danger);
  }
`

const labelDot = css`
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
`

const labelHint = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  font-style: italic;
`

const labelCreateRow = css`
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
`

const labelNameInput = css`
  flex: 1;
  min-height: auto;
  padding: 3px 8px;
  font-size: 12px;
`

const labelAddBtn = css`
  min-height: auto;
  min-width: auto;
  padding: 3px 10px;
  font-size: 12px;
`

const actions = css`
  display: flex;
  justify-content: space-between;
  gap: 8px;
`

const actionsRight = css`
  display: flex;
  gap: 8px;
`

const PRIORITY_COLORS: Record<KanbanPriority, string> = {
  high: 'var(--c0de-danger-on-surface, var(--haze-color-danger))',
  medium: 'var(--haze-color-warning, #eab308)',
  low: 'var(--haze-color-text-secondary)',
}

const PRIORITY_LABELS: Record<KanbanPriority, string> = {
  high: '高',
  medium: '中',
  low: '低',
}

const PRIORITY_SELECTED: Record<KanbanPriority, string> = {
  high: prioritySelectedHigh,
  medium: prioritySelectedMedium,
  low: prioritySelectedLow,
}

type CardEditDialogProps = {
  projectId: string
  cardId: string
  initialTitle: string
  initialDescription: string | null
  initialPriority: KanbanPriority
  initialLabels: string[]
  boardLabels: KanbanLabelDef[]
  onClose: () => void
}

export function CardEditDialog({
  projectId,
  cardId,
  initialTitle,
  initialDescription,
  initialPriority,
  initialLabels,
  boardLabels,
  onClose,
}: CardEditDialogProps) {
  const qc = useQueryClient()
  const [titleVal, setTitleVal] = useState(initialTitle)
  const [description, setDescription] = useState(initialDescription ?? '')
  const [priority, setPriority] = useState<KanbanPriority>(initialPriority)
  const [selectedLabels, setSelectedLabels] = useState<Set<string>>(new Set(initialLabels))
  const [allLabels, setAllLabels] = useState<KanbanLabelDef[]>(boardLabels)
  const [newLabelName, setNewLabelName] = useState('')
  const [newLabelColor, setNewLabelColor] = useState(DEFAULT_LABEL_COLOR)

  const persistedLabelIds = new Set(boardLabels.map((l) => l.id))

  const saveMutation = useMutation({
    mutationFn: async () => {
      const labelsChanged =
        allLabels.length !== boardLabels.length ||
        allLabels.some((l) => !persistedLabelIds.has(l.id))
      if (labelsChanged) {
        await kanbanAPI.updateBoard(projectId, { labels: allLabels })
      }
      return kanbanAPI.updateCard(projectId, cardId, {
        title: titleVal.trim(),
        description: description.trim() || null,
        priority,
        labels: [...selectedLabels],
      })
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: kanbanKey(projectId) })
      onClose()
    },
  })

  const deleteMutation = useMutation({
    mutationFn: () => kanbanAPI.deleteCard(projectId, cardId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: kanbanKey(projectId) })
      onClose()
    },
  })

  const [deleteArmed, setDeleteArmed] = useState(false)
  const onDeleteClick = () => {
    if (!deleteArmed) {
      setDeleteArmed(true)
      return
    }
    deleteMutation.mutate()
  }

  const toggleLabel = (id: string) => {
    setSelectedLabels((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const addLabel = () => {
    const draft = createLabelDraft(newLabelName, newLabelColor)
    if (!draft) return
    setAllLabels((prev) => [...prev, draft])
    setSelectedLabels((prev) => new Set(prev).add(draft.id))
    setNewLabelName('')
  }

  const removeLabel = (id: string) => {
    if (persistedLabelIds.has(id)) return
    setAllLabels((prev) => prev.filter((l) => l.id !== id))
    setSelectedLabels((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const save = () => {
    if (!titleVal.trim()) return
    saveMutation.mutate()
  }

  const busy = saveMutation.isPending || deleteMutation.isPending
  const dismiss = useDialogDismiss(onClose, busy)

  return (
    <Dialog
      onClose={dismiss}
      closeDisabled={busy}
      title="编辑卡片"
      width="min(520px, 92vw)"
      testId="card-edit-overlay"
      footer={
        <div className={actions}>
          <Button
            className={btnDanger}
            variant="outline"
            onClick={onDeleteClick}
            disabled={deleteMutation.isPending}
            style={{ minHeight: 'auto', minWidth: 'auto', padding: '6px 12px', fontSize: 12 }}
            data-testid="card-delete-btn"
          >
            {deleteArmed ? '确认删除？（不可恢复）' : '删除'}
          </Button>
          <div className={actionsRight}>
            <Button
              variant="ghost"
              onClick={dismiss}
              disabled={busy}
              style={{ minHeight: 'auto', minWidth: 'auto', padding: '6px 12px', fontSize: 12 }}
            >
              取消
            </Button>
            <Button
              variant="solid"
              onClick={save}
              disabled={saveMutation.isPending || !titleVal.trim()}
              style={{ minHeight: 'auto', minWidth: 'auto', padding: '6px 12px', fontSize: 12 }}
            >
              保存
            </Button>
          </div>
        </div>
      }
    >
      <div className={field}>
        <span className={label}>标题</span>
        <SyncedInput
          className={titleInput}
          value={titleVal}
          onChange={(v) => setTitleVal(v)}
          aria-label="标题"
          data-testid="card-title-input"
        />
      </div>

      <div className={field}>
        <span className={label}>描述</span>
        <SyncedTextarea
          className={descTextarea}
          value={description}
          onChange={(v) => setDescription(v)}
          placeholder="添加详细描述…"
          aria-label="描述"
          data-testid="card-desc-input"
        />
      </div>

      <fieldset className={`${field} ${fieldSet}`}>
        <legend className={label}>优先级</legend>
        <div className={priorityRow}>
          {(Object.keys(PRIORITY_COLORS) as KanbanPriority[]).map((p) => (
            <button
              key={p}
              type="button"
              className={`${priorityBtn} ${priority === p ? PRIORITY_SELECTED[p] : ''}`}
              aria-pressed={priority === p}
              onClick={() => setPriority(p)}
              data-testid={`card-priority-${p}`}
              style={{ color: priority === p ? undefined : PRIORITY_COLORS[p] }}
            >
              {PRIORITY_LABELS[p]}
            </button>
          ))}
        </div>
      </fieldset>

      <div className={field}>
        <span className={label}>标签</span>
        {allLabels.length > 0 ? (
          <div className={labelsGrid}>
            {allLabels.map((l) => {
              const selected = selectedLabels.has(l.id)
              return (
                <span
                  key={l.id}
                  className={`${labelChip} ${selected ? labelChipSelected : ''}`}
                  style={{ color: l.color }}
                >
                  <button
                    type="button"
                    className={labelChipMain}
                    aria-pressed={selected}
                    title={selected ? '点击从本卡片移除该标签' : '点击添加到本卡片'}
                    onClick={() => toggleLabel(l.id)}
                  >
                    <span className={labelDot} style={{ background: l.color }} />
                    {l.name}
                  </button>
                  {!persistedLabelIds.has(l.id) && (
                    <button
                      type="button"
                      className={labelChipDel}
                      onClick={() => removeLabel(l.id)}
                      aria-label={`移除新标签 ${l.name}（尚未保存）`}
                      title="移除这个刚添加、尚未保存的标签"
                    >
                      ×
                    </button>
                  )}
                </span>
              )
            })}
          </div>
        ) : (
          <span className={labelHint}>暂无标签，可在下方创建</span>
        )}
        <div className={labelCreateRow}>
          <SyncedInput
            type="color"
            className={colorSwatch}
            value={newLabelColor}
            onChange={(v) => setNewLabelColor(v)}
            aria-label="标签颜色"
          />
          <SyncedInput
            className={labelNameInput}
            placeholder="新标签名…"
            aria-label="新标签名"
            value={newLabelName}
            onChange={(v) => setNewLabelName(v)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return
              if (e.key === 'Enter') addLabel()
            }}
          />
          <button type="button" className={labelAddBtn} onClick={addLabel}>
            + 添加
          </button>
        </div>
      </div>

      {(saveMutation.isError || deleteMutation.isError) && (
        <DialogInlineError testId="card-edit-error">
          操作失败：{messageOf(saveMutation.error ?? deleteMutation.error)}
        </DialogInlineError>
      )}
    </Dialog>
  )
}
