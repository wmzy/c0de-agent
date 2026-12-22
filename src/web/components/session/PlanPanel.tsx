import { css } from '@linaria/core'

const card = css`
  margin: 8px 12px 0;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
`

const summary = css`
  padding: 6px 10px;
  cursor: pointer;
  font-weight: 600;
  color: var(--haze-color-text);
`

const body = css`
  margin: 0;
  padding: 8px 10px 10px;
  border-top: 1px solid var(--haze-color-border);
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.5;
`

type Props = {
  plan: string
}

function PlanPanel({ plan }: Props) {
  return (
    <details className={card} data-testid="plan-panel">
      <summary className={summary}>已批准的计划</summary>
      <pre className={body}>{plan}</pre>
    </details>
  )
}

export { PlanPanel }
