import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { cliTokenAllowedPath } from '../cli-token.js'
import { createAuthMiddleware } from './auth.js'

function appWith(token: string | undefined) {
  const app = new Hono()
  app.use('/api/*', createAuthMiddleware(token))
  app.get('/api/x', (c) => c.json({ ok: true }))
  app.get('/public', (c) => c.json({ ok: true }))
  return app
}

describe('createAuthMiddleware', () => {
  it('未配置 token → 放行（本地开发）', async () => {
    const res = await appWith(undefined).request('/api/x')
    expect(res.status).toBe(200)
  })

  it('空串 token → 放行', async () => {
    const res = await appWith('').request('/api/x')
    expect(res.status).toBe(200)
  })

  it('正确 Bearer token → 放行', async () => {
    const res = await appWith('secret-token').request('/api/x', {
      headers: { Authorization: 'Bearer secret-token' },
    })
    expect(res.status).toBe(200)
  })

  it('缺失 Authorization → 401', async () => {
    const res = await appWith('secret-token').request('/api/x')
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('UNAUTHORIZED')
  })

  it('错误 token → 401', async () => {
    const res = await appWith('secret-token').request('/api/x', {
      headers: { Authorization: 'Bearer wrong' },
    })
    expect(res.status).toBe(401)
  })

  it('非 Bearer scheme → 401', async () => {
    const res = await appWith('secret-token').request('/api/x', {
      headers: { Authorization: 'Basic secret-token' },
    })
    expect(res.status).toBe(401)
  })

  it('非 /api 路径不走 auth 中间件 → 放行', async () => {
    const res = await appWith('secret-token').request('/public')
    expect(res.status).toBe(200)
  })

  it('publicPaths 放行（如健康检查）', async () => {
    const app = new Hono()
    app.use('/api/*', createAuthMiddleware('secret-token', { publicPaths: ['/api/health'] }))
    app.get('/api/health', (c) => c.json({ ok: true }))
    app.get('/api/x', (c) => c.json({ ok: true }))
    const healthRes = await app.request('/api/health')
    expect(healthRes.status).toBe(200)
    const xRes = await app.request('/api/x')
    expect(xRes.status).toBe(401)
  })

  it('认证关闭 + 跨域写请求（非本地 Origin）→ 403 ORIGIN_FORBIDDEN（盲 CSRF 防线）', async () => {
    const app = new Hono()
    app.use('/api/*', createAuthMiddleware(undefined))
    app.post('/api/x', (c) => c.json({ ok: true }))
    const res = await app.request('/api/x', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('ORIGIN_FORBIDDEN')
  })

  it('认证关闭 + 本地 Origin 写请求 → 放行', async () => {
    const app = new Hono()
    app.use('/api/*', createAuthMiddleware(undefined))
    app.post('/api/x', (c) => c.json({ ok: true }))
    const res = await app.request('/api/x', {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173' },
    })
    expect(res.status).toBe(200)
  })

  it('认证关闭 + allowedOrigins 中的跨域写请求 → 放行', async () => {
    const app = new Hono()
    app.use(
      '/api/*',
      createAuthMiddleware(undefined, { allowedOrigins: ['https://trusted.example'] }),
    )
    app.post('/api/x', (c) => c.json({ ok: true }))
    const res = await app.request('/api/x', {
      method: 'POST',
      headers: { Origin: 'https://trusted.example' },
    })
    expect(res.status).toBe(200)
  })

  it('认证关闭 + 无 Origin 写请求（curl/CLI/脚本）→ 放行', async () => {
    const app = new Hono()
    app.use('/api/*', createAuthMiddleware(undefined))
    app.post('/api/x', (c) => c.json({ ok: true }))
    const res = await app.request('/api/x', { method: 'POST' })
    expect(res.status).toBe(200)
  })

  it('认证关闭 + 跨域读请求（GET）→ 放行（读由 CORS 回显防线负责）', async () => {
    const app = new Hono()
    app.use('/api/*', createAuthMiddleware(undefined))
    app.get('/api/x', (c) => c.json({ ok: true }))
    const res = await app.request('/api/x', {
      headers: { Origin: 'https://evil.example' },
    })
    expect(res.status).toBe(200)
  })

  it('认证开启 + 跨域写请求带错 token → 401（token 防线，非 origin 防线）', async () => {
    const app = new Hono()
    app.use('/api/*', createAuthMiddleware('secret-token'))
    app.post('/api/x', (c) => c.json({ ok: true }))
    const res = await app.request('/api/x', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Authorization: 'Bearer wrong' },
    })
    expect(res.status).toBe(401)
  })

  describe('queryTokenPath（P1 媒体预览）', () => {
    const appWithQuery = (token: string | undefined) => {
      const app = new Hono()
      app.use(
        '/api/*',
        createAuthMiddleware(token, {
          queryTokenPath: (p) => p.startsWith('/api/files/') && p.endsWith('/raw'),
        }),
      )
      app.get('/api/files/a.png/raw', (c) => c.json({ ok: true }))
      app.get('/api/files/a.png', (c) => c.json({ ok: true }))
      app.get('/api/x', (c) => c.json({ ok: true }))
      return app
    }

    it('白名单 raw 路径 + 正确 ?token= → 放行（媒体元素无 Authorization 头）', async () => {
      const res = await appWithQuery('secret-token').request(
        '/api/files/a.png/raw?token=secret-token',
      )
      expect(res.status).toBe(200)
    })

    it('白名单 raw 路径 + 错误 ?token= → 401', async () => {
      const res = await appWithQuery('secret-token').request('/api/files/a.png/raw?token=wrong')
      expect(res.status).toBe(401)
    })

    it('非白名单路径不接受 ?token=（query 认证不泄漏到其他端点）', async () => {
      const app = appWithQuery('secret-token')
      const rawNonMatch = await app.request('/api/files/a.png?token=secret-token')
      expect(rawNonMatch.status).toBe(401)
      const xRes = await app.request('/api/x?token=secret-token')
      expect(xRes.status).toBe(401)
    })

    it('Authorization 头有效时不检查 query（头优先，无效 query 不影响）', async () => {
      const res = await appWithQuery('secret-token').request('/api/files/a.png/raw?token=garbage', {
        headers: { Authorization: 'Bearer secret-token' },
      })
      expect(res.status).toBe(200)
    })

    it('未配置 token 时照常放行（本地开发）', async () => {
      const res = await appWithQuery(undefined).request('/api/files/a.png/raw')
      expect(res.status).toBe(200)
    })
  })
})

describe('createAuthMiddleware — 本机 CLI 凭据（localToken）', () => {
  const LOCAL = 'cli-local-token'
  const DEVICE = 'device-token'
  function appWithLocal(opts: { queryTokenPath?: (path: string) => boolean } = {}) {
    const app = new Hono()
    app.use(
      '/api/*',
      createAuthMiddleware(undefined, {
        verify: (t) => t === DEVICE,
        localToken: LOCAL,
        // 生产判定单源（app.ts cliTokenAllowedPath）：边界由这里的集成用例钉住
        localTokenPath: cliTokenAllowedPath,
        ...(opts.queryTokenPath ? { queryTokenPath: opts.queryTokenPath } : {}),
      }),
    )
    app.get('/api/sessions', (c) => c.json({ ok: true }))
    app.get('/api/chat', (c) => c.json({ ok: true }))
    app.get('/api/terminal', (c) => c.json({ ok: true }))
    return app
  }

  it('CLI 凭据在允许前缀上放行（设备 verify 之外的第二凭据）', async () => {
    const res = await appWithLocal().request('/api/sessions', {
      headers: { Authorization: `Bearer ${LOCAL}` },
    })
    expect(res.status).toBe(200)
  })

  it('CLI 凭据在允许前缀之外 → 401（最小权限）', async () => {
    const res = await appWithLocal().request('/api/terminal', {
      headers: { Authorization: `Bearer ${LOCAL}` },
    })
    expect(res.status).toBe(401)
  })

  it('权限策略端点不在 CLI 凭据范围内：PUT /api/permissions（全局默认模式写入）→ 401', async () => {
    const app = appWithLocal()
    app.put('/api/permissions', (c) => c.json({ ok: true }))
    app.put('/api/permissions/:id', (c) => c.json({ ok: true }))
    for (const path of ['/api/permissions', '/api/permissions/s1']) {
      const res = await app.request(path, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${LOCAL}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'auto' }),
      })
      expect(res.status).toBe(401)
    }
  })

  it('CLI 凭据不接受 query token（凭据只走 Authorization 头；即使该路径开放了 query 认证）', async () => {
    // queryTokenPath 全开：证明拦截来自「localToken 不参与 query 分支」，而非路径未开放
    const rejected = await appWithLocal({ queryTokenPath: () => true }).request(
      `/api/sessions?token=${LOCAL}`,
    )
    expect(rejected.status).toBe(401)
    // 对照：主凭据（verify）在同一位置经 query 可过
    const accepted = await appWithLocal({ queryTokenPath: () => true }).request(
      `/api/sessions?token=${DEVICE}`,
    )
    expect(accepted.status).toBe(200)
  })

  it('设备 token 仍全路径可用', async () => {
    const res = await appWithLocal().request('/api/terminal', {
      headers: { Authorization: `Bearer ${DEVICE}` },
    })
    expect(res.status).toBe(200)
  })

  it('错误 token → 401', async () => {
    const res = await appWithLocal().request('/api/sessions', {
      headers: { Authorization: 'Bearer nope' },
    })
    expect(res.status).toBe(401)
  })
})
