import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskQuestion } from '../shared/types/ask.js'
import { createAskManager } from './ask-manager.js'

const questions: AskQuestion[] = [{ id: 'q1', label: 'Q1', type: 'text' }]

afterEach(() => {
  vi.useRealTimers()
})

describe('createAskManager', () => {
  it('notifies required, resolves answer, and settles', async () => {
    const manager = createAskManager()
    const onRequired = vi.fn()
    const onSettled = vi.fn()
    const pending = manager.request({
      sessionId: 's1',
      questions,
      onRequired,
      onSettled,
    })
    expect(onRequired).toHaveBeenCalledTimes(1)
    const active = manager.pendingForSession('s1')
    expect(active?.questions).toEqual(questions)
    expect(manager.answer(active?.askId ?? '', { q1: 'yes' })).toBe(true)
    await expect(pending).resolves.toEqual({ _tag: 'answered', answers: { q1: 'yes' } })
    expect(onSettled).toHaveBeenCalledWith(active)
    expect(manager.pendingForSession('s1')).toBeNull()
    expect(manager.size()).toBe(0)
  })

  it('returns cancelled after timeout', async () => {
    vi.useFakeTimers()
    const manager = createAskManager({ timeoutMs: 1000 })
    const pending = manager.request({ sessionId: 's1', questions })
    await vi.advanceTimersByTimeAsync(1000)
    await expect(pending).resolves.toEqual({ _tag: 'cancelled', reason: 'timeout' })
  })

  it('queues asks per session so only one is pending at a time', async () => {
    const manager = createAskManager()
    const seen: string[] = []
    const onRequired = (p: { askId: string }) => seen.push(p.askId)
    const first = manager.request({ sessionId: 's1', questions, onRequired })
    const second = manager.request({ sessionId: 's1', questions, onRequired })
    expect(seen).toHaveLength(1)
    const activeFirst = manager.pendingForSession('s1')
    expect(manager.answer(activeFirst?.askId ?? '', { q1: 'a' })).toBe(true)
    await expect(first).resolves.toEqual({ _tag: 'answered', answers: { q1: 'a' } })
    expect(seen).toHaveLength(2)
    expect(seen[1]).not.toBe(seen[0])
    const activeSecond = manager.pendingForSession('s1')
    expect(activeSecond?.askId).toBe(seen[1])
    expect(manager.answer(activeSecond?.askId ?? '', { q1: 'b' })).toBe(true)
    await expect(second).resolves.toEqual({ _tag: 'answered', answers: { q1: 'b' } })
  })

  it('rejects answers for unknown or queued asks', async () => {
    const manager = createAskManager()
    expect(manager.answer('nope', {})).toBe(false)
    const first = manager.request({ sessionId: 's1', questions })
    const second = manager.request({ sessionId: 's1', questions })
    const active = manager.pendingForSession('s1')
    expect(manager.answer(active?.askId ?? '', { q1: 'a' })).toBe(true)
    await first
    const next = manager.pendingForSession('s1')
    expect(next?.askId).not.toBe(active?.askId)
    expect(manager.answer(next?.askId ?? '', { q1: 'b' })).toBe(true)
    await second
  })

  it('cancels on abort and drops queued aborted asks without disturbing the active one', async () => {
    const manager = createAskManager()
    const controller = new AbortController()
    const first = manager.request({ sessionId: 's1', questions })
    const second = manager.request({ sessionId: 's1', questions, abort: controller.signal })
    const third = manager.request({ sessionId: 's1', questions })
    controller.abort()
    await expect(second).resolves.toEqual({ _tag: 'cancelled', reason: 'aborted' })
    expect(manager.pendingForSession('s1')?.askId).not.toBe(undefined)
    const active = manager.pendingForSession('s1')
    expect(manager.answer(active?.askId ?? '', { q1: 'a' })).toBe(true)
    await first
    const next = manager.pendingForSession('s1')
    expect(manager.answer(next?.askId ?? '', { q1: 'c' })).toBe(true)
    await expect(third).resolves.toEqual({ _tag: 'answered', answers: { q1: 'c' } })
  })

  it('aborts an active ask directly through its signal', async () => {
    const manager = createAskManager()
    const controller = new AbortController()
    const pending = manager.request({ sessionId: 's1', questions, abort: controller.signal })
    controller.abort()
    await expect(pending).resolves.toEqual({ _tag: 'cancelled', reason: 'aborted' })
    expect(manager.pendingForSession('s1')).toBeNull()
  })

  it('dispose cancels active and queued asks', async () => {
    const manager = createAskManager()
    const first = manager.request({ sessionId: 's1', questions })
    const second = manager.request({ sessionId: 's1', questions })
    manager.dispose()
    await expect(first).resolves.toEqual({ _tag: 'cancelled', reason: 'disposed' })
    await expect(second).resolves.toEqual({ _tag: 'cancelled', reason: 'disposed' })
    expect(manager.size()).toBe(0)
    expect(manager.pendingForSession('s1')).toBeNull()
  })
})
