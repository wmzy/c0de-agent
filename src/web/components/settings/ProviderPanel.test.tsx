import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderPanel } from '@/components/settings/ProviderPanel.js'
import { providerAPI } from '@/services/provider.js'

vi.mock('@/services/provider.js', () => ({
  providerAPI: { test: vi.fn(), list: vi.fn(), capabilities: vi.fn() },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

type Provider = {
  name: string
  protocol: 'openai'
  apiKey: string
  baseURL: string
}

const A: Provider = { name: 'a', protocol: 'openai', apiKey: 'ka', baseURL: 'https://a/v1' }
const B: Provider = { name: 'b', protocol: 'openai', apiKey: 'kb', baseURL: 'https://b/v1' }
const C: Provider = { name: 'c', protocol: 'openai', apiKey: 'kc', baseURL: 'https://c/v1' }

function Harness() {
  const [providers, setProviders] = useState<Provider[]>([A, B, C])
  return (
    <ProviderPanel
      providers={providers}
      onProvidersChange={(updater) => setProviders((prev) => updater(prev) as Provider[])}
    />
  )
}

describe('ProviderPanel', () => {
  it('删除行后测试结果跟随行移动，不串位到其他行', async () => {
    vi.mocked(providerAPI.test).mockResolvedValue({ ok: true, models: ['m1'] })
    render(<Harness />)

    fireEvent.click(screen.getAllByTestId('provider-test')[1] as HTMLElement)
    await waitFor(() => expect(providerAPI.test).toHaveBeenCalledWith('https://b/v1', 'kb'))
    await waitFor(() => {
      const rows = screen.getAllByTestId('provider-row')
      expect(within(rows[1] as HTMLElement).getByText(/连接成功/)).toBeTruthy()
    })

    fireEvent.click(screen.getAllByTestId('provider-remove')[0] as HTMLElement)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('删除 Provider「a」')
    fireEvent.click(within(dialog).getByText('删除'))

    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))
    const rows = screen.getAllByTestId('provider-row')
    expect(within(rows[0] as HTMLElement).getByText(/连接成功/)).toBeTruthy()
    expect(within(rows[1] as HTMLElement).queryByText(/连接成功/)).toBeNull()
  })

  it('在飞测试期间删除更小下标的行，结果落地到前移后的正确行', async () => {
    let resolveTest!: (r: { ok: true; models: string[] }) => void
    vi.mocked(providerAPI.test).mockImplementation(
      () =>
        new Promise<{ ok: true; models: string[] }>((resolve) => {
          resolveTest = resolve
        }),
    )
    render(<Harness />)

    fireEvent.click(screen.getAllByTestId('provider-test')[1] as HTMLElement)
    fireEvent.click(screen.getAllByTestId('provider-remove')[0] as HTMLElement)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('删除'))
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))

    const shifted = screen.getAllByTestId('provider-row')
    expect(within(shifted[0] as HTMLElement).getByText('测试中…')).toBeTruthy()

    resolveTest({ ok: true, models: ['m1'] })
    await waitFor(() => {
      const rows = screen.getAllByTestId('provider-row')
      expect(within(rows[0] as HTMLElement).getByText(/连接成功/)).toBeTruthy()
      expect(within(rows[1] as HTMLElement).queryByText(/连接成功/)).toBeNull()
    })
  })

  it('点「删除」先要确认：取消保留整行，确认才移除', async () => {
    render(<Harness />)

    fireEvent.click(screen.getAllByTestId('provider-remove')[0] as HTMLElement)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('删除 Provider「a」')

    expect(screen.getAllByTestId('provider-row')).toHaveLength(3)

    fireEvent.click(within(dialog).getByText('取消'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getAllByTestId('provider-row')).toHaveLength(3)

    fireEvent.click(screen.getAllByTestId('provider-remove')[0] as HTMLElement)
    const dialog2 = await screen.findByRole('dialog')
    fireEvent.click(within(dialog2).getByText('删除'))

    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))
    expect(screen.queryByRole('dialog')).toBeNull()
    const remaining = screen.getAllByTestId('provider-row')[0] as HTMLElement
    expect(within(remaining).getByDisplayValue('b')).toBeTruthy()
  })
})
