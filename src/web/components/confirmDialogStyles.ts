import { css } from '@linaria/core'
import { disabledCss } from '@/styles/shared.js'

export const confirmBodyText = css`
  color: var(--haze-color-text-secondary);
  font-size: 13px;
  line-height: 1.5;
`

export const confirmActions = css`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
`

const confirmBtnBaseCss = `
  padding: 6px 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  color: var(--haze-color-text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
`

export const confirmBtn = css`
  ${confirmBtnBaseCss}

  &:hover {
    background: var(--haze-color-bg);
  }
`

export const confirmPrimaryBtn = css`
  ${confirmBtnBaseCss}
  border-color: var(--haze-color-primary, var(--haze-color-border));
  background: var(--haze-color-primary, var(--haze-color-bg-subtle));
  color: var(--haze-color-bg, #fff);
`

export const confirmWarningBtn = css`
  ${confirmBtnBaseCss}
  border-color: var(--haze-color-warning, var(--haze-color-border));
  background: var(--haze-color-warning, var(--haze-color-bg-subtle));
  color: var(--c0de-warning-on-solid, #fff);

  &:hover {
    background: var(--haze-color-warning, var(--haze-color-bg-subtle));
  }
`

export const confirmDangerBtn = css`
  ${confirmBtnBaseCss}
  border-color: var(--haze-color-danger);
  background: var(--haze-color-danger);
  color: var(--haze-color-danger-on-solid, #fff);

  &:hover {
    background: var(--haze-color-danger);
  }

  ${disabledCss}
`
