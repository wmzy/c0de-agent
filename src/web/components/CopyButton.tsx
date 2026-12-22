import { css } from '@linaria/core'
import { toast } from 'haze-ui'

const btn = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  &:hover {
    color: var(--haze-color-text);
  }
`

export function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const onClick = () => {
    if (!navigator.clipboard) {
      toast.danger('复制失败：浏览器不支持剪贴板')
      return
    }
    navigator.clipboard.writeText(text).then(
      () => toast.success('已复制'),
      () => toast.danger('复制失败：请允许剪贴板访问'),
    )
  }
  return (
    <button type="button" className={btn} onClick={onClick} data-testid="copy-button">
      {label}
    </button>
  )
}
