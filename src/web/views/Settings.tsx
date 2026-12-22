import { css } from '@linaria/core'
import { useBlocker, useMatched, useSearchParams } from '@native-router/react'
import type { Config } from '@shared/types/config.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, ConfirmDialog } from 'haze-ui'
import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { Dialog } from '@/components/Dialog.js'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import { AppearancePanel } from '@/components/settings/AppearancePanel.js'
import { AssistPanel } from '@/components/settings/AssistPanel.js'
import { CommaListInput } from '@/components/settings/CommaListInput.js'
import { CompactionPanel } from '@/components/settings/CompactionPanel.js'
import { DiscoveryPanel } from '@/components/settings/DiscoveryPanel.js'
import { FallbackPanel } from '@/components/settings/FallbackPanel.js'
import { GitPanel } from '@/components/settings/GitPanel.js'
import { JsonConfigEditor } from '@/components/settings/JsonConfigEditor.js'
import { MCPPanel } from '@/components/settings/MCPPanel.js'
import { MemoryPanel } from '@/components/settings/MemoryPanel.js'
import { ModelPanel } from '@/components/settings/ModelPanel.js'
import { ProviderPanel } from '@/components/settings/ProviderPanel.js'
import { SecurityPanel } from '@/components/settings/SecurityPanel.js'
import {
  RoleRoutingSection,
  type SaveFeedback,
  SettingsSaveBar,
  SettingsToolbar,
} from '@/components/settings/SettingsChrome.js'
import { SettingsToc } from '@/components/settings/SettingsToc.js'
import { onTocReady, scrollSettingsSectionIntoView } from '@/components/settings/sectionScroll.js'
import {
  checkRow,
  field,
  fieldInput,
  hint,
  section,
  sectionTitle,
  settingsBannerDanger,
  settingsBannerWarning,
  settingsBannerWarningText,
} from '@/components/settings/styles.js'
import { ToolsPanel } from '@/components/settings/ToolsPanel.js'
import { UsagePanel } from '@/components/settings/UsagePanel.js'
import { WebSearchPanel } from '@/components/settings/WebSearchPanel.js'
import { WorkflowsPanel } from '@/components/settings/WorkflowsPanel.js'
import { configQueryOptions, configRootKey } from '@/contexts/ConfigContext.js'
import { useBeforeUnloadGuard } from '@/hooks/useBeforeUnloadGuard.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { commandsRootKey } from '@/services/commands.js'
import { configAPI } from '@/services/config.js'
import { ellipsisCss } from '@/styles/shared.js'
import { btnDanger } from '@/styles/tokens.js'
import {
  diffConfig,
  isPatchEmpty,
  restoreClearedSecrets,
  tagProviderRowIds,
} from '@/utils/config-diff.js'
import {
  fillTemplateWithUnsets,
  normalizeConfigForForm,
  validateConfigShape,
} from '@/utils/config-shape.js'
import { downloadJson } from '@/utils/download.js'
import { messageOfOr } from '@/utils/errors.js'
import { parseBoundedNumber } from '@/utils/format.js'
import { LoadError } from '@/views/_shared/errorState.js'

const GLOBAL_CONFIG_PATH = '~/.c0de/config.json'

const KEPT_SECRETS_NOTE = (count: number) =>
  `${count} 个被留空的 API Key 未改动，原有密钥保留；重新输入即可更换`

const loadingWrap = css`
  padding: 24px;
`

const settingsScroll = css`
  display: flex;
  flex-direction: column;
  min-height: 100%;
`

const scopeBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  font-size: 12px;
`

const scopeLabel = css`
  flex-shrink: 0;
  white-space: nowrap;
  color: var(--haze-color-text-secondary);
`

const scopeTarget = css`
  ${ellipsisCss}
  flex-shrink: 0;
  color: var(--haze-color-text-secondary);
  max-width: 40%;
`

const dialogBody = css`
  color: var(--haze-color-text-secondary);
  font-size: 13px;
  line-height: 1.5;
`

const dialogActions = css`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
`

export function Settings() {
  const qc = useQueryClient()
  const { params } = useMatched()
  const [searchParams] = useSearchParams()
  const projectId = params.projectId
  const {
    data: resp,
    isLoading,
    isError,
    error: configError,
    refetch: refetchConfig,
  } = useQuery(configQueryOptions(projectId))
  const config = resp?.config ?? null
  const warnings = resp?.warnings ?? []
  const [scope, setScope] = useState<'global' | 'project'>('project')
  const [draft, setDraft] = useState<Partial<Config> | null>(null)

  const [viewMode, setViewMode] = useState<'gui' | 'json'>('gui')
  const [jsonText, setJsonText] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [jsonShapeError, setJsonShapeError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const submittedDraftRef = useRef<Partial<Config> | null>(null)
  const draftGuard = useScopeGuard()

  const invalidateDraftWrites = () => {
    draftGuard.invalidate()
  }

  const [saveFeedback, setSaveFeedback] = useState<SaveFeedback>({ kind: 'idle' })

  const flashSaveOk = (restored: number) => {
    setSaveFeedback(
      restored > 0 ? { kind: 'ok', msg: KEPT_SECRETS_NOTE(restored) } : { kind: 'ok' },
    )
    setTimeout(() => setSaveFeedback((s) => (s.kind === 'ok' ? { kind: 'idle' } : s)), 2500)
  }

  const [needsRestart, setNeedsRestart] = useState(false)

  const RESTART_NOTICE = needsRestart
    ? '配置已保存但未生效：需重启 c0de serve，请在启动它的终端按 Ctrl+C 后重新运行（安全 / 权限超时 / 更新 / 插件 / MCP 服务器属启动期配置）。'
    : null

  const [pendingScope, setPendingScope] = useState<'global' | 'project' | null>(null)

  const [scopeRevertTick, setScopeRevertTick] = useState(0)

  const [pendingImport, setPendingImport] = useState<Partial<Config> | null>(null)

  const [pendingFirstRunScope, setPendingFirstRunScope] = useState<{
    patch: Partial<Config>
    saveableDraft: Partial<Config>
    restoredCount: number
  } | null>(null)

  const isDirty = draft !== null
  const blocker = useBlocker(() => !isDirty)

  useBeforeUnloadGuard(isDirty)

  const save = useMutation({
    mutationFn: (payload: {
      patch: Partial<Config>
      scope: 'global' | 'project'
      restoredSecrets: number
    }) => configAPI.update(payload.patch, payload.scope, projectId),
    onMutate: () => setSaveFeedback({ kind: 'saving' }),
    onSuccess: (resp, variables) => {
      qc.invalidateQueries({ queryKey: configRootKey() })
      qc.invalidateQueries({ queryKey: commandsRootKey() })
      setDraft((prev) => {
        if (prev === submittedDraftRef.current) {
          invalidateDraftWrites()
          return null
        }
        return prev
      })
      setNeedsRestart((prev) => prev || resp?.needsRestart === true)
      flashSaveOk(variables.restoredSecrets)
    },
    onError: (err: unknown) => {
      setSaveFeedback({ kind: 'err', msg: messageOfOr(err, '未知错误') })
    },
  })

  const sectionAnchor = searchParams.get('section')
  // biome-ignore lint/correctness/useExhaustiveDependencies: resp/viewMode 只作「面板已挂载」的触发信号，effect 内不读
  useEffect(() => {
    if (!sectionAnchor) return
    const jump = () => {
      const target = document.getElementById(sectionAnchor)
      if (target) scrollSettingsSectionIntoView(target)
    }
    jump()
    return onTocReady(jump)
  }, [sectionAnchor, resp, viewMode])

  if (isLoading) return <div className={loadingWrap}>加载中…</div>
  const refetchErrorMessage = messageOfOr(configError, '无法读取配置文件。')
  if (isError && !resp) {
    return (
      <LoadError
        title="设置加载失败"
        detail={refetchErrorMessage}
        onRetry={() => refetchConfig()}
        retryTestId="settings-retry"
        testId="settings-load-error"
      />
    )
  }
  if (!config) {
    return (
      <LoadError
        title="设置加载失败"
        detail="服务返回了空的配置内容，请确认工作区配置后重试。"
        onRetry={() => refetchConfig()}
        retryTestId="settings-retry"
        testId="settings-load-error"
      />
    )
  }

  tagProviderRowIds(config.providers)

  const merged = { ...config, ...draft }

  const handleSave = () => {
    if (!draft) return
    if (jsonError || jsonShapeError) {
      setSaveFeedback({
        kind: 'err',
        msg: jsonError
          ? 'JSON 语法错误：已阻止保存，请先修复语法'
          : '配置结构错误：已阻止保存，请先修复结构（原因见编辑器下方）',
      })
      return
    }
    const restoredSecrets: {
      draft: Record<string, unknown>
      restored: number
      error?: string
    } =
      viewMode === 'gui'
        ? restoreClearedSecrets(
            config as unknown as Record<string, unknown>,
            draft as unknown as Record<string, unknown>,
          )
        : { draft: draft as unknown as Record<string, unknown>, restored: 0 }
    if (restoredSecrets.error) {
      setSaveFeedback({ kind: 'err', msg: restoredSecrets.error })
      return
    }
    const saveableDraft = restoredSecrets.draft as unknown as Partial<Config>
    const patch = diffConfig(
      config as unknown as Record<string, unknown>,
      saveableDraft as unknown as Record<string, unknown>,
    )
    if (isPatchEmpty(patch)) {
      invalidateDraftWrites()
      setDraft(null)
      flashSaveOk(restoredSecrets.restored)
      return
    }
    const globalProviders = Array.isArray(resp?.scopes?.global?.providers)
      ? (resp.scopes.global.providers as unknown[])
      : []
    const projectProviders = Array.isArray(resp?.scopes?.project?.providers)
      ? (resp.scopes.project.providers as unknown[])
      : []
    if (
      scope === 'project' &&
      (patch as Record<string, unknown>).providers !== undefined &&
      globalProviders.length === 0 &&
      projectProviders.length === 0
    ) {
      setPendingFirstRunScope({
        patch: patch as Partial<Config>,
        saveableDraft,
        restoredCount: restoredSecrets.restored,
      })
      return
    }
    commitSave(patch as Partial<Config>, saveableDraft, scope, restoredSecrets.restored)
  }

  const commitSave = (
    patch: Partial<Config>,
    saveableDraft: Partial<Config>,
    scopeToSave: 'global' | 'project',
    restoredCount: number,
  ) => {
    if (restoredCount > 0) setDraft(saveableDraft)
    submittedDraftRef.current = saveableDraft
    save.mutate({ patch, scope: scopeToSave, restoredSecrets: restoredCount })
  }

  const updateSection = <K extends keyof Config>(
    key: K,
    patch: Partial<NonNullable<Config[K]>>,
  ) => {
    setDraft((prev) => {
      const base = prev ?? config
      const current = (base[key] ?? {}) as object
      return { ...base, [key]: { ...current, ...patch } }
    })
  }

  const patchDraft = (patch: Partial<Config>) =>
    setDraft((prev) => ({ ...(prev ?? config), ...patch }))

  const updateProviders = (
    updater: (providers: Config['providers']) => Config['providers'],
    epoch?: number,
  ) => {
    if (epoch !== undefined && draftGuard.stale(epoch)) return
    setDraft((prev) => {
      const base = prev ?? config
      return { ...base, providers: updater(base.providers ?? []) }
    })
  }

  const updateMcpServers = (updater: (servers: Config['mcpServers']) => Config['mcpServers']) =>
    setDraft((prev) => {
      const base = prev ?? config
      return { ...base, mcpServers: updater(base.mcpServers ?? []) }
    })

  const updateRoleRouting = (field: 'provider' | 'model', value: string) => {
    setDraft((prev) => {
      const base = prev ?? config
      const routing = { ...(base.roleRouting ?? {}) }
      routing.smol = { ...(routing.smol ?? { provider: '', model: '' }), [field]: value }
      return { ...base, roleRouting: routing }
    })
  }
  const clearRoleRouting = () => {
    setDraft((prev) => {
      const base = prev ?? config
      const routing = { ...(base.roleRouting ?? {}) }
      ;(routing as { smol?: { provider: string; model: string } }).smol = undefined
      return { ...base, roleRouting: routing }
    })
  }

  const enterJsonMode = () => {
    setJsonText(JSON.stringify(merged, null, 2))
    setJsonError(null)
    setJsonShapeError(null)
    setViewMode('json')
  }

  const onJsonChange = (text: string) => {
    setJsonText(text)
    try {
      const parsed = JSON.parse(text) as Partial<Config>
      setJsonError(null)
      setDraft(parsed)
      setJsonShapeError(validateConfigShape(parsed, config))
    } catch (e) {
      setJsonError(messageOfOr(e, 'JSON 解析错误'))
    }
  }

  const enterGuiMode = () => {
    if (viewMode !== 'json') return
    if (jsonError) return
    const normalized = normalizeConfigForForm(
      JSON.parse(jsonText) as unknown,
      fillTemplateWithUnsets(config, draft ?? {}),
    )
    if (!normalized.ok) {
      setJsonShapeError(normalized.message)
      return
    }
    setDraft(normalized.config)
    setJsonText(JSON.stringify(normalized.config, null, 2))
    setJsonShapeError(null)
    setViewMode('gui')
  }

  const exportConfig = () => {
    const text = viewMode === 'json' && !jsonError ? jsonText : JSON.stringify(merged, null, 2)
    const cleaned = JSON.parse(text) as Record<string, unknown>
    if (cleaned.security && typeof cleaned.security === 'object') {
      delete (cleaned.security as Record<string, unknown>).token
    }
    downloadJson('c0de-config.json', cleaned)
  }

  const applyImport = (next: Partial<Config>) => {
    invalidateDraftWrites()
    setDraft(next)
    setJsonText(JSON.stringify(next, null, 2))
    setJsonError(null)
    setJsonShapeError(null)
    setViewMode('gui')
  }

  const onImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text) as unknown
      const normalized = normalizeConfigForForm(parsed, config)
      if (!normalized.ok) {
        setJsonShapeError(normalized.message)
        setJsonError(null)
        setViewMode('json')
        setJsonText(text)
        return
      }
      if (draft !== null) {
        setPendingImport(normalized.config)
        return
      }
      applyImport(normalized.config)
    } catch (err) {
      setJsonError(`导入失败：${messageOfOr(err, '未知错误')}`)
      setJsonShapeError(null)
      setViewMode('json')
      try {
        setJsonText(await file.text())
      } catch {}
    } finally {
      e.target.value = ''
    }
  }

  const discardDraft = () => {
    invalidateDraftWrites()
    setDraft(null)
    if (viewMode === 'json') {
      setJsonText(JSON.stringify(config, null, 2))
      setJsonError(null)
      setJsonShapeError(null)
    }
  }

  const discardChanges = () => {
    if (save.isPending) return
    discardDraft()
  }

  const stayOnSettings = () => blocker.reset()

  const confirmLeave = () => {
    discardDraft()
    blocker.proceed()
  }

  return (
    <div className={settingsScroll} data-testid="settings">
      <div className={scopeBar}>
        <span className={scopeLabel}>配置作用域</span>
        <SyncedSelect
          key={scopeRevertTick}
          aria-label="配置作用域"
          value={pendingScope ?? scope}
          onValuesChange={(v) => {
            const next = v as 'global' | 'project'
            if (save.isPending) {
              setScopeRevertTick((t) => t + 1)
              return
            }
            if (next !== scope && draft !== null) {
              setPendingScope(next)
              return
            }
            if (next !== scope) {
              discardDraft()
              setSaveFeedback({ kind: 'idle' })
            }
            setScope(next)
          }}
          data-testid="scope-select"
          style={{ fontSize: 12, padding: '3px 8px' }}
        >
          <option value="project">
            {projectId
              ? '项目配置（当前查看项目 .c0de/config.json）'
              : '项目配置（当前目录 .c0de/config.json）'}
          </option>
          <option value="global">全局配置（{GLOBAL_CONFIG_PATH}）</option>
        </SyncedSelect>
        {scope === 'global' ? (
          <span className={scopeTarget} title={GLOBAL_CONFIG_PATH}>
            目标：{GLOBAL_CONFIG_PATH}
          </span>
        ) : projectId && resp?.projectDir ? (
          <span className={scopeTarget} title={resp.projectDir}>
            目标：{resp.projectDir}
          </span>
        ) : null}
      </div>
      {isError && (
        <div className={settingsBannerDanger} role="alert" data-testid="config-refetch-error">
          <span>
            配置刷新失败：{refetchErrorMessage}
            ——表单里仍是你的本地草稿，改动没有被丢弃。
          </span>
          <Button
            variant="outline"
            onClick={() => refetchConfig()}
            data-testid="config-refetch-retry"
          >
            重试
          </Button>
        </div>
      )}
      {warnings.length > 0 && (
        <div className={settingsBannerWarning} data-testid="config-warnings">
          {warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
      )}
      {resp?.gitWarning && (
        <div className={settingsBannerWarningText} data-testid="config-git-warning">
          {resp.gitWarning}
        </div>
      )}
      <SettingsToolbar
        viewMode={viewMode}
        onSwitchGui={enterGuiMode}
        onSwitchJson={enterJsonMode}
        guiDisabledReason={
          jsonError
            ? 'JSON 语法错误：请先修复后再切回表单'
            : jsonShapeError
              ? `配置结构错误：${jsonShapeError}`
              : null
        }
        fileInputRef={fileInputRef}
        onImport={(e) => void onImportFile(e)}
        onExport={exportConfig}
      />

      {viewMode === 'json' ? (
        <JsonConfigEditor
          jsonText={jsonText}
          jsonError={jsonError ?? (jsonShapeError ? `配置结构错误：${jsonShapeError}` : null)}
          onChange={onJsonChange}
        />
      ) : (
        <div data-testid="settings-form">
          <SettingsToc />
          <AppearancePanel />
          <ProviderPanel
            providers={merged.providers}
            onProvidersChange={updateProviders}
            getDraftEpoch={() => draftGuard.token()}
          />
          <ModelPanel
            providers={merged.providers}
            defaultProvider={merged.defaultProvider}
            defaultModel={merged.defaultModel}
            onChange={patchDraft}
          />
          <RoleRoutingSection
            routing={merged.roleRouting}
            onUpdate={updateRoleRouting}
            onClear={clearRoleRouting}
          />
          <FallbackPanel
            fallback={merged.fallback}
            onFallbackChange={(patch) => updateSection('fallback', patch)}
          />
          <CompactionPanel
            compaction={merged.compaction}
            providers={merged.providers}
            defaultProvider={merged.defaultProvider}
            defaultModel={merged.defaultModel}
            onCompactionChange={(patch) => updateSection('compaction', patch)}
          />
          <ToolsPanel
            tools={merged.tools}
            onToolsChange={(patch) => updateSection('tools', patch)}
          />
          <GitPanel
            commitModel={merged.commitModel}
            providers={merged.providers}
            defaultProvider={merged.defaultProvider}
            defaultModel={merged.defaultModel}
            onCommitModelChange={(patch) => patchDraft(patch)}
          />
          <div className={section}>
            <h2 className={sectionTitle}>工具指标</h2>
            <label className={checkRow}>
              <input
                type="checkbox"
                checked={merged.toolMetrics.enabled}
                onChange={(e) => updateSection('toolMetrics', { enabled: e.target.checked })}
              />
              <span>启用工具模式自动选择</span>
            </label>
            <label className={field}>
              <span>成功率阈值</span>
              <SyncedInput
                className={fieldInput}
                type="number"
                step="0.05"
                min={0}
                max={1}
                value={String(merged.toolMetrics.threshold)}
                onChange={(v) =>
                  updateSection('toolMetrics', {
                    threshold: parseBoundedNumber(v, merged.toolMetrics.threshold, {
                      min: 0,
                      max: 1,
                    }),
                  })
                }
              />
            </label>
            <label className={field}>
              <span>最小样本数</span>
              <SyncedInput
                className={fieldInput}
                type="number"
                min={0}
                value={String(merged.toolMetrics.minSamples)}
                onChange={(v) =>
                  updateSection('toolMetrics', {
                    minSamples: parseBoundedNumber(v, merged.toolMetrics.minSamples, { min: 0 }),
                  })
                }
              />
            </label>
          </div>
          <div className={section}>
            <h2 className={sectionTitle}>插件</h2>
            <CommaListInput
              ariaLabel="已启用的插件名称"
              value={merged.plugins.enabled}
              onCommit={(items) => updateSection('plugins', { enabled: items })}
              placeholder="plugin-a, plugin-b"
            />
            <div className={hint}>用逗号分隔已启用的插件名称。</div>
          </div>
          <div className={section}>
            <h2 className={sectionTitle}>斜杠命令</h2>
            <CommaListInput
              ariaLabel="已启用的斜杠命令"
              value={merged.slashCommands.enabled}
              onCommit={(items) => updateSection('slashCommands', { enabled: items })}
              placeholder="/compact, /model, /clear"
            />
            <div className={hint}>用逗号分隔已启用的斜杠命令。</div>
          </div>
          <MCPPanel mcpServers={merged.mcpServers} onMcpServersChange={updateMcpServers} />
          <DiscoveryPanel projectId={projectId} />
          <WebSearchPanel
            websearch={merged.websearch}
            onWebSearchChange={(patch) => updateSection('websearch', patch)}
          />
          <AssistPanel
            assist={merged.assist}
            onAssistChange={(patch) => updateSection('assist', patch)}
          />
          <WorkflowsPanel projectId={projectId} />
          <MemoryPanel projectId={projectId} />
          <div className={section}>
            <h2 className={sectionTitle}>多 Agent</h2>
            <label className={field}>
              <span>子 Agent 并发数</span>
              <SyncedInput
                className={fieldInput}
                type="number"
                min={1}
                value={String(merged.agents.subagentConcurrency)}
                onChange={(v) =>
                  updateSection('agents', {
                    subagentConcurrency: parseBoundedNumber(v, merged.agents.subagentConcurrency, {
                      min: 1,
                    }),
                  })
                }
              />
            </label>
          </div>
          <SecurityPanel
            security={merged.security}
            permission={merged.permission}
            securityScope={scope}
            onSecurityChange={(patch) => updateSection('security', patch)}
            onPermissionChange={(patch) => updateSection('permission', patch)}
          />
          <UsagePanel
            budget={merged.usage?.monthlyBudgetUsd ?? 0}
            budgetAction={merged.usage?.budgetAction ?? 'warn'}
            globalBudget={merged.usage?.globalMonthlyBudgetUsd ?? 0}
            tokenBudget={merged.usage?.monthlyTokenBudget ?? 0}
            globalTokenBudget={merged.usage?.globalMonthlyTokenBudget ?? 0}
            tokenBudgetAction={
              merged.usage?.tokenBudgetAction ?? merged.usage?.budgetAction ?? 'warn'
            }
            onBudgetChange={(v) => updateSection('usage', { monthlyBudgetUsd: v })}
            onBudgetActionChange={(v) => updateSection('usage', { budgetAction: v })}
            onGlobalBudgetChange={(v) => updateSection('usage', { globalMonthlyBudgetUsd: v })}
            onTokenBudgetChange={(v) => updateSection('usage', { monthlyTokenBudget: v })}
            onGlobalTokenBudgetChange={(v) =>
              updateSection('usage', { globalMonthlyTokenBudget: v })
            }
            onTokenBudgetActionChange={(v) => updateSection('usage', { tokenBudgetAction: v })}
            projectId={projectId}
            scope={scope}
          />
        </div>
      )}

      <SettingsSaveBar
        isDirty={isDirty}
        feedback={saveFeedback}
        blockedReason={
          jsonError
            ? 'JSON 语法错误：请先修复编辑器中标红的问题，当前内容无法保存'
            : jsonShapeError
              ? `配置结构错误：${jsonShapeError}，当前内容无法保存`
              : null
        }
        restartNotice={RESTART_NOTICE}
        onDiscard={discardChanges}
        onSave={handleSave}
      />

      {pendingScope !== null && (
        <ConfirmDialog
          open
          onClose={() => setPendingScope(null)}
          onConfirm={() => {
            if (save.isPending) return
            discardDraft()
            setSaveFeedback({ kind: 'idle' })
            setScope(pendingScope)
            setPendingScope(null)
          }}
          title="切换配置作用域"
          confirmText="切换并丢弃更改"
          cancelText="取消"
        >
          当前有未保存的更改，切换作用域将丢弃这些更改。确定切换？
        </ConfirmDialog>
      )}

      {pendingImport !== null && (
        <ConfirmDialog
          open
          onClose={() => setPendingImport(null)}
          onConfirm={() => {
            applyImport(pendingImport)
            setPendingImport(null)
          }}
          title="导入配置"
          confirmText="导入并覆盖"
          cancelText="取消"
        >
          当前有未保存的更改，导入将丢弃这些更改并用文件内容覆盖。确定导入？
        </ConfirmDialog>
      )}

      {pendingFirstRunScope !== null && (
        <ConfirmDialog
          open
          onClose={() => setPendingFirstRunScope(null)}
          onCancel={() => {
            commitSave(
              pendingFirstRunScope.patch,
              pendingFirstRunScope.saveableDraft,
              'project',
              pendingFirstRunScope.restoredCount,
            )
          }}
          onConfirm={() => {
            setScope('global')
            commitSave(
              pendingFirstRunScope.patch,
              pendingFirstRunScope.saveableDraft,
              'global',
              pendingFirstRunScope.restoredCount,
            )
          }}
          title="首次配置 AI 服务"
          confirmText="保存到全局（推荐）"
          cancelText="仅保存到当前项目"
        >
          本机全局配置中还没有任何 AI 服务。保存到全局（~/.c0de/config.json）后， 所有项目与 c0de
          chat 均可直接使用（推荐）；仅保存到当前项目 （.c0de/config.json）时，其他项目与 CLI
          不可见。
        </ConfirmDialog>
      )}

      <Dialog
        open={blocker.state != null}
        onClose={stayOnSettings}
        title="未保存的更改"
        width="min(420px, 92vw)"
        testId="settings-unsaved-dialog"
        footer={
          <div className={dialogActions}>
            <Button onClick={stayOnSettings} data-testid="settings-unsaved-stay" variant="solid">
              留下
            </Button>
            <Button
              className={btnDanger}
              variant="outline"
              onClick={confirmLeave}
              data-testid="settings-unsaved-leave"
            >
              离开
            </Button>
          </div>
        }
      >
        <div className={dialogBody}>设置有未保存的更改，离开页面将丢失这些更改。</div>
      </Dialog>
    </div>
  )
}
