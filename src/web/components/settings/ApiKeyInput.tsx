import { css } from '@linaria/core'
import { SyncedInput } from '@/components/SyncedControls.js'

const apiKeySavedBadge = css`
  font-size: 0.8em;
  color: var(--haze-color-success, #2a9d8f);
  white-space: nowrap;
`

const pwdField = css`
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
`

const pwdInput = css`
  flex: 1;
  min-width: 0;
`

function ApiKeyInput({
  id,
  stored,
  onCommit,
  testId = 'provider-apikey',
  ariaLabel,
}: {
  id?: string
  stored: string | undefined
  onCommit: (value: string) => void
  testId?: string
  ariaLabel?: string
}) {
  const isEnc = (stored ?? '').startsWith('enc:')
  const display = isEnc ? '' : (stored ?? '')
  return (
    <span className={pwdField}>
      <SyncedInput
        id={id}
        aria-label={ariaLabel}
        className={pwdInput}
        type="password"
        value={display}
        placeholder={isEnc ? '已加密保存（重新输入以修改）' : 'API Key'}
        onChange={onCommit}
        data-testid={testId}
      />
      {isEnc && (
        <span className={apiKeySavedBadge} data-testid={`${testId}-saved`}>
          ✓ 已加密
        </span>
      )}
    </span>
  )
}

export { ApiKeyInput }
