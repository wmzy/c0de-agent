import { describe, expect, it } from 'vitest'
import { costUsdForCall, type ModelCatalog, resolveModelCatalogEntry } from './model-catalog.js'

const testCatalog: ModelCatalog = {
  openai: {
    models: {
      'gpt-4o': { contextWindow: 128000, inputPricePerMTok: 2.5, outputPricePerMTok: 10 },
      'gpt-4o-2024-11-20': {
        contextWindow: 128000,
        inputPricePerMTok: 2.5,
        outputPricePerMTok: 10,
      },
      'vision-model': {
        contextWindow: 200000,
        maxOutput: 16384,
        supportsVision: true,
        supportsThinking: true,
        supportsTools: false,
        inputPricePerMTok: 1,
        outputPricePerMTok: 2,
        cacheReadPricePerMTok: 0.25,
        cacheWritePricePerMTok: 1.25,
      },
    },
  },
  anthropic: {
    models: {
      'claude-sonnet-4-5': { contextWindow: 200000, inputPricePerMTok: 3, outputPricePerMTok: 15 },
    },
  },
  openrouter: {
    models: {
      'anthropic/claude-sonnet-4-5': { inputPricePerMTok: 3, outputPricePerMTok: 15 },
    },
  },
  'amazon-bedrock': {
    models: {
      'anthropic.claude-sonnet-4-5-20250929-v2:0': {
        contextWindow: 200000,
        inputPricePerMTok: 3,
        outputPricePerMTok: 15,
      },
    },
  },
  'free-provider': {
    models: {
      'free-model': { contextWindow: 32000, inputPricePerMTok: 0, outputPricePerMTok: 0 },
    },
  },
}

const resolve = (providerId: string | undefined, modelId: string, baseURL?: string) =>
  resolveModelCatalogEntry({ providerId, baseURL }, modelId, testCatalog)

describe('resolveModelCatalogEntry provider matching', () => {
  it('resolves via explicit provider id', () => {
    expect(resolve('openai', 'gpt-4o')).toEqual({
      contextWindow: 128000,
      inputPricePerMTok: 2.5,
      outputPricePerMTok: 10,
    })
  })

  it('normalizes provider id case and surrounding whitespace', () => {
    expect(resolve('  OpenAI ', 'gpt-4o')).toEqual(resolve('openai', 'gpt-4o'))
  })

  it('resolves via baseURL host alias (host only, path ignored)', () => {
    const viaHost = resolve(undefined, 'gpt-4o', 'https://api.openai.com/v1')
    expect(viaHost).toEqual(resolve('openai', 'gpt-4o'))
  })

  it('prefers the explicit provider id over the baseURL host', () => {
    expect(resolve('anthropic', 'gpt-4o', 'https://api.openai.com/v1')).toBeNull()
  })

  it('resolves regional cloud endpoints via host suffix rules', () => {
    const bedrock = resolve(
      undefined,
      'anthropic.claude-sonnet-4-5-20250929-v2:0',
      'https://bedrock-runtime.us-west-2.amazonaws.com',
    )
    expect(bedrock).not.toBeNull()
  })

  it('returns null for unknown hosts, invalid baseURLs and unknown providers', () => {
    expect(resolve(undefined, 'gpt-4o', 'https://gateway.example.com/v1')).toBeNull()
    expect(resolve(undefined, 'gpt-4o', 'not a url')).toBeNull()
    expect(resolve('unknown-provider', 'gpt-4o')).toBeNull()
  })

  it('falls back to the host alias when the provider id misses', () => {
    expect(resolve('typo-provider', 'gpt-4o', 'https://api.openai.com/v1')).toEqual(
      resolve('openai', 'gpt-4o'),
    )
  })
})

describe('resolveModelCatalogEntry model matching', () => {
  it('matches exact ids', () => {
    expect(resolve('anthropic', 'claude-sonnet-4-5')?.inputPricePerMTok).toBe(3)
  })

  it('matches case-insensitively', () => {
    expect(resolve('openai', 'GPT-4O')?.outputPricePerMTok).toBe(10)
  })

  it('strips vendor prefixes (openrouter-style ids)', () => {
    expect(resolve('openrouter', 'anthropic/claude-sonnet-4-5')?.inputPricePerMTok).toBe(3)
    expect(resolve('anthropic', 'anthropic/claude-sonnet-4-5')?.inputPricePerMTok).toBe(3)
  })

  it('strips trailing date suffixes (YYYYMMDD and YYYY-MM-DD)', () => {
    expect(resolve('anthropic', 'claude-sonnet-4-5-20250929')?.inputPricePerMTok).toBe(3)
    expect(resolve('openai', 'gpt-4o-2024-11-20')?.inputPricePerMTok).toBe(2.5)
  })

  it('returns null when nothing matches — never guesses a price', () => {
    expect(resolve('openai', 'totally-unknown-model')).toBeNull()
    expect(resolve('anthropic', 'claude-sonnet-4-5/v2')).toBeNull()
  })

  it('passes capability and cache-price fields through from catalog entries', () => {
    expect(resolve('openai', 'vision-model')).toEqual({
      contextWindow: 200000,
      maxOutput: 16384,
      supportsVision: true,
      supportsThinking: true,
      supportsTools: false,
      inputPricePerMTok: 1,
      outputPricePerMTok: 2,
      cacheReadPricePerMTok: 0.25,
      cacheWritePricePerMTok: 1.25,
    })
  })
})

describe('gen-models toEntry normalization', () => {
  const loadGenerator = async () => {
    const url = new URL('../../scripts/gen-models.mjs', import.meta.url).href
    return (await import(url)) as {
      toEntry: (raw: unknown) => Record<string, unknown> | undefined
    }
  }

  it('maps models.dev fields into catalog capabilities', async () => {
    const { toEntry } = await loadGenerator()
    expect(
      toEntry({
        limit: { context: 200000, output: 16384 },
        attachment: true,
        reasoning: true,
        tool_call: false,
        cost: { input: 1, output: 2, cache_read: 0.25, cache_write: 1.25 },
      }),
    ).toEqual({
      contextWindow: 200000,
      maxOutput: 16384,
      supportsVision: true,
      supportsThinking: true,
      supportsTools: false,
      inputPricePerMTok: 1,
      outputPricePerMTok: 2,
      cacheReadPricePerMTok: 0.25,
      cacheWritePricePerMTok: 1.25,
    })
  })

  it('maps omp catalog fields into catalog capabilities', async () => {
    const { toEntry } = await loadGenerator()
    expect(
      toEntry({
        contextWindow: 128000,
        maxTokens: 8192,
        input: ['text', 'image'],
        reasoning: false,
        cost: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 0 },
      }),
    ).toEqual({
      contextWindow: 128000,
      maxOutput: 8192,
      supportsVision: true,
      inputPricePerMTok: 2,
      outputPricePerMTok: 8,
      cacheReadPricePerMTok: 0.5,
      cacheWritePricePerMTok: 0,
    })
    expect(toEntry({ limit: { context: 1000 } })).toEqual({ contextWindow: 1000 })
    expect(toEntry(null)).toBeUndefined()
  })

  it('bundled catalog exposes capability fields for catalog models', () => {
    const entry = resolveModelCatalogEntry({ providerId: 'openai' }, 'gpt-4o')
    expect(entry?.maxOutput).toBeGreaterThan(0)
    expect(entry?.supportsVision).toBe(true)
    expect(entry?.cacheReadPricePerMTok).toBeGreaterThanOrEqual(0)
  })
})

describe('costUsdForCall precedence', () => {
  it('user-configured prices win over the catalog', () => {
    const cost = costUsdForCall(
      { providerId: 'openai' },
      'gpt-4o',
      { costPer1kInput: 0.002, costPer1kOutput: 0.008 },
      { inputTokens: 1000, outputTokens: 1000 },
      testCatalog,
    )
    expect(cost).toBeCloseTo(0.01, 10)
  })

  it('falls back to catalog prices ($/1M) when configured prices are unset', () => {
    const cost = costUsdForCall(
      { providerId: 'openai' },
      'gpt-4o',
      { costPer1kInput: 0, costPer1kOutput: 0 },
      { inputTokens: 1_000_000, outputTokens: 500_000 },
      testCatalog,
    )
    expect(cost).toBeCloseTo(2.5 + 5, 10)
  })

  it('returns null when neither source knows a price', () => {
    expect(
      costUsdForCall(
        { providerId: 'openai' },
        'unknown-model',
        { costPer1kInput: 0, costPer1kOutput: 0 },
        { inputTokens: 1000, outputTokens: 1000 },
        testCatalog,
      ),
    ).toBeNull()
  })

  it('treats an explicit 0/0 catalog entry as known-free ($0, not unknown)', () => {
    const cost = costUsdForCall(
      { providerId: 'free-provider' },
      'free-model',
      { costPer1kInput: 0, costPer1kOutput: 0 },
      { inputTokens: 12345, outputTokens: 6789 },
      testCatalog,
    )
    expect(cost).toBe(0)
  })

  it('returns null for context-only entries (no price data)', () => {
    const contextOnly: ModelCatalog = {
      openai: { models: { 'gpt-x': { contextWindow: 128000 } } },
    }
    expect(
      costUsdForCall(
        { providerId: 'openai' },
        'gpt-x',
        { costPer1kInput: 0, costPer1kOutput: 0 },
        { inputTokens: 1000, outputTokens: 1000 },
        contextOnly,
      ),
    ).toBeNull()
  })

  it('bills cached input tokens at the catalog cache-read price and the rest at input price', () => {
    const cacheCatalog: ModelCatalog = {
      openai: {
        models: {
          'cached-model': {
            inputPricePerMTok: 2,
            cacheReadPricePerMTok: 0.5,
            outputPricePerMTok: 10,
          },
        },
      },
    }
    const cost = costUsdForCall(
      { providerId: 'openai' },
      'cached-model',
      { costPer1kInput: 0, costPer1kOutput: 0 },
      { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 100 },
      cacheCatalog,
    )
    expect(cost).toBeCloseTo((200 * 2 + 800 * 0.5 + 100 * 10) / 1_000_000, 12)
  })

  it('falls back to the input price for cached tokens when no cache-read price exists', () => {
    const noCachePrice: ModelCatalog = {
      openai: { models: { 'plain-model': { inputPricePerMTok: 2, outputPricePerMTok: 10 } } },
    }
    const cost = costUsdForCall(
      { providerId: 'openai' },
      'plain-model',
      { costPer1kInput: 0, costPer1kOutput: 0 },
      { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 100 },
      noCachePrice,
    )
    expect(cost).toBeCloseTo((1000 * 2 + 100 * 10) / 1_000_000, 12)
  })

  it('prefers configured cacheReadCostPer1kInput over catalog cache-read price', () => {
    const cacheCatalog: ModelCatalog = {
      openai: {
        models: {
          'cached-model': {
            inputPricePerMTok: 2,
            cacheReadPricePerMTok: 0.5,
            outputPricePerMTok: 10,
          },
        },
      },
    }
    const cost = costUsdForCall(
      { providerId: 'openai' },
      'cached-model',
      { costPer1kInput: 0.002, costPer1kOutput: 0.008, cacheReadCostPer1kInput: 0.0005 },
      { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 100 },
      cacheCatalog,
    )
    expect(cost).toBeCloseTo(
      (200 / 1000) * 0.002 + (800 / 1000) * 0.0005 + (100 / 1000) * 0.008,
      12,
    )
  })
})
