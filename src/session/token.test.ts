import { describe, expect, it } from 'vitest'
import type { MessageContent } from '../shared/types/message.js'
import { estimateMessageTokens, estimateTokens } from './token.js'

describe('estimateTokens', () => {
  it('returns 0 for empty string', () => {
    expect(estimateTokens('')).toBe(0)
  })

  it('estimates English text at ~4 chars/token', () => {
    expect(estimateTokens('hello world!')).toBe(3)
  })

  it('estimates CJK characters at ~2 tokens each', () => {
    expect(estimateTokens('你好世界')).toBe(8)
  })

  it('handles mixed CJK and ASCII', () => {
    expect(estimateTokens('你好ab')).toBe(5)
  })
})

describe('estimateMessageTokens', () => {
  it('sums tokens across content parts', () => {
    const content: MessageContent[] = [
      { _tag: 'text', text: 'hello' },
      { _tag: 'thinking', text: 'world' },
    ]
    expect(estimateMessageTokens(content)).toBe(4)
  })

  it('handles tool_call parts by stringifying input', () => {
    const content: MessageContent[] = [
      { _tag: 'tool_call', id: 't1', tool: 'read', input: { path: '/a.ts' } },
    ]
    expect(estimateMessageTokens(content)).toBeGreaterThan(0)
  })

  it('handles tool_result parts by stringifying output', () => {
    const content: MessageContent[] = [
      {
        _tag: 'tool_result',
        id: 't1',
        tool: 'read',
        output: { _tag: 'success', output: 'file content here' },
      },
    ]
    expect(estimateMessageTokens(content)).toBeGreaterThan(0)
  })

  it('counts image parts (provider charges ~1100 tokens per image)', () => {
    const content: MessageContent[] = [
      { _tag: 'image', mediaType: 'image/png', data: 'AAAA' },
      { _tag: 'image', mediaType: 'image/png', data: 'BBBB' },
    ]
    expect(estimateMessageTokens(content)).toBe(1100 * 2)
  })

  it('image-only message counts toward the estimate', () => {
    const content: MessageContent[] = [
      { _tag: 'text', text: 'describe this' },
      { _tag: 'image', mediaType: 'image/png', data: 'AAAA' },
    ]
    expect(estimateMessageTokens(content)).toBeGreaterThan(1100)
  })

  it('returns 0 for empty content', () => {
    expect(estimateMessageTokens([])).toBe(0)
  })

  it('tolerates tool_call parts with missing input (no crash, zero tokens)', () => {
    const content = [
      { _tag: 'tool_call', id: 't1', tool: 'view', input: undefined },
    ] as unknown as MessageContent[]
    expect(() => estimateMessageTokens(content)).not.toThrow()
    expect(estimateMessageTokens(content)).toBe(0)
  })

  it('tolerates tool_result parts with missing output (no crash, zero tokens)', () => {
    const content = [
      { _tag: 'tool_result', id: 't1', tool: 'read', output: undefined },
    ] as unknown as MessageContent[]
    expect(() => estimateMessageTokens(content)).not.toThrow()
    expect(estimateMessageTokens(content)).toBe(0)
  })
})
