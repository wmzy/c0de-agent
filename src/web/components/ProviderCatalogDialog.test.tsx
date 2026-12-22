import type { ProviderConfig } from '@shared/types/llm.js'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderCatalogDialog } from '@/components/ProviderCatalogDialog.js'
import { renderWithClient } from '@/test-utils.js'

vi.mock('@/services/catalog.js', () => ({
  catalogAPI: {
    listProviders: vi.fn(),
    getProviderModels: vi.fn(),
    search: vi.fn(),
    refresh: vi.fn(),
  },
  catalogProvidersKey: () => ['catalog', 'providers'],
  catalogProviderModelsKey: (id: string) => ['catalog', 'providers', id, 'models'],
}))

const { catalogAPI } = await import('@/services/catalog.js')

const unconfiguredOpenai = {
  id: 'openai',
  name: 'OpenAI',
  npm: '@ai-sdk/openai',
  env: [],
  modelCount: 1,
}
const openaiProvider = {
  ...unconfiguredOpenai,
  api: 'https://api.openai.com/v1',
  env: ['OPENAI_API_KEY'],
  modelCount: 2,
}
const unconfiguredAnthropic = {
  id: 'anthropic',
  name: 'Anthropic',
  npm: '@ai-sdk/anthropic',
  env: [],
  modelCount: 3,
}
const anthropicProvider = {
  ...unconfiguredAnthropic,
  api: 'https://api.anthropic.com',
  env: ['ANTHROPIC_API_KEY'],
  modelCount: 5,
}
const gpt4o = {
  id: 'gpt-4o',
  name: 'GPT-4o',
  reasoning: false,
  toolCall: true,
  attachment: true,
  temperature: true,
  context: 128000,
  output: 16384,
}
const o1 = {
  id: 'o1',
  name: 'o1',
  reasoning: true,
  toolCall: false,
  attachment: false,
  temperature: false,
  context: 200000,
  output: 100000,
}
const openaiModels = { provider: openaiProvider, models: [gpt4o, o1] }
const openaiGpt4oOnly = { provider: unconfiguredOpenai, models: [gpt4o] }

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ProviderCatalogDialog', () => {
  it('渲染 provider 列表', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({
      providers: [{ ...openaiProvider, modelCount: 10 }, anthropicProvider],
    })

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('OpenAI')).toBeTruthy()
      expect(screen.getByText('Anthropic')).toBeTruthy()
    })
  })

  it('搜索过滤 provider 列表', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({
      providers: [
        { ...unconfiguredOpenai, modelCount: 10 },
        { ...unconfiguredAnthropic, modelCount: 5 },
      ],
    })

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('OpenAI')).toBeTruthy()
    })

    fireEvent.change(screen.getByTestId('catalog-search'), { target: { value: 'anthro' } })

    await waitFor(() => {
      expect(screen.queryByText('OpenAI')).toBeNull()
      expect(screen.getByText('Anthropic')).toBeTruthy()
    })
  })

  it('选择 provider 后显示模型列表', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [openaiProvider] })
    vi.mocked(catalogAPI.getProviderModels).mockResolvedValue(openaiModels)

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('OpenAI')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('catalog-provider-openai'))

    await waitFor(() => {
      expect(screen.getByText('GPT-4o')).toBeTruthy()
      expect(screen.getAllByText('o1').length).toBeGreaterThanOrEqual(1)
    })
    expect(screen.getByText('工具')).toBeTruthy()
    expect(screen.getByText('推理')).toBeTruthy()
  })

  it('确认选择后回调正确 protocol、baseURL 和模型 capabilities', async () => {
    const onSelect = vi.fn()
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [openaiProvider] })
    vi.mocked(catalogAPI.getProviderModels).mockResolvedValue({
      ...openaiModels,
      models: [{ ...gpt4o, costInput: 2.5, costOutput: 10 }, o1],
    })

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={onSelect} />)

    await waitFor(() => {
      expect(screen.getByText('OpenAI')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('catalog-provider-openai'))
    await waitFor(() => {
      expect(screen.getByText('GPT-4o')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('catalog-confirm'))

    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledTimes(1)
    })
    const result = onSelect.mock.calls[0]?.[0] as ProviderConfig
    expect(result.name).toBe('OpenAI')
    expect(result.protocol).toBe('openai')
    expect(result.baseURL).toBe('https://api.openai.com/v1')
    expect(result.apiKey).toBe('')
    expect(result.models).toEqual({
      'gpt-4o': {
        contextWindow: 128000,
        maxOutput: 16384,
        supportsTools: true,
        supportsVision: true,
        supportsThinking: false,
        costPer1kInput: 0.0025,
        costPer1kOutput: 0.01,
      },
      o1: {
        contextWindow: 200000,
        maxOutput: 100000,
        supportsTools: false,
        supportsVision: false,
        supportsThinking: true,
      },
    })
  })

  it('取消按钮关闭弹窗', async () => {
    const onClose = vi.fn()
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [] })

    renderWithClient(<ProviderCatalogDialog onClose={onClose} onSelect={vi.fn()} />)

    fireEvent.click(screen.getByText('取消'))
    expect(onClose).toHaveBeenCalled()
  })

  it('未选择 provider 时确认按钮禁用', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [unconfiguredOpenai] })

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('OpenAI')).toBeTruthy()
    })

    const confirmBtn = screen.getByTestId('catalog-confirm') as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(true)
  })

  it('搜索词过滤掉已选 provider 时，选择与确认按钮仍然有效', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({
      providers: [{ ...unconfiguredOpenai, modelCount: 2 }, unconfiguredAnthropic],
    })
    vi.mocked(catalogAPI.getProviderModels).mockResolvedValue({
      provider: unconfiguredOpenai,
      models: [{ ...gpt4o, attachment: false, costInput: 1, costOutput: 2 }],
    })

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('OpenAI')).toBeTruthy())
    fireEvent.click(screen.getByTestId('catalog-provider-openai'))
    await waitFor(() => expect(screen.getByText('GPT-4o')).toBeTruthy())

    fireEvent.change(screen.getByTestId('catalog-search'), { target: { value: 'anthro' } })

    await waitFor(() => expect(screen.queryByTestId('catalog-provider-openai')).toBeNull())
    expect((screen.getByTestId('catalog-confirm') as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByTestId('catalog-confirm').textContent).toContain('选择此 Provider')
    expect(screen.getByTestId('catalog-kept-selection').textContent).toContain('OpenAI')
    expect(screen.getByText('GPT-4o')).toBeTruthy()
  })

  it('搜索无命中时给出「无匹配」而不是一片空白', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [unconfiguredOpenai] })

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('OpenAI')).toBeTruthy())

    fireEvent.change(screen.getByTestId('catalog-search'), { target: { value: 'zzz' } })

    await waitFor(() => expect(screen.getByTestId('catalog-no-match')).toBeTruthy())
    expect(screen.getByTestId('catalog-no-match').textContent).toContain('zzz')
  })

  it('目录读取失败时给出原因与重试，而不是「没有匹配」的 Provider', async () => {
    vi.mocked(catalogAPI.listProviders).mockRejectedValue(new Error('models.dev 不可达'))

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('catalog-providers-error')).toBeTruthy())
    expect(screen.getByTestId('catalog-providers-error').textContent).toContain('models.dev 不可达')
    expect(screen.queryByTestId('catalog-no-match')).toBeNull()
  })

  it('模型清单读取失败时挡住确认键，绝不写入零模型的 Provider', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [unconfiguredOpenai] })
    vi.mocked(catalogAPI.getProviderModels).mockRejectedValue(new Error('模型清单 500'))
    const onSelect = vi.fn()

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={onSelect} />)
    await waitFor(() => expect(screen.getByText('OpenAI')).toBeTruthy())
    fireEvent.click(screen.getByTestId('catalog-provider-openai'))

    await waitFor(() => expect(screen.getByTestId('catalog-models-error')).toBeTruthy())
    expect(screen.getByTestId('catalog-models-error').textContent).toContain('模型清单 500')
    expect((screen.getByTestId('catalog-confirm') as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByTestId('catalog-confirm'))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('模型清单加载中时挡住确认键，绝不写入零模型的 Provider', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [unconfiguredOpenai] })
    let releaseModels: (v: unknown) => void = () => {}
    vi.mocked(catalogAPI.getProviderModels).mockReturnValue(
      new Promise((resolve) => {
        releaseModels = resolve
      }) as never,
    )
    const onSelect = vi.fn()

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={onSelect} />)
    await waitFor(() => expect(screen.getByText('OpenAI')).toBeTruthy())
    fireEvent.click(screen.getByTestId('catalog-provider-openai'))

    await waitFor(() => expect(screen.getByText('加载模型列表…')).toBeTruthy())
    expect((screen.getByTestId('catalog-confirm') as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByTestId('catalog-confirm'))
    expect(onSelect).not.toHaveBeenCalled()

    releaseModels(openaiGpt4oOnly)
    await waitFor(() => expect(screen.getByText('GPT-4o')).toBeTruthy())
    expect((screen.getByTestId('catalog-confirm') as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(screen.getByTestId('catalog-confirm'))
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1))
    const selected = onSelect.mock.calls[0]?.[0] as ProviderConfig | undefined
    expect(selected?.models).toEqual({
      'gpt-4o': {
        contextWindow: 128000,
        maxOutput: 16384,
        supportsTools: true,
        supportsVision: true,
        supportsThinking: false,
      },
    })
  })

  it('模型清单重试成功后恢复可选', async () => {
    vi.mocked(catalogAPI.listProviders).mockResolvedValue({ providers: [unconfiguredOpenai] })
    vi.mocked(catalogAPI.getProviderModels)
      .mockRejectedValueOnce(new Error('模型清单 500'))
      .mockResolvedValueOnce(openaiGpt4oOnly)

    renderWithClient(<ProviderCatalogDialog onClose={vi.fn()} onSelect={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('OpenAI')).toBeTruthy())
    fireEvent.click(screen.getByTestId('catalog-provider-openai'))
    await waitFor(() => expect(screen.getByTestId('catalog-models-error')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => expect(screen.queryByTestId('catalog-models-error')).toBeNull())
    expect(screen.getByText('GPT-4o')).toBeTruthy()
    expect((screen.getByTestId('catalog-confirm') as HTMLButtonElement).disabled).toBe(false)
  })
})
