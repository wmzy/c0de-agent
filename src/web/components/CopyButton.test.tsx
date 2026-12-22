import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LocaleProvider, ToastContainer, zhCN } from 'haze-ui'
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest'
import { CopyButton } from '@/components/CopyButton.js'

afterEach(cleanup)

function stubClipboard(writeText?: Mock) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
    writable: true,
  })
}

describe('CopyButton', () => {
  it('点击后调用 clipboard 并以 toast 反馈已复制', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    render(
      <LocaleProvider strings={zhCN}>
        <ToastContainer>
          <CopyButton text="abc" />
        </ToastContainer>
      </LocaleProvider>,
    )
    await userEvent.click(screen.getByTestId('copy-button'))
    expect(writeText).toHaveBeenCalledWith('abc')
    await waitFor(() => expect(screen.getByText('已复制')).toBeTruthy())
    expect(screen.getByTestId('copy-button')).toHaveTextContent('复制')
  })

  it('剪贴板被拒时给出失败提示，不静默', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Write permission denied'))
    stubClipboard(writeText)
    render(
      <LocaleProvider strings={zhCN}>
        <ToastContainer>
          <CopyButton text="abc" />
        </ToastContainer>
      </LocaleProvider>,
    )
    await userEvent.click(screen.getByTestId('copy-button'))
    expect(writeText).toHaveBeenCalledWith('abc')
    await waitFor(() => expect(screen.getByText(/复制失败/)).toBeTruthy())
  })

  it('无剪贴板 API 时同样给出失败提示', async () => {
    stubClipboard()
    render(
      <LocaleProvider strings={zhCN}>
        <ToastContainer>
          <CopyButton text="abc" />
        </ToastContainer>
      </LocaleProvider>,
    )
    await userEvent.click(screen.getByTestId('copy-button'))
    await waitFor(() => expect(screen.getByText(/复制失败/)).toBeTruthy())
  })
})
