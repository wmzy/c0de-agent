import { type Context, Hono } from 'hono'
import type { AuthManager } from '../auth-manager.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'

type AuthEnv = { Variables: { authManager: AuthManager } }

function requestSource(c: Context): string {
  const fwd = c.req.header('x-forwarded-for')
  if (fwd) {
    const first = fwd.split(',')[0]?.trim()
    if (first) return first
  }
  return 'local'
}

const PAIRING_NOT_FOUND_MESSAGE = '配对请求不存在或已过期'

function readPairingId(body: Record<string, unknown>): string {
  return typeof body.pairingId === 'string' ? body.pairingId : ''
}

function createAuthRoute(ctx: ServerContext): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>()

  app.use('*', async (c, next) => {
    if (!ctx.authManager) {
      return apiError(c, 400, 'AUTH_DISABLED', '认证未启用')
    }
    c.set('authManager', ctx.authManager)
    await next()
  })

  app.post('/register', async (c) => {
    const authManager = c.get('authManager')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body as { token?: unknown; deviceName?: unknown }
    if (typeof body.token !== 'string' || !body.token) {
      return apiError(c, 400, 'BAD_REQUEST', 'token is required')
    }
    const deviceName =
      typeof body.deviceName === 'string' && body.deviceName ? body.deviceName : '设备'
    const result = await authManager.registerFirstDevice(body.token, deviceName)
    if (!result.ok) {
      if (result.reason === 'ttl_expired') {
        return apiError(
          c,
          403,
          'BOOTSTRAP_EXPIRED',
          '注册链接已过期（超过安全窗口未使用）。请重启 c0de serve——无已注册设备时' +
            '重启会重新生成注册链接，打开启动日志中打印的新 URL 完成首次注册。',
        )
      }
      if (result.reason === 'devices_exist') {
        return apiError(
          c,
          403,
          'BOOTSTRAP_CONSUMED',
          'bootstrap token 已失效（已有设备注册）。请在新设备发起配对，由已授权设备审批。',
        )
      }
      if (result.reason === 'invalid_bootstrap') {
        return apiError(c, 403, 'BOOTSTRAP_INVALID', 'bootstrap token 无效。')
      }
      return apiError(c, 403, 'STATIC_TOKEN_MODE', '静态 token 模式不支持设备注册。')
    }
    return c.json({ deviceToken: result.deviceToken, deviceName })
  })

  app.post('/pairing/request', async (c) => {
    const authManager = c.get('authManager')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const deviceName = parsed.body.deviceName
    const result = authManager.requestPairing(
      typeof deviceName === 'string' && deviceName ? deviceName : '新设备',
      requestSource(c),
    )
    if (!result) {
      return apiError(c, 429, 'PAIRING_LIMIT', '待审批的配对请求过多，请稍后再试')
    }
    return c.json({
      ...result,
      hasAuthorizedDevices: authManager.listDevices().length > 0,
    })
  })

  app.get('/pairing/status', (c) => {
    const authManager = c.get('authManager')
    const pairingId = c.req.query('pairingId') ?? ''
    if (!pairingId) return apiError(c, 400, 'BAD_REQUEST', 'pairingId is required')
    const status = authManager.pairingStatus(pairingId)
    if (status.status === 'not_found') {
      return apiError(c, 404, 'PAIRING_NOT_FOUND', PAIRING_NOT_FOUND_MESSAGE)
    }
    return c.json(status)
  })

  app.get('/pairing', (c) => {
    return c.json({ pairings: c.get('authManager').listPairings() })
  })

  app.post('/pairing/approve', async (c) => {
    const authManager = c.get('authManager')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const pairingId = readPairingId(parsed.body)
    const code = typeof parsed.body.code === 'string' ? parsed.body.code : ''
    if (!pairingId) return apiError(c, 400, 'BAD_REQUEST', 'pairingId is required')
    if (!code) return apiError(c, 400, 'BAD_REQUEST', 'code is required')
    const result = authManager.approvePairing(pairingId, code)
    if (result === 'code_mismatch') {
      return apiError(
        c,
        400,
        'PAIRING_CODE_MISMATCH',
        '配对码不匹配：请核对新设备屏幕显示的 6 位配对码后重新输入',
      )
    }
    if (result === 'not_found' || result === 'expired') {
      return apiError(c, 404, 'PAIRING_NOT_FOUND', PAIRING_NOT_FOUND_MESSAGE)
    }
    if (result === 'already_handled') {
      return apiError(c, 409, 'PAIRING_ALREADY_HANDLED', '该配对请求已被处理')
    }
    return c.json({ ok: true })
  })

  app.post('/pairing/deny', async (c) => {
    const authManager = c.get('authManager')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const pairingId = readPairingId(parsed.body)
    if (!pairingId) return apiError(c, 400, 'BAD_REQUEST', 'pairingId is required')
    const ok = authManager.denyPairing(pairingId)
    if (!ok) return apiError(c, 404, 'PAIRING_NOT_FOUND', PAIRING_NOT_FOUND_MESSAGE)
    return c.json({ ok: true })
  })

  app.get('/devices', (c) => {
    return c.json({ devices: c.get('authManager').listDevices() })
  })

  app.delete('/devices/:id', async (c) => {
    const authManager = c.get('authManager')
    const ok = authManager.revokeDevice(c.req.param('id'))
    if (!ok) return apiError(c, 404, 'NOT_FOUND', 'Device not found')
    return c.json({ ok: true })
  })

  return app
}

export { createAuthRoute }
