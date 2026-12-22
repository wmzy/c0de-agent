import { css } from '@linaria/core'
import { ApprovalCard } from 'haze-ui'
import { useEffect, useRef, useState } from 'react'

const dock = css`
  padding: 8px 12px;
  border-top: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  font-size: 13px;
`

const inputPreview = css`
  margin: 0;
  max-height: 80px;
  overflow: auto;
  font-size: 11px;
  opacity: 0.8;
  white-space: pre-wrap;
  word-break: break-word;
`

const planPreview = css`
  margin: 0;
  max-height: 240px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
`

const allowAlways = css`
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  white-space: nowrap;
  & input {
    min-height: auto;
    min-width: auto;
    margin: 0;
  }
`

type Props = {
  tool: string
  input: unknown
  allowAlways?: boolean
  onConfirm: (alwaysAllow: boolean) => void
  onCancel: () => void
}

function PermissionDock(props: Props) {
  const [alwaysAllow, setAlwaysAllow] = useState(false)
  const dockRef = useRef<HTMLDivElement>(null)
  const titleId = 'permission-dock-title'
  const inputId = 'permission-dock-input'
  const planInput = props.input as { plan?: unknown } | null | undefined
  const planText =
    props.tool === 'propose_plan' && typeof planInput?.plan === 'string' ? planInput.plan : null

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dockRef.current?.focus()
    return () => {
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  return (
    <div
      ref={dockRef}
      className={dock}
      data-testid="permission-dock"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={inputId}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          props.onCancel()
        }
      }}
    >
      <ApprovalCard
        title={
          <span id={titleId}>
            {planText !== null ? (
              '计划待批准'
            ) : (
              <>
                工具 <strong>{props.tool}</strong> 请求执行
              </>
            )}
          </span>
        }
        onApprove={() => props.onConfirm(alwaysAllow)}
        onDeny={props.onCancel}
        approveText={planText !== null ? '批准计划' : '允许'}
        denyText={planText !== null ? '拒绝计划' : '拒绝'}
      >
        <pre className={planText !== null ? planPreview : inputPreview} id={inputId}>
          {planText ?? JSON.stringify(props.input, null, 2)}
        </pre>
        {props.allowAlways && planText === null && (
          <label className={allowAlways}>
            <input
              type="checkbox"
              checked={alwaysAllow}
              onChange={(e) => setAlwaysAllow(e.target.checked)}
            />
            本会话始终允许该工具
          </label>
        )}
      </ApprovalCard>
    </div>
  )
}

export { PermissionDock }
