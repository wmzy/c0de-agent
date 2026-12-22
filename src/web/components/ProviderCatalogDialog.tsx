import { css } from '@linaria/core'
import type { ModelOverride, ProviderConfig, ProviderProtocol } from '@shared/types/llm.js'
import { useQuery } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useMemo, useState } from 'react'
import { Dialog } from '@/components/Dialog.js'
import { LoadErrorNotice } from '@/components/LoadErrorNotice.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import type { CatalogModel, CatalogProvider } from '@/services/catalog.js'
import { catalogAPI, catalogProviderModelsKey, catalogProvidersKey } from '@/services/catalog.js'
import { inputStyle } from '@/styles/tokens.js'
import { messageOf } from '@/utils/errors.js'

const searchBar = css`
  width: 100%;
  padding: 8px 10px;
  font-size: 13px;
  &:focus {
    outline: none;
    border-color: var(--haze-color-primary);
  }
`

const listContainer = css`
  flex: 1;
  overflow-y: auto;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
`

const providerItem = css`
  width: 100%;
  padding: 10px 12px;
  border: none;
  border-bottom: 1px solid var(--haze-color-border);
  background: transparent;
  color: var(--haze-color-text);
  cursor: pointer;
  text-align: left;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  &:hover {
    background: var(--haze-color-bg-subtle);
  }
`

const providerItemSelected = css`
  background: var(--haze-color-bg-subtle);
`

const providerName = css`
  font-weight: 500;
  font-size: 13px;
`

const providerMeta = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
`

const modelCount = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  background: var(--haze-color-bg-subtle);
  padding: 2px 8px;
  border-radius: 10px;
`

const actions = css`
  display: flex;
  gap: 8px;
  justify-content: flex-end;
`

const detailPanel = css`
  flex: 1;
  overflow-y: auto;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  padding: 8px;
`

const modelItem = css`
  padding: 6px 10px;
  margin-bottom: 4px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
`

const modelName = css`
  font-weight: 500;
`

const modelTags = css`
  display: flex;
  gap: 4px;
`

const modelTag = css`
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  border: 1px solid var(--haze-color-border);
  color: var(--haze-color-text-secondary);
`

const modelTagActive = css`
  border-color: var(--haze-color-primary);
  color: var(--haze-color-primary);
`

const sourceLink = css`
  font-size: 11px;
  color: var(--haze-color-primary);
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
`

const catalogBody = css`
  display: flex;
  gap: 8px;
  flex: 1;
  min-height: 0;
`

const listFixed = css`
  flex: 0 0 240px;
`

const catalogHint = css`
  padding: 12px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const catalogItemHead = css`
  margin-bottom: 8px;
`

const keptSelection = css`
  margin-top: 6px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

function npmToProtocol(npm?: string): ProviderProtocol {
  if (!npm) return 'openai-compat'
  if (npm.includes('anthropic')) return 'anthropic'
  if (npm.includes('google')) return 'google'
  if (npm === '@ai-sdk/openai') return 'openai'
  return 'openai-compat'
}

function toModelOverride(m: CatalogModel): ModelOverride {
  return {
    ...(m.context > 0 ? { contextWindow: m.context } : {}),
    ...(m.output > 0 ? { maxOutput: m.output } : {}),
    supportsTools: m.toolCall,
    supportsVision: m.attachment,
    supportsThinking: m.reasoning,
    ...(m.costInput != null ? { costPer1kInput: m.costInput / 1000 } : {}),
    ...(m.costOutput != null ? { costPer1kOutput: m.costOutput / 1000 } : {}),
  }
}

function toProviderConfig(p: CatalogProvider, models: CatalogModel[]): ProviderConfig {
  const config: ProviderConfig = {
    name: p.name,
    protocol: npmToProtocol(p.npm),
    baseURL: p.api ?? '',
    apiKey: '',
  }
  if (models.length > 0) {
    config.models = Object.fromEntries(models.map((m) => [m.id, toModelOverride(m)] as const))
  }
  return config
}

type ProviderCatalogDialogProps = {
  onClose: () => void
  onSelect: (provider: ProviderConfig) => void
}

export function ProviderCatalogDialog({ onClose, onSelect }: ProviderCatalogDialogProps) {
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const {
    data: providersData,
    isLoading: providersLoading,
    isError: providersError,
    error: providersErr,
    refetch: refetchProviders,
  } = useQuery({
    queryKey: catalogProvidersKey(),
    queryFn: () => catalogAPI.listProviders(),
    retry: false,
  })

  const {
    data: modelsData,
    isLoading: modelsLoading,
    isError: modelsError,
    error: modelsErr,
    refetch: refetchModels,
  } = useQuery({
    queryKey: catalogProviderModelsKey(selectedId ?? ''),
    queryFn: () => catalogAPI.getProviderModels(selectedId ?? ''),
    enabled: !!selectedId,
    retry: false,
  })

  const filtered = useMemo(() => {
    if (!providersData) return []
    const providers = providersData.providers
    if (!query.trim()) return providers
    const lower = query.toLowerCase()
    return providers.filter(
      (p) => p.name.toLowerCase().includes(lower) || p.id.toLowerCase().includes(lower),
    )
  }, [providersData, query])

  const selectedProvider = providersData?.providers.find((p) => p.id === selectedId) ?? null

  const handleSelect = () => {
    if (!selectedProvider) return
    if (modelsError) return
    if (modelsLoading || !modelsData) return
    onSelect(toProviderConfig(selectedProvider, modelsData.models))
    onClose()
  }

  return (
    <Dialog
      onClose={onClose}
      title="从 models.dev 目录选择 Provider"
      width="min(720px, 92vw)"
      testId="provider-catalog-dialog"
      footer={
        <div className={actions}>
          <Button onClick={onClose} variant="outline">
            取消
          </Button>
          <Button
            onClick={handleSelect}
            disabled={!selectedProvider || modelsError || modelsLoading || !modelsData}
            data-testid="catalog-confirm"
            variant="outline"
          >
            选择此 Provider
          </Button>
        </div>
      }
    >
      <SyncedInput
        className={`${inputStyle} ${searchBar}`}
        value={query}
        onChange={(v) => setQuery(v)}
        placeholder="搜索 Provider 名称…"
        data-testid="catalog-search"
      />
      {selectedProvider && !filtered.some((p) => p.id === selectedId) ? (
        <div className={keptSelection} data-testid="catalog-kept-selection">
          {`已选择「${selectedProvider.name}」，不受当前搜索影响`}
        </div>
      ) : null}
      <div className={catalogBody}>
        <div className={`${listContainer} ${listFixed}`}>
          {providersLoading ? (
            <div className={catalogHint}>加载中…</div>
          ) : providersError ? (
            <LoadErrorNotice
              message={`Provider 目录加载失败：${messageOf(providersErr)}`}
              onRetry={() => void refetchProviders()}
              stacked
              testId="catalog-providers-error"
            />
          ) : filtered.length === 0 ? (
            <div className={catalogHint} data-testid="catalog-no-match">
              {`没有匹配「${query.trim()}」的 Provider`}
            </div>
          ) : (
            filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                className={
                  p.id === selectedId ? `${providerItem} ${providerItemSelected}` : providerItem
                }
                onClick={() => setSelectedId(p.id)}
                data-testid={`catalog-provider-${p.id}`}
              >
                <div>
                  <div className={providerName}>{p.name}</div>
                  <div className={providerMeta}>
                    {p.npm ?? p.id} · {p.env[0] ?? ''}
                  </div>
                </div>
                <span className={modelCount}>{p.modelCount}</span>
              </button>
            ))
          )}
        </div>
        <div className={detailPanel}>
          {!selectedId ? (
            <div className={catalogHint}>从左侧选择 Provider 查看可用模型</div>
          ) : modelsLoading ? (
            <div className={catalogHint}>加载模型列表…</div>
          ) : modelsError ? (
            <LoadErrorNotice
              message={`模型列表加载失败：${messageOf(modelsErr)}`}
              onRetry={() => void refetchModels()}
              stacked
              testId="catalog-models-error"
            />
          ) : (
            <>
              <div className={catalogItemHead}>
                <strong>{selectedProvider?.name ?? selectedId}</strong>
                {selectedProvider?.api ? (
                  <div className={providerMeta}>API: {selectedProvider.api}</div>
                ) : null}
                {selectedProvider?.doc ? (
                  <a
                    className={sourceLink}
                    href={selectedProvider.doc}
                    target="_blank"
                    rel="noreferrer"
                  >
                    文档 ↗
                  </a>
                ) : null}
              </div>
              {modelsData?.models.map((m) => (
                <div key={m.id} className={modelItem}>
                  <div>
                    <div className={modelName}>{m.name}</div>
                    <div className={providerMeta}>{m.id}</div>
                  </div>
                  <div className={modelTags}>
                    {m.reasoning ? (
                      <span className={`${modelTag} ${modelTagActive}`}>推理</span>
                    ) : null}
                    {m.toolCall ? (
                      <span className={`${modelTag} ${modelTagActive}`}>工具</span>
                    ) : null}
                    {m.attachment ? (
                      <span className={`${modelTag} ${modelTagActive}`}>多模态</span>
                    ) : null}
                    <span className={modelTag}>{(m.context / 1000).toFixed(0)}K ctx</span>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export type { ProviderCatalogDialogProps }
