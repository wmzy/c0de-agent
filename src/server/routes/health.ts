import { Hono } from 'hono'
import { getCurrentVersion } from '../../update/version.js'

function createHealthRoute(): Hono {
  const app = new Hono()

  app.get('/', (c) => {
    return c.json({
      status: 'ok',
      version: getCurrentVersion(),
      timestamp: Date.now(),
    })
  })

  return app
}

export { createHealthRoute }
