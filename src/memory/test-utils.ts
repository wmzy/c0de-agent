// 记忆管线测试的共享夹具（提取 / 整合 / 后端三个测试文件共用）。
// 本文件不进产物（tsconfig.build.json 排除）。

import { testConfig } from '../core/test-utils.js'
import { createRegistry, type Registry, registerProvider } from '../llm/registry.js'
import type { Config } from '../shared/types/config.js'
import type { MemoryLlmCall, MemoryToolCallResult } from './llm-call.js'

/** 与 fakeConfig 的 provider（test）对应的 registry。 */
function fakeRegistry(): Registry {
  const registry = createRegistry()
  registerProvider(registry, { name: 'test', baseURL: 'http://localhost:1', apiKey: 'k' })
  return registry
}

/** sharpshooter 管线缺省参数（与生产默认值同值）。 */
const SHARPSHOOTER_TEST_DEFAULTS = {
  intervalMinutes: 5,
  minPromptLength: 16,
  injectionTokenLimit: 15000,
  maxFileLines: 120,
}

/** 开启 sharpshooter 记忆后端的配置。memory 为浅覆写：传 sharpshooter 即整块替换。 */
function fakeConfig(memory: Partial<NonNullable<Config['memory']>> = {}): Config {
  return testConfig({
    providers: [{ name: 'test', protocol: 'openai', apiKey: 'k', baseURL: 'http://localhost:1' }],
    defaultProvider: 'test',
    defaultModel: 'm1',
    memory: {
      backend: 'sharpshooter',
      sharpshooter: { ...SHARPSHOOTER_TEST_DEFAULTS },
      ...memory,
    },
  })
}

/** 恒返回给定工具调用的 LLM 桩（提取/整合的单发结果）。 */
function llmReturning(toolCalls: { name: string; arguments: unknown }[]): MemoryLlmCall {
  return async (): Promise<MemoryToolCallResult> => ({ toolCalls, finishReason: 'tool-calls' })
}

export { fakeConfig, fakeRegistry, llmReturning, SHARPSHOOTER_TEST_DEFAULTS }
