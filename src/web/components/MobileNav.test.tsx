import { createRoutes, MemoryRouter, TypedLink, View } from '@native-router/react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileNav } from '@/components/MobileNav.js'

vi.mock('@/navigateTo.js', () => ({
  navigateTo: vi.fn((_router: unknown, path: string) => {
    navigations.push(path)
  }),
}))

afterEach(() => cleanup())

let currentUi: ReactNode = null

function TestView() {
  return currentUi
}

const testRoutes = createRoutes({
  children: [
    { path: '/projects/:projectId', component: () => TestView },
    { path: '/projects/:projectId/kanban', component: () => TestView },
    { path: '/projects/:projectId/settings', component: () => TestView },
    { path: '/settings', component: () => TestView },
  ],
})

let navigations: string[] = []

async function renderWith(ui: ReactNode, initial = '/projects/p1') {
  currentUi = ui
  navigations = []
  const view = render(
    <MemoryRouter routes={testRoutes} initialEntries={[initial]}>
      <View />
    </MemoryRouter>,
  )
  await act(async () => {})
  return view
}

describe('MobileNav', () => {
  it('渲染三个标签（对话/会话/设置）', async () => {
    await renderWith(<MobileNav />)
    expect(screen.getByTestId('mobile-nav-chat')).toBeTruthy()
    expect(screen.getByTestId('mobile-nav-sessions')).toBeTruthy()
    expect(screen.getByTestId('mobile-nav-settings')).toBeTruthy()
    expect(screen.getByTestId('mobile-nav-chat').textContent).toContain('对话')
    expect(screen.getByTestId('mobile-nav-sessions').textContent).toContain('会话')
    expect(screen.getByTestId('mobile-nav-settings').textContent).toContain('设置')
  })

  it('在项目路由下 chat 标签激活', async () => {
    await renderWith(<MobileNav />, '/projects/p1')
    expect(screen.getByTestId('mobile-nav-chat').className).toContain('active')
    expect(screen.getByTestId('mobile-nav-settings').className).not.toContain('active')
  })

  it('在 /settings 路径下 settings 标签激活', async () => {
    await renderWith(<MobileNav />, '/settings')
    expect(screen.getByTestId('mobile-nav-settings').className).toContain('active')
    expect(screen.getByTestId('mobile-nav-chat').className).not.toContain('active')
  })

  it('点击 settings 标签导航且不报错', async () => {
    await renderWith(<MobileNav />)
    fireEvent.click(screen.getByTestId('mobile-nav-settings'))
    expect(screen.getByTestId('mobile-nav-settings')).toBeTruthy()
  })

  it('点击 chat 标签不导航（停留在当前路由）且不报错', async () => {
    await renderWith(<MobileNav />)
    fireEvent.click(screen.getByTestId('mobile-nav-chat'))
    expect(screen.getByTestId('mobile-nav-chat')).toBeTruthy()
    expect(navigations).toEqual([])
  })

  it('看板路由下不再谎报「对话」为当前页', async () => {
    await renderWith(<MobileNav />, '/projects/p1/kanban')
    expect(screen.getByTestId('mobile-nav-chat').className).not.toContain('active')
    expect(screen.getByTestId('mobile-nav-sessions').className).not.toContain('active')
    expect(screen.getByTestId('mobile-nav-settings').className).not.toContain('active')
    expect(screen.getByTestId('mobile-nav-chat').getAttribute('aria-current')).toBeNull()
  })

  it('看板路由下点「对话」导航回聊天页', async () => {
    await renderWith(<MobileNav />, '/projects/p1/kanban')
    fireEvent.click(screen.getByTestId('mobile-nav-chat'))
    expect(navigations).toEqual(['/projects/:projectId'])
  })

  it('看板路由下点「会话」（无侧栏可开）导航回聊天页而不是空转', async () => {
    const onToggleSessions = vi.fn()
    await renderWith(<MobileNav onToggleSessions={onToggleSessions} />, '/projects/p1/kanban')
    fireEvent.click(screen.getByTestId('mobile-nav-sessions'))
    expect(onToggleSessions).not.toHaveBeenCalled()
    expect(navigations).toEqual(['/projects/:projectId'])
  })

  it('看板路由下「设置」仍导航到项目设置页', async () => {
    await renderWith(<MobileNav />, '/projects/p1/kanban')
    fireEvent.click(screen.getByTestId('mobile-nav-settings'))
    expect(navigations).toEqual(['/projects/:projectId/settings'])
  })

  it('激活标签带 aria-current，读屏可判断当前位置', async () => {
    await renderWith(<MobileNav />, '/projects/p1')
    expect(screen.getByTestId('mobile-nav-chat').getAttribute('aria-current')).toBe('page')
    expect(screen.getByTestId('mobile-nav-settings').getAttribute('aria-current')).toBeNull()
  })
})

describe('MobileNav 会话覆盖层（Workbench）', () => {
  const sidebar = (
    <div data-testid="overlay-sidebar">
      <button type="button" data-testid="tab-sessions">
        💬会话
      </button>
      <button type="button" data-testid="tab-files">
        📁文件
      </button>
    </div>
  )

  it('点击会话标签调用 onToggleSessions（由 Layout 切换覆盖层）', async () => {
    const onToggleSessions = vi.fn()
    await renderWith(<MobileNav sidebar={sidebar} onToggleSessions={onToggleSessions} />)
    fireEvent.click(screen.getByTestId('mobile-nav-sessions'))
    expect(onToggleSessions).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('mobile-nav-sessions'))
    expect(onToggleSessions).toHaveBeenCalledTimes(2)
  })

  it('sessionsOpen 时会话标签高亮', async () => {
    await renderWith(<MobileNav sidebar={sidebar} sessionsOpen />)
    expect(screen.getByTestId('mobile-nav-sessions').className).toContain('active')
    expect(screen.getByTestId('mobile-nav-chat').className).not.toContain('active')
  })

  it('路由变化时调用 onSessionsClosed 收起覆盖层', async () => {
    const onSessionsClosed = vi.fn()
    await renderWith(
      <>
        <MobileNav sidebar={sidebar} onSessionsClosed={onSessionsClosed} />
        <TypedLink to="/settings" data-testid="goto-settings">
          go
        </TypedLink>
      </>,
    )
    expect(onSessionsClosed).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('goto-settings'))
    await act(async () => {})
    expect(onSessionsClosed).toHaveBeenCalledTimes(2)
  })

  it('未传 sidebar 时点击会话标签无操作', async () => {
    const onToggleSessions = vi.fn()
    await renderWith(<MobileNav onToggleSessions={onToggleSessions} />)
    fireEvent.click(screen.getByTestId('mobile-nav-sessions'))
    expect(onToggleSessions).not.toHaveBeenCalled()
  })

  it('设置路由下点「会话」导航回聊天页而不是空转', async () => {
    const onToggleSessions = vi.fn()
    await renderWith(<MobileNav onToggleSessions={onToggleSessions} />, '/projects/p1/settings')
    fireEvent.click(screen.getByTestId('mobile-nav-sessions'))
    expect(onToggleSessions).not.toHaveBeenCalled()
    expect(navigations).toEqual(['/projects/:projectId'])
  })

  it('无 projectId 的全局 /settings 下点「会话」回根路由', async () => {
    await renderWith(<MobileNav />, '/settings')
    fireEvent.click(screen.getByTestId('mobile-nav-sessions'))
    expect(navigations).toEqual(['/'])
  })

  it('无覆盖层 DOM：抽屉相关节点已随 Workbench 重构移除', async () => {
    await renderWith(<MobileNav sidebar={sidebar} sessionsOpen />)
    expect(screen.queryByTestId('mobile-drawer')).toBeNull()
    expect(screen.queryByTestId('mobile-drawer-mask')).toBeNull()
    expect(screen.queryByTestId('mobile-drawer-close')).toBeNull()
  })
})
