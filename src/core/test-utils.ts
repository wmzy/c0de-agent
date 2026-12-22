import type { Config } from '../shared/types/config.js'

function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    providers: [{ name: 'demo', protocol: 'openai', apiKey: 'k', baseURL: 'https://demo/v1' }],
    defaultProvider: 'demo',
    defaultModel: 'demo-model',
    roleRouting: {},
    fallback: { enabled: false, maxRetries: 0, retryDelay: 0, chains: {} },
    compaction: { enabled: false, threshold: 0.8, reserveTokens: 8000, keepRecentTokens: 4000 },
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
    theme: 'system',
    toolMetrics: { enabled: true, threshold: 0.8, minSamples: 5 },
    security: { authEnabled: false, allowedOrigins: [] },
    websearch: { provider: 'auto' },
    agents: { subagentConcurrency: 3 },
    permission: { defaultMode: 'default' },
    usage: { monthlyBudgetUsd: 0 },
    update: { enabled: false, intervalMs: 3_600_000, initialDelayMs: 10_000 },
    ...overrides,
  }
}

export { testConfig }
