import { describe, expect, it } from 'vitest'
import { createHeadTailBuffer } from './output-buffer.js'

describe('createHeadTailBuffer', () => {
  it('returns small stream verbatim', () => {
    const buf = createHeadTailBuffer({ headBytes: 4, tailBytes: 4 })
    buf.append('ab')
    buf.append(Buffer.from('cd'))
    expect(buf.snapshot()).toEqual({
      text: 'abcd',
      truncated: false,
      totalBytes: 4,
      omittedBytes: 0,
    })
  })

  it('keeps head and tail without truncation while the stream fits both windows', () => {
    const buf = createHeadTailBuffer({ headBytes: 4, tailBytes: 4 })
    buf.append('abcd')
    buf.append('ef')
    expect(buf.snapshot()).toMatchObject({ text: 'abcdef', truncated: false, omittedBytes: 0 })
  })

  it('keeps first 4KB and last 4KB with wrap-around while preserving omitted count', () => {
    const buf = createHeadTailBuffer({ headBytes: 4, tailBytes: 4 })
    buf.append('abcde')
    buf.append('fghij')
    const snap = buf.snapshot()
    expect(snap.truncated).toBe(true)
    expect(snap.totalBytes).toBe(10)
    expect(snap.omittedBytes).toBe(2)
    expect(snap.text.startsWith('abcd')).toBe(true)
    expect(snap.text.endsWith('ghij')).toBe(true)
    expect(snap.text).toContain('[... 2 bytes of output omitted ...]')
  })

  it('handles chunks larger than the tail window', () => {
    const buf = createHeadTailBuffer({ headBytes: 2, tailBytes: 3 })
    buf.append('0123456789')
    const snap = buf.snapshot()
    expect(snap.text.startsWith('01')).toBe(true)
    expect(snap.text.endsWith('789')).toBe(true)
    expect(snap.omittedBytes).toBe(5)
  })
})
