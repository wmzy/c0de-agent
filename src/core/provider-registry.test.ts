import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveRoute } from '../llm/registry.js'
import type { Config } from '../shared/types/config.js'
import { DEFAULT_CONFIG } from './config.js'
import { buildRegistryFromConfig } from './provider-registry.js'
import { encryptSecret } from './secret.js'

function configWithProvider(apiKey: string): Config {
  return {
    ...DEFAULT_CONFIG,
    providers: [{ name: 'demo', protocol: 'openai', apiKey, baseURL: 'https://demo.example/v1' }],
  }
}

describe('buildRegistryFromConfig — 跨机密文兜底', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('本机可解密的 enc: apiKey 正常注册且解密透传', () => {
    const registry = buildRegistryFromConfig(configWithProvider(encryptSecret('sk-local')))
    const resolved = resolveRoute(registry, 'demo', 'demo-model')
    expect(resolved.route.auth.apiKey).toBe('sk-local')
  })

  it('无法解密的 enc: apiKey → 跳过该 provider 并告警，而非上抛击穿调用方', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const foreign = `enc:${Buffer.from(Array.from({ length: 48 }, (_, i) => i)).toString('base64')}`
    const registry = buildRegistryFromConfig(configWithProvider(foreign))
    expect(() => resolveRoute(registry, 'demo', 'demo-model')).toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('明文 apiKey（无前缀，向后兼容）照常注册', () => {
    const registry = buildRegistryFromConfig(configWithProvider('sk-plain'))
    expect(resolveRoute(registry, 'demo', 'demo-model').route.auth.apiKey).toBe('sk-plain')
  })
})

describe('buildRegistryFromConfig — apiKey 环境变量引用', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.C0DE_TEST_PROVIDER_KEY
    delete process.env.C0DE_TEST_MISSING_KEY
  })

  it('$ENV_NAME 引用解析为环境变量值', () => {
    process.env.C0DE_TEST_PROVIDER_KEY = 'sk-x'
    const registry = buildRegistryFromConfig(configWithProvider('$C0DE_TEST_PROVIDER_KEY'))
    expect(resolveRoute(registry, 'demo', 'demo-model').route.auth.apiKey).toBe('sk-x')
  })

  it('环境变量缺失时跳过该 provider 并告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = buildRegistryFromConfig(configWithProvider('$C0DE_TEST_MISSING_KEY'))
    expect(() => resolveRoute(registry, 'demo', 'demo-model')).toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('C0DE_TEST_MISSING_KEY')
  })
})

describe('buildRegistryFromConfig — protocol 选择', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('缺省 protocol 走 openai-compat，未知协议告警并跳过', () => {
    const config = {
      ...DEFAULT_CONFIG,
      providers: [
        {
          name: 'legacy',
          apiKey: 'sk-legacy',
          baseURL: 'https://legacy.example/v1',
        },
        {
          name: 'unsupported',
          protocol: 'anthropic',
          apiKey: 'sk-u',
          baseURL: 'https://u.example/v1',
        },
      ],
    } as unknown as Config
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = buildRegistryFromConfig(config)
    expect(resolveRoute(registry, 'legacy', 'm1').route.protocol).toBe('openai-compat')
    expect(() => resolveRoute(registry, 'unsupported', 'm1')).toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('未知协议')
  })
})

describe('buildRegistryFromConfig — 畸形条目读取侧自愈', () => {
  it('null 条目与 baseURL 非字符串条目被跳过，不抛错且不波及正常 provider', () => {
    const config = {
      ...configWithProvider('sk-plain'),
      providers: [
        null,
        { name: 'bad-url', protocol: 'openai', apiKey: 'k', baseURL: 42 },
        {
          name: 'demo',
          protocol: 'openai',
          apiKey: 'sk-plain',
          baseURL: 'https://demo.example/v1',
        },
      ],
    } as unknown as Config
    const registry = buildRegistryFromConfig(config)
    expect(resolveRoute(registry, 'demo', 'demo-model').route.auth.apiKey).toBe('sk-plain')
  })

  it('baseURL 缺失/空串的条目被跳过', () => {
    const config = {
      ...configWithProvider('sk-plain'),
      providers: [
        { name: 'no-url', protocol: 'openai', apiKey: 'k' },
        { name: 'empty-url', protocol: 'openai', apiKey: 'k', baseURL: '' },
      ],
    } as unknown as Config
    expect(() => buildRegistryFromConfig(config)).not.toThrow()
  })
})
