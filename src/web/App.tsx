import { css } from '@linaria/core'
import { HistoryRouter, View } from '@native-router/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Button, LocaleProvider, ToastContainer, zhCN } from 'haze-ui'
import { useEffect, useState } from 'react'
import { ErrorBoundary } from '@/components/ErrorBoundary.js'
import { PairingApproval, PairingRequestFlow } from '@/components/PairingView.js'
import { TopBar } from '@/components/TopBar.js'
import { UpdateBanner } from '@/components/UpdateBanner.js'
import { ConfigProvider } from '@/contexts/ConfigContext.js'
import { ThemeProvider } from '@/contexts/ThemeContext.js'
import { useEscapeOnDocument } from '@/hooks/useEscapeOnDocument.js'
import { routes } from '@/routes.js'
import { sessionGet, sessionRemove } from '@/utils/storage.js'
import { Layout } from '@/views/Layout.js'
import { NotFound } from '@/views/NotFound.js'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 2,
      refetchOnWindowFocus: true,
    },
  },
})

const routerBaseUrl = import.meta.env.BASE_URL.startsWith('/')
  ? import.meta.env.BASE_URL.slice(0, -1)
  : ''

export function App() {
  const [authRequired, setAuthRequired] = useState(false)
  const [pairingDismissed, setPairingDismissed] = useState(false)
  useEffect(() => {
    const onAuthRequired = () => {
      setAuthRequired(true)
      setPairingDismissed(false)
    }
    window.addEventListener('c0de-auth-required', onAuthRequired)
    return () => window.removeEventListener('c0de-auth-required', onAuthRequired)
  }, [])

  useEscapeOnDocument(authRequired && !pairingDismissed, () => setPairingDismissed(true))

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ConfigProvider>
          <LocaleProvider strings={zhCN}>
            <ToastContainer maxCount={3}>
              <HistoryRouter
                routes={routes}
                baseUrl={routerBaseUrl}
                notFound={<Layout header={<TopBar />} main={<NotFound />} />}
              >
                <ErrorBoundary>
                  <div className={appShell}>
                    <UpdateBanner />
                    <FirstDeviceNotice />
                    {authRequired && !pairingDismissed && (
                      <PairingRequestFlow onDismiss={() => setPairingDismissed(true)} />
                    )}
                    <PairingApproval />
                    <View />
                  </div>
                </ErrorBoundary>
              </HistoryRouter>
            </ToastContainer>
          </LocaleProvider>
        </ConfigProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

const appShell = css`
  display: flex;
  flex-direction: column;
  height: 100dvh;
`

const FIRST_DEVICE_KEY = 'c0de-auth-registered'

const deviceNotice = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  background: var(--haze-color-bg-subtle);
  border-bottom: 1px solid var(--haze-color-border);
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  flex-shrink: 0;

  & > button {
    border: 1px solid var(--haze-color-border);
    border-radius: 4px;
    background: var(--haze-color-bg);
    color: var(--haze-color-text);
    cursor: pointer;
    font-size: 12px;
    padding: 2px 8px;
  }
`

function FirstDeviceNotice() {
  const [name, setName] = useState<string | null>(() => sessionGet(FIRST_DEVICE_KEY))
  if (!name) return null
  const dismiss = () => {
    setName(null)
    sessionRemove(FIRST_DEVICE_KEY)
  }
  return (
    <div className={deviceNotice} data-testid="first-device-notice">
      <span>本浏览器已注册为本机设备「{name}」。可在 设置 → 安全 → 已授权设备 查看与管理。</span>
      <Button onClick={dismiss} variant="outline">
        知道了
      </Button>
    </div>
  )
}
