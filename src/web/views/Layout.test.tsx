import { createRoutes, MemoryRouter, View } from '@native-router/react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Layout } from '@/views/Layout.js'
import { NotFound } from '@/views/NotFound.js'

afterEach(cleanup)

let currentUi: ReactNode = null

function TestView() {
  return currentUi
}

const testRoutes = createRoutes({
  children: [{ path: '/projects/:projectId', component: () => TestView }],
})

async function renderWith(ui: ReactNode) {
  currentUi = ui
  const view = render(
    <MemoryRouter routes={testRoutes} initialEntries={['/projects/p1']}>
      <View />
    </MemoryRouter>,
  )
  await act(async () => {})
  return view
}

async function renderThree() {
  return renderWith(
    <Layout
      sidebar={<div data-testid="sb">sidebar</div>}
      main={<div data-testid="mn">main</div>}
      panel={<div data-testid="pn">panel</div>}
    />,
  )
}

function panelBy(id: string): HTMLElement {
  return document.querySelector(`[data-panel-id="${id}"]`) as HTMLElement
}

function handles(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="resizable-handle"]')]
}

function handleAt(index: number): HTMLElement {
  const handle = handles()[index]
  if (!handle) {
    throw new Error(`resizable handle #${index} not found`)
  }
  return handle
}

async function drag(handle: HTMLElement, fromX: number, toX: number) {
  await fireEvent.pointerDown(handle, { clientX: fromX })
  await fireEvent.pointerMove(handle, { clientX: toX })
  await fireEvent.pointerUp(handle, { clientX: toX })
}

describe('Layout 三栏拖拽 resize（Workbench）', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('三栏渲染默认宽度与两条分隔条', async () => {
    await renderThree()
    expect(panelBy('sidebar').style.flexBasis).toBe('280px')
    expect(panelBy('auxiliary').style.flexBasis).toBe('480px')
    expect(handles()).toHaveLength(2)
    expect(handles().every((h) => h.getAttribute('role') === 'separator')).toBe(true)
    expect(screen.getByTestId('sb')).toBeTruthy()
    expect(screen.getByTestId('mn')).toBeTruthy()
    expect(screen.getByTestId('pn')).toBeTruthy()
  })

  it('仅 main 时不渲染分隔条与侧栏', async () => {
    await renderWith(<Layout main={<div />} />)
    expect(handles()).toHaveLength(0)
    expect(panelBy('sidebar')).toBeNull()
    expect(panelBy('auxiliary')).toBeNull()
  })

  it('拖拽 sidebar 分隔条向右增大侧栏宽度', async () => {
    await renderThree()
    await drag(handleAt(0), 0, 120)
    expect(panelBy('sidebar').style.flexBasis).toBe('400px')
  })

  it('拖拽 panel 分隔条向右缩小预览面板宽度', async () => {
    await renderThree()
    await drag(handleAt(1), 0, 100)
    expect(panelBy('auxiliary').style.flexBasis).toBe('380px')
  })

  it('侧栏宽度不小于 Workbench 硬下限 160px', async () => {
    await renderThree()
    await drag(handleAt(0), 0, -999)
    expect(panelBy('sidebar').style.flexBasis).toBe('160px')
  })

  it('侧栏宽度不超过上限 480px', async () => {
    await renderThree()
    await drag(handleAt(0), 0, 9999)
    expect(panelBy('sidebar').style.flexBasis).toBe('480px')
  })

  it('拖拽后将宽度持久化到 localStorage', async () => {
    await renderThree()
    await drag(handleAt(0), 0, 50)
    expect(localStorage.getItem('c0de-agent:sidebarWidth')).toBe('330')
  })

  it('初始从 localStorage 读取并钳制到合法区间', async () => {
    localStorage.setItem('c0de-agent:sidebarWidth', '420')
    localStorage.setItem('c0de-agent:panelWidth', '9999')
    await renderThree()
    expect(panelBy('sidebar').style.flexBasis).toBe('420px')
    expect(panelBy('auxiliary').style.flexBasis).toBe('480px')
  })

  it('双击 sidebar 分隔条不报错（受控语义：恢复当前控制值）', async () => {
    await renderThree()
    await drag(handleAt(0), 0, 100)
    expect(panelBy('sidebar').style.flexBasis).toBe('380px')
    fireEvent.dblClick(handleAt(0))
    expect(panelBy('sidebar').style.flexBasis).toBe('380px')
  })

  it('移动端侧栏覆盖层经 tabBar 渲染 MobileNav', async () => {
    await renderThree()
    expect(screen.getByTestId('mobile-nav')).toBeTruthy()
    expect(screen.getByTestId('mobile-nav-sessions')).toBeTruthy()
  })
})

describe('404 视图的页面标题', () => {
  it('错误码是页面唯一的一级标题', async () => {
    await renderWith(<Layout main={<NotFound />} />)

    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]?.textContent).toBe('404')
    expect(screen.getByText('页面不存在，地址可能已失效')).toBeInTheDocument()
    expect(screen.getByText('返回会话')).toBeInTheDocument()
  })
})
