import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { getCurrentVersion } from '../update/version.js'
import { cliTokenAllowedPath } from './cli-token.js'
import { createAuthMiddleware } from './middleware/auth.js'
import { createCORSMiddleware } from './middleware/cors.js'
import { errorHandler } from './middleware/error.js'
import { createRequestLogMiddleware } from './middleware/request-log.js'
import { createAgentRoute } from './routes/agent.js'
import { createAskRoute } from './routes/ask.js'
import { createAuthRoute } from './routes/auth.js'
import { createCatalogRoute } from './routes/catalog.js'
import { createChatRoute } from './routes/chat.js'
import { createCommandsRoute } from './routes/commands.js'
import { createConfigRoute } from './routes/config.js'
import { createDebugRoute } from './routes/debug.js'
import { createDiscoveryRoute } from './routes/discovery.js'
import { createFilesRoute } from './routes/files.js'
import { createFilesystemRoute } from './routes/filesystem.js'
import { createHealthRoute } from './routes/health.js'
import { createKanbanRoute } from './routes/kanban.js'
import { createMemoryRoute } from './routes/memory.js'
import { createPermissionsRoute } from './routes/permissions.js'
import { createPluginsRoute } from './routes/plugins.js'
import { createProjectRoute } from './routes/project.js'
import { createProviderRoute } from './routes/provider.js'
import { createSessionRoute } from './routes/session.js'
import { createTerminalRoute } from './routes/terminal.js'
import { createTodoRoute } from './routes/todo.js'
import { createToolRoute } from './routes/tool.js'
import { createUpdateRoute } from './routes/update.js'
import { createUsageRoute } from './routes/usage.js'
import { createWorkflowsRoute } from './routes/workflows.js'
import type { ServerContext } from './types.js'

function resolveWebRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..', '..', 'dist-web')
}

function hasWebAssets(webRoot: string): boolean {
  return existsSync(path.join(webRoot, 'index.html'))
}

function createApp(ctx: ServerContext, opts: { webRoot?: string } = {}): Hono {
  const app = new Hono()

  app.onError(errorHandler)
  app.use('*', createCORSMiddleware({ allowedOrigins: ctx.config.security.allowedOrigins }))
  app.use(
    '/api/*',
    createAuthMiddleware(ctx.authToken, {
      publicPaths: [
        '/api/health',
        '/api/auth/register',
        '/api/auth/pairing/request',
        '/api/auth/pairing/status',
      ],
      allowedOrigins: ctx.config.security.allowedOrigins,
      queryTokenPath: (p) => p.startsWith('/api/files/') && p.endsWith('/raw'),
      ...(ctx.authManager ? { verify: (t) => ctx.authManager?.verify(t) ?? false } : {}),
      ...(ctx.cliToken
        ? {
            localToken: ctx.cliToken,
            localTokenPath: cliTokenAllowedPath,
          }
        : {}),
    }),
  )
  app.use('/api/*', createRequestLogMiddleware())

  app.route('/api/health', createHealthRoute())
  app.route('/api/auth', createAuthRoute(ctx))
  app.route('/api/agents', createAgentRoute(ctx))
  app.route('/api/ask', createAskRoute(ctx))
  app.route('/api/sessions', createSessionRoute(ctx))
  app.route('/api/projects', createProjectRoute(ctx))
  app.route('/api/providers', createProviderRoute(ctx))
  app.route('/api/catalog', createCatalogRoute(ctx))
  app.route('/api/filesystem', createFilesystemRoute(ctx))
  app.route('/api/chat', createChatRoute(ctx))
  app.route('/api/commands', createCommandsRoute(ctx))
  app.route('/api/tools', createToolRoute(ctx))
  app.route('/api/todo', createTodoRoute(ctx))
  app.route('/api/kanban', createKanbanRoute(ctx))
  app.route('/api/update', createUpdateRoute(ctx))
  app.route('/api/config', createConfigRoute(ctx))
  app.route('/api/permissions', createPermissionsRoute(ctx))
  app.route('/api/files', createFilesRoute(ctx))
  app.route('/api/terminal', createTerminalRoute(ctx))
  app.route('/api/debug', createDebugRoute(ctx))
  app.route('/api/plugins', createPluginsRoute(ctx))
  app.route('/api/discovery', createDiscoveryRoute(ctx))
  app.route('/api/memory', createMemoryRoute(ctx))
  app.route('/api/workflows', createWorkflowsRoute(ctx))
  app.route('/api/usage', createUsageRoute(ctx))

  const distWebRoot = opts.webRoot ?? resolveWebRoot()
  const indexHtmlPath = path.join(distWebRoot, 'index.html')
  const webAssets = hasWebAssets(distWebRoot)

  if (webAssets) {
    app.use('/*', serveStatic({ root: distWebRoot }))
    app.get('/*', (c) => c.html(readFileSync(indexHtmlPath, 'utf-8')))
  }

  app.get('/', (c) => {
    if (webAssets) return c.html(readFileSync(indexHtmlPath, 'utf-8'))
    return c.json({
      name: 'c0de-agent',
      version: getCurrentVersion(),
      endpoints: [
        '/api/health',
        '/api/agents',
        '/api/sessions',
        '/api/projects',
        '/api/providers',
        '/api/catalog',
        '/api/filesystem',
        '/api/chat',
        '/api/commands',
        '/api/tools',
        '/api/todo',
        '/api/kanban',
        '/api/update',
        '/api/config',
        '/api/permissions',
        '/api/files',
        '/api/terminal',
        '/api/workflows',
      ],
    })
  })

  return app
}

export { createApp, hasWebAssets, resolveWebRoot }
