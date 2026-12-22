import { css } from '@linaria/core'
import type { Config } from '@shared/types/config.js'
import { Button } from 'haze-ui'
import type { RefObject } from 'react'
import { SyncedInput } from '@/components/SyncedControls.js'
import { hint, hintMb, kvRow, section, sectionTitle } from '@/components/settings/styles.js'
import { btnDanger } from '@/styles/tokens.js'

const toolbar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  position: sticky;
  top: 0;
  z-index: 10;
  flex-wrap: wrap;
`

const toolbarTitle = css`
  font-size: 15px;
  font-weight: 600;
  margin-right: auto;
`

const segGroup = css`
  display: inline-flex;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  overflow: hidden;
`

const segBtn = css`
  padding: 4px 12px;
  border: none;
  border-right: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  cursor: pointer;
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  &:last-child {
    border-right: none;
  }
`

const segBtnActive = css`
  background: var(--haze-color-primary);
  color: var(--c0de-primary-on-solid, #fff);
`

const toolBtn = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  cursor: pointer;
  font-size: 13px;
  &:hover {
    background: var(--haze-color-bg-subtle);
  }
`

const hiddenInput = css`
  display: none;
`

const saveOk = css`
  color: var(--haze-color-success, #2a9d8f);
`

const saveErr = css`
  color: var(--haze-color-danger, #e63946);
`

const saveStatus = css`
  font-size: 0.9em;
`

const saveBar = css`
  position: sticky;
  bottom: 0;
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--haze-color-bg-subtle);
  border-top: 1px solid var(--haze-color-border);
  z-index: 10;
`

const saveBarDirty = css`
  border-top-color: color-mix(in srgb, var(--haze-color-primary) 40%, var(--haze-color-border));
  box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.12);
`

const saveBarSpacer = css`
  flex: 1;
`

const dirtyHint = css`
  color: var(--haze-color-warning);
  font-size: 13px;
`

const restartHint = css`
  color: var(--haze-color-warning);
  font-size: 12px;
  line-height: 1.4;
  min-width: 0;
  overflow-wrap: anywhere;
`

type SaveFeedback =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'ok'; msg?: string }
  | { kind: 'err'; msg: string }

type SettingsToolbarProps = {
  viewMode: 'gui' | 'json'
  onSwitchGui: () => void
  onSwitchJson: () => void
  guiDisabledReason?: string | null
  fileInputRef: RefObject<HTMLInputElement | null>
  onImport: (e: React.ChangeEvent<HTMLInputElement>) => void
  onExport: () => void
}

function SettingsToolbar({
  viewMode,
  onSwitchGui,
  onSwitchJson,
  guiDisabledReason,
  fileInputRef,
  onImport,
  onExport,
}: SettingsToolbarProps) {
  return (
    <div className={toolbar} data-testid="settings-toolbar">
      <h1 className={toolbarTitle}>⚙ 设置</h1>
      <div className={segGroup}>
        <button
          type="button"
          className={`${segBtn} ${viewMode === 'gui' ? segBtnActive : ''}`}
          onClick={onSwitchGui}
          disabled={!!guiDisabledReason}
          title={guiDisabledReason ?? '切换到表单视图'}
          data-testid="settings-mode-gui"
        >
          表单
        </button>
        <button
          type="button"
          className={`${segBtn} ${viewMode === 'json' ? segBtnActive : ''}`}
          onClick={onSwitchJson}
          data-testid="settings-mode-json"
        >
          {'{ } JSON'}
        </button>
      </div>
      <button
        type="button"
        className={toolBtn}
        onClick={() => fileInputRef.current?.click()}
        data-testid="settings-import"
        title="从 JSON 文件导入配置"
      >
        ⬆ 导入
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className={hiddenInput}
        onChange={onImport}
        data-testid="settings-import-input"
      />
      <button
        type="button"
        className={toolBtn}
        onClick={onExport}
        data-testid="settings-export"
        title="导出当前配置为 JSON 文件"
      >
        ⬇ 导出
      </button>
    </div>
  )
}

type RoleRoutingSectionProps = {
  routing: Config['roleRouting']
  onUpdate: (field: 'provider' | 'model', value: string) => void
  onClear: () => void
}

function RoleRoutingSection({ routing, onUpdate, onClear }: RoleRoutingSectionProps) {
  const smol = routing?.smol
  const unknownRoles = Object.keys(routing ?? {}).filter((r) => r !== 'smol')
  return (
    <div className={section}>
      <h2 className={sectionTitle}>标题生成模型</h2>
      <div className={`${hint} ${hintMb}`}>
        轻量辅助任务（标题/记忆/压缩/assist）使用的模型（roleRouting.smol）；留空则沿用各任务默认模型。
      </div>
      <div className={kvRow}>
        <span className={hint} style={{ minWidth: 48, flexShrink: 0 }}>
          smol
        </span>
        <SyncedInput
          value={smol?.provider ?? ''}
          placeholder="provider"
          aria-label="标题生成模型 smol 的 Provider"
          onChange={(v) => onUpdate('provider', v)}
        />
        <SyncedInput
          value={smol?.model ?? ''}
          placeholder="model"
          aria-label="标题生成模型 smol 的 Model"
          onChange={(v) => onUpdate('model', v)}
        />
        {smol && (
          <Button onClick={onClear} className={btnDanger} variant="outline">
            清除
          </Button>
        )}
      </div>
      {unknownRoles.length > 0 && (
        <div className={hint} data-testid="unknown-roles-hint">
          检测到未被使用的角色配置：{unknownRoles.join(', ')}（无效，请删除）
        </div>
      )}
    </div>
  )
}

type SettingsSaveBarProps = {
  isDirty: boolean
  feedback: SaveFeedback
  blockedReason?: string | null
  restartNotice?: string | null
  onDiscard: () => void
  onSave: () => void
}

function SettingsSaveBar({
  isDirty,
  feedback,
  blockedReason,
  restartNotice,
  onDiscard,
  onSave,
}: SettingsSaveBarProps) {
  return (
    <div className={`${saveBar} ${isDirty ? saveBarDirty : ''}`} data-testid="settings-save-bar">
      {isDirty && (
        <span className={dirtyHint} data-testid="settings-dirty-hint">
          ● 未保存更改
        </span>
      )}
      {blockedReason && (
        <span className={saveErr} data-testid="settings-save-blocked-hint">
          {blockedReason}
        </span>
      )}
      {feedback.kind !== 'idle' && (
        <span
          className={`${saveStatus} ${
            feedback.kind === 'ok' ? saveOk : feedback.kind === 'err' ? saveErr : ''
          }`}
          data-testid="settings-save-status"
        >
          {feedback.kind === 'saving' && '保存中…'}
          {feedback.kind === 'ok' && `✓ 已保存${feedback.msg ? `（${feedback.msg}）` : ''}`}
          {feedback.kind === 'err' && `✗ 保存失败：${feedback.msg}`}
        </span>
      )}
      {restartNotice && (
        <span className={restartHint} data-testid="settings-restart-hint">
          {restartNotice}
        </span>
      )}
      <span className={saveBarSpacer} />
      {isDirty && (
        <Button
          onClick={onDiscard}
          disabled={feedback.kind === 'saving'}
          data-testid="settings-discard"
          title={
            feedback.kind === 'saving'
              ? '保存进行中：本次提交的草稿已在途，结束前无法放弃'
              : '放弃当前未保存的修改，恢复到已保存配置'
          }
          variant="outline"
        >
          {feedback.kind === 'saving' ? '放弃更改（保存中）' : '放弃更改'}
        </Button>
      )}
      <Button
        onClick={onSave}
        disabled={!isDirty || feedback.kind === 'saving' || !!blockedReason}
        title={blockedReason ? blockedReason : isDirty ? '保存配置' : '配置未变更或正在加载'}
        data-testid="settings-save"
        variant="solid"
      >
        {feedback.kind === 'saving' ? '保存中…' : '保存'}
      </Button>
    </div>
  )
}

export type { SaveFeedback }
export { RoleRoutingSection, SettingsSaveBar, SettingsToolbar }
