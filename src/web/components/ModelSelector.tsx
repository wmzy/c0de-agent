import { css } from '@linaria/core'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { LoadErrorNotice } from '@/components/LoadErrorNotice.js'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import { declaredModels } from '@/components/settings/shared.js'
import { useConfig } from '@/contexts/ConfigContext.js'
import { useDismiss } from '@/hooks/useDismiss.js'
import { providersQueryOptions } from '@/services/provider.js'
import { ellipsisCss } from '@/styles/shared.js'
import { compactSelect, inputStyle } from '@/styles/tokens.js'
import { comboboxKeyAction } from '@/utils/combobox-keys.js'
import { messageOf } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const field = css`
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  /* 极窄视口（<240px）放不下「标签 + 控件」时换行，避免整行撑出横向滚动
   * （WCAG 1.4.10 Reflow）。标签不参与收缩折行。 */
  flex-wrap: wrap;
  min-width: 0;
  /* 不被同排兄弟压缩到内容宽度以下：压缩会让控件掉到标签下一行（字段自己
   * 折行，底栏因此从 1 行涨到 3 行），更糟的是 label 与相邻字段重叠——
   * 实测底栏 636px 时 Provider 标签与 Model 标签重叠 3px，渲染成「ProvideModel」。
   * 宽度真不够时由 footerLeft 整字段换行（flex-wrap），而不是字段内部错行。
   * flex-wrap + min-width:0 保留：极窄视口（<240px）下仍能折行，不产生横向滚动。 */
  flex-shrink: 0;
  & > span:first-child {
    flex-shrink: 0;
  }
`

const input = css`
  padding: 4px 8px;
  /* 窄屏（手机捏合放大后 CSS 视口可低至 ~200px）下可收缩：min-width 是可用的
   * 舒适宽度下限，不是硬下限，否则「Model 标签 + 180px 输入 + 下拉按钮」
   * 实测撑到 250px，产生横向滚动（WCAG 1.4.10 Reflow）。 */
  min-width: 0;
  width: 180px;
  min-height: 28px;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
`

const modelWrap = css`
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0;
  /* 允许收缩，配合 input 的 min-width:0 一起让位给窄视口 */
  min-width: 0;
  /* 与 field 口径一致：宽度不足时整字段换行，而不是压缩到标签叠字。
     压缩在此无害（input 自带 ellipsis），但压缩会让 field 内部折行、
     底栏从 1 行涨到 3 行；交给 footerLeft 的 flex-wrap 换行更干净。 */
  flex-shrink: 1;
`

const dropdownBtn = css`
  padding: 4px 8px;
  min-height: 28px;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  border-left: none;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
`

const hintList = css`
  position: absolute;
  bottom: calc(100% + 2px);
  right: 0;
  z-index: 10;
  min-width: 180px;
  max-width: min(360px, calc(100vw - 24px));
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  box-shadow: var(--haze-shadow-md, 0 4px 12px rgba(0, 0, 0, 0.15));
  display: flex;
  flex-direction: column;
  padding: 4px 0;
`

const hintItem = css`
  ${ellipsisCss}
  padding: 6px 10px;
  font: inherit;
  font-size: 12px;
  text-align: left;
  background: none;
  border: none;
  color: var(--haze-color-text);
  cursor: pointer;
  &:hover {
    background: var(--haze-color-bg-subtle);
  }
`

const hintItemHighlight = css`
  background: var(--haze-color-bg-subtle);
`

const hintItemActive = css`
  color: var(--haze-color-primary);
  font-weight: 600;
`

const hintEmpty = css`
  ${ellipsisCss}
  padding: 6px 10px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const providerMinWidth = css`
  min-width: 90px;
`

const noProviderNotice = css`
  ${ellipsisCss}
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

export type ModelSelection = { provider: string; model: string }

export function ModelSelector({
  value,
  onChange,
  projectId,
}: {
  value: ModelSelection
  onChange: (v: ModelSelection) => void
  projectId?: string
}) {
  const {
    data,
    isError: providersFailed,
    error: providersError,
    refetch: refetchProviders,
  } = useQuery({
    ...providersQueryOptions(projectId),
    staleTime: 60_000,
  })
  const { config } = useConfig(projectId)

  const providers = data?.providers ?? []
  const hasMatch = providers.some((p) => p.name === value.provider)

  const configured = config?.providers ?? []
  const modelHints = useMemo(
    () => declaredModels(configured, value.provider) ?? [],
    [configured, value.provider],
  )

  const [hintsOpen, setHintsOpen] = useState(false)
  const [query, setQuery] = useState<string | null>(null)
  const [highlight, setHighlight] = useState(-1)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const skipOpenRef = useRef(false)

  const visible = useMemo(
    () =>
      query === null
        ? modelHints
        : modelHints.filter((m) => m.toLowerCase().includes(query.toLowerCase())),
    [modelHints, query],
  )

  const closeHints = useCallback(() => {
    setHintsOpen(false)
    setQuery(null)
    setHighlight(-1)
  }, [])

  const openHints = (opts?: { focusInput?: boolean }) => {
    setHintsOpen(true)
    setQuery(null)
    setHighlight(-1)
    if (opts?.focusInput) {
      skipOpenRef.current = true
      inputRef.current?.focus()
      queueMicrotask(() => {
        skipOpenRef.current = false
      })
    }
  }

  const toggleHintsFromButton = () => {
    if (hintsOpen) {
      closeHints()
      return
    }
    openHints({ focusInput: true })
  }

  const pick = (m: string) => {
    onChange({ ...value, model: m })
    skipOpenRef.current = true
    closeHints()
    inputRef.current?.focus()
    queueMicrotask(() => {
      skipOpenRef.current = false
    })
  }

  useDismiss(wrapRef, { open: hintsOpen, onClose: closeHints })

  useEffect(() => {
    if (!hintsOpen || highlight < 0) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlight}"]`)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [highlight, hintsOpen])

  return (
    <>
      {providersFailed ? (
        <LoadErrorNotice
          message={`AI 服务列表读取失败：${messageOf(providersError)}`}
          onRetry={() => void refetchProviders()}
          testId="model-selector-load-error"
        />
      ) : providers.length === 0 && data ? (
        <span className={noProviderNotice} data-testid="model-selector-empty">
          未配置 AI 服务，先到「设置 → Provider」添加
        </span>
      ) : (
        <>
          <label className={field}>
            <span>Provider</span>
            <SyncedSelect
              className={`${inputStyle} ${compactSelect} ${providerMinWidth}`}
              value={value.provider}
              onValuesChange={(v) => {
                const next = v as string
                const declared = declaredModels(configured, next) ?? []
                const model =
                  declared.length > 0 && !declared.includes(value.model)
                    ? (declared[0] ?? value.model)
                    : value.model
                onChange({ provider: next, model })
                closeHints()
              }}
              data-testid="provider-select"
            >
              {!hasMatch && value.provider ? (
                <option value={value.provider}>{value.provider}</option>
              ) : null}
              {providers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </SyncedSelect>
          </label>
          <div className={modelWrap} ref={wrapRef}>
            <label className={field}>
              <span>Model</span>
              <SyncedInput
                ref={inputRef}
                className={`${inputStyle} ${input}`}
                value={value.model}
                placeholder="搜索或输入模型名"
                role="combobox"
                aria-expanded={hintsOpen}
                aria-haspopup="listbox"
                aria-controls={listId}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => {
                  if (skipOpenRef.current) {
                    skipOpenRef.current = false
                    return
                  }
                  if (modelHints.length > 0) openHints()
                }}
                onChange={(v) => {
                  onChange({ ...value, model: v })
                  setQuery(v)
                  setHighlight(-1)
                  if (modelHints.length > 0) setHintsOpen(true)
                }}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return
                  const action = comboboxKeyAction(e)
                  if (!action || modelHints.length === 0) return
                  if (action === 'next' || action === 'prev') {
                    e.preventDefault()
                    if (!hintsOpen) {
                      openHints()
                      setHighlight(0)
                      return
                    }
                    const dir = action === 'next' ? 1 : -1
                    setHighlight((h) => {
                      if (h === -1) return dir === 1 ? 0 : visible.length - 1
                      return Math.min(visible.length - 1, Math.max(-1, h + dir))
                    })
                  } else if (action === 'commit') {
                    if (hintsOpen && highlight >= 0 && visible[highlight]) {
                      e.preventDefault()
                      pick(visible[highlight])
                    }
                  } else {
                    if (hintsOpen) {
                      e.preventDefault()
                      closeHints()
                    }
                  }
                }}
                data-testid="model-input"
              />
            </label>
            {modelHints.length > 0 && (
              <button
                type="button"
                className={`${inputStyle} ${dropdownBtn}`}
                onClick={toggleHintsFromButton}
                aria-label={hintsOpen ? '收起模型列表' : '展开模型列表'}
                aria-haspopup="listbox"
                aria-expanded={hintsOpen}
                aria-controls={listId}
                data-testid="model-dropdown"
              >
                ▾
              </button>
            )}
            {hintsOpen && modelHints.length > 0 && (
              <div
                className={hintList}
                role="listbox"
                id={listId}
                ref={listRef}
                data-testid="model-hints"
              >
                {visible.length === 0 ? (
                  <div className={hintEmpty} data-testid="model-hints-empty">
                    无匹配模型，将使用输入值
                  </div>
                ) : (
                  visible.map((m, i) => (
                    <button
                      key={m}
                      type="button"
                      role="option"
                      aria-selected={m === value.model}
                      data-idx={i}
                      className={[
                        hintItem,
                        i === highlight ? hintItemHighlight : '',
                        m === value.model ? hintItemActive : '',
                      ].join(' ')}
                      onMouseEnter={() => setHighlight(i)}
                      onClick={() => pick(m)}
                      data-testid="model-hint"
                    >
                      {m}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </>
      )}
    </>
  )
}
