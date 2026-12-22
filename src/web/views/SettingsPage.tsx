import { lazy, Suspense } from 'react'
import { ErrorBoundary } from '@/components/ErrorBoundary.js'
import { TopBar } from '@/components/TopBar.js'
import { centeredHint } from '@/views/_shared/errorState.js'
import { Layout } from '@/views/Layout.js'

const Settings = lazy(() => import('@/views/Settings.js').then((m) => ({ default: m.Settings })))

export function SettingsPage() {
  return (
    <Layout
      header={<TopBar />}
      main={
        <ErrorBoundary>
          <Suspense fallback={<div className={centeredHint}>加载中…</div>}>
            <Settings />
          </Suspense>
        </ErrorBoundary>
      }
    />
  )
}
