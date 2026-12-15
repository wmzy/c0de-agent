import { describe, expect, it } from 'vitest'
import { model } from './options.js'

describe('schema/options Model', () => {
  it('builds a model with branded ids', () => {
    const m = model('gpt-4o', 'openai', { context: 128000, output: 16384 })
    expect(m.id).toBe('gpt-4o')
    expect(m.provider).toBe('openai')
    expect(m.limits?.context).toBe(128000)
  })
})
