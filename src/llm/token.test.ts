import { describe, expect, it } from 'vitest'
import { estimateTokens } from './token.js'

describe('token estimateTokens', () => {
  it('returns 0 for empty string', () => {
    expect(estimateTokens('')).toBe(0)
  })

  it('estimates ~4 chars per token', () => {
    expect(estimateTokens('hello world!')).toBe(3)
  })

  it('rounds up', () => {
    expect(estimateTokens('abcde')).toBe(2)
  })

  it('estimates CJK characters at ~2 tokens each', () => {
    expect(estimateTokens('你好世界')).toBe(8)
  })

  it('handles mixed CJK and ASCII', () => {
    expect(estimateTokens('你好ab')).toBe(5)
  })
})
