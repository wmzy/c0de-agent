import type { Config } from '@shared/types/config.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ModelSelection, ModelSelector } from '@/components/ModelSelector.js'
import { useConfig } from '@/contexts/ConfigContext.js'
import { providerAPI } from '@/services/provider.js'
import { webTestConfig as baseConfig } from '@/test-utils.js'

vi.mock('@/services/provider.js', async () =>
  (await import('@/test-utils.js')).makeProviderApiMock(),
)

vi.mock('@/contexts/ConfigContext.js', () => ({
  useConfig: vi.fn(),
  configRootKey: () => ['config'],
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function Harness({
  initial,
  onChange,
}: {
  initial: ModelSelection
  onChange: (v: ModelSelection) => void
}) {
  const [sel, setSel] = useState(initial)
  return (
    <ModelSelector
      value={sel}
      onChange={(v) => {
        setSel(v)
        onChange(v)
      }}
    />
  )
}

function renderSelector(value: ModelSelection, config: Config = baseConfig, listFails = false) {
  const onChange = vi.fn()
  vi.mocked(useConfig).mockReturnValue({
    config,
    loading: false,
    refresh: vi.fn(),
    warnings: [],
    scopes: { global: null, project: null },
  })
  if (listFails) {
    vi.mocked(providerAPI.list).mockRejectedValue(new Error('服务暂时不可用'))
  } else {
    vi.mocked(providerAPI.list).mockResolvedValue({
      providers: config.providers.map((p) => ({
        name: p.name,
        protocol: p.protocol,
        baseURL: p.baseURL ?? '',
        hasKey: !!p.apiKey,
      })),
      defaultProvider: config.defaultProvider,
    })
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={qc}>
      <Harness initial={value} onChange={onChange} />
    </QueryClientProvider>,
  )
  return { ...view, onChange }
}

function hints() {
  const btn = document.querySelector('[data-testid="model-dropdown"]')
  if (btn) fireEvent.click(btn)
  const list = document.querySelector('[data-testid="model-hints"]')
  if (!list) return []
  return Array.from(list.querySelectorAll('button')).map((b) => b.textContent || '')
}

function modelInput() {
  const el = document.querySelector('[data-testid="model-input"]')
  if (!el) throw new Error('model-input 不存在')
  return el as HTMLInputElement
}

describe('ModelSelector — 未配置任何 Provider', () => {
  const emptyConfig: Config = {
    ...baseConfig,
    providers: [],
    defaultProvider: 'openai',
    defaultModel: 'gpt-4o',
  }

  it('不渲染 Provider/Model 控件，改为明示先去配置', async () => {
    renderSelector({ provider: '', model: 'gpt-4o' }, emptyConfig)
    await screen.findByTestId('model-selector-empty')
    expect(document.querySelector('[data-testid="provider-select"]')).toBeNull()
    expect(document.querySelector('[data-testid="model-input"]')).toBeNull()
    expect(document.querySelector('[data-testid="model-dropdown"]')).toBeNull()
    expect(document.querySelector('[data-testid="model-selector-empty"]')?.textContent).toContain(
      '设置 → Provider',
    )
  })

  it('providers 尚未加载时不闪现「未配置」提示', () => {
    vi.mocked(providerAPI.list).mockReturnValue(new Promise(() => {}) as never)
    renderSelector({ provider: '', model: '' }, emptyConfig)
    expect(document.querySelector('[data-testid="model-selector-empty"]')).toBeNull()
  })

  it('providers 读取失败时给出原因与重试，而不是渲染一个看似已配置的选择器', async () => {
    renderSelector({ provider: 'sensenova', model: 'SenseChat-5' }, baseConfig, true)
    const alert = await screen.findByTestId('model-selector-load-error')
    expect(alert.textContent).toContain('服务暂时不可用')
    expect(document.querySelector('[data-testid="provider-select"]')).toBeNull()
    expect(document.querySelector('[data-testid="model-input"]')).toBeNull()
    expect(document.querySelector('[data-testid="model-selector-empty"]')).toBeNull()
    vi.mocked(providerAPI.list).mockResolvedValue({
      providers: baseConfig.providers.map((p) => ({
        name: p.name,
        protocol: p.protocol,
        baseURL: p.baseURL ?? '',
        hasKey: !!p.apiKey,
      })),
      defaultProvider: baseConfig.defaultProvider,
    })
    fireEvent.click(screen.getByText('重试'))
    await screen.findByTestId('model-dropdown')
    expect(document.querySelector('[data-testid="model-selector-load-error"]')).toBeNull()
  })
})

describe('ModelSelector — model 建议项', () => {
  it('仅展示当前 provider 启用的模型（enabled 省略/true 视为启用）', () => {
    renderSelector({ provider: 'sensenova', model: '' })
    expect(hints()).toEqual(['SenseChat-5', 'SenseChat-Vision'])
  })

  it('切换 provider 后建议项跟随该 provider 的模型', () => {
    renderSelector({ provider: 'openai', model: '' })
    expect(hints()).toEqual(['gpt-4o'])
  })

  it('当前 provider 无 models 时不渲染下拉', () => {
    const cfg: Config = {
      ...baseConfig,
      providers: [{ name: 'plain', protocol: 'openai-compat', apiKey: 'k', baseURL: '' }],
    }
    renderSelector({ provider: 'plain', model: '' }, cfg)
    expect(document.querySelector('[data-testid="model-dropdown"]')).toBeNull()
  })

  it('切换 provider 时按新 provider 的模型清单校正 model', async () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: 'SenseChat-5' })
    const sel = (await screen.findByTestId('provider-select')) as HTMLSelectElement
    await waitFor(() => expect(Array.from(sel.options).map((o) => o.value)).toContain('openai'))

    fireEvent.change(sel, { target: { value: 'openai' } })
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'openai', model: 'gpt-4o' })
    expect(modelInput().value).toBe('gpt-4o')
  })

  it('切换 provider 时模型名仍在新清单内则保持原值', async () => {
    const cfg: Config = {
      ...baseConfig,
      providers: [
        {
          name: 'pa',
          protocol: 'openai-compat',
          apiKey: 'k',
          baseURL: '',
          models: { shared: {}, onlyA: {} },
        },
        {
          name: 'pb',
          protocol: 'openai-compat',
          apiKey: 'k',
          baseURL: '',
          models: { shared: {}, onlyB: {} },
        },
      ],
    }
    const { onChange } = renderSelector({ provider: 'pa', model: 'shared' }, cfg)
    const sel = (await screen.findByTestId('provider-select')) as HTMLSelectElement
    await waitFor(() => expect(Array.from(sel.options).map((o) => o.value)).toContain('pb'))

    fireEvent.change(sel, { target: { value: 'pb' } })
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'pb', model: 'shared' })
  })

  it('切换到未声明模型清单的 provider（自建网关）时保留自由输入的模型名', async () => {
    const cfg: Config = {
      ...baseConfig,
      providers: [
        {
          name: 'pa',
          protocol: 'openai-compat',
          apiKey: 'k',
          baseURL: '',
          models: { onlyA: {} },
        },
        { name: 'gateway', protocol: 'openai-compat', apiKey: 'k', baseURL: '' },
      ],
    }
    const { onChange } = renderSelector({ provider: 'pa', model: 'onlyA' }, cfg)
    const sel = (await screen.findByTestId('provider-select')) as HTMLSelectElement
    await waitFor(() => expect(Array.from(sel.options).map((o) => o.value)).toContain('gateway'))

    fireEvent.change(sel, { target: { value: 'gateway' } })
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'gateway', model: 'onlyA' })
  })

  it('点击 ▾ 打开时展示全部启用模型，不受 input 当前值影响', () => {
    renderSelector({ provider: 'sensenova', model: 'SenseChat-5' })
    expect(hints()).toEqual(['SenseChat-5', 'SenseChat-Vision'])
  })
})

describe('ModelSelector — 可搜索下拉', () => {
  it('键入即按子串过滤（忽略大小写），空列表显示无匹配提示', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    const input = modelInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'vision' } })
    expect(input.value).toBe('vision')
    expect(
      Array.from(document.querySelectorAll('[data-testid="model-hints"] button')).map(
        (b) => b.textContent,
      ),
    ).toEqual(['SenseChat-Vision'])
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'sensenova', model: 'vision' })

    fireEvent.change(input, { target: { value: 'nope-model' } })
    const list = document.querySelector('[data-testid="model-hints"]')
    expect(list?.querySelectorAll('button').length).toBe(0)
    expect(list?.querySelector('[data-testid="model-hints-empty"]')?.textContent).toContain(
      '无匹配模型',
    )
    expect(input.value).toBe('nope-model')
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'sensenova', model: 'nope-model' })
  })

  it('允许手输列表外的自定义模型名并回传', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    fireEvent.change(modelInput(), { target: { value: 'my-custom-model' } })
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'sensenova', model: 'my-custom-model' })
    expect(modelInput().value).toBe('my-custom-model')
  })

  it('点击列表项选中并回填输入框，列表收起', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    const dropdown = document.querySelector('[data-testid="model-dropdown"]')
    expect(dropdown).not.toBeNull()
    fireEvent.click(dropdown as HTMLElement)
    const items = document.querySelectorAll('[data-testid="model-hints"] button')
    const secondItem = items[1]
    expect(secondItem).toBeDefined()
    fireEvent.click(secondItem as HTMLElement)
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'sensenova', model: 'SenseChat-Vision' })
    expect(modelInput().value).toBe('SenseChat-Vision')
    expect(document.querySelector('[data-testid="model-hints"]')).toBeNull()
  })

  it('↑↓ 移动高亮，Enter 选中回填，Escape 收起', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    const input = modelInput()
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith({ provider: 'sensenova', model: 'SenseChat-Vision' })
    expect(input.value).toBe('SenseChat-Vision')

    onChange.mockClear()
    const dropdown = document.querySelector('[data-testid="model-dropdown"]')
    expect(dropdown).not.toBeNull()
    fireEvent.click(dropdown as HTMLElement)
    expect(document.querySelector('[data-testid="model-hints"]')).not.toBeNull()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.querySelector('[data-testid="model-hints"]')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('IME 组合中的回车/方向键不选模型（中文输入法确认候选）', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    const input = modelInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Sense' } })
    onChange.mockClear()

    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })

    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('Sense')
  })
})

describe('ModelSelector — ▾ 按钮打开的列表', () => {
  it('点开后焦点进入输入框，↑↓+Enter 可选中', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    const input = modelInput()
    const dropdown = document.querySelector('[data-testid="model-dropdown"]') as HTMLElement
    dropdown.focus()

    fireEvent.click(dropdown)

    expect(document.querySelector('[data-testid="model-hints"]')).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(input.getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onChange).toHaveBeenLastCalledWith({ provider: 'sensenova', model: 'SenseChat-Vision' })
    expect(input.value).toBe('SenseChat-Vision')
    expect(document.querySelector('[data-testid="model-hints"]')).toBeNull()
  })

  it('点开后 Escape 收起列表且不误选模型', () => {
    const { onChange } = renderSelector({ provider: 'sensenova', model: '' })
    const input = modelInput()
    const dropdown = document.querySelector('[data-testid="model-dropdown"]') as HTMLElement

    fireEvent.click(dropdown)
    expect(document.querySelector('[data-testid="model-hints"]')).not.toBeNull()

    fireEvent.keyDown(input, { key: 'Escape' })

    expect(document.querySelector('[data-testid="model-hints"]')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
  })

  it('点开后不因焦点转入输入框而立即被 onFocus 重新弹出后又被跳过', () => {
    renderSelector({ provider: 'sensenova', model: '' })
    const dropdown = document.querySelector('[data-testid="model-dropdown"]') as HTMLElement

    fireEvent.click(dropdown)
    expect(document.querySelector('[data-testid="model-hints"]')).not.toBeNull()

    fireEvent.blur(document.activeElement as HTMLElement)
    fireEvent.focus(modelInput())
    expect(document.querySelector('[data-testid="model-hints"]')).not.toBeNull()
  })
})
