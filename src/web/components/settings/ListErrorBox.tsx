import { css } from '@linaria/core'

const inlineBox = css`
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--haze-color-danger);
  border-radius: 6px;
  color: var(--haze-color-danger);
  font-size: 12px;
`

const inlineRetryBtn = css`
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: inherit;
  font-size: 11px;
  padding: 0 6px;
  min-height: auto;
  min-width: auto;
  cursor: pointer;

  &:disabled {
    opacity: 0.45;
    cursor: default;
  }
`

const stackedBox = css`
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--haze-color-danger) 45%, transparent);
  border-radius: 8px;
`

const stackedTitle = css`
  color: var(--haze-color-danger);
  font-size: 13px;
  font-weight: 600;
`

const stackedDetail = css`
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  /* 后端 message 可能是长路径/长句，窄栏内必须断行 */
  overflow-wrap: anywhere;
`

const stackedRetryBtn = css`
  align-self: flex-start;
  padding: 4px 14px;
  font-size: 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  cursor: pointer;

  &:hover:not(:disabled):not([aria-disabled='true']) {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

type ListErrorBoxProps = {
  title: string
  lines?: string[]
  variant?: 'inline' | 'stacked'
  testId: string
  onRetry?: () => void
  retryTestId?: string
  retrying?: boolean
}

function ListErrorBox(props: ListErrorBoxProps) {
  const stacked = props.variant === 'stacked'
  const lines = props.lines ?? []
  return (
    <div className={stacked ? stackedBox : inlineBox} role="alert" data-testid={props.testId}>
      <span className={stacked ? stackedTitle : undefined}>{props.title}</span>
      {lines.map((line) => (
        <span key={line} className={stacked ? stackedDetail : undefined}>
          {line}
        </span>
      ))}
      {props.onRetry ? (
        <button
          type="button"
          className={stacked ? stackedRetryBtn : inlineRetryBtn}
          onClick={() => props.onRetry?.()}
          disabled={props.retrying}
          data-testid={props.retryTestId}
        >
          重试
        </button>
      ) : null}
    </div>
  )
}

export { ListErrorBox }
