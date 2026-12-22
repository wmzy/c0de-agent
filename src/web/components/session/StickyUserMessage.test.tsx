import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StickyUser } from '@/components/session/StickyUserMessage.js'
import { StickyUserMessage } from '@/components/session/StickyUserMessage.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function domRect(top: number): DOMRect {
  return {
    top,
    bottom: top,
    left: 0,
    right: 0,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    toJSON: () => {},
  } as DOMRect
}

function mockRects(rectByMsgId: Record<string, number>, containerTop = 0) {
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset?.role === 'user') {
      return domRect(rectByMsgId[this.dataset.msgId ?? ''] ?? 0)
    }
    return domRect(containerTop)
  })
}

function Harness({ messages, rendered }: { messages: StickyUser[]; rendered?: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const mounted = rendered ? messages.filter((m) => rendered.includes(m.id)) : messages
  return (
    <div ref={ref}>
      <StickyUserMessage containerRef={ref} messages={messages} />
      {mounted.map((m) => (
        <div data-role="user" data-msg-id={m.id} key={m.id}>
          {m.text}
        </div>
      ))}
    </div>
  )
}

describe('StickyUserMessage', () => {
  it('无用户消息时仅渲染占位容器，不显示浮层', () => {
    mockRects({})
    render(<Harness messages={[]} />)
    expect(screen.getByTestId('sticky-user-placeholder')).toBeInTheDocument()
    expect(screen.queryByTestId('sticky-user')).toBeNull()
  })

  it('首条用户消息未进入顶部浮层区时不滞留', () => {
    mockRects({ u1: 100 })
    render(<Harness messages={[{ id: 'u1', text: '你好' }]} />)
    expect(screen.queryByTestId('sticky-user')).toBeNull()
  })

  it('用户消息越过阈值后浮层显示该消息文本', () => {
    mockRects({ u1: -50, u2: 100 })
    render(
      <Harness
        messages={[
          { id: 'u1', text: '第一问' },
          { id: 'u2', text: '第二问' },
        ]}
      />,
    )
    expect(screen.getByTestId('sticky-user')).toBeInTheDocument()
    expect(screen.getByTestId('sticky-user-jump').textContent).toBe('第一问')
    expect(screen.getByTestId('sticky-user-prev')).toBeDisabled()
    expect(screen.getByTestId('sticky-user-next')).toBeEnabled()
  })

  it('末条用户消息滞留时下一条按钮禁用、上一条可用', () => {
    mockRects({ u1: -200, u2: -50 })
    render(
      <Harness
        messages={[
          { id: 'u1', text: '第一问' },
          { id: 'u2', text: '第二问' },
        ]}
      />,
    )
    expect(screen.getByTestId('sticky-user-jump').textContent).toBe('第二问')
    expect(screen.getByTestId('sticky-user-prev')).toBeEnabled()
    expect(screen.getByTestId('sticky-user-next')).toBeDisabled()
  })

  it('点击文本区滚动到该消息并对齐浮层下方', () => {
    mockRects({ u1: -50, u2: 100 })
    const scrollBy = vi.spyOn(HTMLElement.prototype, 'scrollBy').mockImplementation(() => {})
    render(
      <Harness
        messages={[
          { id: 'u1', text: '第一问' },
          { id: 'u2', text: '第二问' },
        ]}
      />,
    )
    fireEvent.click(screen.getByTestId('sticky-user-jump'))
    expect(scrollBy).toHaveBeenCalledWith({ top: -86, behavior: 'smooth' })
  })

  it('点击下一条箭头滚动到下一条用户消息', () => {
    mockRects({ u1: -50, u2: 100 })
    const scrollBy = vi.spyOn(HTMLElement.prototype, 'scrollBy').mockImplementation(() => {})
    render(
      <Harness
        messages={[
          { id: 'u1', text: '第一问' },
          { id: 'u2', text: '第二问' },
        ]}
      />,
    )
    fireEvent.click(screen.getByTestId('sticky-user-next'))
    expect(scrollBy).toHaveBeenCalledWith({ top: 64, behavior: 'smooth' })
  })

  it('虚拟化下 DOM 只渲染部分用户消息时，浮层显示滞留的那条而非数组首条', () => {
    mockRects({ u3: -50, u4: 100 })
    render(
      <Harness
        messages={[
          { id: 'u1', text: '第一问' },
          { id: 'u2', text: '第二问' },
          { id: 'u3', text: '第三问' },
          { id: 'u4', text: '第四问' },
          { id: 'u5', text: '第五问' },
        ]}
        rendered={['u3', 'u4']}
      />,
    )
    expect(screen.getByTestId('sticky-user-jump').textContent).toBe('第三问')
    expect(screen.getByTestId('sticky-user-prev')).toBeDisabled()
    expect(screen.getByTestId('sticky-user-next')).toBeEnabled()
  })

  it('虚拟化下活动项已是渲染子集末条时，下一条禁用', () => {
    mockRects({ u3: -50 })
    render(
      <Harness
        messages={[
          { id: 'u1', text: '第一问' },
          { id: 'u2', text: '第二问' },
          { id: 'u3', text: '第三问' },
          { id: 'u4', text: '第四问' },
          { id: 'u5', text: '第五问' },
        ]}
        rendered={['u3']}
      />,
    )
    expect(screen.getByTestId('sticky-user-jump').textContent).toBe('第三问')
    expect(screen.getByTestId('sticky-user-next')).toBeDisabled()
  })
})
