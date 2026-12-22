import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePopoverScroll } from '@/composer/usePopoverScroll.js'

afterEach(() => cleanup())

const ITEMS = Array.from({ length: 10 }, (_, i) => `item-${i}`)

function Harness({ activeIndex, open = true }: { activeIndex: number; open?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  usePopoverScroll(ref, activeIndex, open)
  return (
    <div ref={ref} role="listbox" data-testid="menu">
      {ITEMS.map((name, i) => (
        <button key={name} type="button" role="option" aria-selected={i === activeIndex}>
          {name}
        </button>
      ))}
    </div>
  )
}

describe('usePopoverScroll', () => {
  function spyAllOptions(): Map<number, ReturnType<typeof vi.fn>> {
    const menu = document.querySelector('[data-testid="menu"]') as HTMLElement
    const spies = new Map<number, ReturnType<typeof vi.fn>>()
    menu.querySelectorAll('[role="option"]').forEach((opt, i) => {
      const spy = vi.fn()
      Object.defineProperty(opt, 'scrollIntoView', { value: spy, configurable: true })
      spies.set(i, spy)
    })
    return spies
  }

  it('高亮项变化时把该项滚进可视区', () => {
    const { rerender } = render(<Harness activeIndex={0} />)
    const spies = spyAllOptions()

    rerender(<Harness activeIndex={7} />)

    expect(spies.get(7)).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('只滚动当前高亮项，其余项不动', () => {
    const { rerender } = render(<Harness activeIndex={0} />)
    const spies = spyAllOptions()

    rerender(<Harness activeIndex={3} />)

    expect(spies.get(3)).toHaveBeenCalledTimes(1)
    expect(spies.get(0)).not.toHaveBeenCalled()
    expect(spies.get(9)).not.toHaveBeenCalled()
  })

  it('浮层关闭时不滚动', () => {
    const { rerender } = render(<Harness activeIndex={0} open />)
    const menu = document.querySelector('[data-testid="menu"]') as HTMLElement
    const spy = vi.fn()
    for (const o of menu.querySelectorAll('[role="option"]')) {
      Object.defineProperty(o, 'scrollIntoView', { value: spy, configurable: true })
    }

    rerender(<Harness activeIndex={5} open={false} />)

    expect(spy).not.toHaveBeenCalled()
  })

  it('环境没有 scrollIntoView 时不抛错（happy-dom/jsdom 兜底）', () => {
    const { rerender } = render(<Harness activeIndex={0} />)
    const menu = document.querySelector('[data-testid="menu"]') as HTMLElement
    for (const opt of menu.querySelectorAll('[role="option"]')) {
      Object.defineProperty(opt, 'scrollIntoView', { value: undefined, configurable: true })
    }

    expect(() => rerender(<Harness activeIndex={6} />)).not.toThrow()
  })
})
