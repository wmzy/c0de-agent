import { errorBar, restoreBtn } from '@/views/_shared/recycleStyles.js'

export type ErrorBarProps = {
  label: string
  message?: string | null
  onRetry?: () => void
  retryTestId?: string
  testId?: string
}

export function ErrorBar({ label, message, onRetry, retryTestId, testId }: ErrorBarProps) {
  return (
    <div className={errorBar} role="alert" data-testid={testId}>
      {label}
      {message ? `：${message}` : '，请稍后重试。'}{' '}
      {onRetry ? (
        <button type="button" className={restoreBtn} onClick={onRetry} data-testid={retryTestId}>
          重试
        </button>
      ) : null}
    </div>
  )
}
