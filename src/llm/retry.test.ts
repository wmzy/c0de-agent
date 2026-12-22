import { describe, expect, it } from 'vitest'
import { delay, retryable, withRetry } from './retry.js'
import { isLLMError, llmError } from './schema/errors.js'

const rateLimitError = (headers?: Record<string, string>) =>
  llmError('LLM', 'stream', {
    _tag: 'RateLimit',
    message: 'slow down',
    retryAfterMs: 100,
    http: headers
      ? {
          request: { method: 'POST', url: 'x', headers: {} },
          response: { status: 429, headers },
        }
      : undefined,
  })

const overflowError = () =>
  llmError('LLM', 'stream', {
    _tag: 'InvalidRequest',
    message: 'too long',
    classification: 'context-overflow',
  })

const transportError = (kind = 'network') =>
  llmError('ProviderShared', 'request', {
    _tag: 'Transport',
    message: 'connection reset',
    kind,
    url: 'https://example.test/chat',
  })

const noJitter = () => 1

describe('retry delay', () => {
  it('uses exponential backoff without headers', () => {
    expect(delay(1, undefined, undefined, noJitter)).toBe(2_000)
    expect(delay(2, undefined, undefined, noJitter)).toBe(4_000)
    expect(delay(3, undefined, undefined, noJitter)).toBe(8_000)
  })

  it('applies jitter within [0.75, 1.0] to exponential backoff only', () => {
    expect(delay(1, undefined, undefined, () => 0)).toBe(1_500)
    expect(delay(1, undefined, undefined, () => 0.5)).toBe(1_750)
    expect(delay(1, undefined, undefined, () => 1)).toBe(2_000)
    expect(delay(1, rateLimitError({ 'retry-after-ms': '750' }), undefined, () => 0)).toBe(750)
    expect(delay(1, rateLimitError({ 'retry-after': '3' }), undefined, () => 0)).toBe(3_000)
  })

  it('caps at RETRY_MAX_DELAY_NO_HEADERS (30s) without headers', () => {
    expect(delay(10, undefined, undefined, noJitter)).toBe(30_000)
  })

  it('honors retry-after-ms header', () => {
    expect(delay(1, rateLimitError({ 'retry-after-ms': '750' }))).toBe(750)
  })

  it('honors retry-after seconds header', () => {
    expect(delay(1, rateLimitError({ 'retry-after': '3' }))).toBe(3_000)
  })

  it('falls back to exponential when header unparseable', () => {
    expect(delay(1, rateLimitError({ 'retry-after': 'not-a-date' }), undefined, noJitter)).toBe(
      2_000,
    )
  })

  it('honors retry-after as an HTTP date in the future', () => {
    const future = new Date(Date.now() + 5000).toUTCString()
    const result = delay(1, rateLimitError({ 'retry-after': future }))
    expect(result).toBeGreaterThan(4_000)
    expect(result).toBeLessThanOrEqual(5_000)
  })

  it('falls back to exponential when retry-after HTTP date is in the past', () => {
    const past = new Date(Date.now() - 10_000).toUTCString()
    expect(delay(1, rateLimitError({ 'retry-after': past }), undefined, noJitter)).toBe(2_000)
  })

  it('rejects non-finite retry-after values instead of stalling ~24.8 days', () => {
    expect(delay(1, rateLimitError({ 'retry-after-ms': '1e999' }), undefined, noJitter)).toBe(2_000)
    expect(delay(1, rateLimitError({ 'retry-after': '1e999' }), undefined, noJitter)).toBe(2_000)
  })

  it('rejects non-positive retry-after values', () => {
    expect(delay(1, rateLimitError({ 'retry-after-ms': '-5' }), undefined, noJitter)).toBe(2_000)
    expect(delay(1, rateLimitError({ 'retry-after': '0' }), undefined, noJitter)).toBe(2_000)
  })

  it('caps backoff at 30s even when headers exist without retry-after', () => {
    expect(delay(10, rateLimitError({ 'x-request-id': 'abc' }), undefined, noJitter)).toBe(30_000)
  })
})

describe('retry retryable', () => {
  it('marks RateLimit as retryable', () => {
    expect(retryable(rateLimitError())).toBeDefined()
  })

  it('rejects context overflow', () => {
    expect(retryable(overflowError())).toBeUndefined()
  })

  it('rejects non-LLMError', () => {
    expect(retryable(new Error('x'))).toBeUndefined()
  })

  it('marks a transient Transport error as retryable', () => {
    expect(retryable(transportError('network'))).toBeDefined()
    expect(retryable(transportError('timeout'))).toBeDefined()
  })

  it('rejects a mid-stream Transport error', () => {
    expect(retryable(transportError('stream_interrupted'))).toBeUndefined()
  })
})

describe('retry withRetry Transport', () => {
  it('retries a transient Transport (network) error then succeeds', async () => {
    let calls = 0
    const result = await withRetry(
      async () => {
        calls += 1
        if (calls < 3) throw transportError('network')
        return 'ok'
      },
      { maxRetries: 5, sleep: async () => {} },
    )
    expect(result).toBe('ok')
    expect(calls).toBe(3)
  })

  it('does not retry a mid-stream Transport disconnect', async () => {
    let calls = 0
    await expect(
      withRetry(
        async () => {
          calls += 1
          throw transportError('stream_interrupted')
        },
        { maxRetries: 5, sleep: async () => {} },
      ),
    ).rejects.toBeDefined()
    expect(calls).toBe(1)
  })

  it('caps at 3 total attempts even when the caller allows more, throwing the last error', async () => {
    let calls = 0
    const attempts: number[] = []
    const delays: number[] = []
    const thrown = await withRetry(
      async () => {
        calls += 1
        throw transportError('network')
      },
      {
        maxRetries: 5,
        sleep: async () => {},
        random: noJitter,
        onRetry: (i) => {
          attempts.push(i.attempt)
          delays.push(i.delayMs)
        },
      },
    ).catch((e) => e)
    expect(isLLMError(thrown)).toBe(true)
    if (isLLMError(thrown)) expect(thrown.reason._tag).toBe('Transport')
    expect(calls).toBe(3)
    expect(attempts).toEqual([1, 2])
    expect(delays).toEqual([2_000, 4_000])
  })

  it('passes the injected random into backoff delay', async () => {
    const delays: number[] = []
    await expect(
      withRetry(
        async () => {
          throw transportError('network')
        },
        {
          maxRetries: 1,
          initialDelayMs: 2_000,
          sleep: async (ms) => {
            delays.push(ms)
          },
          random: () => 0,
        },
      ),
    ).rejects.toBeDefined()
    expect(delays).toEqual([1_500])
  })

  it('does not let the Transport cap leak into RateLimit (no regression)', async () => {
    let calls = 0
    await expect(
      withRetry(
        async () => {
          calls += 1
          throw rateLimitError()
        },
        { maxRetries: 4, sleep: async () => {} },
      ),
    ).rejects.toBeDefined()
    expect(calls).toBe(5)
  })
})

describe('retry withRetry', () => {
  it('retries a retryable error then succeeds', async () => {
    let calls = 0
    const result = await withRetry(
      async () => {
        calls += 1
        if (calls < 3) throw rateLimitError()
        return 'ok'
      },
      { maxRetries: 5, sleep: async () => {} },
    )
    expect(result).toBe('ok')
    expect(calls).toBe(3)
  })

  it('does not retry non-retryable errors', async () => {
    let calls = 0
    await expect(
      withRetry(
        async () => {
          calls += 1
          throw overflowError()
        },
        { maxRetries: 5, sleep: async () => {} },
      ),
    ).rejects.toBeDefined()
    expect(calls).toBe(1)
  })

  it('gives up after maxRetries', async () => {
    let calls = 0
    const attempts: number[] = []
    await expect(
      withRetry(
        async () => {
          calls += 1
          throw rateLimitError()
        },
        { maxRetries: 2, sleep: async () => {}, onRetry: (i) => attempts.push(i.attempt) },
      ),
    ).rejects.toBeDefined()
    expect(calls).toBe(3)
    expect(attempts).toEqual([1, 2])
  })
})
