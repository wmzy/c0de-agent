import type { Config } from '@shared/types/config.js'
import { QueryClient, type QueryClientConfig, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { vi } from 'vitest'

export const webTestConfig: Config = {
  providers: [
    {
      name: 'sensenova',
      protocol: 'openai-compat',
      apiKey: 'sk-xxx',
      baseURL: 'https://api.sensenova.cn/compatible-mode/v1',
      models: {
        'SenseChat-5': {},
        'SenseChat-Vision': { enabled: true },
        'SenseChat-Reasoning': { enabled: false },
      },
    },
    {
      name: 'openai',
      protocol: 'openai',
      apiKey: 'sk-oai',
      baseURL: 'https://api.openai.com/v1',
      models: { 'gpt-4o': {} },
    },
  ],
  defaultProvider: 'sensenova',
  defaultModel: 'SenseChat-5',
  roleRouting: {},
  fallback: { enabled: false, maxRetries: 2, retryDelay: 1000, chains: {} },
  compaction: { enabled: true, threshold: 0.8, reserveTokens: 1000, keepRecentTokens: 500 },
  tools: { enabled: ['*'], disabled: [] },
  plugins: { enabled: [] },
  mcpServers: [],
  slashCommands: { enabled: ['*'] },
  contextFiles: { enabled: true, extra: [] },
  magicKeywords: {
    enabled: true,
    ultrathink: true,
    orchestrate: true,
    workflow: true,
    chillax: true,
  },
  lsp: { servers: {} },
  toolMetrics: { enabled: true, threshold: 0.8, minSamples: 5 },
  security: { authEnabled: false, allowedOrigins: [] },
  websearch: { provider: 'auto' },
  agents: { subagentConcurrency: 3 },
  permission: { defaultMode: 'default' },
  update: { enabled: false, intervalMs: 3_600_000, initialDelayMs: 10_000 },
  usage: { monthlyBudgetUsd: 0 },
  theme: 'light',
}

export function makeProviderApiMock() {
  const providerAPI = { list: vi.fn() }
  return {
    providerAPI,
    providersQueryOptions: (projectId?: string) => ({
      queryKey: ['providers', projectId],
      queryFn: () => providerAPI.list(projectId),
    }),
  }
}

export function makeQueryClient(overrides?: QueryClientConfig) {
  return new QueryClient({
    ...overrides,
    defaultOptions: {
      queries: { retry: false, ...overrides?.defaultOptions?.queries },
      mutations: { retry: false, ...overrides?.defaultOptions?.mutations },
    },
  })
}

export function renderWithClient(ui: ReactElement, client: QueryClient = makeQueryClient()) {
  return { client, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) }
}
