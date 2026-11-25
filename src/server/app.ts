// src/server/app.ts
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createAuthMiddleware } from './middleware/auth.js'
import { createCORSMiddleware } from './middleware/cors.js'
import { errorHandler } from './middleware/error.js'
import { createAgentRoute } from './routes/agent.js'
import { createAuthRoute } from './routes/auth.js'
import { createCatalogRoute } from './routes/catalog.js'
import { createChatRoute } from './routes/chat.js'
import { createCommandsRoute } from './routes/commands.js'
import { createConfigRoute } from './routes/config.js'
import { createFilesRoute } from './routes/files.js'
import { createFilesystemRoute } from './routes/filesystem.js'
import { createHealthRoute } from './routes/health.js'
import { createKanbanRoute } from './routes/kanban.js'
import { createPermissionsRoute } from './routes/permissions.js'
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

/**
 * 前端静态资源目录：`<包根>/dist-web`，随 npm 包发布（package.json files）。
 * 不能按 `ctx.cwd` 解析——全局安装时 cwd 是用户项目目录，那里通常没有 dist-web，
 * 根路径会退化成 API 端点清单（Web 界面不可达）。源码运行（src/server/app.ts）
 * 与发布产物（dist/server/app.js）距离包根都恰好两级。
 */
function resolveWebRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..', '..', 'dist-web')
}

/** 前端资源是否就绪（serve 启动横幅据此提示「未构建/未随包发布」）。 */
function hasWebAssets(webRoot: string): boolean {
  return existsSync(path.join(webRoot, 'index.html'))
}

/** CLI 凭据可访问的 API 前缀（最小权限）：会话、聊天控制、权限确认、工具确认、
 *  代理控制；项目域只放行「按目录解析」与「信任」（不开放删除/重定位/改名）。
 *  其余端点（终端、配置写、文件、项目删除等）仍只认设备 token。 */
const CLI_TOKEN_PATH_PREFIXES = [
  '/api/sessions',
  '/api/chat',
  '/api/permissions',
  '/api/tools',
  '/api/agents',
]
const CLI_TOKEN_PROJECT_PATH = /^\/api\/projects\/[^/]+\/trust$/

function cliTokenAllowedPath(path: string): boolean {
  if (path === '/api/projects/from-directory') return true
  if (CLI_TOKEN_PROJECT_PATH.test(path)) return true
  return CLI_TOKEN_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/** 创建完整的 Hono 应用，挂载所有路由 + 中间件。
 *  webRoot 仅测试注入（临时目录模拟有/无前端构建的两种形态）。 */
function createApp(ctx: ServerContext, opts: { webRoot?: string } = {}): Hono {
  const app = new Hono()

  // 中间件
  app.onError(errorHandler)
  // spec §24.2：仅允许本地/可信 origin 跨域读，拒绝外部网页。
  app.use('*', createCORSMiddleware({ allowedOrigins: ctx.config.security.allowedOrigins }))
  // spec §24.2：Bearer token 认证（配置了 token 时生效；/api/health 探活放行）。
  // P2-16：authManager 存在时按设备 token 校验；认证/配对引导端点公开。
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
      // P1 媒体预览：文件 raw 端点（FilePreview 的 img/audio/video/embed src）
      // 无法携带 Authorization 头，接受 ?token= query 认证（仅 GET raw 路径）。
      queryTokenPath: (p) => p.startsWith('/api/files/') && p.endsWith('/raw'),
      ...(ctx.authManager ? { verify: (t) => ctx.authManager?.verify(t) ?? false } : {}),
      // 本机 CLI 凭据：仅限上述前缀（头认证，不接受 query token）。
      ...(ctx.cliToken
        ? {
            localToken: ctx.cliToken,
            localTokenPath: cliTokenAllowedPath,
          }
        : {}),
    }),
  )

  // 路由
  app.route('/api/health', createHealthRoute())
  app.route('/api/auth', createAuthRoute(ctx))
  app.route('/api/agents', createAgentRoute(ctx))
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
  app.route('/api/workflows', createWorkflowsRoute(ctx))
  app.route('/api/usage', createUsageRoute(ctx))

  // 静态文件服务（生产环境 dist-web/ 存在时启用）。
  // 根路径语义：dist-web 存在时 '/' 与所有未匹配路由回退 index.html（SPA history
  // 路由深链刷新可用）；否则 '/' 返回 API 端点列表（无前端构建的开发/CI 场景）。
  const distWebRoot = opts.webRoot ?? resolveWebRoot()
  const indexHtmlPath = path.join(distWebRoot, 'index.html')
  const webAssets = hasWebAssets(distWebRoot)

  if (webAssets) {
    app.use('/*', serveStatic({ root: distWebRoot }))
    app.get('/*', (c) => c.html(readFileSync(indexHtmlPath, 'utf-8')))
  }

  // 根路径
  app.get('/', (c) => {
    if (webAssets) return c.html(readFileSync(indexHtmlPath, 'utf-8'))
    return c.json({
      name: 'c0de-agent',
      version: '0.1.0',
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
