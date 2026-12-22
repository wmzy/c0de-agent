import { Hono } from 'hono'
import type { AskAnswers } from '../../shared/types/ask.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'

function isAskAnswers(value: unknown): value is AskAnswers {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  for (const entry of Object.values(value)) {
    const valid =
      typeof entry === 'string' ||
      (Array.isArray(entry) && entry.every((item) => typeof item === 'string'))
    if (!valid) return false
  }
  return true
}

function createAskRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/:sessionId/pending', (c) => {
    const sessionId = c.req.param('sessionId')
    return c.json({ pending: ctx.askManager.pendingForSession(sessionId) })
  })

  app.post('/:askId/answer', async (c) => {
    const askId = c.req.param('askId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const answers = parsed.body.answers
    if (!isAskAnswers(answers)) {
      return apiError(c, 400, 'BAD_REQUEST', 'answers 必须是 string 或 string[] 的键值对')
    }
    if (!ctx.askManager.answer(askId, answers)) {
      return apiError(c, 404, 'ASK_NOT_FOUND', '该提问已超时、已处理或不存在')
    }
    return c.json({ ok: true })
  })

  return app
}

export type { AskAnswers }
export { createAskRoute, isAskAnswers }
