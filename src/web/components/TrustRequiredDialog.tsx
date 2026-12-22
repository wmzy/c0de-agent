import { css } from '@linaria/core'
import {
  confirmActions,
  confirmBodyText,
  confirmPrimaryBtn,
} from '@/components/confirmDialogStyles.js'
import { Dialog, useDialogDismiss } from '@/components/Dialog.js'
import { DialogCancelButton } from '@/components/DialogCancelButton.js'
import { DialogInlineError } from '@/components/DialogInlineError.js'

const riskList = css`
  margin: 10px 0 0;
  padding: 8px 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const riskItem = css`
  display: flex;
  gap: 8px;
  align-items: baseline;
`

export type TrustRiskItem = { kind: string; detail: string }

export function TrustRequiredDialog({
  projectName,
  items,
  error,
  busy = false,
  onConfirm,
  onCancel,
}: {
  projectName: string
  items: TrustRiskItem[]
  error?: string | null
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const dismiss = useDialogDismiss(onCancel, busy)
  return (
    <Dialog
      onClose={dismiss}
      closeDisabled={busy}
      title="信任此项目？"
      width="min(480px, 92vw)"
      testId="trust-required-dialog"
      footer={
        <div className={confirmActions}>
          <DialogCancelButton onClick={dismiss} disabled={busy} testId="trust-required-cancel" />
          <button
            type="button"
            className={confirmPrimaryBtn}
            onClick={onConfirm}
            disabled={busy}
            data-testid="trust-required-confirm"
          >
            {busy ? '信任中…' : '信任并继续'}
          </button>
        </div>
      }
    >
      <div className={confirmBodyText}>
        项目「{projectName}」的项目配置文件（<code>.c0de/config.json</code>）包含以下设置。
        这些设置来自项目仓库本身，可能随他人提交的代码一起进入你的机器：
      </div>
      <div className={riskList}>
        {items.map((item) => (
          <div className={riskItem} key={item.kind}>
            <span aria-hidden="true">⚠</span>
            <span>{item.detail}</span>
          </div>
        ))}
      </div>
      <div className={confirmBodyText}>
        信任后上述设置立即生效（项目插件需重启 serve 后加载），后续不再询问。
        请仅在确认该仓库来源可靠、且接受这些设置时信任。
      </div>
      {error ? <DialogInlineError testId="trust-required-error">{error}</DialogInlineError> : null}
    </Dialog>
  )
}
