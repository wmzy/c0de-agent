import { css } from '@linaria/core'
import type { ReactNode } from 'react'
import { secondaryButton } from '@/views/_shared/bannerStyles.js'

const errorStateBase = `
  display: flex;
  flex-direction: column;
`

export const errorState = css`
  ${errorStateBase}
  align-items: flex-start;
  gap: 8px;
  padding: 12px;
`

export const errorStateCenter = css`
  ${errorStateBase}
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px 16px;
  text-align: center;
`

export const errorTitle = css`
  color: var(--haze-color-danger);
  font-size: 13px;
  font-weight: 600;
`

const errorTitleCenter = css`
  color: var(--haze-color-danger);
  font-size: 14px;
  font-weight: 600;
`

export const errorDetail = css`
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
`

const errorDetailCenter = css`
  max-width: 460px;
  color: var(--haze-color-text-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
`

const errorIcon = css`
  font-size: 32px;
`

export const centeredHint = css`
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  color: var(--haze-color-text-secondary);
  font-size: 14px;
  padding: 24px;
`

export type LoadErrorProps = {
  title?: ReactNode
  detail?: ReactNode
  onRetry?: () => void
  retryLabel?: string
  retryTestId?: string
  testId?: string
  center?: boolean
  alert?: boolean
  icon?: ReactNode
  children?: ReactNode
  className?: string
}

export function LoadError({
  title,
  detail,
  onRetry,
  retryLabel = '重试',
  retryTestId,
  testId,
  center = false,
  alert = true,
  icon,
  children,
  className,
}: LoadErrorProps) {
  return (
    <div
      className={[center ? errorStateCenter : errorState, className].filter(Boolean).join(' ')}
      role={alert ? 'alert' : undefined}
      data-testid={testId}
    >
      {icon ? <span className={errorIcon}>{icon}</span> : null}
      {title ? <span className={center ? errorTitleCenter : errorTitle}>{title}</span> : null}
      {detail ? <span className={center ? errorDetailCenter : errorDetail}>{detail}</span> : null}
      {onRetry ? (
        <button
          type="button"
          className={secondaryButton}
          onClick={onRetry}
          data-testid={retryTestId}
        >
          {retryLabel}
        </button>
      ) : null}
      {children}
    </div>
  )
}
