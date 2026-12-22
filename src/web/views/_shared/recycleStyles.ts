import { css } from '@linaria/core'

export const searchInput = css`
  margin: 8px 12px 0;
  padding: 6px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  font-size: 13px;
  min-height: auto;
  width: auto;
`

export const empty = css`
  padding: 16px 12px;
  color: var(--haze-color-text);
  opacity: 0.6;
  font-size: 13px;
  text-align: center;
`

export const errorBar = css`
  padding: 6px 12px;
  font-size: 12px;
  color: var(--haze-color-danger);
  border-bottom: 1px solid var(--haze-color-border);
`

export const restoreBtn = css`
  flex-shrink: 0;
  min-height: auto;
  min-width: auto;
  padding: 2px 8px;
  font-size: 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: var(--haze-color-primary);
  cursor: pointer;
  &:hover {
    border-color: var(--haze-color-primary);
  }
`

export const noticeBar = css`
  padding: 6px 12px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  border-bottom: 1px solid var(--haze-color-border);
`
