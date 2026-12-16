// 非 web 测试的共用夹具。本文件不进产物（tsconfig.build.json 排除）。
//
// testConfig：测试基线配置。Config 没有部分形态，每个用例都要凑齐全部必填键——
// 此前 8 个测试文件各手抄一份 22 行字面量，新增必填键要改 8 处、漏一处即类型
// 错误。基线把「会自己动」的开关全部关闭（压缩、回退重试、自动更新、认证、
// 记忆、顾问、辅助），测试只观察被测行为本身；与 DEFAULT_CONFIG 的差别就在
// 这些开关（生产默认值是开启的，不能直接拿来当基线）。覆写是浅合并：要改
// 某个嵌套块就整块传入。

import type { Config } from '../shared/types/config.js'

function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    providers: [{ name: 'demo', protocol: 'openai', apiKey: 'k', baseURL: 'https://demo/v1' }],
    defaultProvider: 'demo',
    defaultModel: 'demo-model',
    roleRouting: {},
    fallback: { enabled: false, maxRetries: 0, retryDelay: 0 },
    compaction: { enabled: false, threshold: 0.8, reserveTokens: 8000, keepRecentTokens: 4000 },
    tools: { enabled: ['*'], disabled: [] },
    plugins: { enabled: [] },
    mcpServers: [],
    slashCommands: { enabled: ['*'] },
    contextFiles: { enabled: true, extra: [] },
    magicKeywords: { enabled: true, ultrathink: true, orchestrate: true, workflow: true },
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
