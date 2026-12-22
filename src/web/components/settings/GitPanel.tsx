import type { Config } from '@shared/types/config.js'
import type { ProviderConfig } from '@shared/types/llm.js'
import { ProviderModelSelect } from '@/components/settings/ProviderModelSelect.js'
import { checkRow, section, sectionTitle } from '@/components/settings/styles.js'

interface GitPanelProps {
  commitModel: Config['commitModel']
  providers: ProviderConfig[]
  defaultProvider: string
  defaultModel: string
  onCommitModelChange: (patch: { commitModel: Config['commitModel'] }) => void
}

function GitPanel({
  commitModel,
  providers,
  defaultProvider,
  defaultModel,
  onCommitModelChange,
}: GitPanelProps) {
  const cm = commitModel

  return (
    <div className={section}>
      <h2 className={sectionTitle}>Git 提交</h2>
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={cm !== undefined && cm !== null}
          onChange={(e) =>
            onCommitModelChange({
              commitModel: e.target.checked
                ? { provider: defaultProvider, model: defaultModel }
                : undefined,
            })
          }
        />
        <span>一键提交使用独立模型（commit message 生成可指定便宜/快速模型）</span>
      </label>
      {cm && (
        <ProviderModelSelect
          value={cm}
          onChange={(v) => onCommitModelChange({ commitModel: v })}
          providers={providers}
          providerLabel="提交 Provider"
          modelLabel="提交 Model"
          providerTestId="commit-provider-select"
          modelTestId="commit-model-select"
        />
      )}
    </div>
  )
}

export { GitPanel }
