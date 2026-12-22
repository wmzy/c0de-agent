import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { Hono } from 'hono'
import { getLogger } from '../core/logger.js'
import { errorMessage } from '../shared/utils/string.js'
import { createApp } from './app.js'
import { buildServerContext, createDevDb, releaseDevDbLock, resolveDbDir } from './server.js'
import type { ServerContext } from './types.js'

const devLogger = getLogger('server.dev')

const DEV_DB_KEY = '__c0de_dev_db__'

let ctx: ServerContext | null = null
let app: Hono | null = null
let disposeCtx: (() => Promise<void>) | null = null

async function disposeCurrent(): Promise<void> {
  if (!disposeCtx) return
  await disposeCtx()
  disposeCtx = null
  ctx = null
  app = null
}

async function rebuild(): Promise<void> {
  await disposeCurrent()

  const g = globalThis as Record<string, unknown>
  if (!g[DEV_DB_KEY]) {
    g[DEV_DB_KEY] = await createDevDb(process.cwd())
  }
  const db = g[DEV_DB_KEY] as ServerContext['db']

  const built = await buildServerContext(db, { cwd: process.cwd(), skipHandoff: true })
  ctx = built.ctx
  disposeCtx = built.dispose
  app = createApp(ctx)
}

async function getDevApp(): Promise<Hono> {
  if (app) return app
  await rebuild()
  if (!app) throw new Error('dev app failed to initialize')
  return app
}

async function getDevCtx(): Promise<ServerContext> {
  if (!ctx) await getDevApp()
  if (!ctx) throw new Error('dev ctx not initialized')
  return ctx
}

async function closeDevApp(): Promise<void> {
  await disposeCurrent()
  const g = globalThis as Record<string, unknown>
  const db = g[DEV_DB_KEY] as ServerContext['db'] | undefined
  if (db) {
    await db.close()
    delete g[DEV_DB_KEY]
  }
  releaseDevDbLock(resolveDbDir())
}

async function handleApiRequest(
  app: Hono,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const host = (req.headers.host as string | undefined) ?? 'localhost'
  const url = new URL(req.url ?? '/', `http://${host}`)

  let body: Buffer | undefined
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(chunk as Buffer)
    }
    body = Buffer.concat(chunks)
  }

  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') {
      headers.set(key, value)
    } else if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v)
    }
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: req.method,
    headers,
  }
  if (body !== undefined) {
    init.body = body
    init.duplex = 'half'
  }

  const request = new Request(url.toString(), init)
  const response = await app.fetch(request)

  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })

  const responseBody = response.body
  if (responseBody) {
    Readable.fromWeb(responseBody as unknown as Parameters<typeof Readable.fromWeb>[0])
      .pipe(res)
      .on('error', (err) => {
        if (!res.headersSent) res.statusCode = 500
        res.end()
        devLogger.error(`[c0de-hono-api] response stream error: ${errorMessage(err)}`)
      })
  } else {
    res.end()
  }
}

export { closeDevApp, getDevApp, getDevCtx, handleApiRequest }
