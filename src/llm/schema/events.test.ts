import { describe, expect, it } from 'vitest'
import { usageFrom, visibleOutputTokens } from './events.js'

describe('schema/events Usage', () => {
  it('falls back to input+output for totalTokens', () => {
    const u = usageFrom({ inputTokens: 100, outputTokens: 50 })
    expect(u.totalTokens).toBe(150)
  })

  it('keeps provider-reported total when present', () => {
    const u = usageFrom({ inputTokens: 10, outputTokens: 5, totalTokens: 999 })
    expect(u.totalTokens).toBe(999)
  })

  it('visibleOutputTokens subtracts reasoning from output', () => {
    expect(visibleOutputTokens(usageFrom({ outputTokens: 100, reasoningTokens: 30 }))).toBe(70)
  })

  it('visibleOutputTokens never goes negative', () => {
    expect(visibleOutputTokens(usageFrom({ outputTokens: 10, reasoningTokens: 99 }))).toBe(0)
  })
})
