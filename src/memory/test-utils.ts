import { testConfig } from '../core/test-utils.js'
import { createRegistry, type Registry, registerProvider } from '../llm/registry.js'
import type { Config } from '../shared/types/config.js'
import type { MemoryLlmCall, MemoryToolCallResult } from './llm-call.js'

function fakeRegistry(): Registry {
  const registry = createRegistry()
  registerProvider(registry, { name: 'test', baseURL: 'http://localhost:1', apiKey: 'k' })
  return registry
}

const SHARPSHOOTER_TEST_DEFAULTS = {
  intervalMinutes: 5,
  minPromptLength: 16,
  injectionTokenLimit: 15000,
  maxFileLines: 120,
}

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

function llmReturning(toolCalls: { name: string; arguments: unknown }[]): MemoryLlmCall {
  return async (): Promise<MemoryToolCallResult> => ({ toolCalls, finishReason: 'tool-calls' })
}

export { fakeConfig, fakeRegistry, llmReturning, SHARPSHOOTER_TEST_DEFAULTS }
