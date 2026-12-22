import { describe, expect, it, vi } from 'vitest'
import type { JSONSchema } from '../../shared/types/base.js'
import type { ToolContext } from '../../shared/types/tool.js'
import { createYieldTool, yieldTool } from './yield.js'

function ctxWith(collectYield?: ToolContext['collectYield']): ToolContext {
  return {
    cwd: '/tmp',
    session: { id: 'child', cwd: '/tmp' },
    abort: new AbortController().signal,
    ...(collectYield ? { collectYield } : {}),
  }
}

describe('yieldTool', () => {
  it('工具定义正确', () => {
    expect(yieldTool.name).toBe('yield')
    expect(yieldTool.permission).toBe('auto')
    expect(yieldTool.parameters.required).toContain('data')
  })

  it('调用 collectYield 收集 data 并返回 success', async () => {
    const collectYield = vi.fn()
    const result = await yieldTool.execute({ data: { summary: 'done' } }, ctxWith(collectYield))
    expect(collectYield).toHaveBeenCalledWith({ summary: 'done' })
    expect(result._tag).toBe('success')
  })

  it('支持 type/status/error 字段', async () => {
    const collectYield = vi.fn()
    await yieldTool.execute(
      { data: {}, type: 'section1', status: 'success' },
      ctxWith(collectYield),
    )
    expect(collectYield).toHaveBeenCalledWith({})
  })

  it('blocked 时携带 error 字段', async () => {
    const collectYield = vi.fn()
    const result = await yieldTool.execute(
      { data: {}, status: 'aborted', error: 'tried everything' },
      ctxWith(collectYield),
    )
    expect(result._tag).toBe('success')
    expect(collectYield).toHaveBeenCalledOnce()
  })
})

describe('createYieldTool(outputSchema)', () => {
  const schema: JSONSchema = {
    type: 'object',
    properties: { files: { type: 'array', items: { type: 'string' } } },
    required: ['files'],
  }

  it('exposes the outputSchema as the data parameter and mentions it in description', () => {
    const tool = createYieldTool(schema)
    expect(tool.parameters.properties?.data).toEqual(schema)
    expect(tool.description).toContain('JSON schema')
    expect(tool.description).toContain('"files"')
  })

  it('returns a retryable tool error on invalid data, then accepts fixed data', async () => {
    const tool = createYieldTool(schema)
    const collectYield = vi.fn()
    const bad = await tool.execute({ data: { files: 'not-array' } }, ctxWith(collectYield))
    expect(bad._tag).toBe('error')
    if (bad._tag === 'error') {
      expect(bad.error).toContain('outputSchema')
      expect(bad.error).toContain('retry 1/3')
    }
    expect(collectYield).not.toHaveBeenCalled()
    const good = await tool.execute({ data: { files: ['src/a.ts'] } }, ctxWith(collectYield))
    expect(good._tag).toBe('success')
    expect(collectYield).toHaveBeenCalledWith({ files: ['src/a.ts'] })
  })

  it('stops offering retries after 3 failed schema attempts', async () => {
    const tool = createYieldTool(schema)
    const collectYield = vi.fn()
    for (let i = 0; i < 3; i++) {
      const res = await tool.execute({ data: {} }, ctxWith(collectYield))
      expect(res._tag).toBe('error')
    }
    const fourth = await tool.execute({ data: {} }, ctxWith(collectYield))
    expect(fourth._tag).toBe('error')
    if (fourth._tag === 'error') expect(fourth.error).toContain('after 3 retries')
    expect(collectYield).not.toHaveBeenCalled()
  })
})
