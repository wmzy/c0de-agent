import { css } from '@linaria/core'
import { Button } from 'haze-ui'
import { ellipsisCss } from '@/styles/shared.js'

const inlineNotice = css`
  ${ellipsisCss}
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  font-size: 12px;
  color: var(--haze-color-danger, #b3261e);
`

const stackedNotice = css`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 12px;
  font-size: 12px;
  color: var(--haze-color-danger, #b3261e);
`

const secondaryNotice = css`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

type LoadErrorNoticeProps = {
  message: string
  onRetry?: () => void
  stacked?: boolean
  tone?: 'danger' | 'secondary'
  testId: string
}

function LoadErrorNotice({
  message,
  onRetry,
  stacked = false,
  tone = 'danger',
  testId,
}: LoadErrorNoticeProps) {
  const retry = onRetry ? (
    <Button variant="outline" onClick={onRetry}>
      重试
    </Button>
  ) : null
  if (stacked) {
    return (
      <div className={stackedNotice} role="alert" data-testid={testId}>
        <div>{message}</div>
        {retry}
      </div>
    )
  }
  return (
    <span
      className={tone === 'secondary' ? secondaryNotice : inlineNotice}
      role="alert"
      data-testid={testId}
    >
      {message}
      {retry}
    </span>
  )
}

export { LoadErrorNotice }
