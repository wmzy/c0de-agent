import { css } from '@linaria/core'
import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useState } from 'react'
import { Dialog, useDialogDismiss } from '@/components/Dialog.js'
import { DialogInlineError } from '@/components/DialogInlineError.js'
import { DirectoryPicker } from '@/components/DirectoryPicker.js'
import { messageOf } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const hintStyle = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

export type DirectoryProjectDialogProps<T> = {
  title: string
  hint: string
  placeholder: string
  testId: string
  pendingLabel: string
  confirmLabel: string
  mutationFn: (dir: string) => Promise<T>
  invalidations: QueryKey[]
  onSuccess: (result: T) => void
  onClose: () => void
}

export function DirectoryProjectDialog<T>({
  title,
  hint,
  placeholder,
  testId,
  pendingLabel,
  confirmLabel,
  mutationFn,
  invalidations,
  onSuccess,
  onClose,
}: DirectoryProjectDialogProps<T>) {
  const qc = useQueryClient()
  const [directory, setDirectory] = useState('')
  const [error, setError] = useState<string | null>(null)

  const run = useMutation({
    mutationFn,
    onSuccess: (result) => {
      for (const queryKey of invalidations) qc.invalidateQueries({ queryKey })
      onSuccess(result)
      onClose()
    },
    onError: (err: unknown) => {
      setError(messageOf(err))
    },
  })

  const submit = () => {
    const dir = directory.trim().replace(/\/+$/, '')
    if (!dir) return
    if (run.isPending) return
    setError(null)
    run.mutate(dir)
  }

  const dismiss = useDialogDismiss(onClose, run.isPending)

  return (
    <Dialog
      onClose={dismiss}
      closeDisabled={run.isPending}
      title={title}
      testId={`${testId}-dialog`}
      footer={
        <>
          <Button onClick={dismiss} disabled={run.isPending} variant="outline">
            取消
          </Button>
          <Button
            onClick={submit}
            disabled={!directory.trim() || run.isPending}
            data-testid={`${testId}-confirm`}
            variant="outline"
          >
            {run.isPending ? pendingLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <DirectoryPicker
        value={directory}
        onChange={setDirectory}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return
          if (e.key === 'Enter') submit()
        }}
        placeholder={placeholder}
        testId={`${testId}-input`}
      />
      <div className={hintStyle}>{hint}</div>
      {error ? <DialogInlineError testId={`${testId}-error`}>{error}</DialogInlineError> : null}
    </Dialog>
  )
}
