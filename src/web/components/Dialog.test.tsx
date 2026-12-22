import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from '@/components/Dialog.js'

afterEach(cleanup)

function Harness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开归档
      </button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title="会话归档">
          <p>面板内容</p>
        </Dialog>
      )}
    </>
  )
}

describe('Dialog — 关闭后焦点归还', () => {
  it('关闭后焦点回到打开面板的按钮', () => {
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '打开归档' })
    trigger.focus()

    fireEvent.click(trigger)
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('触发元素随关闭一并离开文档时不对它调 focus', () => {
    function SelfRemovingTriggerHarness() {
      const [row, setRow] = useState(true)
      const [open, setOpen] = useState(false)
      return (
        <>
          {row && (
            <button type="button" onClick={() => setOpen(true)}>
              删除会话
            </button>
          )}
          {open && (
            <Dialog
              open
              onClose={() => {
                setOpen(false)
                setRow(false)
              }}
              title="删除会话"
            >
              <p>该会话将移入回收站。</p>
            </Dialog>
          )}
        </>
      )
    }
    render(<SelfRemovingTriggerHarness />)
    const trigger = screen.getByRole('button', { name: '删除会话' })
    const focusSpy = vi.spyOn(trigger, 'focus')
    fireEvent.click(trigger)

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger.isConnected).toBe(false)
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('宿主 close 时已把焦点交给别的控件，不与之抢焦点', () => {
    function TakeoverHarness() {
      const [open, setOpen] = useState(false)
      const [field, setField] = useState<HTMLInputElement | null>(null)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            打开
          </button>
          <input aria-label="名称" ref={setField} />
          {open && (
            <Dialog
              open
              onClose={() => {
                setOpen(false)
                field?.focus()
              }}
              title="面板"
            >
              <p>内容</p>
            </Dialog>
          )}
        </>
      )
    }
    render(<TakeoverHarness />)
    fireEvent.click(screen.getByRole('button', { name: '打开' }))
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '名称' }))
  })
})

describe('Dialog — 打开时的初始焦点', () => {
  it('打开后焦点落在内容区第一个控件，而不是关闭键', () => {
    render(
      <Dialog open onClose={vi.fn()} title="删除项目">
        <p>将删除项目「ux3-demo」。</p>
        <input aria-label="确认名称" />
      </Dialog>,
    )

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '确认名称' }))
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '关闭' }))
  })

  it('内容区没有可聚焦控件时不抢焦点（交给 haze 的面板行为）', () => {
    render(
      <Dialog open onClose={vi.fn()} title="说明">
        <p>只有说明文字。</p>
      </Dialog>,
    )

    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '关闭' }))
  })
})
