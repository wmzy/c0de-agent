import { describe, expect, it } from 'vitest'
import type { AskQuestion } from '../../shared/types/ask.js'
import { createAskManager } from '../ask-manager.js'
import type { ServerContext } from '../types.js'
import { createAskRoute, isAskAnswers } from './ask.js'

const questions: AskQuestion[] = [
  { id: 'mode', label: 'Mode', type: 'radio', options: ['fast', 'safe'] },
]

function setup() {
  const askManager = createAskManager()
  const ctx = { askManager } as unknown as ServerContext
  const app = createAskRoute(ctx)
  return { app, askManager }
}

describe('ask route', () => {
  it('GET /:sessionId/pending returns null when nothing is pending', async () => {
    const { app } = setup()
    const res = await app.request('/s1/pending')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pending: null })
  })

  it('GET /:sessionId/pending returns the active question and POST answer resolves it', async () => {
    const { app, askManager } = setup()
    const pending = askManager.request({ sessionId: 's1', questions })
    const pendingRes = await app.request('/s1/pending')
    const body = (await pendingRes.json()) as {
      pending: { askId: string; sessionId: string; questions: AskQuestion[] }
    }
    expect(body.pending.sessionId).toBe('s1')
    expect(body.pending.questions).toEqual(questions)

    const answerRes = await app.request(`/${body.pending.askId}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: { mode: 'fast' } }),
    })
    expect(answerRes.status).toBe(200)
    expect(await answerRes.json()).toEqual({ ok: true })
    await expect(pending).resolves.toEqual({
      _tag: 'answered',
      answers: { mode: 'fast' },
    })
  })

  it('POST answer rejects invalid payload and unknown askId', async () => {
    const { app } = setup()
    const bad = await app.request('/missing/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: { mode: 42 } }),
    })
    expect(bad.status).toBe(400)
    const notFound = await app.request('/missing/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: { mode: 'fast' } }),
    })
    expect(notFound.status).toBe(404)
  })

  it('isAskAnswers accepts strings and string arrays only', () => {
    expect(isAskAnswers({ a: 'x', b: ['y'] })).toBe(true)
    expect(isAskAnswers({ a: 1 })).toBe(false)
    expect(isAskAnswers({ a: ['y', 2] })).toBe(false)
    expect(isAskAnswers(null)).toBe(false)
    expect(isAskAnswers([])).toBe(false)
  })
})
