import { css } from '@linaria/core'
import { CopyButton } from '@/components/CopyButton.js'
import {
  confirmActions,
  confirmBodyText,
  confirmBtn,
  confirmWarningBtn,
} from '@/components/confirmDialogStyles.js'
import { Dialog, useDialogDismiss } from '@/components/Dialog.js'
import { DialogCancelButton } from '@/components/DialogCancelButton.js'
import { DialogInlineError } from '@/components/DialogInlineError.js'
import { disabledCss } from '@/styles/shared.js'

const btnDisabled = css`
  ${disabledCss}
`

const fileList = css`
  background: var(--haze-color-bg-subtle);
  border-radius: 4px;
  font-size: 12px;
  font-family: var(--haze-font-mono, monospace);
  color: var(--haze-color-text-secondary);
  padding: 8px 12px;
`

const sectionLabel = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  margin-bottom: 4px;
`

const messageBox = css`
  background: var(--haze-color-bg-subtle);
  border-radius: 4px;
  border: 1px solid var(--haze-color-border);
  padding: 8px 12px;
  margin: 0;
  font-family: var(--haze-font-mono, monospace);
  font-size: 12px;
  line-height: 1.5;
  color: var(--haze-color-text);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 30vh;
  overflow-y: auto;
`

const messageBoxWrap = css`
  margin-bottom: 12px;
`

const messageActions = css`
  display: flex;
  justify-content: flex-end;
  padding-top: 2px;
`

export function CommitReviewDialog({
  suggestions,
  message,
  busy = false,
  error = null,
  onAppendIgnore,
  onForce,
  onCancel,
}: {
  suggestions: string[]
  message: string
  busy?: boolean
  error?: string | null
  onAppendIgnore: () => void
  onForce: () => void
  onCancel: () => void
}) {
  const dismiss = useDialogDismiss(onCancel, busy)
  return (
    <Dialog
      onClose={dismiss}
      closeDisabled={busy}
      title="检测到可能需要忽略的文件"
      width="min(460px, 92vw)"
      testId="commit-review-dialog"
      footer={
        <div className={confirmActions}>
          <DialogCancelButton
            className={btnDisabled}
            onClick={dismiss}
            disabled={busy}
            testId="commit-review-cancel"
          />
          <button
            type="button"
            className={`${confirmBtn} ${btnDisabled}`}
            onClick={onForce}
            disabled={busy}
            data-testid="commit-review-force"
          >
            仍然提交
          </button>
          <button
            type="button"
            className={`${confirmWarningBtn} ${btnDisabled}`}
            onClick={onAppendIgnore}
            disabled={busy}
            data-testid="commit-review-ignore"
          >
            加入 .gitignore 再提交
          </button>
        </div>
      }
    >
      <div className={sectionLabel}>将要写入的 commit message</div>
      {message ? (
        <div className={messageBoxWrap}>
          <pre className={messageBox} data-testid="commit-review-message">
            {message}
          </pre>
          <div className={messageActions}>
            <CopyButton text={message} label="复制 message" />
          </div>
        </div>
      ) : (
        <div className={confirmBodyText} data-testid="commit-review-message-empty">
          未生成 commit message（提交后会由 Git 生成一条默认信息）。
        </div>
      )}
      <div className={confirmBodyText}>AI 检查变更内容后认为以下文件可能应该加入 .gitignore：</div>
      <div className={fileList}>
        {suggestions.map((s) => (
          <div key={s}>{s}</div>
        ))}
      </div>
      {error ? (
        <DialogInlineError testId="commit-review-error">
          {'⚠'} {error}
        </DialogInlineError>
      ) : null}
    </Dialog>
  )
}
