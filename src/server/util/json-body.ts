import type { Context } from 'hono'
import { apiError } from '../middleware/error.js'

export type JsonObjectResult =
  { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }

export async function readJsonObject(c: Context): Promise<JsonObjectResult> {
  const raw = await c.req.text().catch(() => '')
  if (raw.trim().length === 0) return { ok: true, body: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, response: apiError(c, 400, 'BAD_REQUEST', '请求体必须是合法 JSON') }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, response: apiError(c, 400, 'BAD_REQUEST', '请求体必须是 JSON 对象') }
  }
  return { ok: true, body: parsed as Record<string, unknown> }
}
