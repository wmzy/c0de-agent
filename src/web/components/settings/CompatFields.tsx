import { css } from '@linaria/core'
import type { OpenAICompatConfig } from '@shared/types/llm.js'
import { useEffect, useState } from 'react'
import { SyncedSelect, SyncedTextarea } from '@/components/SyncedControls.js'
import { field, fieldInput, hint } from '@/components/settings/styles.js'
import { isPlainObject } from '@/utils/config-shape.js'

const compatExtraBody = css`
  width: 100%;
  min-height: 96px;
  font-family: monospace;
  font-size: 12px;
`

const compatError = css`
  color: var(--haze-color-danger);
  font-size: 12px;
  white-space: pre-wrap;
`

function cleanCompat(compat: OpenAICompatConfig): OpenAICompatConfig | undefined {
  const out: OpenAICompatConfig = {}
  if (compat.maxTokensField !== undefined) out.maxTokensField = compat.maxTokensField
  if (compat.reasoningParam !== undefined) out.reasoningParam = compat.reasoningParam
  if (compat.supportsDeveloperRole !== undefined) {
    out.supportsDeveloperRole = compat.supportsDeveloperRole
  }
  if (compat.extraBody !== undefined && Object.keys(compat.extraBody).length > 0) {
    out.extraBody = compat.extraBody
  }
  return Object.keys(out).length > 0 ? out : undefined
}

interface CompatFieldsProps {
  compat: OpenAICompatConfig | undefined
  onChange: (compat: OpenAICompatConfig | undefined) => void
  testIdPrefix: string
}

function CompatFields({ compat, onChange, testIdPrefix }: CompatFieldsProps) {
  const current = compat ?? {}
  const [extraText, setExtraText] = useState(() => JSON.stringify(current.extraBody ?? {}, null, 2))
  const [extraError, setExtraError] = useState<string | null>(null)

  useEffect(() => {
    setExtraText(JSON.stringify(current.extraBody ?? {}, null, 2))
  }, [current.extraBody])

  const patch = (next: Partial<OpenAICompatConfig>) => {
    onChange(cleanCompat({ ...current, ...next }))
  }

  const commitExtraBody = () => {
    const raw = extraText.trim()
    if (raw.length === 0) {
      setExtraError(null)
      if (current.extraBody !== undefined) patch({ extraBody: undefined })
      return
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!isPlainObject(parsed)) {
        setExtraError('extraBody 必须是 JSON 对象')
        return
      }
      setExtraError(null)
      patch({ extraBody: parsed })
    } catch {
      setExtraError('extraBody 不是合法 JSON')
    }
  }

  return (
    <div>
      <label className={field}>
        <span>max_tokens 字段</span>
        <SyncedSelect
          className={fieldInput}
          value={current.maxTokensField ?? ''}
          onValuesChange={(v) =>
            patch({
              maxTokensField: v === '' ? undefined : (v as OpenAICompatConfig['maxTokensField']),
            })
          }
          data-testid={`${testIdPrefix}-max-tokens-field`}
        >
          <option value="">默认（max_tokens）</option>
          <option value="max_tokens">max_tokens</option>
          <option value="max_completion_tokens">max_completion_tokens</option>
        </SyncedSelect>
      </label>
      <label className={field}>
        <span>推理字段</span>
        <SyncedSelect
          className={fieldInput}
          value={current.reasoningParam ?? ''}
          onValuesChange={(v) =>
            patch({
              reasoningParam: v === '' ? undefined : (v as OpenAICompatConfig['reasoningParam']),
            })
          }
          data-testid={`${testIdPrefix}-reasoning-param`}
        >
          <option value="">默认（跟随请求）</option>
          <option value="reasoning_effort">reasoning_effort</option>
          <option value="enable_thinking">enable_thinking</option>
          <option value="none">none（关闭）</option>
        </SyncedSelect>
      </label>
      <label className={field}>
        <input
          type="checkbox"
          checked={current.supportsDeveloperRole === true}
          onChange={(e) => patch({ supportsDeveloperRole: e.target.checked ? true : undefined })}
          data-testid={`${testIdPrefix}-developer-role`}
        />
        <span>使用 developer 角色替代 system</span>
      </label>
      <label className={field}>
        <span>附加 body（JSON）</span>
        <SyncedTextarea
          className={compatExtraBody}
          value={extraText}
          onChange={(v) => setExtraText(v)}
          onBlur={commitExtraBody}
          data-testid={`${testIdPrefix}-extra-body`}
        />
      </label>
      {extraError ? (
        <div className={compatError} data-testid={`${testIdPrefix}-extra-body-error`}>
          {extraError}
        </div>
      ) : null}
      <div className={hint}>
        compat 仅在 openai-compat 协议下生效；extraBody 会覆盖同名请求字段。
      </div>
    </div>
  )
}

export type { CompatFieldsProps }
export { CompatFields, cleanCompat }
