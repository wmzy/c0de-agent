import type { Config } from '@shared/types/config.js'
import type { ProviderConfig } from '@shared/types/llm.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import { ProviderModelSelect } from '@/components/settings/ProviderModelSelect.js'
import { checkRow, field, fieldInput, section, sectionTitle } from '@/components/settings/styles.js'
import { parseBoundedNumber } from '@/utils/format.js'

interface CompactionPanelProps {
  compaction: Config['compaction']
  providers: ProviderConfig[]
  defaultProvider: string
  defaultModel: string
  onCompactionChange: (patch: Partial<Config['compaction']>) => void
}

function CompactionPanel({
  compaction,
  providers,
  defaultProvider,
  defaultModel,
  onCompactionChange,
}: CompactionPanelProps) {
  const cm = compaction.compactionModel

  return (
    <div className={section}>
      <h2 className={sectionTitle}>上下文压缩</h2>
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={compaction.enabled}
          onChange={(e) => onCompactionChange({ enabled: e.target.checked })}
        />
        <span>启用自动压缩</span>
      </label>
      <label className={field}>
        <span>触发阈值</span>
        <SyncedInput
          className={fieldInput}
          type="number"
          step="0.05"
          min={0}
          max={1}
          value={String(compaction.threshold)}
          onChange={(v) =>
            onCompactionChange({
              threshold: parseBoundedNumber(v, compaction.threshold, { min: 0, max: 1 }),
            })
          }
        />
      </label>
      <label className={field}>
        <span>保留 Token</span>
        <SyncedInput
          className={fieldInput}
          type="number"
          min={0}
          value={String(compaction.reserveTokens)}
          onChange={(v) =>
            onCompactionChange({
              reserveTokens: parseBoundedNumber(v, compaction.reserveTokens, { min: 0 }),
            })
          }
        />
      </label>
      <label className={field}>
        <span>近期保留 Token</span>
        <SyncedInput
          className={fieldInput}
          type="number"
          min={0}
          value={String(compaction.keepRecentTokens)}
          onChange={(v) =>
            onCompactionChange({
              keepRecentTokens: parseBoundedNumber(v, compaction.keepRecentTokens, { min: 0 }),
            })
          }
        />
      </label>
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={compaction.midTurnEnabled === true}
          onChange={(e) => onCompactionChange({ midTurnEnabled: e.target.checked })}
        />
        <span>中轮压缩（默认开启；工具执行后、下次 LLM 请求前按阈值静默压缩）</span>
      </label>
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={compaction.compactionModel !== undefined}
          onChange={(e) =>
            onCompactionChange({
              compactionModel: e.target.checked
                ? { provider: defaultProvider, model: defaultModel }
                : undefined,
            })
          }
        />
        <span>压缩使用独立模型（摘要任务对推理要求低，可指定便宜模型）</span>
      </label>
      {cm && (
        <ProviderModelSelect
          value={cm}
          onChange={(v) => onCompactionChange({ compactionModel: v })}
          providers={providers}
          providerLabel="压缩 Provider"
          modelLabel="压缩 Model"
          providerTestId="compaction-provider-select"
          modelTestId="compaction-model-select"
        />
      )}
    </div>
  )
}

export { CompactionPanel }
