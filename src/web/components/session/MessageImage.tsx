import { css } from '@linaria/core'
import { useState } from 'react'

const thumb = css`
  display: block;
  max-width: min(320px, 100%);
  max-height: 240px;
  width: auto;
  height: auto;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  object-fit: contain;
`

const errorWrap = css`
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: min(320px, 100%);
  padding: 8px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
`

const errorTitle = css`
  font-weight: 600;
  color: var(--haze-color-text);
`

const retryBtn = css`
  align-self: flex-start;
  margin-top: 2px;
  padding: 4px 10px;
  min-height: 24px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  font: inherit;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: color-mix(in srgb, var(--haze-color-bg-subtle) 80%, var(--haze-color-text) 8%);
  }
  &:disabled {
    opacity: 0.6;
    cursor: default;
  }
`

export function MessageImage({ mediaType, data }: { mediaType: string; data: string }) {
  const [failed, setFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  if (failed) {
    return (
      <div className={errorWrap} role="alert" data-testid="message-image-error">
        <span className={errorTitle}>图片无法显示</span>
        <span>
          这条消息里的图片数据无法解码（{mediaType}）——可能是导入的历史消息中图片已损坏，
          或当前浏览器不支持该格式。
        </span>
        <button
          type="button"
          className={retryBtn}
          onClick={() => {
            setFailed(false)
            setReloadKey((k) => k + 1)
          }}
          data-testid="message-image-retry"
        >
          重试
        </button>
      </div>
    )
  }

  return (
    <img
      key={reloadKey}
      className={thumb}
      src={`data:${mediaType};base64,${data}`}
      alt="消息中的图片"
      loading="lazy"
      onError={() => setFailed(true)}
      data-testid="message-image"
    />
  )
}
