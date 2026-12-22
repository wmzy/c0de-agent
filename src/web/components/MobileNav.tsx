import { css } from '@linaria/core'
import { useMatched, useRouter } from '@native-router/react'
import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { navigateTo } from '@/navigateTo.js'
import { MOBILE } from '@/styles/breakpoints.js'

const bar = css`
  display: none;
  ${MOBILE} {
    display: flex;
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    height: 56px;
    border-top: 1px solid var(--haze-color-border);
    background: var(--haze-color-bg);
    z-index: 100;
  }
`

const tab = css`
  flex: 1;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  font-size: 11px;
  padding: 6px 0;
  &.active {
    color: var(--haze-color-primary);
    &::before {
      content: '';
      position: absolute;
      top: 0;
      left: 30%;
      right: 30%;
      height: 2px;
      background: var(--haze-color-primary);
      border-radius: 0 0 2px 2px;
    }
  }
`

const icon = css`
  font-size: 18px;
  transition: transform 0.15s;
  &.activeIcon {
    transform: scale(1.15);
  }
`

type Tab = { id: string; label: string; icon: string; kind: 'chat' | 'sessions' | 'settings' }

const TABS: Tab[] = [
  { id: 'chat', label: '对话', icon: '💬', kind: 'chat' },
  { id: 'sessions', label: '会话', icon: '🗂', kind: 'sessions' },
  { id: 'settings', label: '设置', icon: '⚙', kind: 'settings' },
]

type MobileNavProps = {
  sidebar?: ReactNode
  sessionsOpen?: boolean
  onToggleSessions?: () => void
  onSessionsClosed?: () => void
}

export function MobileNav({
  sidebar,
  sessionsOpen = false,
  onToggleSessions,
  onSessionsClosed,
}: MobileNavProps) {
  const router = useRouter()
  const matchedCtx = useMatched()
  const routePath = matchedCtx?.matched[matchedCtx.matched.length - 1]?.route.path ?? ''
  const projectId = matchedCtx?.params.projectId

  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅监听路由变化触发收起，effect 内无需读取
  useEffect(() => {
    onSessionsClosed?.()
  }, [matchedCtx])

  const isSettingsRoute = routePath === '/settings' || routePath === '/projects/:projectId/settings'
  const isKanbanRoute = routePath === '/projects/:projectId/kanban'
  const activeId = sessionsOpen
    ? 'sessions'
    : isSettingsRoute
      ? 'settings'
      : isKanbanRoute
        ? ''
        : 'chat'

  const onPick = (t: Tab) => {
    if (t.kind === 'settings') {
      if (projectId) {
        navigateTo(router, '/projects/:projectId/settings', { params: { projectId } })
      } else {
        navigateTo(router, '/settings')
      }
      return
    }
    if (t.kind === 'chat') {
      if (isSettingsRoute || isKanbanRoute) {
        if (projectId) {
          navigateTo(router, '/projects/:projectId', { params: { projectId } })
        } else {
          navigateTo(router, '/')
        }
      }
      onSessionsClosed?.()
      return
    }
    if (sidebar) {
      onToggleSessions?.()
      return
    }
    if ((isKanbanRoute || isSettingsRoute) && projectId) {
      navigateTo(router, '/projects/:projectId', { params: { projectId } })
    } else if (isKanbanRoute || isSettingsRoute) {
      navigateTo(router, '/')
    }
  }

  return (
    <nav className={bar} data-testid="mobile-nav">
      {TABS.map((t) => {
        const active = activeId === t.id
        return (
          <button
            key={t.id}
            type="button"
            className={`${tab} ${active ? 'active' : ''}`}
            aria-current={active ? 'page' : undefined}
            data-testid={`mobile-nav-${t.id}`}
            onClick={() => onPick(t)}
          >
            <span className={`${icon} ${active ? 'activeIcon' : ''}`}>{t.icon}</span>
            <span>{t.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
