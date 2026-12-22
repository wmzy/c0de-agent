import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFetch } from './fetch.js'

const ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] as const

beforeEach(() => {
  for (const k of ENV_KEYS) vi.stubEnv(k, '')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('createFetch', () => {
  it('returns global fetch when no proxy env is set', () => {
    expect(createFetch()).toBe(fetch)
  })

  it('constructs a ProxyAgent-wrapped fetch when HTTPS_PROXY is set', () => {
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7890')
    const f = createFetch()
    expect(f).not.toBe(fetch)
    expect(typeof f).toBe('function')
  })

  it('honors lowercase https_proxy variant', () => {
    vi.stubEnv('https_proxy', 'http://127.0.0.1:7890')
    expect(createFetch()).not.toBe(fetch)
  })

  it('honors HTTP_PROXY fallback', () => {
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:7890')
    expect(createFetch()).not.toBe(fetch)
  })
})
