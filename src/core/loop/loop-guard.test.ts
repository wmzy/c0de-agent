import { describe, expect, it } from 'vitest'
import type { ToolResult } from '../../shared/types/tool.js'
import { createLoopGuard, fingerprint } from './loop-guard.js'

const errorResult: ToolResult = { _tag: 'error', error: 'boom' }
const okResult: ToolResult = { _tag: 'success', output: 'ok' }

function turn(tool: string, input: unknown, result: ToolResult, id = 'tc') {
  return {
    toolCalls: [{ id, tool, input }],
    results: [{ id, result }],
  }
}

describe('loop guard', () => {
  it('canonicalizes args with recursively sorted keys', () => {
    expect(fingerprint('read', { b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      fingerprint('read', { a: [2, { c: 4, d: 3 }], b: 1 }),
    )
    expect(fingerprint('read', { a: 1 })).not.toBe(fingerprint('read', { a: 2 }))
  })

  it('steers after 5 identical error turns and stops 2 turns later', () => {
    const guard = createLoopGuard()
    for (let i = 0; i < 4; i++) {
      const failing = turn('read', { path: 'x' }, errorResult, `t${i}`)
      expect(guard.observe(failing.toolCalls, failing.results).action).toBe('none')
    }
    const fifth = turn('read', { path: 'x' }, errorResult, 't5')
    expect(guard.observe(fifth.toolCalls, fifth.results)).toMatchObject({ action: 'steer' })
    const sixth = turn('read', { path: 'x' }, errorResult, 't6')
    expect(guard.observe(sixth.toolCalls, sixth.results)).toEqual({ action: 'none' })
    const seventh = turn('read', { path: 'x' }, errorResult, 't7')
    expect(guard.observe(seventh.toolCalls, seventh.results)).toMatchObject({ action: 'stop' })
  })

  it('resets the streak when arguments change or a call succeeds', () => {
    const guard = createLoopGuard({ threshold: 2 })
    const a = turn('read', { path: 'a' }, errorResult, 't1')
    expect(guard.observe(a.toolCalls, a.results).action).toBe('none')
    const b = turn('read', { path: 'b' }, errorResult, 't2')
    expect(guard.observe(b.toolCalls, b.results).action).toBe('none')
    const a2 = turn('read', { path: 'a' }, errorResult, 't3')
    expect(guard.observe(a2.toolCalls, a2.results).action).toBe('none')
    const ok = turn('read', { path: 'a' }, okResult, 't4')
    expect(guard.observe(ok.toolCalls, ok.results).action).toBe('none')
    const a3 = turn('read', { path: 'a' }, errorResult, 't5')
    expect(guard.observe(a3.toolCalls, a3.results).action).toBe('none')
    const a4 = turn('read', { path: 'a' }, errorResult, 't6')
    expect(guard.observe(a4.toolCalls, a4.results).action).toBe('steer')
  })

  it('counts a repeated failing call once per turn among multiple tool calls', () => {
    const guard = createLoopGuard({ threshold: 2 })
    const multi = (i: number) => ({
      toolCalls: [
        { id: `a${i}`, tool: 'read', input: { path: 'missing' } },
        { id: `b${i}`, tool: 'grep', input: { pattern: 'x' } },
      ],
      results: [
        { id: `a${i}`, result: errorResult },
        { id: `b${i}`, result: okResult },
      ],
    })
    const first = multi(1)
    expect(guard.observe(first.toolCalls, first.results).action).toBe('none')
    const second = multi(2)
    expect(guard.observe(second.toolCalls, second.results).action).toBe('steer')
  })
})
