import type { Config } from '@shared/types/config.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConfig } from '@/contexts/ConfigContext.js'
import { useComposerDefaults } from '@/hooks/useComposerDefaults.js'
import type { ProviderListResponse } from '@/services/provider.js'
import { providerAPI } from '@/services/provider.js'
import { webTestConfig } from '@/test-utils.js'

const SELECTION_KEY = 'c0de-agent:modelSelection'

const config: Config = {
  ...webTestConfig,
  providers: [
    {
      name: 'anthropic',
      protocol: 'anthropic',
      apiKey: 'sk-ant',
      baseURL: 'https://api.anthropic.com',
      models: { 'claude-sonnet': {}, 'claude-opus': {} },
    },
  ],
  defaultProvider: 'openai',
  defaultModel: 'gpt-4o',
  slashCommands: { enabled: [] },
}

vi.mock('@/services/provider.js', async () =>
  (await import('@/test-utils.js')).makeProviderApiMock(),
)

vi.mock('@/contexts/ConfigContext.js', () => ({
  useConfig: vi.fn(),
  configRootKey: () => ['config'],
}))

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children)
}

function mockProviderList() {
  vi.mocked(providerAPI.list).mockResolvedValue({
    providers: [{ name: 'anthropic', protocol: 'anthropic', baseURL: '', hasKey: true }],
    defaultProvider: 'openai',
  })
}

beforeEach(() => {
  vi.mocked(useConfig).mockReturnValue({
    config,
    loading: false,
    refresh: vi.fn(),
    warnings: [],
    scopes: { global: null, project: null },
  })
  localStorage.clear()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('useComposerDefaults 默认值校正', () => {
  it('持久化 provider/model 均有效时保持原样', async () => {
    localStorage.setItem(
      SELECTION_KEY,
      JSON.stringify({ provider: 'anthropic', model: 'claude-opus' }),
    )
    mockProviderList()
    const { result } = renderHook(() => useComposerDefaults(), { wrapper: makeWrapper() })
    await waitFor(() => {
      expect(result.current.selection).toEqual({ provider: 'anthropic', model: 'claude-opus' })
    })
    expect(localStorage.getItem(SELECTION_KEY)).toContain('claude-opus')
  })

  it('首跑：defaultProvider/defaultModel 均不可用 → 回退首个 provider 与清单首模型', async () => {
    mockProviderList()
    const { result } = renderHook(() => useComposerDefaults(), { wrapper: makeWrapper() })
    await waitFor(() => {
      expect(result.current.selection).toEqual({ provider: 'anthropic', model: 'claude-sonnet' })
    })
    expect(localStorage.getItem(SELECTION_KEY)).toContain('claude-sonnet')
  })

  it('持久化 provider 已删除且模型不在新清单 → 回退首个 provider 与清单首模型', async () => {
    localStorage.setItem(
      SELECTION_KEY,
      JSON.stringify({ provider: 'deleted-prov', model: 'old-model' }),
    )
    mockProviderList()
    const { result } = renderHook(() => useComposerDefaults(), { wrapper: makeWrapper() })
    await waitFor(() => {
      expect(result.current.selection).toEqual({ provider: 'anthropic', model: 'claude-sonnet' })
    })
  })

  it('用户操作过的选择不再被自动校正（自由输入保护）', async () => {
    let resolveList: (v: ProviderListResponse) => void = () => {}
    vi.mocked(providerAPI.list).mockReturnValue(
      new Promise((res) => {
        resolveList = res
      }),
    )
    const { result } = renderHook(() => useComposerDefaults(), { wrapper: makeWrapper() })
    await act(async () => {})
    act(() => {
      result.current.setSelection({ provider: 'anthropic', model: 'custom-free-model' })
    })
    await act(async () => {
      resolveList({
        providers: [{ name: 'anthropic', protocol: 'anthropic', baseURL: '', hasKey: true }],
        defaultProvider: 'openai',
      })
    })
    await waitFor(() => {
      expect(result.current.selection).toEqual({
        provider: 'anthropic',
        model: 'custom-free-model',
      })
    })
  })

  it('providers 列表加载中不误清持久化选择', async () => {
    localStorage.setItem(
      SELECTION_KEY,
      JSON.stringify({ provider: 'anthropic', model: 'claude-opus' }),
    )
    let resolveList: (v: ProviderListResponse) => void = () => {}
    vi.mocked(providerAPI.list).mockReturnValue(
      new Promise((res) => {
        resolveList = res
      }),
    )
    const { result } = renderHook(() => useComposerDefaults(), { wrapper: makeWrapper() })
    await act(async () => {})
    expect(result.current.selection).toEqual({ provider: 'anthropic', model: 'claude-opus' })
    await act(async () => {
      resolveList({
        providers: [{ name: 'anthropic', protocol: 'anthropic', baseURL: '', hasKey: true }],
        defaultProvider: 'openai',
      })
    })
    await waitFor(() => {
      expect(result.current.selection).toEqual({ provider: 'anthropic', model: 'claude-opus' })
    })
  })
})
