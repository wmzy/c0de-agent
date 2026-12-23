import { css } from '@linaria/core'
import type { ModelOverride, ProviderConfig } from '@shared/types/llm.js'
import { Button, ConfirmDialog } from 'haze-ui'
import { useRef, useState } from 'react'
import { ProviderCatalogDialog } from '@/components/ProviderCatalogDialog.js'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import { ApiKeyInput } from '@/components/settings/ApiKeyInput.js'
import { CompatFields } from '@/components/settings/CompatFields.js'
import { ProviderModelsPanel } from '@/components/settings/ModelPanel.js'
import { section, sectionTitle } from '@/components/settings/styles.js'
import type { TestResult } from '@/services/provider.js'
import { providerAPI } from '@/services/provider.js'
import { MOBILE } from '@/styles/breakpoints.js'
import { btnDanger } from '@/styles/tokens.js'
import { messageOf } from '@/utils/errors.js'

const providerRow = css`
  display: grid;
  grid-template-columns: 1fr 1fr 1fr 1fr auto auto;
  gap: 8px;
  align-items: end;
  padding: 10px;
  margin-bottom: 8px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  ${MOBILE} {
    /* 窄屏：6 列改 2 列；长字段（URL/API Key）由 providerFieldWide 整行展开 */
    grid-template-columns: 1fr 1fr;
  }
`

const providerField = css`
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;

  & input,
  & select {
    width: 100%;
    min-width: 0;
  }
`

const providerFieldLabel = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const providerFieldWide = css`
  ${MOBILE} {
    grid-column: 1 / -1;
  }
`

const testResultSpan = css`
  grid-column: 1 / -1;
  font-size: 0.85em;
`

const testOk = css`
  color: var(--haze-color-success);
`

const testErr = css`
  color: var(--haze-color-danger);
`

const buttonRow = css`
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
`

const providerAdvanced = css`
  grid-column: 1 / -1;
  font-size: 12px;
`

const sourceLink = css`
  color: var(--haze-color-primary);
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
`

interface ProviderPanelProps {
  providers: ProviderConfig[]
  onProvidersChange: (
    updater: (providers: ProviderConfig[]) => ProviderConfig[],
    epoch?: number,
  ) => void
  getDraftEpoch?: () => number
}

function ProviderPanel({ providers, onProvidersChange, getDraftEpoch }: ProviderPanelProps) {
  const [testResults, setTestResults] = useState<
    Record<number, { loading: boolean; result?: TestResult }>
  >({})
  const removedRowLogRef = useRef<number[]>([])
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [pendingRemove, setPendingRemove] = useState<ProviderConfig | null>(null)

  const addProviderFromCatalog = (provider: ProviderConfig) => {
    onProvidersChange((prev) => [...prev, provider])
  }

  const addProvider = () => {
    const newProvider: ProviderConfig = {
      name: '',
      protocol: 'openai-compat',
      apiKey: '',
      baseURL: '',
    }
    onProvidersChange((prev) => [...prev, newProvider])
  }

  const removeProvider = (provider: ProviderConfig) => {
    const index = providers.indexOf(provider)
    if (index === -1) return
    setPendingRemove(null)
    removedRowLogRef.current.push(index)
    setTestResults((prev) => {
      const next: typeof prev = {}
      for (const [key, value] of Object.entries(prev)) {
        const i = Number(key)
        if (i === index) continue
        next[i > index ? i - 1 : i] = value
      }
      return next
    })
    onProvidersChange((prev) => prev.filter((p) => p !== provider))
  }

  const currentRowIndex = (startedAt: number): number | null => {
    let landed = startedAt
    for (const removed of removedRowLogRef.current) {
      if (removed < landed) landed -= 1
      else if (removed === landed) return null
    }
    return landed
  }

  const updateProvider = (index: number, field: keyof ProviderConfig, value: string) => {
    onProvidersChange((prev) => prev.map((p, i) => (i === index ? { ...p, [field]: value } : p)))
  }

  const updateModels = (
    providerIndex: number,
    fn: (models: Record<string, ModelOverride>) => Record<string, ModelOverride>,
  ) => {
    onProvidersChange((prev) =>
      prev.map((p, i) => (i === providerIndex ? { ...p, models: fn(p.models ?? {}) } : p)),
    )
  }

  const toggleModel = (providerIndex: number, modelName: string) => {
    updateModels(providerIndex, (models) => {
      const next = { ...models }
      const cur = next[modelName] ?? {}
      next[modelName] = { ...cur, enabled: !(cur.enabled ?? true) }
      return next
    })
  }

  const setAllModels = (providerIndex: number, enabled: boolean, modelNames: string[]) => {
    const targets = new Set(modelNames)
    updateModels(providerIndex, (models) =>
      Object.fromEntries(
        Object.entries(models).map(([k, v]) => [
          k,
          { ...v, enabled: targets.has(k) ? enabled : v.enabled },
        ]),
      ),
    )
  }

  const updateProviderCompat = (providerIndex: number, compat: ProviderConfig['compat']) => {
    onProvidersChange((prev) =>
      prev.map((p, i) => {
        if (i !== providerIndex) return p
        const { compat: _removed, ...rest } = p
        return compat !== undefined ? { ...rest, compat } : rest
      }),
    )
  }

  const updateModelField = (
    providerIndex: number,
    modelName: string,
    patch: Partial<ModelOverride>,
  ) => {
    updateModels(providerIndex, (models) => ({
      ...models,
      [modelName]: { ...(models[modelName] ?? {}), ...patch },
    }))
  }

  const testProvider = async (index: number, baseURL: string, apiKey: string) => {
    setTestResults((prev) => ({ ...prev, [index]: { loading: true } }))
    const epoch = getDraftEpoch?.()
    try {
      const result = await providerAPI.test(baseURL, apiKey)
      const landed = currentRowIndex(index)
      if (landed === null) return
      setTestResults((prev) => ({ ...prev, [landed]: { loading: false, result } }))
      if (result.ok) {
        const detected = result.models
        onProvidersChange(
          (prev) =>
            prev.map((p, i) => {
              if (i !== landed) return p
              const existing = p.models ?? {}
              const next = { ...existing }
              for (const m of detected) {
                if (!(m in next)) next[m] = {}
              }
              return { ...p, models: next }
            }),
          epoch,
        )
      }
    } catch (err) {
      const landed = currentRowIndex(index)
      if (landed === null) return
      setTestResults((prev) => ({
        ...prev,
        [landed]: {
          loading: false,
          result: {
            ok: false,
            error: messageOf(err),
          },
        },
      }))
    }
  }

  return (
    <div className={section}>
      <h2 className={sectionTitle}>LLM Provider</h2>
      {providers.map((provider, index) => {
        const test = testResults[index]
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: 受控表单列表，name 输入会改 key 导致重挂载失焦
            key={index}
            className={providerRow}
            data-testid="provider-row"
          >
            <div className={providerField}>
              <label className={providerFieldLabel} htmlFor={`provider-name-${index}`}>
                名称
              </label>
              <SyncedInput
                id={`provider-name-${index}`}
                value={provider.name}
                onChange={(v) => updateProvider(index, 'name', v)}
                placeholder="名称"
              />
            </div>
            <div className={providerField}>
              <label className={providerFieldLabel} htmlFor={`provider-protocol-${index}`}>
                协议
              </label>
              <SyncedSelect
                id={`provider-protocol-${index}`}
                value={provider.protocol ?? 'openai-compat'}
                onValuesChange={(v) => updateProvider(index, 'protocol', v as string)}
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="google">Google</option>
                <option value="openai-compat">OpenAI Compatible</option>
              </SyncedSelect>
            </div>
            <div className={`${providerField} ${providerFieldWide}`}>
              <label className={providerFieldLabel} htmlFor={`provider-url-${index}`}>
                URL
              </label>
              <SyncedInput
                id={`provider-url-${index}`}
                value={provider.baseURL ?? ''}
                onChange={(v) => updateProvider(index, 'baseURL', v)}
                placeholder="https://api.openai.com/v1"
              />
            </div>
            <div className={`${providerField} ${providerFieldWide}`}>
              <label className={providerFieldLabel} htmlFor={`provider-apikey-${index}`}>
                API Key
              </label>
              <ApiKeyInput
                id={`provider-apikey-${index}`}
                stored={provider.apiKey}
                onCommit={(value) => updateProvider(index, 'apiKey', value)}
              />
            </div>
            <Button
              variant="outline"
              onClick={() => testProvider(index, provider.baseURL ?? '', provider.apiKey)}
              disabled={test?.loading === true}
              data-testid="provider-test"
            >
              {test?.loading ? '测试中…' : '测试'}
            </Button>
            <Button
              className={btnDanger}
              variant="outline"
              onClick={() => setPendingRemove(provider)}
              data-testid="provider-remove"
            >
              删除
            </Button>
            {test?.result && (
              <span className={`${testResultSpan} ${test.result.ok ? testOk : testErr}`}>
                {test.result.ok
                  ? `\u2713 连接成功，${test.result.models.length} 个模型`
                  : `\u2717 ${test.result.error}`}
              </span>
            )}
            <ProviderModelsPanel
              models={provider.models ?? {}}
              onToggle={(name) => toggleModel(index, name)}
              onSetAll={(enabled, modelNames) => setAllModels(index, enabled, modelNames)}
              onModelFieldChange={(name, patch) => updateModelField(index, name, patch)}
            />
            <div className={providerAdvanced}>
              <details data-testid={`provider-compat-${index}`}>
                <summary>高级兼容设置（compat）</summary>
                <CompatFields
                  compat={provider.compat}
                  onChange={(compat) => updateProviderCompat(index, compat)}
                  testIdPrefix={`provider-compat-${index}`}
                />
              </details>
            </div>
          </div>
        )
      })}
      <div className={buttonRow}>
        <Button onClick={addProvider} data-testid="provider-add" variant="outline">
          + 手动添加
        </Button>
        <Button onClick={() => setCatalogOpen(true)} data-testid="provider-catalog">
          从 models.dev 选择
        </Button>
        <span className={providerFieldLabel}>
          数据源：
          <a className={sourceLink} href="https://models.dev" target="_blank" rel="noreferrer">
            models.dev
          </a>
        </span>
      </div>
      {catalogOpen && (
        <ProviderCatalogDialog
          onClose={() => setCatalogOpen(false)}
          onSelect={addProviderFromCatalog}
        />
      )}
      {pendingRemove !== null && providers.includes(pendingRemove) && (
        <ConfirmDialog
          open
          onClose={() => setPendingRemove(null)}
          onConfirm={() => removeProvider(pendingRemove)}
          title={`删除 Provider「${pendingRemove.name || pendingRemove.baseURL || '未命名'}」`}
          confirmText="删除"
          cancelText="取消"
          variant="danger"
        >
          将从配置中移除该 Provider，其 baseURL 与 API Key 不会自动备份；保存设置后该 Provider
          不再可用于对话，确定删除？
        </ConfirmDialog>
      )}
    </div>
  )
}

export { ProviderPanel }
