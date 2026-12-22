import { useRef, useState } from 'react'
import {
  confirmActions,
  confirmBodyText,
  confirmBtn,
  confirmPrimaryBtn,
} from '@/components/confirmDialogStyles.js'
import { Dialog, useDialogDismiss } from '@/components/Dialog.js'
import { DialogCancelButton } from '@/components/DialogCancelButton.js'

export function SegmentBreakDialog({
  activeSegment,
  onConfirm,
  onCompact,
  onCancel,
}: {
  activeSegment: { provider: string; model: string; tools: string[] }
  onConfirm: () => void | Promise<void>
  onCompact: () => void | Promise<void>
  onCancel: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const busyRef = useRef(false)
  const run = (fn: () => void | Promise<void>, isCompact: boolean) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    if (isCompact) setCompacting(true)
    const done = () => {
      busyRef.current = false
      setBusy(false)
      setCompacting(false)
    }
    let result: void | Promise<void>
    try {
      result = fn()
    } catch (err) {
      done()
      throw err
    }
    void Promise.resolve(result).finally(done)
  }
  const dismiss = useDialogDismiss(onCancel, busy)
  return (
    <Dialog
      onClose={dismiss}
      closeDisabled={busy}
      title="切换模型或工具"
      width="min(420px, 92vw)"
      testId="segment-break-dialog"
      footer={
        <div className={confirmActions}>
          <DialogCancelButton onClick={dismiss} disabled={busy} testId="segment-break-cancel" />
          <button
            type="button"
            className={confirmBtn}
            onClick={() => run(onCompact, true)}
            disabled={busy}
            data-testid="segment-break-compact"
          >
            {compacting ? '压缩中…' : '顺便压缩会话'}
          </button>
          <button
            type="button"
            className={confirmPrimaryBtn}
            onClick={() => run(onConfirm, false)}
            disabled={busy}
            data-testid="segment-break-confirm"
          >
            继续
          </button>
        </div>
      }
    >
      <div className={confirmBodyText}>
        当前对话使用 {activeSegment.provider}/{activeSegment.model}（{activeSegment.tools.length}{' '}
        个工具）。切换后，新消息将基于新的模型/工具继续；之前的对话内容会完整保留，
        但不再作为新回复的直接上下文基础——新段首轮需重新读取整个上下文， 可能产生额外的 token
        费用。「顺便压缩会话」会先把早前对话总结成摘要， 让新模型快速了解背景，同时降低新段的 token
        开销。
      </div>
    </Dialog>
  )
}
