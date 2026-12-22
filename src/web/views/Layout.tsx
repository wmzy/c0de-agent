import { css } from '@linaria/core'
import { Workbench } from 'haze-ui'
import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { useControl } from 'react-use-control'
import { MobileNav } from '@/components/MobileNav.js'
import { MOBILE } from '@/styles/breakpoints.js'
import { loadClampedNumber } from '@/utils/format.js'
import { storageSet } from '@/utils/storage.js'

const DEFAULT_SIDEBAR = 280
const MIN_SIDEBAR = 200
const MAX_SIDEBAR = 480
const DEFAULT_PANEL = 480
const MIN_PANEL = 240
const MAX_PANEL = 480
const SIDEBAR_KEY = 'c0de-agent:sidebarWidth'
const PANEL_KEY = 'c0de-agent:panelWidth'

const layoutStyle = css`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
`

const mobileNavGutter = css`
  ${MOBILE} {
    padding-bottom: 56px;
  }
`

type LayoutProps = {
  header?: ReactNode
  sidebar?: ReactNode
  main: ReactNode
  panel?: ReactNode
  terminal?: ReactNode
}

export function Layout({
  header: headerNode,
  sidebar: sidebarNode,
  main: mainNode,
  panel: panelNode,
  terminal: terminalNode,
}: LayoutProps) {
  const [sidebarWidth, , sidebarWidthControl] = useControl(
    loadClampedNumber(SIDEBAR_KEY, {
      min: MIN_SIDEBAR,
      max: MAX_SIDEBAR,
      fallback: DEFAULT_SIDEBAR,
    }),
  )
  const [panelWidth, , panelWidthControl] = useControl(
    loadClampedNumber(PANEL_KEY, {
      min: MIN_PANEL,
      max: MAX_PANEL,
      fallback: DEFAULT_PANEL,
    }),
  )
  const [mobileSidebarOpen, setMobileSidebarOpen, mobileSidebarOpenControl] = useControl(false)

  useEffect(() => {
    storageSet(SIDEBAR_KEY, String(sidebarWidth))
  }, [sidebarWidth])
  useEffect(() => {
    storageSet(PANEL_KEY, String(panelWidth))
  }, [panelWidth])

  return (
    <div className={`${layoutStyle} ${mobileNavGutter}`}>
      {headerNode && <>{headerNode}</>}
      <Workbench
        style={{ height: 'auto', flex: '1 1 0%', minHeight: 0 }}
        sidebar={sidebarNode}
        sidebarWidth={sidebarWidthControl}
        auxiliaryBar={panelNode}
        auxiliaryBarWidth={panelWidthControl}
        mobileSidebarOpen={mobileSidebarOpenControl}
        tabBar={
          <MobileNav
            sidebar={sidebarNode}
            sessionsOpen={mobileSidebarOpen}
            onToggleSessions={() => setMobileSidebarOpen((open) => !open)}
            onSessionsClosed={() => setMobileSidebarOpen(false)}
          />
        }
      >
        {mainNode}
      </Workbench>
      {terminalNode}
    </div>
  )
}
