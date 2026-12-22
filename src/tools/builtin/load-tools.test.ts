import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../../shared/types/tool.js'
import { loadToolsTool } from './load-tools.js'

function ctxWith(loadToolSchemas?: ToolContext['loadToolSchemas']): ToolContext {
  return {
    cwd: '/tmp',
    session: { id: 's1', cwd: '/tmp' },
    abort: new AbortController().signal,
    ...(loadToolSchemas ? { loadToolSchemas } : {}),
  }
}

describe('loadToolsTool', () => {
  it('declares auto permission', () => {
    expect(loadToolsTool.name).toBe('load_tools')
    expect(loadToolsTool.permission).toBe('auto')
  })

  it('loads requested discoverable tool schemas', async () => {
    const loadToolSchemas = vi.fn(async () => ({
      loaded: ['websearch'],
      alreadyResident: ['read'],
      unknown: [],
    }))
    const result = await loadToolsTool.execute(
      { names: ['websearch', 'read'] },
      ctxWith(loadToolSchemas),
    )
    expect(loadToolSchemas).toHaveBeenCalledWith(['websearch', 'read'])
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('"loaded"')
      expect(result.output).toContain('websearch')
    }
  })

  it('rejects empty or unknown-only name lists and missing runtime hook', async () => {
    const empty = await loadToolsTool.execute({ names: ['  '] }, ctxWith(vi.fn()))
    expect(empty._tag).toBe('error')
    const unknown = await loadToolsTool.execute(
      { names: ['nope'] },
      ctxWith(async () => ({ loaded: [], alreadyResident: [], unknown: ['nope'] })),
    )
    expect(unknown._tag).toBe('error')
    if (unknown._tag === 'error') expect(unknown.error).toContain('nope')
    const unavailable = await loadToolsTool.execute({ names: ['websearch'] }, ctxWith())
    expect(unavailable._tag).toBe('error')
  })
})
