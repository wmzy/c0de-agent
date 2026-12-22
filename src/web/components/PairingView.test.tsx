import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PairingApproval, PairingRequestFlow } from '@/components/PairingView.js'
import { authAPI } from '@/services/auth.js'

vi.mock('@/services/auth.js', () => ({
  authAPI: {
    listPairings: vi.fn(),
    requestPairing: vi.fn(),
    pairingStatus: vi.fn(),
    approvePairing: vi.fn(),
    denyPairing: vi.fn(),
  },
  authDevicesKey: () => ['auth', 'devices'],
}))

const PENDING = {
  pairingId: 'p1',
  deviceName: '新设备 (Browser)',
  code: '940440',
  source: 'local',
  createdAt: 1,
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

beforeEach(() => {
  vi.mocked(authAPI.listPairings).mockResolvedValue({ pairings: [PENDING] })
  vi.mocked(authAPI.requestPairing).mockResolvedValue({
    pairingId: 'p1',
    code: '940440',
    hasAuthorizedDevices: true,
  })
  vi.mocked(authAPI.pairingStatus).mockResolvedValue({ status: 'pending' })
})

async function renderAndWait() {
  render(<PairingApproval />)
  await waitFor(() => {
    expect(screen.getByTestId('pairing-code-input-p1')).toBeTruthy()
  })
}

describe('PairingApproval 关闭路径', () => {
  it('点「关闭」隐藏弹层（不拒绝、不停止轮询）', async () => {
    await renderAndWait()
    fireEvent.click(screen.getByTestId('pairing-dismiss'))
    expect(screen.queryByTestId('pairing-code-input-p1')).toBeNull()
    expect(authAPI.denyPairing).not.toHaveBeenCalled()
  })

  it('Escape 关闭弹层', async () => {
    await renderAndWait()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('pairing-code-input-p1')).toBeNull()
  })

  it('点击遮罩关闭弹层', async () => {
    await renderAndWait()
    fireEvent.click(screen.getByTestId('pairing-backdrop'))
    expect(screen.queryByTestId('pairing-code-input-p1')).toBeNull()
  })

  it('点击弹层内部不关闭（避免误触）', async () => {
    await renderAndWait()
    fireEvent.click(screen.getByText('设备配对审批'))
    expect(screen.getByTestId('pairing-code-input-p1')).toBeTruthy()
  })

  it('无待审批请求时不渲染弹层', () => {
    vi.mocked(authAPI.listPairings).mockResolvedValue({ pairings: [] })
    render(<PairingApproval />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('轮询失败时不渲染弹层（无请求可审批，不该遮挡整个应用）', async () => {
    vi.mocked(authAPI.listPairings).mockRejectedValue(
      Object.assign(new Error('AUTH_DISABLED'), { status: 400 }),
    )
    render(<PairingApproval />)
    await waitFor(() => {
      expect(authAPI.listPairings).toHaveBeenCalled()
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('关闭后不因后续轮询失败被再次点亮', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let failNext = false
      vi.mocked(authAPI.listPairings).mockImplementation(async () => {
        if (failNext) {
          throw Object.assign(new Error('AUTH_DISABLED'), { status: 400 })
        }
        return { pairings: [PENDING] }
      })
      await renderAndWait()
      fireEvent.click(screen.getByTestId('pairing-dismiss'))
      expect(screen.queryByRole('dialog')).toBeNull()

      failNext = true
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('弹层具备 dialog 语义（role + aria-modal）', async () => {
    await renderAndWait()
    const dlg = screen.getByRole('dialog')
    expect(dlg.getAttribute('aria-modal')).toBe('true')
  })
})

describe('PairingRequestFlow 呈现为居中弹层', () => {
  it('包裹在 layer 中（遮罩与面板互为兄弟节点），具备 dialog 语义', () => {
    render(<PairingRequestFlow onDismiss={vi.fn()} />)
    const dlg = screen.getByRole('dialog')
    expect(dlg.getAttribute('aria-modal')).toBe('true')
    expect(screen.getByTestId('pairing-request-backdrop')).toBeTruthy()
  })

  it('遮罩的 aria-label 说明关闭动作，且遮罩是 button（天生可聚焦/回车触发）', () => {
    render(<PairingRequestFlow onDismiss={vi.fn()} />)
    const backdrop = screen.getByTestId('pairing-request-backdrop')
    expect(backdrop.tagName).toBe('BUTTON')
    expect(backdrop.getAttribute('aria-label')).toBe('关闭配对流程')
  })

  it('点「关闭」调用 onDismiss', () => {
    const onDismiss = vi.fn()
    render(<PairingRequestFlow onDismiss={onDismiss} />)
    fireEvent.click(screen.getByTestId('pairing-request-dismiss'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('点遮罩同样调用 onDismiss', () => {
    const onDismiss = vi.fn()
    render(<PairingRequestFlow onDismiss={onDismiss} />)
    fireEvent.click(screen.getByTestId('pairing-request-backdrop'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
