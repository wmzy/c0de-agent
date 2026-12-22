import { css } from '@linaria/core'

export const inputStyle = css`
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
`

export const expandToggleBtn = css`
  font-size: 12px;
  color: var(--haze-color-primary);
  background: transparent;
  border: none;
  cursor: pointer;
`

export const cardStyle = css`
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
`

export const btnSm = css`
  min-height: auto;
  min-width: auto;
  padding: 4px 10px;
  font-size: 13px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  cursor: pointer;
  &:disabled,
  &[aria-disabled='true'] {
    color: var(--haze-color-text-muted);
    background: var(--haze-color-bg-muted);
    cursor: not-allowed;
  }
`

export const btnDanger = css`
  color: var(--c0de-danger-on-surface, var(--haze-color-danger));
  border-color: color-mix(in srgb, var(--haze-color-danger) 45%, var(--haze-color-border));
  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--haze-color-danger) 12%, var(--haze-color-bg-subtle));
  }
`

export const compactSelect = css`
  width: auto;
  min-width: 0;
  max-width: 220px;
  padding: 4px 28px 4px 8px;
  min-height: 28px;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
`
