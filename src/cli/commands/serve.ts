import type { StartServerOptions } from '../../server/index.js'
import { DEFAULT_SERVE_PORT, startServer } from '../../server/index.js'
import type { CommandArgs } from '../parser.js'
import { openBrowser, printStartupBanner } from '../utils/output.js'

type RunningHandle = {
  port: number
  authToken?: string
  webAssets?: boolean
  close(): Promise<void>
}

type ServeCommandContext = {
  args: CommandArgs
  cwd: string
  serverStarter?: (opts: StartServerOptions) => Promise<RunningHandle>
  banner?: (s: string) => void
  opener?: (url: string) => void | Promise<void>
  hold?: boolean
}

async function runServeCommand(ctx: ServeCommandContext): Promise<void> {
  const port = (ctx.args.options.port as number | undefined) ?? DEFAULT_SERVE_PORT
  const host = (ctx.args.options.host as string | undefined) ?? '127.0.0.1'
  const shouldOpen = (ctx.args.options.open as boolean | undefined) ?? true

  const starter = ctx.serverStarter ?? startServer
  const restore = ctx.args.options.restore as string | undefined
  const handoffPort = ctx.args.options['handoff-port'] as number | undefined
  const handle = await starter({
    port,
    host,
    cwd: ctx.cwd,
    ...(restore ? { restoreFrom: restore } : {}),
    ...(handoffPort ? { handoffPort } : {}),
  })

  const tokenQuery = handle.authToken ? `?token=${encodeURIComponent(handle.authToken)}` : ''
  const url = `http://localhost:${handle.port}${tokenQuery}`
  ;(ctx.banner ?? printStartupBanner)(url)

  if (handle.webAssets === false) {
    console.warn(
      '[c0de] ⚠ 未找到前端静态资源（<包根>/dist-web）：浏览器打开根路径只会看到 API 端点清单。\n' +
        '  源码运行：先执行 pnpm build:web；npm 安装版：重装完整包（npm i -g c0de-agent）。',
    )
  }

  const isLoopback = host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)
  if (!isLoopback) {
    console.warn(
      `[c0de] ⚠ 监听地址为 ${host}（非回环）：本机以外的主机均可访问此服务。\n` +
        `  请确认 security.authEnabled 已开启、token 未泄漏；仅在可信网络使用，或在防火墙限制访问。`,
    )
  }

  if (shouldOpen) {
    const opener = ctx.opener ?? ((u: string) => openBrowser(u))
    await opener(url)
  }

  if (ctx.hold === false) {
    await handle.close()
    return
  }
  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      void handle.close().then(resolve)
    }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  })
}

export type { RunningHandle, ServeCommandContext }
export { runServeCommand }
