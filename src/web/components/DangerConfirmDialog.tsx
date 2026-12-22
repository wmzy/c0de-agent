import { css } from '@linaria/core'
import { type ReactNode, useState } from 'react'
import { confirmBtn, confirmDangerBtn } from '@/components/confirmDialogStyles.js'
import { Dialog, useDialogDismiss } from '@/components/Dialog.js'
import { DialogInlineError } from '@/components/DialogInlineError.js'
import { SyncedInput } from '@/components/SyncedControls.js'

const desc = css`
  font-size: 13px;
  line-height: 1.6;
  color: var(--haze-color-text)
`

const dangerNote = css`
  font-size: 12px;
  color: var(--haze-color-danger);
`

const inputRow = css`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 13px;
  color: var(--haze-color-text-secondary);

  & > input {
    flex: 1;
    min-width: 0;
    padding: 6px 10px;
    border: 1px solid var(--haze-color-border);
    border-radius: 6px;
    background: var(--haze-color-bg);
    color: var(--haze-color-text);
    font-size: 13px;
    &:focus {
      outline: none;
      border-color: var(--haze-color-danger);
    }
  }
`

type DangerConfirmDialogProps = {
  open: boolean
  title: string
  description: ReactNode
  confirmWord: string
  confirmLabel?: string
  busy?: boolean
  error?: string | null
  secondaryAction?: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean }
  onConfirm: () => void
  onClose: () => void
}

export function DangerConfirmDialog({
  open,
  title,
  description,
  confirmWord,
  confirmLabel = '确认删除',
  busy = false,
  error = null,
  secondaryAction,
  onConfirm,
  onClose,
}: DangerConfirmDialogProps) {
  const [typed, setTyped] = useState('')
  const word = confirmWord.trim() || confirmLabel
  const [openedFor, setOpenedFor] = useState<{ open: boolean; word: string } | null>(null)
  if (open && (openedFor?.open !== true || openedFor.word !== word)) {
    setOpenedFor({ open: true, word })
    setTyped('')
  } else if (!open && openedFor !== null) {
    setOpenedFor(null)
  }
  const matched = typed === word
  const locked = busy || secondaryAction?.busy === true
  const dismiss = useDialogDismiss(onClose, locked)
  return (
    <Dialog
      open={open}
      onClose={dismiss}
      closeDisabled={locked}
      title={title}
      testId="danger-confirm-dialog"
      footer={
        <>
          <button type="button" className={confirmBtn} onClick={dismiss} disabled={locked}>
            取消
          </button>
          {secondaryAction && (
            <button
              type="button"
              className={confirmBtn}
              disabled={locked || secondaryAction.disabled === true}
              onClick={secondaryAction.onClick}
              data-testid="danger-secondary-btn"
            >
              {secondaryAction.busy === true ? '处理中…' : secondaryAction.label}
            </button>
          )}
          <button
            type="button"
            className={confirmDangerBtn}
            disabled={!matched || locked}
            onClick={onConfirm}
            data-testid="danger-confirm-btn"
          >
            {locked ? '执行中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className={desc}>{description}</div>
      <div className={dangerNote}>此操作不可恢复。</div>
      {error ? (
        <DialogInlineError testId="danger-error">
          {'⚠'} {error}
        </DialogInlineError>
      ) : null}
      <div className={inputRow}>
        <span>输入「{word}」以确认：</span>
        <SyncedInput
          value={typed}
          onChange={(v) => setTyped(v)}
          placeholder={word}
          data-testid="danger-confirm-input"
        />
      </div>
    </Dialog>
  )
}
