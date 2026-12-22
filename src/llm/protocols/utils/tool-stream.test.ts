import { describe, expect, it } from 'vitest'
import { isLLMError } from '../../schema/errors.js'
import { appendOrStart, empty, finishAll, parseToolInput } from './tool-stream.js'

describe('tool-stream appendOrStart', () => {
  it('starts a tool on first delta and emits start + delta', () => {
    const { state, events } = appendOrStart(empty(), {
      index: 0,
      id: 't1',
      name: 'echo',
      argumentsDelta: '{"x":',
    })
    expect(events).toEqual([
      { type: 'tool-input-start', id: 't1', name: 'echo' },
      { type: 'tool-input-delta', id: 't1', name: 'echo', text: '{"x":' },
    ])
    expect(state[0]?.input).toBe('{"x":')
  })

  it('appends to an existing tool without re-starting', () => {
    const started = appendOrStart(empty(), { index: 0, id: 't1', name: 'echo' })
    const { state, events } = appendOrStart(started.state, { index: 0, argumentsDelta: '1}' })
    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('tool-input-delta')
    expect(state[0]?.input).toBe('1}')
  })

  it('buffers argument fragments until id/name arrive, then flushes in order', () => {
    const first = appendOrStart(empty(), { index: 0, id: 'call-1', argumentsDelta: '{"a":' })
    expect(first.events).toHaveLength(0)
    expect(first.state[0]?.input).toBe('{"a":')
    expect(first.state[0]?.started).toBe(false)

    const second = appendOrStart(first.state, {
      index: 0,
      id: 'call-1',
      name: 'read_file',
      argumentsDelta: '1}',
    })
    expect(second.events).toEqual([
      { type: 'tool-input-start', id: 'call-1', name: 'read_file' },
      { type: 'tool-input-delta', id: 'call-1', name: 'read_file', text: '{"a":' },
      { type: 'tool-input-delta', id: 'call-1', name: 'read_file', text: '1}' },
    ])
    expect(second.state[0]?.input).toBe('{"a":1}')
    expect(second.state[0]?.started).toBe(true)

    const fin = finishAll(second.state)
    expect(fin.tools).toEqual([{ id: 'call-1', name: 'read_file', input: { a: 1 } }])
  })

  it('keeps placeholder without events when identity never arrives', () => {
    const missing = appendOrStart(empty(), { index: 0 })
    expect(missing.events).toHaveLength(0)
    expect(missing.state).toEqual({ 0: { id: '', name: '', input: '', started: false } })

    const emptyId = appendOrStart(empty(), { index: 0, id: '', name: '' })
    expect(emptyId.events).toHaveLength(0)
    expect(emptyId.state[0]?.started).toBe(false)

    const frag = appendOrStart(empty(), { index: 0, argumentsDelta: '{"x":1}' })
    expect(frag.events).toHaveLength(0)
    expect(frag.state[0]?.input).toBe('{"x":1}')
    const fin = finishAll(frag.state)
    expect(fin.events).toHaveLength(0)
    expect(fin.tools).toHaveLength(0)
  })

  it('does not emit delta for empty argument fragments', () => {
    const { state, events } = appendOrStart(empty(), {
      index: 0,
      id: 't1',
      name: 'echo',
      argumentsDelta: '',
    })
    expect(events).toEqual([{ type: 'tool-input-start', id: 't1', name: 'echo' }])
    expect(state[0]?.input).toBe('')
  })
})

describe('tool-stream finishAll', () => {
  it('parses and emits tool-call events', () => {
    const { state } = appendOrStart(empty(), { index: 0, id: 't1', name: 'echo' })
    const { events, tools } = finishAll(
      appendOrStart(state, { index: 0, argumentsDelta: '{"a":1}' }).state,
    )
    expect(tools).toEqual([{ id: 't1', name: 'echo', input: { a: 1 } }])
    expect(events.some((e) => e.type === 'tool-call')).toBe(true)
    expect(events.some((e) => e.type === 'tool-input-end')).toBe(true)
  })

  it('treats empty input as {}', () => {
    expect(parseToolInput('')).toEqual({})
  })

  it('throws on invalid JSON', () => {
    expect(() => parseToolInput('{bad')).toThrow()
  })

  it('isLLMError is true for invalid tool JSON', () => {
    try {
      parseToolInput('{bad')
      throw new Error('should not reach')
    } catch (e) {
      expect(isLLMError(e)).toBe(true)
    }
  })

  it('marks unparseable input with _parseError instead of throwing (truncated stream)', () => {
    const started = appendOrStart(empty(), {
      index: 0,
      id: 't1',
      name: 'grep',
      argumentsDelta: '{"pattern": "',
    })
    const { events, tools } = finishAll(started.state)
    expect(tools[0]?.input).toEqual({
      _parseError: expect.any(String),
      _raw: '{"pattern": "',
    })
    const parseErr =
      tools[0]?.input && typeof tools[0].input === 'object' && '_parseError' in tools[0].input
        ? (tools[0].input as { _parseError: string })._parseError
        : ''
    expect(parseErr).not.toBe('[object Object]')
    expect(parseErr.length).toBeGreaterThan(0)
    expect(events.some((e) => e.type === 'tool-call')).toBe(true)
    expect(events.some((e) => e.type === 'tool-input-end')).toBe(true)
  })
})
