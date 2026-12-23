import { css } from '@linaria/core'
import type { ModelOverride, ProviderConfig } from '@shared/types/llm.js'
import { useState } from 'react'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import { CompatFields } from '@/components/settings/CompatFields.js'
import { enabledModelsOf, providerCandidates } from '@/components/settings/shared.js'
import {
  field,
  fieldInput,
  mutedHint,
  section,
  sectionTitle,
} from '@/components/settings/styles.js'
import { inputStyle } from '@/styles/tokens.js'
import { parseFiniteNumber } from '@/utils/format.js'

const modelPanel = css`
  grid-column: 1 / -1;
  margin-top: 4px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  padding: 8px;
`

const modelToolbar = css`
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 6px;
  flex-wrap: wrap;
`

const modelFilterInput = css`
  flex: 1;
  min-width: 120px;
  padding: 3px 6px;
  font-size: 12px;
`

const modelToolbarBtn = css`
  padding: 3px 8px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg-subtle);
  color: var(--haze-color-text);
  font-size: 11px;
  cursor: pointer;
`

const modelCountText = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
`

const modelList = css`
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 160px;
  overflow-y: auto;
`

const modelRow = css`
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  padding: 4px;
  border-bottom: 1px solid var(--haze-color-border);
`

const modelCapRow = css`
  display: flex;
  gap: 12px;
  padding-left: 22px;
  flex-wrap: wrap;
`

const modelCapField = css`
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--haze-color-text-secondary);
`

const modelCapInput = css`
  width: 90px;
  padding: 2px 4px;
  border: 1px solid var(--haze-color-border);
  border-radius: 3px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  font-size: 11px;
`

const modelAdvanced = css`
  padding-left: 22px;
  font-size: 11px;
`

const modelEmpty = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  padding: 4px;
`

const modelScopeHint = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  padding: 2px 0 4px;
`

interface ModelPanelProps {
  providers: ProviderConfig[]
  defaultProvider: string
  defaultModel: string
  onChange: (patch: { defaultProvider?: string; defaultModel?: string }) => void
}

function ModelPanel({ providers, defaultProvider, defaultModel, onChange }: ModelPanelProps) {
  const defaultProviderCandidates = providerCandidates(providers)
  const defaultProviderEntry = defaultProviderCandidates.find((p) => p.name === defaultProvider)
  const defaultModelCandidates = enabledModelsOf(defaultProviderCandidates, defaultProvider)

  const changeDefaultProvider = (name: string) => {
    const models = enabledModelsOf(providers, name)
    const keepModel = models.includes(defaultModel)
    onChange({
      defaultProvider: name,
      defaultModel: keepModel ? defaultModel : (models[0] ?? ''),
    })
  }

  return (
    <div className={section}>
      <h2 className={sectionTitle}>默认 Provider / Model</h2>
      {defaultProviderCandidates.length === 0 ? (
        <p className={mutedHint}>请先在上方「LLM Provider」添加并配置 Provider，再选择默认值。</p>
      ) : (
        <>
          <label className={field}>
            <span>Provider</span>
            <SyncedSelect
              className={fieldInput}
              value={defaultProvider}
              onValuesChange={(v) => changeDefaultProvider(v as string)}
              data-testid="default-provider-select"
            >
              {!defaultProviderCandidates.some((p) => p.name === defaultProvider) &&
              defaultProvider ? (
                <option value={defaultProvider}>{defaultProvider}（未配置）</option>
              ) : null}
              {defaultProviderCandidates.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </SyncedSelect>
          </label>
          <label className={field}>
            <span>Model</span>
            <SyncedSelect
              className={fieldInput}
              value={defaultModel}
              onValuesChange={(v) => onChange({ defaultModel: v as string })}
              data-testid="default-model-select"
            >
              {defaultModelCandidates.length === 0 ? (
                <option value="">
                  {defaultProviderEntry ? '该 Provider 暂无模型，请先添加' : '请先选择 Provider'}
                </option>
              ) : null}
              {!defaultModelCandidates.includes(defaultModel) && defaultModel ? (
                <option value={defaultModel}>{defaultModel}（未配置）</option>
              ) : null}
              {defaultModelCandidates.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </SyncedSelect>
          </label>
        </>
      )}
    </div>
  )
}

interface ProviderModelsPanelProps {
  models: Record<string, ModelOverride>
  onToggle: (modelName: string) => void
  onSetAll: (enabled: boolean, modelNames: string[]) => void
  onModelFieldChange: (modelName: string, patch: Partial<ModelOverride>) => void
}

function ProviderModelsPanel({
  models,
  onToggle,
  onSetAll,
  onModelFieldChange,
}: ProviderModelsPanelProps) {
  const [filter, setFilter] = useState('')
  const modelEntries = Object.entries(models)
  const totalCount = modelEntries.length
  const enabledCount = modelEntries.filter(([, v]) => v.enabled !== false).length
  const filterText = filter.toLowerCase()
  const filteredModels = filterText
    ? modelEntries.filter(([name]) => name.toLowerCase().includes(filterText))
    : modelEntries
  const batchTargets = filteredModels.map(([name]) => name)
  const batchScope = filterText
    ? `筛选出的 ${batchTargets.length} 个模型`
    : `全部 ${totalCount} 个模型`
  if (totalCount === 0) return null
  return (
    <div className={modelPanel} data-testid="provider-models">
      <div className={modelToolbar}>
        <SyncedInput
          className={`${inputStyle} ${modelFilterInput}`}
          value={filter}
          onChange={(v) => setFilter(v)}
          placeholder="过滤模型…"
          aria-label="按名称过滤模型"
          data-testid="provider-model-filter"
        />
        <button
          type="button"
          className={modelToolbarBtn}
          onClick={() => onSetAll(true, batchTargets)}
          disabled={batchTargets.length === 0}
          aria-label={`启用${batchScope}`}
          title={`启用${batchScope}`}
          data-testid="provider-models-enable-all"
        >
          启用所有
        </button>
        <button
          type="button"
          className={modelToolbarBtn}
          onClick={() => onSetAll(false, batchTargets)}
          disabled={batchTargets.length === 0}
          aria-label={`禁用${batchScope}`}
          title={`禁用${batchScope}`}
          data-testid="provider-models-disable-all"
        >
          禁用所有
        </button>
        <span className={modelCountText} data-testid="provider-models-count">
          {enabledCount} / {totalCount} 已启用
        </span>
      </div>
      {filterText ? (
        <div className={modelScopeHint} data-testid="provider-models-scope-hint">
          过滤生效中：批量启禁只作用于筛选出的 {batchTargets.length} 个模型
          {batchTargets.length === 0 ? '（当前无匹配）' : ''}，其余模型保持原状。
        </div>
      ) : null}
      <div className={modelList}>
        {filteredModels.length === 0 ? (
          <div className={modelEmpty}>无匹配模型</div>
        ) : (
          filteredModels.map(([name, override]) => {
            const on = override.enabled !== false
            return (
              <div key={name} className={modelRow}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onToggle(name)}
                    data-testid={`provider-model-toggle-${name}`}
                  />
                  <span>{name}</span>
                </label>
                <div className={modelCapRow}>
                  <label className={modelCapField}>
                    <span>上下文窗口</span>
                    <SyncedInput
                      type="number"
                      className={modelCapInput}
                      value={String(override.contextWindow ?? '')}
                      onChange={(v) => {
                        if (!v) {
                          onModelFieldChange(name, { contextWindow: undefined })
                          return
                        }
                        const parsed = parseFiniteNumber(v, 0)
                        if (parsed > 0) onModelFieldChange(name, { contextWindow: parsed })
                      }}
                      placeholder="留空=默认"
                      min={1000}
                      data-testid={`model-ctx-${name}`}
                    />
                  </label>
                  <label className={modelCapField}>
                    <span>最大输出</span>
                    <SyncedInput
                      type="number"
                      className={modelCapInput}
                      value={String(override.maxOutput ?? '')}
                      onChange={(v) => {
                        if (!v) {
                          onModelFieldChange(name, { maxOutput: undefined })
                          return
                        }
                        const parsed = parseFiniteNumber(v, 0)
                        if (parsed > 0) onModelFieldChange(name, { maxOutput: parsed })
                      }}
                      placeholder="留空=默认"
                      min={256}
                      data-testid={`model-output-${name}`}
                    />
                  </label>
                </div>
                <details className={modelAdvanced} data-testid={`model-compat-${name}`}>
                  <summary>高级兼容设置（compat）</summary>
                  <CompatFields
                    compat={override.compat}
                    onChange={(compat) => onModelFieldChange(name, { compat })}
                    testIdPrefix={`model-compat-${name}`}
                  />
                </details>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

export { ModelPanel, ProviderModelsPanel }
