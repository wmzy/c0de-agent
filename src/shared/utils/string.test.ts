import { describe, expect, it } from 'vitest'
import { errorMessage, headChars, tailChars } from './string.js'

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('headChars', () => {
  it('returns full text when n >= length', () => {
    expect(headChars('ab😀c', 5)).toBe('ab😀c')
    expect(headChars('ab😀c', 99)).toBe('ab😀c')
  })

  it('returns empty for n <= 0', () => {
    expect(headChars('abc', 0)).toBe('')
    expect(headChars('abc', -1)).toBe('')
  })

  it('cuts at an exact boundary when it does not split a pair', () => {
    expect(headChars('ab😀cd', 4)).toBe('ab😀')
    expect(headChars('abcd', 2)).toBe('ab')
  })

  it('retracts the cut when it splits a surrogate pair', () => {
    expect(headChars('a😀b', 2)).toBe('a')
    expect(headChars('ab😀cd', 3)).toBe('ab')
    expect(LONE_SURROGATE_RE.test(headChars('a😀b', 2))).toBe(false)
  })
})

describe('errorMessage', () => {
  it('takes message from Error instances', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
  })

  it('stringifies non-Error throwables (字符串/数字/普通对象)', () => {
    expect(errorMessage('raw string')).toBe('raw string')
    expect(errorMessage(42)).toBe('42')
    expect(errorMessage({ a: 1 })).toBe('[object Object]')
    expect(errorMessage(null)).toBe('null')
  })
})

describe('tailChars', () => {
  it('returns full text when n >= length', () => {
    expect(tailChars('a😀bc', 5)).toBe('a😀bc')
    expect(tailChars('a😀bc', 99)).toBe('a😀bc')
  })

  it('returns empty for n <= 0', () => {
    expect(tailChars('abc', 0)).toBe('')
    expect(tailChars('abc', -1)).toBe('')
  })

  it('cuts at an exact boundary when it does not split a pair', () => {
    expect(tailChars('ab😀cd', 2)).toBe('cd')
    expect(tailChars('abcd', 2)).toBe('cd')
  })

  it('skips a leading lone low surrogate when the cut splits a pair', () => {
    expect(tailChars('a😀bc', 3)).toBe('bc')
    expect(LONE_SURROGATE_RE.test(tailChars('a😀bc', 3))).toBe(false)
    expect(tailChars('a😀bc', 2)).toBe('bc')
  })
})
