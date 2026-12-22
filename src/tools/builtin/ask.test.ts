import { describe, expect, it, vi } from 'vitest'
import type { AskQuestion } from '../../shared/types/ask.js'
import type { ToolContext } from '../../shared/types/tool.js'
import { validateInput } from '../validate.js'
import { askTool } from './ask.js'

const questions: AskQuestion[] = [
  { id: 'fruit', label: 'Pick one', type: 'radio', options: ['apple', 'banana'], required: true },
]

function makeCtx(askUser?: ToolContext['askUser']): ToolContext {
  return {
    cwd: '/tmp',
    session: { id: 's1', cwd: '/tmp' },
    abort: new AbortController().signal,
    ...(askUser ? { askUser } : {}),
  }
}

describe('askTool', () => {
  it('declares auto permission and validates question schema', () => {
    expect(askTool.name).toBe('ask')
    expect(askTool.permission).toBe('auto')
    expect(validateInput(askTool.parameters, { questions }).valid).toBe(true)
    expect(validateInput(askTool.parameters, { questions: [] }).valid).toBe(false)
    expect(
      validateInput(askTool.parameters, {
        questions: [{ id: 'x', label: 'X', type: 'bogus' }],
      }).valid,
    ).toBe(false)
  })

  it('waits for askUser and returns answers as JSON', async () => {
    const askUser = vi.fn(async () => ({
      _tag: 'answered' as const,
      answers: { fruit: 'apple' },
    }))
    const res = await askTool.execute({ questions }, makeCtx(askUser))
    expect(askUser).toHaveBeenCalledWith(questions, expect.any(AbortSignal))
    expect(res).toEqual({
      _tag: 'success',
      output: JSON.stringify({ fruit: 'apple' }, null, 2),
    })
  })

  it('returns an error when the user does not answer in time', async () => {
    const askUser = vi.fn(async () => ({ _tag: 'cancelled' as const, reason: 'timeout' as const }))
    const res = await askTool.execute({ questions }, makeCtx(askUser))
    expect(res._tag).toBe('error')
    if (res._tag === 'error') expect(res.error).toContain('提问超时')
  })

  it('returns an error when askUser is unavailable', async () => {
    const res = await askTool.execute({ questions }, makeCtx())
    expect(res._tag).toBe('error')
    if (res._tag === 'error') expect(res.error).toContain('仅')
  })

  it('rejects choice questions without options and duplicate ids', async () => {
    const noOptions = await askTool.execute(
      { questions: [{ id: 'x', label: 'X', type: 'select' }] },
      makeCtx(vi.fn()),
    )
    expect(noOptions._tag).toBe('error')
    const dup = await askTool.execute(
      {
        questions: [
          { id: 'x', label: 'X', type: 'text' },
          { id: 'x', label: 'Y', type: 'text' },
        ],
      },
      makeCtx(vi.fn()),
    )
    expect(dup._tag).toBe('error')
    if (dup._tag === 'error') expect(dup.error).toContain('Duplicate')
  })
})
