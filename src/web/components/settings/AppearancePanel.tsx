import { SyncedSelect } from '@/components/SyncedControls.js'
import { field, section, sectionTitle } from '@/components/settings/styles.js'
import { useTheme } from '@/contexts/ThemeContext.js'

function AppearancePanel() {
  const { mode, setMode } = useTheme()

  return (
    <div className={section}>
      <h2 className={sectionTitle}>外观</h2>
      <label className={field}>
        <span>主题</span>
        <SyncedSelect
          value={mode}
          onValuesChange={(v) => setMode(v as 'light' | 'dark' | 'system')}
        >
          <option value="light">浅色</option>
          <option value="dark">深色</option>
          <option value="system">跟随系统</option>
        </SyncedSelect>
      </label>
    </div>
  )
}

export { AppearancePanel }
