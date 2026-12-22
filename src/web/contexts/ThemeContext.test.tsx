import { act, cleanup, render, screen } from '@testing-library/react'
import { darkTheme, lightTheme } from 'haze-ui/tokens'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext.js'

function Probe() {
  const { resolved, mode } = useTheme()
  return (
    <div data-testid="probe">
      {mode}:{resolved}
    </div>
  )
}

function installMatchMedia(initialDark: boolean) {
  const handlers = new Set<() => void>()
  let dark = initialDark
  const mql = {
    get matches() {
      return dark
    },
    addEventListener: (_type: string, cb: () => void) => {
      handlers.add(cb)
    },
    removeEventListener: (_type: string, cb: () => void) => {
      handlers.delete(cb)
    },
  }
  vi.spyOn(window, 'matchMedia').mockImplementation(() => mql as unknown as MediaQueryList)
  return {
    setDark(next: boolean) {
      dark = next
      act(() => {
        for (const cb of handlers) cb()
      })
    },
  }
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.classList.remove(darkTheme, lightTheme)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('按模式在 documentElement 挂 haze 主题类', () => {
    localStorage.setItem('c0de-theme', 'dark')
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    expect(document.documentElement.classList.contains(darkTheme)).toBe(true)
    expect(document.documentElement.classList.contains(lightTheme)).toBe(false)
    expect(screen.getByTestId('probe').textContent).toBe('dark:dark')
  })

  it('未在 Provider 内使用抛错', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => render(<Probe />)).toThrow('useTheme must be used within ThemeProvider')
    spy.mockRestore()
  })

  it('跟随系统时 OS 换肤会更新 resolved（不再冻结在上一次渲染）', () => {
    localStorage.setItem('c0de-theme', 'system')
    const mql = installMatchMedia(false)
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('probe').textContent).toBe('system:light')
    expect(document.documentElement.classList.contains(lightTheme)).toBe(true)

    mql.setDark(true)

    expect(screen.getByTestId('probe').textContent).toBe('system:dark')
    expect(document.documentElement.classList.contains(darkTheme)).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')

    mql.setDark(false)
    expect(screen.getByTestId('probe').textContent).toBe('system:light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('显式指定模式时不被 OS 主题变化改写', () => {
    localStorage.setItem('c0de-theme', 'light')
    const mql = installMatchMedia(false)
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('probe').textContent).toBe('light:light')

    mql.setDark(true)

    expect(screen.getByTestId('probe').textContent).toBe('light:light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('存储不可用时照常渲染（回退默认模式，不白屏）', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
    try {
      render(
        <ThemeProvider>
          <Probe />
        </ThemeProvider>,
      )
      expect(screen.getByTestId('probe').textContent).toMatch(/^system:(light|dark)$/)
    } finally {
      if (original) Object.defineProperty(window, 'localStorage', original)
    }
  })
})
