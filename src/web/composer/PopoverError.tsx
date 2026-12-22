import { css } from '@linaria/core'

const wrap = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--haze-color-danger, #e5484d);
`

const retry = css`
  flex: none;
  margin-left: auto;
  padding: 2px 8px;
  font-size: 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: none;
  color: inherit;
  cursor: pointer;
`

type Props = {
  message: string
  onRetry?: () => void
}

function PopoverError(props: Props) {
  return (
    <div className={wrap} role="alert" onMouseDown={(e) => e.preventDefault()}>
      <span>{props.message}</span>
      {props.onRetry ? (
        <button type="button" className={retry} onClick={props.onRetry}>
          重试
        </button>
      ) : null}
    </div>
  )
}

export { PopoverError }
