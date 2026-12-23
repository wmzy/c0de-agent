import { createRoutes, MemoryRouter, TypedLink, View } from '@native-router/react'
import type { Config, MCPServerConfig } from '@shared/types/config.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Mock } from 'vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MCPPanel } from '@/components/settings/MCPPanel.js'
import { horizontalWheelTarget } from '@/components/settings/sectionScroll.js'
import { useCommands } from '@/hooks/useCommands.js'
import type { AppPaths } from '@/routes.js'
import { Settings } from '@/views/Settings.js'

const mockConfig = {
  providers: [
    {
      name: 'ProviderA',
      protocol: 'openai',
      apiKey: 'sk-xxx',
      baseURL: 'https://api.openai.com/v1',
    },
    {
      name: 'ProviderB',
      protocol: 'anthropic',
      apiKey: 'sk-anthropic',
      baseURL: 'https://api.anthropic.com',
    },
  ],
  defaultProvider: 'ProviderA',
  defaultModel: 'gpt-4',
  roleRouting: {},
  fallback: { enabled: false, maxRetries: 2, retryDelay: 1000 },
  compaction: {
    enabled: true,
    threshold: 0.8,
    reserveTokens: 1000,
    keepRecentTokens: 500,
  },
  tools: { enabled: ['bash', 'read'], disabled: [] },
  plugins: { enabled: [] },
  mcpServers: [],
  slashCommands: { enabled: [] },
  theme: 'light',
  toolMetrics: { enabled: true, threshold: 0.8, minSamples: 5 },
  security: { authEnabled: false, allowedOrigins: [] },
  websearch: { provider: 'auto' },
  agents: { subagentConcurrency: 3 },
  permission: { defaultMode: 'default' },
  usage: { monthlyBudgetUsd: 0 },
}

const restartAck = {
  config: mockConfig,
  scopes: { global: null, project: null },
  warnings: [],
  needsRestart: true,
}

const authConfig = {
  ...mockConfig,
  security: { authEnabled: true, allowedOrigins: [] },
}

vi.mock('@/services/config.js', () => ({
  configAPI: {
    get: vi.fn(),
    update: vi.fn(),
  },
}))

const { configAPI } = await import('@/services/config.js')

function mockConfigApi({
  config = mockConfig,
  scopes = { global: { providers: [{}] }, project: {} },
  update,
  once = false,
  projectDir,
}: {
  config?: unknown
  scopes?: unknown
  update?: unknown
  once?: boolean
  projectDir?: string
} = {}) {
  const get = configAPI.get as Mock
  const response = { config, scopes, warnings: [], ...(projectDir ? { projectDir } : {}) }
  if (once) {
    get.mockResolvedValueOnce(response)
  } else {
    get.mockResolvedValue(response)
  }
  if (update !== undefined) {
    ;(configAPI.update as Mock).mockResolvedValue(update)
  }
}

vi.mock('@/services/provider.js', () => ({
  providerAPI: {
    test: vi.fn(),
  },
}))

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

vi.mock('../services/auth.js', () => ({
  authAPI: {
    listDevices: vi.fn().mockResolvedValue({ devices: [] }),
    revokeDevice: vi.fn().mockResolvedValue({ ok: true }),
  },
  authDevicesKey: () => ['auth', 'devices'],
}))

vi.mock('../contexts/ThemeContext.js', () => ({
  useTheme: () => ({ mode: 'light', setMode: vi.fn() }),
}))

vi.mock('@/services/workflows.js', () => {
  const workflowsAPI = {
    list: vi.fn().mockResolvedValue({ workflows: [] }),
    get: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
  }
  return {
    workflowsAPI,
    workflowsKey: (projectId?: string) => ['workflows', projectId],
    workflowsQueryOptions: (projectId?: string) => ({
      queryKey: ['workflows', projectId],
      queryFn: () => workflowsAPI.list(projectId),
    }),
  }
})

vi.mock('@/services/commands.js', () => ({
  commandsAPI: {
    list: vi.fn(),
  },
  commandsRootKey: () => ['commands'],
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderSettings() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  })
  return render(
    <MemoryRouter routes={settingsTestRoutes} initialEntries={['/settings']}>
      <QueryClientProvider client={qc}>
        <View />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

const settingsTestRoutes = createRoutes({
  children: [
    { path: '/settings', component: () => Settings },
    { path: '/projects/:projectId/settings', component: () => Settings },
  ],
})

const guardTestRoutes = createRoutes({
  children: [
    { path: '/settings', component: () => Settings },
    { path: '/projects/:projectId', component: () => ProjectProbe },
  ],
})

function ProjectProbe() {
  return <div data-testid="project-view" />
}

function NavigateProbe() {
  return (
    <TypedLink<AppPaths>
      to="/projects/:projectId"
      params={{ projectId: 'p1' }}
      data-testid="leave-link"
    >
      会话
    </TypedLink>
  )
}

function renderSettingsGuarded() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  })
  return render(
    <MemoryRouter routes={guardTestRoutes} initialEntries={['/settings']}>
      <QueryClientProvider client={qc}>
        <View />
        <NavigateProbe />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('Settings — 读失败态', () => {
  it('配置读取失败时展示原因，而不是永远「加载中…」', async () => {
    ;(configAPI.get as Mock).mockRejectedValue({
      status: 500,
      message: '配置文件读取失败',
    })
    renderSettings()

    const box = await screen.findByTestId('settings-load-error')
    expect(box.textContent).toContain('设置加载失败')
    expect(box.textContent).toContain('配置文件读取失败')
    expect(screen.queryByText('加载中…')).toBeNull()
    expect(screen.getByTestId('settings-retry')).toBeInTheDocument()
  })

  it('APIError 走结构化 message 而非 [object Object]', async () => {
    ;(configAPI.get as Mock).mockRejectedValue({
      status: 500,
      code: 'DB_LOCKED',
      message: '配置数据库被占用',
    })
    renderSettings()

    const box = await screen.findByTestId('settings-load-error')
    expect(box.textContent).toContain('配置数据库被占用')
    expect(box.textContent).not.toContain('[object Object]')
  })

  it('网络异常（真正的 Error）也展示其 message', async () => {
    ;(configAPI.get as Mock).mockRejectedValue(new TypeError('Failed to fetch'))
    renderSettings()

    const box = await screen.findByTestId('settings-load-error')
    expect(box.textContent).toContain('Failed to fetch')
    expect(box.textContent).not.toContain('[object Object]')
  })

  it('请求成功但响应无 config 体时也不得停在「加载中…」', async () => {
    ;(configAPI.get as Mock).mockResolvedValue({})
    renderSettings()

    await screen.findByTestId('settings-load-error')
    expect(screen.queryByText('加载中…')).toBeNull()
    expect(screen.getByTestId('settings-retry')).toBeInTheDocument()
  })

  it('保存后的后台重取失败时保留表单（不整页报错）并给出横幅', async () => {
    mockConfigApi({ update: mockConfig, once: true })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    const nameInputs = screen.getAllByPlaceholderText('名称')
    fireEvent.change(nameInputs[nameInputs.length - 1] as HTMLElement, {
      target: { value: 'MyProvider' },
    })

    ;(configAPI.get as Mock).mockRejectedValue({ status: 500, message: '配置服务暂时不可用' })
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())

    const banner = await screen.findByTestId('config-refetch-error')
    expect(banner.textContent).toContain('配置服务暂时不可用')
    expect(screen.getByTestId('settings-form')).toBeInTheDocument()
    expect(screen.queryByTestId('settings-load-error')).toBeNull()
  })

  it('点击重试重新拉取配置', async () => {
    ;(configAPI.get as Mock).mockRejectedValue({ status: 500, message: 'boom' })
    renderSettings()

    await screen.findByTestId('settings-load-error')
    ;(configAPI.get as Mock).mockClear()
    fireEvent.click(screen.getByTestId('settings-retry'))
    expect(configAPI.get).toHaveBeenCalled()
  })

  it('重试成功后从失败态恢复到设置表单', async () => {
    ;(configAPI.get as Mock).mockRejectedValueOnce({ status: 500, message: 'boom' })
    renderSettings()
    await screen.findByTestId('settings-load-error')

    mockConfigApi({ once: true })
    fireEvent.click(screen.getByTestId('settings-retry'))

    await waitFor(() => {
      expect(screen.queryByTestId('settings-load-error')).toBeNull()
    })
    expect(await screen.findByText('ProviderA')).toBeInTheDocument()
  })
})

describe('Settings — Provider 管理', () => {
  it('渲染时显示已加载 config 的 providers', async () => {
    mockConfigApi()

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })
    const rows = screen.getAllByTestId('provider-row')
    expect(within(rows[0] as HTMLElement).getByDisplayValue('ProviderA')).toBeTruthy()
    expect(within(rows[1] as HTMLElement).getByDisplayValue('ProviderB')).toBeTruthy()
    expect(
      within(rows[0] as HTMLElement).getByDisplayValue('https://api.openai.com/v1'),
    ).toBeTruthy()
    expect(
      within(rows[1] as HTMLElement).getByDisplayValue('https://api.anthropic.com'),
    ).toBeTruthy()
  })

  it('点击「添加 Provider」新增一行', async () => {
    mockConfigApi()

    renderSettings()

    await waitFor(() => {
      expect(screen.getByTestId('provider-add')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('provider-add'))

    const rows = screen.getAllByTestId('provider-row')
    expect(rows).toHaveLength(3)
  })

  it('点击「测试」调用 providerAPI.test 并显示成功结果', async () => {
    const { providerAPI } = await import('@/services/provider.js')
    mockConfigApi()
    ;(providerAPI.test as Mock).mockResolvedValue({
      ok: true,
      models: ['gpt-4', 'gpt-4o', 'claude-3'],
    })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-test')).toHaveLength(2)
    })

    fireEvent.click(screen.getAllByTestId('provider-test')[0] as HTMLElement)

    await waitFor(() => {
      expect(providerAPI.test).toHaveBeenCalledWith('https://api.openai.com/v1', 'sk-xxx')
    })
    await waitFor(() => {
      expect(screen.getByText('✓ 连接成功，3 个模型')).toBeTruthy()
    })
  })

  it('测试连接在途时放弃更改：迟到的探测结果不复活草稿', async () => {
    const { providerAPI } = await import('@/services/provider.js')
    mockConfigApi()
    let resolveTest: (v: { ok: boolean; models: string[] }) => void = () => {}
    ;(providerAPI.test as Mock).mockReturnValue(
      new Promise((resolve) => {
        resolveTest = resolve
      }),
    )

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-test')).toHaveLength(2)
    })

    fireEvent.click(screen.getByTestId('provider-add'))
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()
    fireEvent.click(screen.getAllByTestId('provider-test')[0] as HTMLElement)
    fireEvent.click(screen.getByTestId('settings-discard'))
    expect(screen.queryByTestId('settings-dirty-hint')).toBeNull()

    await act(async () => {
      resolveTest({ ok: true, models: ['gpt-4', 'zzdetected'] })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByText('✓ 连接成功，2 个模型')).toBeTruthy()
    })
    expect(screen.queryByTestId('settings-dirty-hint')).toBeNull()
    expect(screen.queryByTestId('provider-model-toggle-zzdetected')).toBeNull()
  })

  it('无改动保存清掉草稿后：迟到的探测结果不复活草稿', async () => {
    const { providerAPI } = await import('@/services/provider.js')
    mockConfigApi({
      config: {
        ...mockConfig,
        providers: [
          { name: 'Enc', protocol: 'openai', apiKey: 'enc:898L9mF6CILM', baseURL: 'https://a/v1' },
        ],
      },
    })
    let resolveTest: (v: { ok: boolean; models: string[] }) => void = () => {}
    ;(providerAPI.test as Mock).mockReturnValue(
      new Promise((resolve) => {
        resolveTest = resolve
      }),
    )

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-test')).toHaveLength(1))

    fireEvent.click(screen.getAllByTestId('provider-test')[0] as HTMLElement)
    const apiKeyInput = screen.getByTestId('provider-apikey') as HTMLInputElement
    fireEvent.change(apiKeyInput, { target: { value: 'sk-temporary' } })
    fireEvent.change(apiKeyInput, { target: { value: '' } })
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-status')).toHaveTextContent('未改动'),
    )
    expect(screen.queryByTestId('settings-dirty-hint')).toBeNull()
    expect(configAPI.update).not.toHaveBeenCalled()

    await act(async () => {
      resolveTest({ ok: true, models: ['zzdetected'] })
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByText('✓ 连接成功，1 个模型')).toBeTruthy())
    expect(screen.queryByTestId('settings-dirty-hint')).toBeNull()
    expect(screen.queryByTestId('provider-model-toggle-zzdetected')).toBeNull()
  })

  it('点击「删除」经确认后才移除一行', async () => {
    mockConfigApi()

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    fireEvent.click(screen.getAllByTestId('provider-remove')[0] as HTMLElement)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('ProviderA')
    expect(screen.getAllByTestId('provider-row')).toHaveLength(2)

    fireEvent.click(within(dialog).getByText('删除'))

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(1)
    })
    const rows = screen.getAllByTestId('provider-row')
    const remaining = within(rows[0] as HTMLElement)
    expect(remaining.queryByDisplayValue('ProviderA')).toBeNull()
    expect(remaining.getByDisplayValue('ProviderB')).toBeTruthy()
  })

  it('点击「从 models.dev 选择」打开 catalog 弹窗', async () => {
    const { catalogAPI } = await import('@/services/catalog.js')
    mockConfigApi()
    ;(catalogAPI.listProviders as Mock).mockResolvedValue({ providers: [] })

    renderSettings()

    await waitFor(() => {
      expect(screen.getByTestId('provider-catalog')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('provider-catalog'))

    await waitFor(() => {
      expect(screen.getByTestId('provider-catalog-dialog')).toBeTruthy()
    })
  })

  it('点击「保存」调用 configAPI.update 并带 providers', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()

    await waitFor(() => {
      expect(screen.getByTestId('provider-add')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('provider-add'))

    const nameInputs = screen.getAllByPlaceholderText('名称')
    fireEvent.change(nameInputs[nameInputs.length - 1] as HTMLElement, {
      target: { value: 'MyProvider' },
    })

    const saveBtn = screen.getByTestId('settings-save')
    expect(saveBtn).not.toBeDisabled()
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(configAPI.update).toHaveBeenCalled()
    })

    const updateCallArgs = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: { name: string }[]
    }
    expect(updateCallArgs.providers).toHaveLength(3)
    expect(updateCallArgs.providers.at(2)?.name).toBe('MyProvider')
  })

  it('首跑保存 provider：确认 → 写入全局作用域', async () => {
    mockConfigApi({
      config: { ...mockConfig, providers: [] },
      scopes: { global: {}, project: {} },
      update: mockConfig,
    })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    const nameInputs = screen.getAllByPlaceholderText('名称')
    fireEvent.change(nameInputs[nameInputs.length - 1] as HTMLElement, {
      target: { value: 'MyProvider' },
    })
    fireEvent.click(screen.getByTestId('settings-save'))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(dialog.querySelector('[data-slot="confirm-button"]') as HTMLElement)

    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const [, scopeArg] = (configAPI.update as Mock).mock.calls[0] ?? []
    expect(scopeArg).toBe('global')
    expect(screen.getByTestId('scope-select')).toHaveProperty('value', 'global')
  })

  it('首跑保存 provider：取消 → 保持项目作用域', async () => {
    mockConfigApi({
      config: { ...mockConfig, providers: [] },
      scopes: { global: {}, project: {} },
      update: mockConfig,
    })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    const nameInputs = screen.getAllByPlaceholderText('名称')
    fireEvent.change(nameInputs[nameInputs.length - 1] as HTMLElement, {
      target: { value: 'MyProvider' },
    })
    fireEvent.click(screen.getByTestId('settings-save'))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(dialog.querySelector('[data-slot="cancel-button"]') as HTMLElement)

    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const [, scopeArg] = (configAPI.update as Mock).mock.calls[0] ?? []
    expect(scopeArg).toBe('project')
  })

  it('全局已有 provider 时不弹确认（用户已做出作用域选择）', async () => {
    mockConfigApi({
      config: { ...mockConfig, providers: [] },
      scopes: { global: { providers: [mockConfig.providers[0]] }, project: {} },
      update: mockConfig,
    })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    const nameInputs = screen.getAllByPlaceholderText('名称')
    fireEvent.change(nameInputs[nameInputs.length - 1] as HTMLElement, {
      target: { value: 'MyProvider' },
    })
    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
    const [, scopeArg] = (configAPI.update as Mock).mock.calls[0] ?? []
    expect(scopeArg).toBe('project')
  })

  it('测试成功后将检测到的模型写入 provider.models，保存时一并提交', async () => {
    const { providerAPI } = await import('@/services/provider.js')
    mockConfigApi({ update: mockConfig })
    ;(providerAPI.test as Mock).mockResolvedValue({
      ok: true,
      models: ['gpt-4', 'gpt-4o', 'gpt-4o-mini'],
    })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-test')).toHaveLength(2)
    })

    fireEvent.click(screen.getAllByTestId('provider-test')[0] as HTMLElement)

    await waitFor(() => {
      expect(screen.getByText('✓ 连接成功，3 个模型')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => {
      expect(configAPI.update).toHaveBeenCalled()
    })

    const updateCallArgs = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: { name: string; models?: Record<string, unknown> }[]
    }
    const providerA = updateCallArgs.providers.find((p) => p.name === 'ProviderA')
    expect(providerA?.models).toBeTruthy()
    expect(Object.keys(providerA?.models ?? {})).toEqual(
      expect.arrayContaining(['gpt-4', 'gpt-4o', 'gpt-4o-mini']),
    )
  })

  it('测试成功时保留 provider 已有的 models override，仅补全新模型', async () => {
    const { providerAPI } = await import('@/services/provider.js')
    mockConfigApi({
      config: {
        ...mockConfig,
        providers: [
          {
            name: 'ProviderA',
            protocol: 'openai',
            apiKey: 'sk-xxx',
            baseURL: 'https://api.openai.com/v1',
            models: { 'gpt-4': { contextWindow: 8192 } },
          },
          mockConfig.providers[1],
        ],
      },
      update: mockConfig,
    })
    ;(providerAPI.test as Mock).mockResolvedValue({
      ok: true,
      models: ['gpt-4', 'gpt-4o'],
    })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-test')).toHaveLength(2)
    })

    fireEvent.click(screen.getAllByTestId('provider-test')[0] as HTMLElement)

    await waitFor(() => {
      expect(screen.getByText('✓ 连接成功，2 个模型')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => {
      expect(configAPI.update).toHaveBeenCalled()
    })

    const updateCallArgs = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: {
        name: string
        models?: Record<string, { contextWindow?: number }>
      }[]
    }
    const providerA = updateCallArgs.providers.find((p) => p.name === 'ProviderA')
    expect(providerA?.models?.['gpt-4']?.contextWindow).toBe(8192)
    expect(providerA?.models?.['gpt-4o']).toBeDefined()
  })

  const configWithModels = {
    ...mockConfig,
    providers: [
      {
        name: 'ProviderA',
        protocol: 'openai',
        apiKey: 'sk-xxx',
        baseURL: 'https://api.openai.com/v1',
        models: {
          'gpt-4': {},
          'gpt-4o': { enabled: true },
          'gpt-4o-mini': { enabled: false },
        },
      },
      mockConfig.providers[1],
    ],
  }

  it('provider 含 models 时展示模型管理面板与计数', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const panel = within(rows[0] as HTMLElement).getByTestId('provider-models') as HTMLElement
    expect(within(panel).getByText('2 / 3 已启用')).toBeTruthy()
    expect(within(panel).getAllByTestId(/^provider-model-toggle-/)).toHaveLength(3)
    expect(
      within(panel).getByTestId('provider-model-toggle-gpt-4o-mini') as HTMLInputElement,
    ).not.toBeChecked()
  })

  it('过滤输入框按模型名筛选列表', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const panel = within(rows[0] as HTMLElement).getByTestId('provider-models') as HTMLElement

    fireEvent.change(within(panel).getByTestId('provider-model-filter'), {
      target: { value: '4o' },
    })

    expect(within(panel).getAllByTestId(/^provider-model-toggle-/)).toHaveLength(2)
    expect(within(panel).getByTestId('provider-model-toggle-gpt-4o')).toBeTruthy()
    expect(within(panel).queryByTestId('provider-model-toggle-gpt-4')).toBeNull()
  })

  it('切换单个模型开关翻转其启用状态与计数', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const panel = within(rows[0] as HTMLElement).getByTestId('provider-models') as HTMLElement
    const miniToggle = within(panel).getByTestId(
      'provider-model-toggle-gpt-4o-mini',
    ) as HTMLInputElement

    expect(miniToggle).not.toBeChecked()
    fireEvent.click(miniToggle)

    expect(miniToggle).toBeChecked()
    expect(within(panel).getByText('3 / 3 已启用')).toBeTruthy()
  })

  it('禁用所有将全部模型标记 enabled:false 并随保存提交', async () => {
    mockConfigApi({ config: configWithModels, update: mockConfig })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const panel = within(rows[0] as HTMLElement).getByTestId('provider-models') as HTMLElement

    fireEvent.click(within(panel).getByTestId('provider-models-disable-all'))
    expect(within(panel).getByText('0 / 3 已启用')).toBeTruthy()

    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => {
      expect(configAPI.update).toHaveBeenCalled()
    })

    const updateArgs = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: { name: string; models?: Record<string, { enabled?: boolean }> }[]
    }
    const providerA = updateArgs.providers.find((p) => p.name === 'ProviderA')
    expect(Object.values(providerA?.models ?? {}).every((m) => m.enabled === false)).toBe(true)
  })

  it('启用所有恢复全部模型为启用', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const panel = within(rows[0] as HTMLElement).getByTestId('provider-models') as HTMLElement

    fireEvent.click(within(panel).getByTestId('provider-models-enable-all'))

    expect(within(panel).getByText('3 / 3 已启用')).toBeTruthy()
    expect(
      within(panel).getByTestId('provider-model-toggle-gpt-4o-mini') as HTMLInputElement,
    ).toBeChecked()
  })

  it('过滤生效时批量启禁只作用于筛选出的模型，其余保持原状', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))

    const panel = within(screen.getAllByTestId('provider-row')[0] as HTMLElement).getByTestId(
      'provider-models',
    ) as HTMLElement

    fireEvent.change(within(panel).getByTestId('provider-model-filter'), {
      target: { value: '4o' },
    })

    expect(within(panel).getByTestId('provider-models-scope-hint').textContent).toContain(
      '筛选出的 2 个模型',
    )

    fireEvent.click(within(panel).getByTestId('provider-models-disable-all'))
    expect(within(panel).getByText('1 / 3 已启用')).toBeTruthy()

    fireEvent.change(within(panel).getByTestId('provider-model-filter'), {
      target: { value: '' },
    })
    expect(
      within(panel).getByTestId('provider-model-toggle-gpt-4') as HTMLInputElement,
    ).toBeChecked()
    expect(
      within(panel).getByTestId('provider-model-toggle-gpt-4o') as HTMLInputElement,
    ).not.toBeChecked()
  })

  it('过滤到无匹配时批量键禁用，不会把整 provider 一次性改掉', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))

    const panel = within(screen.getAllByTestId('provider-row')[0] as HTMLElement).getByTestId(
      'provider-models',
    ) as HTMLElement

    fireEvent.change(within(panel).getByTestId('provider-model-filter'), {
      target: { value: '不存在的模型' },
    })

    expect(within(panel).getByTestId('provider-models-enable-all')).toBeDisabled()
    expect(within(panel).getByTestId('provider-models-disable-all')).toBeDisabled()
    expect(within(panel).getByText('2 / 3 已启用')).toBeTruthy()
  })

  it('编辑模型的上下文窗口/最大输出后随保存提交', async () => {
    mockConfigApi({ config: configWithModels, update: mockConfig })

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const panel = within(rows[0] as HTMLElement).getByTestId('provider-models') as HTMLElement

    const ctxInput = within(panel).getByTestId('model-ctx-gpt-4o') as HTMLInputElement
    fireEvent.change(ctxInput, { target: { value: '1000000' } })
    const outputInput = within(panel).getByTestId('model-output-gpt-4o') as HTMLInputElement
    fireEvent.change(outputInput, { target: { value: '8192' } })

    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => {
      expect(configAPI.update).toHaveBeenCalled()
    })

    const updateArgs = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: {
        name: string
        models?: Record<string, { contextWindow?: number; maxOutput?: number }>
      }[]
    }
    const providerA = updateArgs.providers.find((p) => p.name === 'ProviderA')
    expect(providerA?.models?.['gpt-4o']?.contextWindow).toBe(1_000_000)
    expect(providerA?.models?.['gpt-4o']?.maxOutput).toBe(8192)
  })

  it('编辑 provider name 不会重新挂载输入行（避免输入一个字符即失焦）', async () => {
    mockConfigApi()

    renderSettings()

    await waitFor(() => {
      expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('provider-row')
    const nameInput = within(rows[0] as HTMLElement).getByPlaceholderText(
      '名称',
    ) as HTMLInputElement
    expect(nameInput.value).toBe('ProviderA')

    fireEvent.change(nameInput, { target: { value: 'ProviderAX' } })

    const rowsAfter = screen.getAllByTestId('provider-row')
    const nameInputAgain = within(rowsAfter[0] as HTMLElement).getByPlaceholderText('名称')
    expect(nameInputAgain).toBe(nameInput)
    expect((nameInputAgain as HTMLInputElement).value).toBe('ProviderAX')
  })

  it('已加密的 apiKey 不回显密文，留空并显示「已加密」徽章', async () => {
    const encConfig = {
      ...mockConfig,
      providers: [
        { name: 'Enc', protocol: 'openai', apiKey: 'enc:898L9mF6CILM', baseURL: 'https://a/v1' },
      ],
    }
    mockConfigApi({ config: encConfig })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(1))

    const apiKeyInput = screen.getByTestId('provider-apikey') as HTMLInputElement
    expect(apiKeyInput.value).toBe('')
    expect(apiKeyInput.placeholder).toContain('已加密')
    expect(screen.getByTestId('provider-apikey-saved').textContent).toContain('已加密')
    expect(document.body.textContent ?? '').not.toContain('enc:898L9mF6CILM')
  })

  it('已加密时把输入框清空：保存不产生任何改动，并说明密钥保留', async () => {
    const encConfig = {
      ...mockConfig,
      providers: [
        { name: 'Enc', protocol: 'openai', apiKey: 'enc:898L9mF6CILM', baseURL: 'https://a/v1' },
      ],
    }
    mockConfigApi({ config: encConfig, update: encConfig })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(1))

    const apiKeyInput = screen.getByTestId('provider-apikey') as HTMLInputElement
    fireEvent.change(apiKeyInput, { target: { value: 'sk-temporary' } })
    fireEvent.change(apiKeyInput, { target: { value: '' } })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-status')).toHaveTextContent('未改动'),
    )
    expect(screen.getByTestId('settings-save-status')).toHaveTextContent('原有密钥保留')
    expect(configAPI.update).not.toHaveBeenCalled()
  })

  it('外部并发改过 provider 行后保存：阻断 PATCH 并在保存条说明需刷新重试', async () => {
    mockConfigApi({
      config: {
        ...mockConfig,
        providers: [
          { name: 'A', protocol: 'openai', apiKey: 'enc:AAAA', baseURL: 'https://a/v1' },
          { name: 'B', protocol: 'openai', apiKey: 'enc:BBBB', baseURL: 'https://b/v1' },
        ],
      },
      once: true,
    })
    mockConfigApi({
      config: {
        ...mockConfig,
        providers: [{ name: 'B', protocol: 'openai', apiKey: 'enc:BBBB', baseURL: 'https://b/v1' }],
      },
      update: mockConfig,
      once: true,
    })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))

    const apiKeyInputs = screen.getAllByTestId('provider-apikey')
    fireEvent.change(apiKeyInputs[1] as HTMLInputElement, { target: { value: 'x' } })
    fireEvent.change(apiKeyInputs[1] as HTMLInputElement, { target: { value: '' } })
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()

    await act(async () => {
      window.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(configAPI.get).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-status').textContent).toContain('其他客户端'),
    )
    expect(configAPI.update).not.toHaveBeenCalled()
  })

  it('重新输入 apiKey 后保存提交明文（可被服务端加密）', async () => {
    const encConfig = {
      ...mockConfig,
      providers: [
        { name: 'Enc', protocol: 'openai', apiKey: 'enc:898L9mF6CILM', baseURL: 'https://a/v1' },
      ],
    }
    mockConfigApi({ config: encConfig, update: encConfig })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(1))

    const apiKeyInput = screen.getByTestId('provider-apikey') as HTMLInputElement
    fireEvent.change(apiKeyInput, { target: { value: 'sk-new-plaintext' } })
    expect(apiKeyInput.value).toBe('sk-new-plaintext')

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: { apiKey: string }[]
    }
    expect(args.providers[0]?.apiKey).toBe('sk-new-plaintext')
  })

  it('保存成功后显示「已保存」反馈并清空草稿', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    fireEvent.change(screen.getAllByPlaceholderText('名称').at(-1) as HTMLElement, {
      target: { value: 'P' },
    })
    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => {
      expect(screen.getByTestId('settings-save-status').textContent).toContain('已保存')
    })
  })

  it('保存请求在飞期间的新编辑不会被成功回调清掉', async () => {
    mockConfigApi()
    let resolveUpdate: (value: unknown) => void = () => {}
    ;(configAPI.update as Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve
        }),
    )

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    fireEvent.change(screen.getAllByPlaceholderText('名称').at(-1) as HTMLElement, {
      target: { value: 'P' },
    })
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())

    fireEvent.change(screen.getAllByPlaceholderText('名称').at(-1) as HTMLElement, {
      target: { value: 'Q' },
    })

    await act(async () => {
      resolveUpdate(mockConfig)
    })

    const names = screen.getAllByPlaceholderText('名称') as HTMLInputElement[]
    expect(names.at(-1)?.value).toBe('Q')
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()
  })

  it('Provider 表单控件均有显式关联的 label（名称/协议/URL/API Key）', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('provider-row')).toHaveLength(2))

    const rows = screen.getAllByTestId('provider-row')
    const controls = rows.flatMap((row) => {
      const r = within(row as HTMLElement)
      return [
        r.getByLabelText('名称') as HTMLElement,
        r.getByLabelText('协议') as HTMLElement,
        r.getByLabelText('URL') as HTMLElement,
        r.getByTestId('provider-apikey') as HTMLElement,
      ]
    })
    expect(controls).toHaveLength(8)

    for (const control of controls) {
      const id = control.getAttribute('id')
      expect(id, '控件须有 id 供 label[for] 关联').toBeTruthy()
      const label = document.querySelector(`label[for="${id}"]`)
      expect(label, `控件 #${id} 须有关联 label[for]`).toBeTruthy()
      expect((label as HTMLElement).textContent?.trim().length ?? 0).toBeGreaterThan(0)
    }
  })

  it('页面标题「⚙ 设置」为唯一 h1，区块标题为 h2', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]?.textContent).toBe('⚙ 设置')

    const h2Texts = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(h2Texts).toContain('LLM Provider')
    expect(h2Texts).not.toContain('外观 ')
  })
})

describe('Settings — 默认 Provider/Model 下拉选择', () => {
  const configWithModels = {
    ...mockConfig,
    providers: [
      {
        name: 'Alpha',
        protocol: 'openai',
        apiKey: 'k1',
        baseURL: 'https://a',
        models: { 'a-1': {}, 'a-disabled': { enabled: false } },
      },
      {
        name: 'Beta',
        protocol: 'anthropic',
        apiKey: 'k2',
        baseURL: 'https://b',
        models: { 'b-1': {}, 'b-2': {} },
      },
    ],
    defaultProvider: 'Alpha',
    defaultModel: 'a-1',
  }

  it('默认 Provider select 选项来自已配置 provider', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('default-provider-select')).toBeTruthy())

    const sel = screen.getByTestId('default-provider-select') as HTMLSelectElement
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(['Alpha', 'Beta'])
    expect(sel.value).toBe('Alpha')
  })

  it('默认 Model select 仅列出当前 provider 启用的模型', async () => {
    mockConfigApi({ config: configWithModels })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('default-model-select')).toBeTruthy())

    const sel = screen.getByTestId('default-model-select') as HTMLSelectElement
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(['a-1'])
    expect(sel.value).toBe('a-1')
  })

  it('切换默认 provider 时 model 自动校正为该 provider 首个启用模型', async () => {
    mockConfigApi({ config: configWithModels, update: configWithModels })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('default-provider-select')).toBeTruthy())

    fireEvent.change(screen.getByTestId('default-provider-select'), {
      target: { value: 'Beta' },
    })

    await waitFor(() => {
      const sel = screen.getByTestId('default-model-select') as HTMLSelectElement
      expect(sel.value).toBe('b-1')
    })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      defaultProvider: string
      defaultModel: string
    }
    expect(args.defaultProvider).toBe('Beta')
    expect(args.defaultModel).toBe('b-1')
  })
})

describe('Settings — JSON 模式与导入导出', () => {
  it('点击 JSON 切换显示编辑器，内容为当前配置序列化', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))

    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    expect(editor).toBeTruthy()
    expect(editor.value).toContain('"defaultModel": "gpt-4"')
    expect(editor.value).toContain('ProviderA')
  })

  it('切换作用域丢弃草稿时 JSON 编辑器一起回退（不会把丢弃的改动带去另一个作用域）', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const edited = JSON.stringify({ ...mockConfig, defaultModel: 'm2' }, null, 2)
    fireEvent.change(screen.getByTestId('settings-json-editor'), { target: { value: edited } })
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    fireEvent.click(screen.getByText('切换并丢弃更改'))

    await waitFor(() => expect(screen.queryByTestId('settings-dirty-hint')).toBeNull())
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    expect(editor.value).not.toContain('m2')
    expect(editor.value).toContain('"defaultModel": "gpt-4"')
  })

  it('JSON 视图把 apiKey 写成空串照常提交（表单的留空约定不越过 JSON 编辑）', async () => {
    const encConfig = {
      ...mockConfig,
      providers: [
        { name: 'Enc', protocol: 'openai', apiKey: 'enc:898L9mF6CILM', baseURL: 'https://a/v1' },
      ],
    }
    mockConfigApi({ config: encConfig, update: encConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    const updated = {
      ...encConfig,
      providers: [{ ...encConfig.providers[0], apiKey: '' }],
    }
    fireEvent.change(editor, { target: { value: JSON.stringify(updated, null, 2) } })
    expect(screen.queryByTestId('settings-json-error')).toBeNull()

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      providers: { apiKey: string }[]
    }
    expect(args.providers[0]?.apiKey).toBe('')
  })

  it('JSON 编辑合法时同步到 draft，保存提交新值', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    const updated = { ...mockConfig, defaultModel: 'claude-3' }
    fireEvent.change(editor, { target: { value: JSON.stringify(updated, null, 2) } })

    expect(screen.queryByTestId('settings-json-error')).toBeNull()

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as { defaultModel: string }
    expect(args.defaultModel).toBe('claude-3')
  })

  it('JSON 语法错误时保存被拦下：不提交旧草稿，并明示修复语法错误后才能保存', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement

    fireEvent.change(editor, {
      target: { value: JSON.stringify({ ...mockConfig, defaultModel: 'claude-3' }, null, 2) },
    })
    fireEvent.change(editor, { target: { value: '{ invalid json' } })

    const save = screen.getByTestId('settings-save') as HTMLButtonElement
    expect(save.disabled).toBe(true)

    fireEvent.click(save)
    expect(configAPI.update).not.toHaveBeenCalled()
    expect(screen.getByTestId('settings-save-blocked-hint').textContent).toContain('JSON')
  })

  it('JSON 语法错误时显示错误条', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '{ invalid json' } })

    expect(screen.getByTestId('settings-json-error')).toBeTruthy()
  })

  it('JSON 错误时切回表单被阻止（停留在 JSON）', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '{ invalid' } })

    fireEvent.click(screen.getByTestId('settings-mode-gui'))
    expect(screen.getByTestId('settings-json-editor')).toBeTruthy()
    expect(screen.queryByTestId('provider-add')).toBeNull()
  })

  it('导出触发 Blob 下载，且剔除明文 security.token', async () => {
    const withToken = {
      ...mockConfig,
      security: { authEnabled: true, token: 'secret-plain-token', allowedOrigins: [] },
    }
    mockConfigApi({ config: withToken })
    let exportedBlob: Blob | null = null
    const createURLSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      exportedBlob = blob as Blob
      return 'blob:mock'
    })
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-export'))

    expect(createURLSpy).toHaveBeenCalledTimes(1)
    expect(revokeSpy).toHaveBeenCalledTimes(1)
    expect(exportedBlob).not.toBeNull()
    const exportedText = await (exportedBlob ?? new Blob()).text()
    expect(exportedText).not.toContain('secret-plain-token')

    createURLSpy.mockRestore()
    revokeSpy.mockRestore()
    clickSpy.mockRestore()
  })

  it('导入合法 JSON 文件后应用配置并切回表单，保存提交导入值', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const imported = { ...mockConfig, defaultModel: 'imported-model' }
    const mockFile = {
      text: () => Promise.resolve(JSON.stringify(imported)),
    } as unknown as File
    const input = screen.getByTestId('settings-import-input') as HTMLInputElement
    fireEvent.change(input, { target: { files: [mockFile] } })

    await waitFor(() => {
      const sel = screen.getByTestId('default-model-select') as HTMLSelectElement
      expect(sel.value).toBe('imported-model')
    })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as { defaultModel: string }
    expect(args.defaultModel).toBe('imported-model')
  })

  it('导入非法 JSON 文件时显示错误并切到 JSON 模式', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const mockFile = { text: () => Promise.resolve('{ not valid') } as unknown as File
    const input = screen.getByTestId('settings-import-input') as HTMLInputElement
    fireEvent.change(input, { target: { files: [mockFile] } })

    await waitFor(() => expect(screen.getByTestId('settings-json-error')).toBeTruthy())
    expect(screen.getByTestId('settings-json-editor')).toBeTruthy()
  })

  it('导入类别不符的配置：留在 JSON 视图给原因，不铺进表单导致整页崩溃', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const mockFile = {
      text: () => Promise.resolve('{"plugins":{"enabled":"demo"}}'),
    } as unknown as File
    const input = screen.getByTestId('settings-import-input') as HTMLInputElement
    fireEvent.change(input, { target: { files: [mockFile] } })

    await waitFor(() =>
      expect(screen.getByTestId('settings-json-error').textContent).toContain('配置结构错误'),
    )
    expect(screen.getByTestId('settings-json-editor')).toBeTruthy()
    expect(screen.queryByTestId('provider-add')).toBeNull()
    const errorBar = screen.getByTestId('settings-json-error')
    expect(errorBar.textContent).toContain('plugins.enabled：应为数组，实际是字符串')
    const guiBtn = screen.getByTestId('settings-mode-gui') as HTMLButtonElement
    expect(guiBtn.disabled).toBe(true)
    expect(guiBtn.title).toContain('plugins.enabled')
  })

  it('缺字段的配置导入后不再崩：缺失键按当前值补全，导入值生效', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const mockFile = {
      text: () => Promise.resolve('{"tools":{"disabled":["bash"]},"plugins":{}}'),
    } as unknown as File
    const input = screen.getByTestId('settings-import-input') as HTMLInputElement
    fireEvent.change(input, { target: { files: [mockFile] } })

    await waitFor(() =>
      expect((screen.getByLabelText('已禁用') as HTMLInputElement).value).toBe('bash'),
    )
    expect(screen.getByTestId('provider-add')).toBeTruthy()
    const enabled = screen.getByLabelText('已启用') as HTMLInputElement
    expect(enabled.value).toBe('bash, read')
  })

  it('有未保存更改时导入先确认：取消保留草稿，确认后才覆盖', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, {
      target: { value: JSON.stringify({ ...mockConfig, defaultModel: 'draft-model' }) },
    })
    expect(screen.getByTestId('settings-save')).not.toBeDisabled()

    const imported = { ...mockConfig, defaultModel: 'imported-model' }
    const mockFile = {
      text: () => Promise.resolve(JSON.stringify(imported)),
    } as unknown as File
    const input = screen.getByTestId('settings-import-input') as HTMLInputElement

    fireEvent.change(input, { target: { files: [mockFile] } })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.getByRole('dialog').textContent).toContain('未保存的更改')
    fireEvent.click(
      screen.getByRole('dialog').querySelector('[data-slot="cancel-button"]') as HTMLElement,
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((screen.getByTestId('settings-json-editor') as HTMLTextAreaElement).value).toContain(
      'draft-model',
    )
    expect(screen.getByTestId('settings-save')).not.toBeDisabled()

    fireEvent.change(input, { target: { files: [mockFile] } })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(
      screen.getByRole('dialog').querySelector('[data-slot="confirm-button"]') as HTMLElement,
    )
    await waitFor(() => {
      const sel = screen.getByTestId('default-model-select') as HTMLSelectElement
      expect(sel.value).toBe('imported-model')
    })
  })

  it('JSON 视图结构不符时保存被拦下：不落盘坏形状', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '{"tools":"all"}' } })

    expect(screen.getByTestId('settings-json-error').textContent).toContain('tools')
    const save = screen.getByTestId('settings-save') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(configAPI.update).not.toHaveBeenCalled()
    expect(screen.getByTestId('settings-save-blocked-hint').textContent).toContain('配置结构错误')
  })

  it('JSON 视图内容形状合法时切回表单会按当前配置补全（表单不读 undefined）', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '{"tools":{"disabled":["read"]}}' } })

    fireEvent.click(screen.getByTestId('settings-mode-gui'))
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())
    const enabled = screen.getByLabelText('已启用') as HTMLInputElement
    expect(enabled.value).toBe('bash, read')
    expect((screen.getByLabelText('已禁用') as HTMLInputElement).value).toBe('read')
  })

  it('表单里的 unset 活过 JSON 往返：勾选态保持未勾选，保存落成 null', async () => {
    const withCommitModel = {
      ...mockConfig,
      commitModel: { provider: 'ProviderA', model: 'gpt-4' },
    }
    mockConfigApi({ config: withCommitModel, update: withCommitModel })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const cb = screen.getByLabelText(/一键提交使用独立模型/) as HTMLInputElement
    expect(cb.checked).toBe(true)
    fireEvent.click(cb)
    expect(cb.checked).toBe(false)

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    expect(editor.value).not.toContain('commitModel')

    fireEvent.click(screen.getByTestId('settings-mode-gui'))
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())
    expect((screen.getByLabelText(/一键提交使用独立模型/) as HTMLInputElement).checked).toBe(false)

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const patch = (configAPI.update as Mock).mock.calls[0]?.[0] as { commitModel?: unknown }
    expect(patch.commitModel).toBeNull()
  })

  it('JSON 里的 null 段切回表单不崩页：回落到当前值', async () => {
    mockConfigApi({ config: { ...mockConfig } })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: '{"compaction":null,"theme":"dark"}' } })
    expect(screen.queryByTestId('settings-json-error')).toBeNull()

    fireEvent.click(screen.getByTestId('settings-mode-gui'))
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())
    expect((screen.getByLabelText('保留 Token') as HTMLInputElement).value).toBe('1000')
  })

  it('JSON 里的 "commitModel": null（当前配置未设置该键）在表单里显示为未勾选', async () => {
    const base = { ...mockConfig }
    mockConfigApi({ config: base })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-mode-json'))
    const editor = screen.getByTestId('settings-json-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: JSON.stringify({ ...base, commitModel: null }) } })
    fireEvent.click(screen.getByTestId('settings-mode-gui'))
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    expect((screen.getByLabelText(/一键提交使用独立模型/) as HTMLInputElement).checked).toBe(false)
  })
})

describe('Settings — 完整配置表单覆盖', () => {
  it('配置作用域下拉可按标签文案定位', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const select = screen.getByLabelText('配置作用域') as HTMLSelectElement
    expect(select).toBe(screen.getByTestId('scope-select'))
    expect(select).toHaveProperty('value', 'project')
  })

  it('所有配置分区均渲染', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    for (const title of [
      '外观',
      '默认 Provider / Model',
      'LLM Provider',
      '标题生成模型',
      '故障回退',
      '上下文压缩',
      '工具配置',
      '工具指标',
      '插件',
      '斜杠命令',
      'MCP 服务器',
      'Web 搜索',
      '工作流',
      '多 Agent',
      '安全',
      '自动授权',
    ]) {
      expect(headings).toContain(title)
    }
  })

  it('自动授权段落 select 切换并保存', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const permHeading = screen
      .getAllByRole('heading', { level: 2 })
      .find((h) => h.textContent === '自动授权')
    expect(permHeading).toBeTruthy()
    const section = permHeading?.closest('div')
    const select = within(section as HTMLElement).getByLabelText(
      '默认授权模式',
    ) as HTMLSelectElement
    expect(select.value).toBe('default')

    fireEvent.change(select, { target: { value: 'auto' } })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      permission: { defaultMode: string }
    }
    expect(args.permission.defaultMode).toBe('auto')
  })

  it('编辑故障回退字段后保存提交正确值', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const fallbackCheck = screen
      .getAllByRole('checkbox')
      .find((cb) => cb.closest('label')?.textContent?.includes('启用自动重试与回退'))
    expect(fallbackCheck).toBeTruthy()
    fireEvent.click(fallbackCheck as HTMLElement)

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      fallback: { enabled: boolean }
    }
    expect(args.fallback.enabled).toBe(true)
  })

  it('编辑上下文压缩单个字段后保存最小 diff（仅变化的键）', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const reserveLabel = screen.getByText('保留 Token').closest('label')
    const reserveInput = reserveLabel?.querySelector('input') as HTMLInputElement
    expect(reserveInput).toBeTruthy()
    fireEvent.change(reserveInput, { target: { value: '9999' } })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      compaction: { reserveTokens: number; threshold?: number }
    }
    expect(args.compaction.reserveTokens).toBe(9999)
    expect(args.compaction.threshold).toBeUndefined()
  })

  it('勾选压缩独立模型后显示 provider/model 下拉并保存', async () => {
    const cfg = {
      ...mockConfig,
      providers: [
        {
          name: 'Alpha',
          protocol: 'openai',
          apiKey: 'k1',
          baseURL: 'https://a',
          models: { 'a-1': {}, 'a-2': {} },
        },
        {
          name: 'Beta',
          protocol: 'anthropic',
          apiKey: 'k2',
          baseURL: 'https://b',
          models: { 'b-1': {} },
        },
      ],
      defaultProvider: 'Alpha',
      defaultModel: 'a-1',
    }
    mockConfigApi({ config: cfg, update: cfg })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const cmCheckbox = screen
      .getByText('压缩使用独立模型（摘要任务对推理要求低，可指定便宜模型）')
      .closest('label')
      ?.querySelector('input') as HTMLInputElement
    expect(cmCheckbox).toBeTruthy()
    fireEvent.click(cmCheckbox)

    const providerSel = await waitFor(
      () => screen.getByTestId('compaction-provider-select') as HTMLSelectElement,
    )
    const modelSel = screen.getByTestId('compaction-model-select') as HTMLSelectElement
    expect(providerSel.value).toBe('Alpha')
    expect(modelSel.value).toBe('a-1')

    fireEvent.change(providerSel, { target: { value: 'Beta' } })
    await waitFor(() => {
      const sel = screen.getByTestId('compaction-model-select') as HTMLSelectElement
      expect(sel.value).toBe('b-1')
    })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      compaction: { compactionModel: { provider: string; model: string } }
    }
    expect(args.compaction.compactionModel).toEqual({ provider: 'Beta', model: 'b-1' })
  })

  it('取消勾选压缩独立模型后 compactionModel 被清除', async () => {
    const cfg = {
      ...mockConfig,
      compaction: {
        ...mockConfig.compaction,
        compactionModel: { provider: 'Alpha', model: 'a-1' },
      },
      providers: [
        {
          name: 'Alpha',
          protocol: 'openai',
          apiKey: 'k1',
          baseURL: 'https://a',
          models: { 'a-1': {} },
        },
      ],
      defaultProvider: 'Alpha',
      defaultModel: 'a-1',
    }
    mockConfigApi({ config: cfg, update: cfg })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    expect(screen.getByTestId('compaction-provider-select')).toBeTruthy()

    const cmCheckbox = screen
      .getByText('压缩使用独立模型（摘要任务对推理要求低，可指定便宜模型）')
      .closest('label')
      ?.querySelector('input') as HTMLInputElement
    fireEvent.click(cmCheckbox)

    expect(screen.queryByTestId('compaction-provider-select')).toBeNull()

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      compaction: { compactionModel?: { provider: string; model: string } | null }
    }
    expect(args.compaction.compactionModel).toBeNull()
    expect(Object.keys(args.compaction)).toEqual(['compactionModel'])
  })

  it('删除 MCP 服务器需二次确认：取消保留、确认才移除', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('mcp-add'))
    expect(screen.getAllByTestId('mcp-row')).toHaveLength(1)

    fireEvent.click(screen.getByTestId('mcp-remove'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('MCP 服务器')
    expect(screen.getAllByTestId('mcp-row')).toHaveLength(1)

    fireEvent.click(within(dialog).getByText('取消'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getAllByTestId('mcp-row')).toHaveLength(1)

    fireEvent.click(screen.getByTestId('mcp-remove'))
    const dialog2 = await screen.findByRole('dialog')
    fireEvent.click(within(dialog2).getByText('删除'))
    await waitFor(() => expect(screen.queryByTestId('mcp-row')).toBeNull())
  })

  it('MCP args 空格分隔：尾随空格保留，第二个参数能输进去', async () => {
    mockConfigApi({ update: { ok: true } })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('mcp-add'))
    const args = screen.getByPlaceholderText('args（空格分隔）') as HTMLInputElement
    fireEvent.change(args, { target: { value: 'npx ' } })
    await waitFor(() => expect(args.value).toBe('npx '))

    fireEvent.change(args, { target: { value: 'npx -y' } })
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const patch = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      mcpServers: { args: string[] }[]
    }
    expect(patch.mcpServers[0]?.args).toEqual(['npx', '-y'])
  })

  it('MCP 新字段：env 与 timeoutMs 编辑后随保存提交，enabled 可关闭', async () => {
    mockConfigApi({ update: { ok: true } })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('mcp-add'))
    fireEvent.change(screen.getByPlaceholderText('env（KEY=VALUE，逗号分隔）'), {
      target: { value: 'FOO=1, BAR=2' },
    })
    fireEvent.change(screen.getByPlaceholderText('timeout ms'), { target: { value: '15000' } })
    fireEvent.click(screen.getByTestId('mcp-enabled'))
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const patch = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      mcpServers: Array<{
        env?: Record<string, string>
        timeoutMs?: number
        enabled?: boolean
      }>
    }
    expect(patch.mcpServers[0]?.env).toEqual({ FOO: '1', BAR: '2' })
    expect(patch.mcpServers[0]?.timeoutMs).toBe(15000)
    expect(patch.mcpServers[0]?.enabled).toBe(false)
  })

  it('MCP 面板提示与实现一致（不谎称未接入）', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const notice = screen.getByTestId('mcp-scope-notice').textContent ?? ''
    expect(notice).not.toContain('未接入')
    expect(notice).not.toContain('功能未生效')
    expect(notice).toContain('信任')
  })

  it('预算输入非法数值（1e999）不会把 Infinity 写进 patch', async () => {
    mockConfigApi({ update: { ok: true } })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const input = screen.getByTestId('usage-global-token-budget')
    fireEvent.change(input, { target: { value: '1e999' } })
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())

    const patch = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      usage?: { globalMonthlyTokenBudget?: unknown }
    }
    const value = patch.usage?.globalMonthlyTokenBudget
    expect(value === undefined || Number.isFinite(value)).toBe(true)
  })

  it('启用安全认证后显示 Token 输入框', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })

    expect(screen.queryByPlaceholderText('Bearer Token')).toBeNull()

    const authCheck = screen
      .getAllByRole('checkbox')
      .find((cb) => cb.closest('label')?.textContent?.includes('Bearer Token 认证'))
    expect(authCheck).toBeTruthy()
    fireEvent.click(authCheck as HTMLElement)

    await waitFor(() => expect(screen.getByPlaceholderText('Bearer Token')).toBeTruthy())
  })

  it('项目作用域下安全字段禁用并提示切全局作用域', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    expect(screen.getByTestId('security-scope-hint')).toBeTruthy()
    const authCheck = screen
      .getAllByRole('checkbox')
      .find((cb) =>
        cb.closest('label')?.textContent?.includes('Bearer Token 认证'),
      ) as HTMLInputElement
    expect(authCheck.disabled).toBe(true)
    const permSelect = screen.getByLabelText('默认授权模式') as HTMLSelectElement
    expect(permSelect.disabled).toBe(false)

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    expect(screen.queryByTestId('security-scope-hint')).toBeNull()
    const authCheckGlobal = screen
      .getAllByRole('checkbox')
      .find((cb) =>
        cb.closest('label')?.textContent?.includes('Bearer Token 认证'),
      ) as HTMLInputElement
    expect(authCheckGlobal.disabled).toBe(false)
  })

  it('关闭认证需确认：取消不生效，确认后写入 security 变更', async () => {
    const withAuth = { ...mockConfig, security: { authEnabled: true, allowedOrigins: [] } }
    mockConfigApi({ config: withAuth, update: withAuth })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })

    const authCheck = screen
      .getAllByRole('checkbox')
      .find((cb) =>
        cb.closest('label')?.textContent?.includes('Bearer Token 认证'),
      ) as HTMLInputElement
    expect(authCheck.checked).toBe(true)

    fireEvent.click(authCheck)
    const authDialog = screen.getByRole('dialog')
    expect(authDialog.textContent).toContain('关闭认证将移除所有 API 鉴权')
    fireEvent.click(authDialog.querySelector('[data-slot="cancel-button"]') as HTMLElement)
    expect(authCheck.checked).toBe(true)
    expect(screen.getByTestId('settings-save')).toBeDisabled()

    fireEvent.click(authCheck)
    fireEvent.click(
      screen.getByRole('dialog').querySelector('[data-slot="confirm-button"]') as HTMLElement,
    )
    expect(authCheck.checked).toBe(false)

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      security: { authEnabled?: boolean; token?: unknown }
    }
    expect(args.security.authEnabled).toBe(false)
    expect(Object.keys(args.security)).toEqual(['authEnabled'])
  })

  it('保存 security 变更后显示重启提示（needsRestart）', async () => {
    mockConfigApi({ update: restartAck })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })

    const authCheck = screen
      .getAllByRole('checkbox')
      .find((cb) => cb.closest('label')?.textContent?.includes('Bearer Token 认证')) as HTMLElement
    fireEvent.click(authCheck)

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(screen.getByTestId('settings-restart-hint')).toBeTruthy())
    expect(screen.getByTestId('settings-restart-hint').textContent).toContain('重启')
  })

  it('重启提示钉在吸底保存条上（与保存状态同屏），不随文档滚到最末尾', async () => {
    mockConfigApi({ update: restartAck })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    const authCheck = screen
      .getAllByRole('checkbox')
      .find((cb) => cb.closest('label')?.textContent?.includes('Bearer Token 认证')) as HTMLElement
    fireEvent.click(authCheck)
    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => expect(screen.getByTestId('settings-restart-hint')).toBeTruthy())

    const bar = screen.getByTestId('settings-save-bar')
    expect(bar.contains(screen.getByTestId('settings-restart-hint'))).toBe(true)
    expect(screen.getByTestId('settings-restart-hint').textContent).toContain('未生效')
  })

  it('后续无关保存不得抹掉已有的「需重启」提示', async () => {
    mockConfigApi()
    const update = configAPI.update as Mock
    update.mockResolvedValueOnce(restartAck)
    update.mockResolvedValue({ ...restartAck, needsRestart: false })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    const authCheck = screen
      .getAllByRole('checkbox')
      .find((cb) => cb.closest('label')?.textContent?.includes('Bearer Token 认证')) as HTMLElement
    fireEvent.click(authCheck)
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(screen.getByTestId('settings-restart-hint')).toBeTruthy())

    fireEvent.change(screen.getByTestId('default-model-select'), { target: { value: 'gpt-5' } })
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))

    expect(screen.getByTestId('settings-restart-hint')).toBeTruthy()
  })

  it('最小 patch：只保存变化字段，未变化的顶层键不出现在 payload', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.change(screen.getByTestId('default-model-select'), { target: { value: 'gpt-5' } })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as Record<string, unknown>
    expect(Object.keys(args).sort()).toEqual(['defaultModel'])
  })

  it('切换 Web 搜索后端并保存', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const allSelects = screen.getAllByRole('combobox')
    const websearchSelect = allSelects.find(
      (s) =>
        s.closest('label')?.textContent?.includes('后端') &&
        (s as HTMLSelectElement).value === 'auto',
    ) as HTMLSelectElement
    expect(websearchSelect).toBeTruthy()
    fireEvent.change(websearchSelect, { target: { value: 'tavily' } })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      websearch: { provider: string }
    }
    expect(args.websearch.provider).toBe('tavily')
  })

  it('编辑多 Agent 并发数并保存', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const concurrencyLabel = screen.getByText('子 Agent 并发数').closest('label')
    const concurrencyInput = concurrencyLabel?.querySelector('input') as HTMLInputElement
    fireEvent.change(concurrencyInput, { target: { value: '7' } })

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      agents: { subagentConcurrency: number }
    }
    expect(args.agents.subagentConcurrency).toBe(7)
  })

  it('逗号分隔列表输入可输入逗号并随保存提交（tools.enabled）', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    const enabledLabel = screen.getByText('已启用').closest('label')
    const enabledInput = enabledLabel?.querySelector('input') as HTMLInputElement
    fireEvent.change(enabledInput, { target: { value: 'read, write, edit' } })
    expect(enabledInput.value).toBe('read, write, edit')

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const args = (configAPI.update as Mock).mock.calls[0]?.[0] as {
      tools: { enabled: string[] }
    }
    expect(args.tools.enabled).toEqual(['read', 'write', 'edit'])
  })
})

describe('MCPPanel headers 编辑（HTTP 传输）', () => {
  it('显示并解析逗号分隔的 Key=Value headers', () => {
    const onMcpServersChange = vi.fn()
    const server: MCPServerConfig = {
      name: 'remote',
      transport: 'http',
      url: 'https://example/mcp',
      headers: { Authorization: 'Bearer tok' },
    }
    render(<MCPPanel mcpServers={[server]} onMcpServersChange={onMcpServersChange} />)
    const input = screen.getByPlaceholderText('headers（Key=Value，逗号分隔）') as HTMLInputElement
    expect(input.value).toBe('Authorization=Bearer tok')
    fireEvent.change(input, { target: { value: 'Authorization=Bearer tok, X-Trace=1' } })
    const updater = onMcpServersChange.mock.calls.at(-1)?.[0] as (
      prev: MCPServerConfig[],
    ) => MCPServerConfig[]
    expect(updater([server])[0]?.headers).toEqual({
      Authorization: 'Bearer tok',
      'X-Trace': '1',
    })
  })
})

describe('MCPPanel 待删行按对象身份匹配', () => {
  const serverA: MCPServerConfig = { name: 'A', transport: 'stdio' }
  const serverB: MCPServerConfig = { name: 'B', transport: 'stdio' }

  it('弹窗打开期间行序重排后，确认删的仍是点击时的那行', async () => {
    const onMcpServersChange = vi.fn()
    const { rerender } = render(
      <MCPPanel mcpServers={[serverA, serverB]} onMcpServersChange={onMcpServersChange} />,
    )

    fireEvent.click(screen.getAllByTestId('mcp-remove')[1] as HTMLElement)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('「B」')

    rerender(<MCPPanel mcpServers={[serverB, serverA]} onMcpServersChange={onMcpServersChange} />)

    const dialogAfterReorder = await screen.findByRole('dialog')
    fireEvent.click(within(dialogAfterReorder).getByText('删除'))
    expect(onMcpServersChange).toHaveBeenCalledTimes(1)
    const updater = onMcpServersChange.mock.calls[0]?.[0] as (
      prev: MCPServerConfig[],
    ) => MCPServerConfig[]
    expect(updater([serverB, serverA])).toEqual([serverA])
  })

  it('弹窗打开期间行对象被整段替换后，弹窗消失且不删任何行', async () => {
    const onMcpServersChange = vi.fn()
    const { rerender } = render(
      <MCPPanel mcpServers={[serverA, serverB]} onMcpServersChange={onMcpServersChange} />,
    )
    fireEvent.click(screen.getAllByTestId('mcp-remove')[1] as HTMLElement)
    await screen.findByRole('dialog')

    rerender(
      <MCPPanel
        mcpServers={[{ ...serverA }, { ...serverB }]}
        onMcpServersChange={onMcpServersChange}
      />,
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(onMcpServersChange).not.toHaveBeenCalled()
  })
})

describe('Settings — 吸底保存条与未保存导航防护', () => {
  const dirtyTrigger = (): HTMLElement =>
    screen
      .getAllByRole('checkbox')
      .find((cb) => cb.closest('label')?.textContent?.includes('启用自动重试与回退')) as HTMLElement

  function mockPendingUpdate() {
    const pending: { release: (() => void) | null } = { release: null }
    ;(configAPI.update as Mock).mockReturnValue(
      new Promise<void>((res) => {
        pending.release = () => res()
      }),
    )
    return pending
  }

  it('修改字段后保存条出现「未保存更改」提示与「放弃更改」，未修改时弱化', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())

    expect(screen.getByTestId('settings-save-bar')).toBeTruthy()
    expect(screen.getByTestId('settings-save')).toBeDisabled()
    expect(screen.queryByTestId('settings-dirty-hint')).toBeNull()
    expect(screen.queryByTestId('settings-discard')).toBeNull()

    fireEvent.click(dirtyTrigger())
    expect(screen.getByTestId('settings-dirty-hint').textContent).toContain('未保存更改')
    expect(screen.getByTestId('settings-discard')).toBeTruthy()
    expect(screen.getByTestId('settings-save')).not.toBeDisabled()
  })

  it('点击「放弃更改」清空草稿，表单恢复到已保存配置', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    fireEvent.click(screen.getByTestId('provider-add'))
    expect(screen.getAllByTestId('provider-row')).toHaveLength(3)

    fireEvent.click(screen.getByTestId('settings-discard'))

    expect(screen.getByTestId('settings-save')).toBeDisabled()
    expect(screen.queryByTestId('settings-dirty-hint')).toBeNull()
    expect(screen.queryByTestId('settings-discard')).toBeNull()
    expect(screen.getAllByTestId('provider-row')).toHaveLength(2)
  })

  it('保存请求在途时「放弃更改」被锁死：草稿不被清空，期间的新编辑不丢', async () => {
    mockConfigApi()
    const pending = mockPendingUpdate()

    renderSettings()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())

    fireEvent.click(dirtyTrigger())
    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() =>
      expect(screen.getByTestId('settings-save-bar').textContent).toContain('保存中'),
    )
    expect(screen.getByTestId('settings-save')).toBeDisabled()
    expect(screen.getByTestId('settings-discard')).toBeDisabled()

    fireEvent.click(screen.getByTestId('settings-discard'))
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()

    await act(async () => {
      pending.release?.()
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(screen.getByTestId('settings-save-bar').textContent).toContain('已保存'),
    )
    expect((screen.getByTestId('settings-discard') as HTMLButtonElement).disabled).toBe(false)
  })

  it('保存在途时切换作用域：入口先挡——确认框不弹、作用域不变', async () => {
    mockConfigApi()
    const pending = mockPendingUpdate()

    renderSettings()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())
    fireEvent.click(dirtyTrigger())
    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-bar').textContent).toContain('保存中'),
    )

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    expect(screen.queryByText('切换并丢弃更改')).toBeNull()
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()
    expect((screen.getByTestId('scope-select') as HTMLSelectElement).value).toBe('project')
    expect(screen.queryByText('目标：~/.c0de/config.json')).toBeNull()

    await act(async () => {
      pending.release?.()
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-bar').textContent).toContain('已保存'),
    )

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    expect(screen.getByText('切换并丢弃更改')).toBeTruthy()
  })

  it('确认框开着时保存转在途：二道闸同样挡住「切换并丢弃更改」', async () => {
    mockConfigApi()
    const pending = mockPendingUpdate()
    expect(pending.release).toBeTypeOf('function')

    renderSettings()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())
    fireEvent.click(dirtyTrigger())
    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    expect(screen.getByText('切换并丢弃更改')).toBeTruthy()

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-bar').textContent).toContain('保存中'),
    )

    fireEvent.click(screen.getByText('切换并丢弃更改'))
    await waitFor(() =>
      expect((screen.getByTestId('scope-select') as HTMLSelectElement).value).toBe('project'),
    )
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()
    expect(screen.queryByText('目标：~/.c0de/config.json')).toBeNull()
  })

  it('dirty 时点击离开设置页的站内链接弹确认，「留下」则留在设置页', async () => {
    mockConfigApi()

    renderSettingsGuarded()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())

    fireEvent.click(dirtyTrigger())

    fireEvent.click(screen.getByTestId('leave-link'))

    await waitFor(() => expect(screen.getByTestId('settings-unsaved-dialog')).toBeTruthy())
    expect(screen.queryByTestId('project-view')).toBeNull()

    fireEvent.click(screen.getByTestId('settings-unsaved-stay'))

    expect(screen.queryByTestId('settings-unsaved-dialog')).toBeNull()
    expect(screen.queryByTestId('project-view')).toBeNull()
    expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy()
  })

  it('确认「离开」丢弃草稿并放行被拦截的链接点击', async () => {
    mockConfigApi()

    renderSettingsGuarded()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())

    fireEvent.click(dirtyTrigger())

    fireEvent.click(screen.getByTestId('leave-link'))
    await waitFor(() => expect(screen.getByTestId('settings-unsaved-dialog')).toBeTruthy())

    fireEvent.click(screen.getByTestId('settings-unsaved-leave'))

    await waitFor(() => expect(screen.getByTestId('project-view')).toBeTruthy())
    expect(screen.queryByTestId('settings-unsaved-dialog')).toBeNull()
    expect(screen.queryByTestId('settings')).toBeNull()
  })

  it('干净状态点击站内链接不弹确认；dirty 时刷新被 beforeunload 拦截，放弃后解除', async () => {
    mockConfigApi()

    renderSettingsGuarded()
    await waitFor(() => expect(dirtyTrigger()).toBeTruthy())

    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    fireEvent.click(dirtyTrigger())
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByTestId('settings-discard'))
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)

    fireEvent.click(screen.getByTestId('leave-link'))
    expect(screen.queryByTestId('settings-unsaved-dialog')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('project-view')).toBeTruthy())
  })
})

describe('Settings — 用量面板预算字段与写入作用域一致', () => {
  it('/settings 默认项目作用域下锁定全局预算字段，切到全局后可编辑并提交 global 作用域', async () => {
    mockConfigApi({ update: mockConfig })

    renderSettings()
    const globalBudget = (await screen.findByTestId('usage-global-budget')) as HTMLInputElement
    expect(globalBudget.disabled).toBe(true)
    expect(screen.getByTestId('usage-scope-hint').textContent).toContain('全局')
    expect(screen.getByTestId('usage-no-budget-hint')).toBeTruthy()

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    await waitFor(() => expect(screen.queryByTestId('usage-scope-hint')).toBeNull())
    const editable = screen.getByTestId('usage-global-budget') as HTMLInputElement
    expect(editable.disabled).toBe(false)

    fireEvent.change(editable, { target: { value: '10' } })
    await waitFor(() => expect(screen.queryByTestId('usage-no-budget-hint')).toBeNull())

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const [patchArg, scopeArg] = (configAPI.update as Mock).mock.calls[0] as [
      { usage?: Record<string, number> },
      string,
    ]
    expect(scopeArg).toBe('global')
    expect(patchArg.usage).toEqual({ globalMonthlyBudgetUsd: 10 })
  })

  it('项目页切到全局作用域后，项目预算字段被锁定（否则会把本项目预算写进全局配置）', async () => {
    mockConfigApi({ scopes: { global: {}, project: {} }, projectDir: '/x/y/proj' })

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <MemoryRouter routes={settingsTestRoutes} initialEntries={['/projects/p1/settings']}>
        <QueryClientProvider client={qc}>
          <View />
        </QueryClientProvider>
      </MemoryRouter>,
    )

    const projectBudget = (await screen.findByTestId('usage-project-budget')) as HTMLInputElement
    expect(projectBudget.disabled).toBe(false)

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    await waitFor(() =>
      expect((screen.getByTestId('usage-project-budget') as HTMLInputElement).disabled).toBe(true),
    )
    expect(screen.getByTestId('usage-scope-hint').textContent).toContain('项目')
  })
})

describe('Settings — 工作流管理面板', () => {
  const WF_FIXTURES = [
    { name: 'security-audit', description: '内置审计', source: 'builtin', overrides: null },
    {
      name: 'my-wf',
      description: '自定义工作流',
      source: 'user',
      overrides: 'builtin' as const,
    },
  ]

  it('渲染工作流列表：来源徽标 + 覆盖徽标，内置行无编辑/删除', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({ workflows: WF_FIXTURES })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('workflow-row')).toHaveLength(2))

    expect(screen.getByText('内置')).toBeTruthy()
    expect(screen.getByText('用户')).toBeTruthy()
    expect(screen.getByText('覆盖内置')).toBeTruthy()

    const builtinRow = screen.getByText('security-audit').closest('[data-testid="workflow-row"]')
    expect(within(builtinRow as HTMLElement).queryByTestId('workflow-edit')).toBeNull()
    expect(within(builtinRow as HTMLElement).queryByTestId('workflow-delete')).toBeNull()
    expect(within(builtinRow as HTMLElement).queryByTestId('workflow-view')).toBeTruthy()
  })

  it('新建工作流：非法名称被拒；合法名称保存（无项目上下文默认 target=user）', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({ workflows: [] })
    ;(workflowsAPI.save as Mock).mockResolvedValue({ ok: true })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('workflow-add')).toBeTruthy())
    fireEvent.click(screen.getByTestId('workflow-add'))

    fireEvent.change(screen.getByTestId('workflow-name-input'), { target: { value: 'Bad_Name' } })
    fireEvent.click(screen.getByTestId('workflow-save'))
    await waitFor(() =>
      expect(screen.getByTestId('workflow-panel-error').textContent).toContain('不合法'),
    )
    expect(workflowsAPI.save).not.toHaveBeenCalled()

    fireEvent.change(screen.getByTestId('workflow-name-input'), { target: { value: 'my-wf' } })
    fireEvent.click(screen.getByTestId('workflow-save'))
    await waitFor(() => expect(workflowsAPI.save).toHaveBeenCalled())
    const payload = (workflowsAPI.save as Mock).mock.calls[0]?.[0] as {
      name: string
      source: string
      target: string
    }
    expect(payload.name).toBe('my-wf')
    expect(payload.target).toBe('user')
    expect(payload.source).toContain('export default async function workflow')
  })

  it('删除工作流：必须输入确认词才可确认，成功后调用 remove', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({
      workflows: [WF_FIXTURES[1]],
    })
    ;(workflowsAPI.remove as Mock).mockResolvedValue({ ok: true })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('workflow-row')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('workflow-delete'))

    const confirmBtn = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(true)
    fireEvent.change(screen.getByTestId('danger-confirm-input'), { target: { value: 'my-wf' } })
    expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByTestId('danger-confirm-btn'))
    await waitFor(() =>
      expect(workflowsAPI.remove).toHaveBeenCalledWith('my-wf', undefined, 'user'),
    )
  })

  it('删除工作流失败：原因显示在确认弹窗内，弹窗不自己关掉', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({ workflows: [WF_FIXTURES[1]] })
    ;(workflowsAPI.remove as Mock).mockRejectedValue(new Error('工作流文件被占用'))

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('workflow-row')).toHaveLength(1))
    fireEvent.click(screen.getByTestId('workflow-delete'))
    fireEvent.change(screen.getByTestId('danger-confirm-input'), { target: { value: 'my-wf' } })
    fireEvent.click(screen.getByTestId('danger-confirm-btn'))

    await waitFor(() =>
      expect(screen.getByTestId('danger-error').textContent).toContain('工作流文件被占用'),
    )
    expect(screen.getByTestId('danger-confirm-dialog')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByTestId('danger-confirm-dialog')).toBeNull())
    fireEvent.click(screen.getByTestId('workflow-delete'))
    expect(screen.queryByTestId('danger-error')).toBeNull()
  })

  it('编辑工作流保存带 overwrite: true；新建不带 overwrite', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({ workflows: [WF_FIXTURES[1]] })
    ;(workflowsAPI.get as Mock).mockResolvedValue({
      ...WF_FIXTURES[1],
      sourceCode: 'export const meta = { name: "my-wf" }\n',
    })
    ;(workflowsAPI.save as Mock).mockResolvedValue({ ok: true })

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('workflow-row')).toHaveLength(1))

    fireEvent.click(screen.getByTestId('workflow-edit'))
    await waitFor(() =>
      expect((screen.getByTestId('workflow-save') as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByTestId('workflow-save'))
    await waitFor(() => expect(workflowsAPI.save).toHaveBeenCalled())
    const editPayload = (workflowsAPI.save as Mock).mock.calls.at(-1)?.[0] as {
      overwrite?: boolean
    }
    expect(editPayload.overwrite).toBe(true)

    ;(workflowsAPI.save as Mock).mockClear()
    fireEvent.click(screen.getByTestId('workflow-add'))
    fireEvent.change(screen.getByTestId('workflow-name-input'), { target: { value: 'new-wf' } })
    fireEvent.click(screen.getByTestId('workflow-save'))
    await waitFor(() => expect(workflowsAPI.save).toHaveBeenCalled())
    const createPayload = (workflowsAPI.save as Mock).mock.calls.at(-1)?.[0] as {
      overwrite?: boolean
    }
    expect(createPayload.overwrite).toBeUndefined()
  })

  it('编辑弹窗在源码加载完成前不展示上一个工作流的内容、也不可保存', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({ workflows: WF_FIXTURES })
    ;(workflowsAPI.save as Mock).mockResolvedValue({ ok: true })

    type Detail = { name: string; sourceCode: string }
    let resolveSlow: ((v: Detail) => void) | undefined
    ;(workflowsAPI.get as Mock).mockImplementation((name: string) =>
      name === 'security-audit'
        ? Promise.resolve({ ...WF_FIXTURES[0], sourceCode: 'const A = 1\n' })
        : new Promise<Detail>((r) => {
            resolveSlow = r
          }),
    )

    renderSettings()
    await waitFor(() => expect(screen.getAllByTestId('workflow-row')).toHaveLength(2))

    fireEvent.click(screen.getAllByTestId('workflow-view')[0] as HTMLElement)
    await waitFor(() =>
      expect((screen.getByTestId('workflow-source-editor') as HTMLTextAreaElement).value).toBe(
        'const A = 1\n',
      ),
    )
    fireEvent.click(screen.getByLabelText('关闭'))

    fireEvent.click(screen.getByTestId('workflow-edit'))
    const editor = (await screen.findByTestId('workflow-source-editor')) as HTMLTextAreaElement
    expect(editor.value).toBe('')
    expect(screen.getByTestId('workflow-loading')).toBeTruthy()
    expect((screen.getByTestId('workflow-save') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId('workflow-save'))
    expect(workflowsAPI.save).not.toHaveBeenCalled()

    resolveSlow?.({ name: 'my-wf', sourceCode: 'const B = 2\n' })
    await waitFor(() =>
      expect((screen.getByTestId('workflow-source-editor') as HTMLTextAreaElement).value).toBe(
        'const B = 2\n',
      ),
    )
    expect(screen.queryByTestId('workflow-loading')).toBeNull()
    expect((screen.getByTestId('workflow-save') as HTMLButtonElement).disabled).toBe(false)
  })

  it('未信任项目：list 返回 trustRequired 时展示隐藏提示', async () => {
    const { workflowsAPI } = await import('@/services/workflows.js')
    mockConfigApi()
    ;(workflowsAPI.list as Mock).mockResolvedValue({
      workflows: [WF_FIXTURES[0]],
      trustRequired: true,
    })

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('workflow-trust-required')).toBeTruthy())
    expect(screen.getByTestId('workflow-trust-required').textContent).toContain('未信任')
  })
})

describe('Settings — 分区导航', () => {
  it('表单视图渲染分区目录，条目数与实际 h2 分区一致', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())

    const chips = within(screen.getByTestId('settings-toc')).getAllByRole('button')
    const headings = within(screen.getByTestId('settings-form')).getAllByRole('heading', {
      level: 2,
    })
    expect(chips).toHaveLength(headings.length)
    expect(headings.length).toBeGreaterThan(10)
    expect(chips.map((c) => c.textContent)).toEqual(headings.map((h) => h.textContent))
  })

  it('分区目录是导航语义，且每个条目都能定位到对应分区', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())

    expect(screen.getByRole('navigation', { name: '设置分区导航' })).toBeTruthy()

    const chips = within(screen.getByTestId('settings-toc')).getAllByRole('button')
    for (const chip of chips) {
      const id = chip.getAttribute('data-testid')?.replace('settings-toc-', '') ?? ''
      expect(document.getElementById(id)).not.toBeNull()
    }
  })

  it('JSON 视图不渲染分区目录（整块是一个编辑器，没有分区可导）', async () => {
    mockConfigApi()

    renderSettings()
    await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())

    fireEvent.click(screen.getByText('{ } JSON'))
    await waitFor(() => expect(screen.queryByTestId('settings-toc')).toBeNull())
  })

  describe('深链与目录跳转落在 sticky 之下', () => {
    const TOOLBAR_H = 51
    const TOC_H = 45
    const LINE = TOOLBAR_H + TOC_H
    const COMPACTION_TOP = 1122

    function stubLayout(main: HTMLElement) {
      const base = { x: 0, left: 0, right: 1440, width: 1440, toJSON: () => ({}) }
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const h = this.tagName === 'H2' ? this.textContent?.trim() : null
        if (h === '上下文压缩') {
          const top = COMPACTION_TOP - main.scrollTop
          return { ...base, y: top, top, bottom: top + 22, height: 22 } as DOMRect
        }
        if (this === main) return { ...base, y: 0, top: 0, bottom: 856, height: 856 } as DOMRect
        if (this.getAttribute('data-testid') === 'settings-toolbar')
          return { ...base, y: 0, top: 0, bottom: TOOLBAR_H, height: TOOLBAR_H } as DOMRect
        if (this.getAttribute('data-testid') === 'settings-toc')
          return { ...base, y: TOOLBAR_H, top: TOOLBAR_H, bottom: LINE, height: TOC_H } as DOMRect
        return { ...base, y: 0, top: 0, bottom: 0, height: 0 } as DOMRect
      })
    }

    function renderInScroller(entry: string) {
      const main = document.createElement('main')
      document.body.appendChild(main)
      stubLayout(main)
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <MemoryRouter routes={settingsTestRoutes} initialEntries={[entry]}>
          <QueryClientProvider client={qc}>
            <View />
          </QueryClientProvider>
        </MemoryRouter>,
        { container: main },
      )
      return main
    }

    it('?section= 深链把标题让到工具条+目录行下沿之外', async () => {
      mockConfigApi()

      const main = renderInScroller('/settings?section=section-5-上下文压缩')
      await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())
      const heading = screen.getByRole('heading', { level: 2, name: '上下文压缩' })
      await waitFor(() => expect(heading).toBeTruthy())

      const top = COMPACTION_TOP - main.scrollTop
      expect(
        top,
        `深链落点 y=${top} 须 ≥ sticky 下沿 ${LINE}，否则标题被完全遮住`,
      ).toBeGreaterThanOrEqual(LINE)
      vi.restoreAllMocks()
    })

    it('URL 带 ?section= 时，编辑其它分区不会把页面拽回锚点', async () => {
      mockConfigApi()

      const main = renderInScroller('/settings?section=section-5-上下文压缩')
      await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())
      const toggle = await screen.findByRole('checkbox', { name: '启用自动压缩' })

      const awayFromAnchor = COMPACTION_TOP + 400
      main.scrollTop = awayFromAnchor
      expect(main.scrollTop).toBe(awayFromAnchor)

      fireEvent.click(toggle)
      await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())

      expect(
        main.scrollTop,
        `编辑后 scrollTop 变成 ${main.scrollTop}，用户被拽离正在编辑的位置`,
      ).toBe(awayFromAnchor)
      vi.restoreAllMocks()
    })

    it('点击目录条与深链落到同一位置（落点口径不分叉）', async () => {
      mockConfigApi()

      renderInScroller('/settings')
      await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())
      const chip = within(screen.getByTestId('settings-toc'))
        .getAllByRole('button')
        .find((b) => b.textContent === '上下文压缩')
      expect(chip).toBeTruthy()
      const id = chip?.getAttribute('data-testid')?.replace('settings-toc-', '')
      cleanup()
      vi.restoreAllMocks()

      const byLink = renderInScroller(`/settings?section=${encodeURIComponent(id ?? '')}`)
      await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())
      const linkScroll = byLink.scrollTop
      cleanup()
      vi.restoreAllMocks()

      const byClick = renderInScroller('/settings')
      await waitFor(() => expect(screen.getByTestId('settings-toc')).toBeTruthy())
      const same = within(screen.getByTestId('settings-toc'))
        .getAllByRole('button')
        .find((b) => b.getAttribute('data-testid') === `settings-toc-${id}`)
      fireEvent.click(same as HTMLElement)
      const clickScroll = byClick.scrollTop
      vi.restoreAllMocks()

      expect(linkScroll, '深链与点击目录应落在同一位置').toBe(clickScroll)
    })
  })

  describe('目录行滚轮横向滑动', () => {
    const bar = { scrollLeft: 300, scrollWidth: 1467, clientWidth: 1024 }

    const wheel = (deltaX: number, deltaY: number, deltaMode = 0) => ({
      deltaX,
      deltaY,
      deltaMode,
    })

    it('纵向滚轮转成目录行横向滚动', () => {
      expect(horizontalWheelTarget(bar, wheel(0, 120))).toBe(420)
    })

    it('已到最左且继续上滚时放行，让页面自己滚', () => {
      expect(horizontalWheelTarget({ ...bar, scrollLeft: 0 }, wheel(0, -120))).toBeNull()
    })

    it('已到最右且继续下滚时放行，不把用户卡在目录行上', () => {
      const max = bar.scrollWidth - bar.clientWidth
      expect(horizontalWheelTarget({ ...bar, scrollLeft: max }, wheel(0, 120))).toBeNull()
    })

    it('没有横向溢出时一律不拦截', () => {
      expect(
        horizontalWheelTarget(
          { scrollLeft: 0, scrollWidth: 1024, clientWidth: 1024 },
          wheel(0, 120),
        ),
      ).toBeNull()
    })

    it('落点被钳在 [0, max] 内，不会滚出边界', () => {
      const max = bar.scrollWidth - bar.clientWidth
      expect(horizontalWheelTarget({ ...bar, scrollLeft: max - 10 }, wheel(0, 500))).toBe(max)
      expect(horizontalWheelTarget({ ...bar, scrollLeft: 10 }, wheel(0, -500))).toBe(0)
    })

    it('触控板横向手势优先于纵向分量', () => {
      expect(horizontalWheelTarget(bar, wheel(-200, 5))).toBe(100)
    })

    it('deltaMode 为行数时按行高折算（Firefox 报行数，当像素用会几乎不动）', () => {
      expect(horizontalWheelTarget(bar, wheel(0, 5, 1))).toBe(380)
      expect(horizontalWheelTarget(bar, wheel(0, 5, 0))).toBe(305)
    })
  })
})

describe('Settings — 数字字段越界钳制', () => {
  async function typeAndSave(labelText: string, raw: string) {
    mockConfigApi({ update: { ok: true } })

    renderSettings()
    const input = await screen.findByLabelText(labelText)

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, raw)
    fireEvent.input(input)

    await waitFor(() => expect(screen.getByTestId('settings-save')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    const patch = vi.mocked(configAPI.update).mock.calls.at(-1)?.[0] as Record<string, unknown>
    return patch
  }

  it('最大重试次数不接受负数（负值会静默关掉全应用故障回退）', async () => {
    const patch = await typeAndSave('最大重试次数', '-1')
    const fallback = (patch.fallback ?? {}) as { maxRetries?: number }
    expect(fallback.maxRetries).toBe(0)
  })

  it('子 Agent 并发数下限为 1，0/负数被钳到 1', async () => {
    const patch = await typeAndSave('子 Agent 并发数', '0')
    const agents = (patch.agents ?? {}) as { subagentConcurrency?: number }
    expect(agents.subagentConcurrency).toBe(1)
  })

  it('触发阈值上限为 1，超出被钳回 1', async () => {
    const patch = await typeAndSave('触发阈值', '5')
    const compaction = (patch.compaction ?? {}) as { threshold?: number }
    expect(compaction.threshold).toBe(1)
  })

  it('合法值原样通过，不被钳制误伤', async () => {
    const patch = await typeAndSave('最大重试次数', '5')
    const fallback = (patch.fallback ?? {}) as { maxRetries?: number }
    expect(fallback.maxRetries).toBe(5)
  })
})

describe('Settings — 撤销设备失败', () => {
  it('撤销失败时给出原因，且不谎称已撤销', async () => {
    const { authAPI } = await import('../services/auth.js')
    mockConfigApi({ config: authConfig })
    ;(authAPI.listDevices as Mock).mockResolvedValue({
      devices: [{ id: 'dev-1', name: '我的笔记本', createdAt: '2024-01-01T00:00:00.000Z' }],
    })
    ;(authAPI.revokeDevice as Mock).mockRejectedValue(new Error('认证服务不可用'))

    renderSettings()

    const revokeBtn = await screen.findByRole('button', { name: '撤销' })
    fireEvent.click(revokeBtn)

    fireEvent.click(await screen.findByRole('button', { name: '撤销设备' }))

    const alert = await screen.findByTestId('device-revoke-error')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain('认证服务不可用')
    expect(screen.getByTestId('device-list').textContent).toContain('我的笔记本')
  })
})

describe('Settings — 已授权设备读取失败', () => {
  it('给出后端原因与重试入口，且不再猜「认证可能未启用」', async () => {
    const { authAPI } = await import('../services/auth.js')
    mockConfigApi({ config: authConfig })
    ;(authAPI.listDevices as Mock).mockRejectedValue(new Error('devices boom'))

    renderSettings()

    const box = await screen.findByTestId('device-list-error')
    expect(box.getAttribute('role')).toBe('alert')
    expect(box.textContent).toContain('devices boom')
    expect(screen.queryByText(/认证可能未启用/)).toBeNull()
    expect(screen.getByTestId('device-list-retry')).toBeTruthy()
  })

  it('点重试重新拉取，成功后渲染设备列表', async () => {
    const { authAPI } = await import('../services/auth.js')
    mockConfigApi({ config: authConfig })
    ;(authAPI.listDevices as Mock)
      .mockRejectedValueOnce(new Error('devices boom'))
      .mockResolvedValue({
        devices: [{ id: 'dev-1', name: '我的笔记本', createdAt: '2024-01-01T00:00:00.000Z' }],
      })

    renderSettings()

    fireEvent.click(await screen.findByTestId('device-list-retry'))

    const list = await screen.findByTestId('device-list')
    expect(list.textContent).toContain('我的笔记本')
    expect(screen.queryByTestId('device-list-error')).toBeNull()
  })
})

describe('Settings — 写入目标标注随作用域变化', () => {
  function renderProjectSettings() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <MemoryRouter routes={settingsTestRoutes} initialEntries={['/projects/p1/settings']}>
        <QueryClientProvider client={qc}>
          <View />
        </QueryClientProvider>
      </MemoryRouter>,
    )
  }

  it('项目作用域标注项目目录，切到全局后改写全局配置路径', async () => {
    mockConfigApi({ scopes: { global: {}, project: {} }, projectDir: '/x/y/proj' })

    renderProjectSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())

    expect(screen.getByText('目标：/x/y/proj')).toBeTruthy()

    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    expect(screen.queryByText('目标：/x/y/proj')).toBeNull()
    expect(screen.getByText('目标：~/.c0de/config.json')).toBeTruthy()
  })

  it('dirty 时切换作用域点「取消」→ 下拉回弹，显示的作用域与真实写入目标一致', async () => {
    mockConfigApi({ projectDir: '/x/y/proj', update: mockConfig })

    renderProjectSettings()
    await waitFor(() => expect(screen.getByTestId('provider-add')).toBeTruthy())
    expect((screen.getByTestId('scope-select') as HTMLSelectElement).value).toBe('project')

    fireEvent.click(screen.getByTestId('provider-add'))
    await waitFor(() => expect(screen.getByTestId('settings-dirty-hint')).toBeTruthy())
    fireEvent.change(screen.getByTestId('scope-select'), { target: { value: 'global' } })
    fireEvent.click(screen.getByText('取消'))

    await waitFor(() =>
      expect((screen.getByTestId('scope-select') as HTMLSelectElement).value).toBe('project'),
    )
    expect(screen.getByText('目标：/x/y/proj')).toBeTruthy()

    fireEvent.click(screen.getByTestId('settings-save'))
    await waitFor(() => expect(configAPI.update).toHaveBeenCalled())
    expect((configAPI.update as Mock).mock.calls[0]?.[1]).toBe('project')
  })
})

describe('Settings — 保存后斜杠命令浮层数据同源刷新', () => {
  function renderSettingsWithCommandsProbe() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <MemoryRouter routes={settingsTestRoutes} initialEntries={['/settings']}>
        <QueryClientProvider client={qc}>
          <View />
          <CommandsProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    )
  }

  function CommandsProbe() {
    const commands = useCommands()
    return (
      <div data-testid="commands-probe">{(commands.data ?? []).map((c) => c.name).join(',')}</div>
    )
  }

  it('保存斜杠命令开关后浮层数据失效重取（不再需要整页刷新）', async () => {
    const { commandsAPI } = await import('@/services/commands.js')
    mockConfigApi({
      config: { ...mockConfig, slashCommands: { enabled: ['/clear', '/model'] } },
    })
    const registry = [
      { name: 'clear', description: '清空会话' },
      { name: 'model', description: '查看模型' },
    ]
    let enabled = ['/clear', '/model']
    ;(configAPI.update as Mock).mockImplementation(async (patch: Partial<Config>) => {
      const next = (patch as { slashCommands?: { enabled?: string[] } }).slashCommands?.enabled
      if (next) enabled = next
      return { ...mockConfig, config: undefined }
    })
    ;(commandsAPI.list as Mock).mockImplementation(async () => ({
      commands: enabled.includes('*')
        ? registry
        : registry.filter((c) => enabled.includes(`/${c.name}`)),
    }))

    renderSettingsWithCommandsProbe()
    await waitFor(() =>
      expect(screen.getByTestId('commands-probe').textContent).toBe('clear,model'),
    )

    fireEvent.change(screen.getByLabelText('已启用的斜杠命令'), { target: { value: '/model' } })
    fireEvent.click(screen.getByTestId('settings-save'))

    await waitFor(() => expect(screen.getByTestId('commands-probe').textContent).toBe('model'))
  })
})
