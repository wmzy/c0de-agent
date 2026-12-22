import { css } from '@linaria/core'
import { MOBILE } from '@/styles/breakpoints.js'

const section = css`
  padding: 16px;
  border-bottom: 1px solid var(--haze-color-border);
`

const sectionTitle = css`
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 10px;
`

const field = css`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;

  /* 标签文字不随控件宽度压缩（flex 子项默认 shrink:1，长 select 会把
   * 「主题」这类标签挤成竖排断行）；min-width:0 + 折行让超长标签能换行，
   * 不再成为把控件顶出视口的宽度地板。 */
  & > span:first-child {
    flex-shrink: 0;
    min-width: 0;
  }

  ${MOBILE} {
    flex-wrap: wrap;

    & > span:first-child {
      flex-basis: 100%;
      white-space: normal;
      overflow-wrap: anywhere;
    }
  }
`

const fieldInput = css`
  flex: 1;
  max-width: 320px;
  min-width: 0;
`

const hint = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  margin-top: 4px;
`

const checkRow = css`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  cursor: pointer;
`

const kvRow = css`
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 6px;
`

const mutedHint = css`
  color: var(--haze-color-text-secondary);
  font-size: 13px;
`

const hintMb = css`
  margin-bottom: 8px;
`

const settingsBannerBase = `
  padding: 10px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  font-size: 12px;
`

const settingsBannerDanger = css`
  ${settingsBannerBase}
  display: flex;
  align-items: center;
  gap: 8px;
  background: color-mix(in srgb, var(--haze-color-danger) 10%, transparent);
  color: var(--haze-color-text);
`

const settingsBannerWarning = css`
  ${settingsBannerBase}
  background: color-mix(in srgb, var(--haze-color-warning) 10%, transparent);
  color: var(--haze-color-text);
`

const settingsBannerWarningText = css`
  ${settingsBannerBase}
  background: color-mix(in srgb, var(--haze-color-warning) 10%, transparent);
  color: var(--haze-color-warning);
`

export {
  checkRow,
  field,
  fieldInput,
  hint,
  hintMb,
  kvRow,
  mutedHint,
  section,
  sectionTitle,
  settingsBannerDanger,
  settingsBannerWarning,
  settingsBannerWarningText,
}
