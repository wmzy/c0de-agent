import type { StartServerOptions } from '../../server/index.js'
import { DEFAULT_SERVE_PORT, startServer } from '../../server/index.js'
import type { CommandArgs } from '../parser.js'
import { openBrowser, printStartupBanner } from '../utils/output.js'

type RunningHandle = {
  port: number
  authToken?: string
  /** 前端静态资源是否就绪（缺省视为就绪，测试替身无需关心）。 */
  webAssets?: boolean
  close(): Promise<void>
}

type ServeCommandContext = {
  args: CommandArgs
  cwd: string
  serverStarter?: (opts: StartServerOptions) => Promise<RunningHandle>
  banner?: (s: string) => void
  opener?: (url: string) => void | Promise<void>
  /** false = 测试时不挂起进程（不 await 永久 promise）。 */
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

  // P0-3：认证 token（authEnabled 显式关闭时为 undefined）挂到 URL，
  // 浏览器首访存入 localStorage 并从地址栏移除。
  const tokenQuery = handle.authToken ? `?token=${encodeURIComponent(handle.authToken)}` : ''
  const url = `http://localhost:${handle.port}${tokenQuery}`
  ;(ctx.banner ?? printStartupBanner)(url)

  // 前端资源缺失时明确告知（根路径会退化为 API 端点清单）：npm 安装版常见于
  // 包不完整（dist-web 未随包发布），源码运行则是没跑 build:web。
  if (handle.webAssets === false) {
    console.warn(
      '[c0de] ⚠ 未找到前端静态资源（<包根>/dist-web）：浏览器打开根路径只会看到 API 端点清单。\n' +
        '  源码运行：先执行 pnpm build:web；npm 安装版：重装完整包（npm i -g c0de-agent）。',
    )
  }

  // 非回环监听警告：绑定 0.0.0.0/局域网 IP 时本机以外的主机均可访问，
  // 安全性完全依赖 token + allowedOrigins——默认行为已收紧为 127.0.0.1。
  // 判定必须区分「127. 前缀」与「点分 IPv4 字面量」：host.startsWith('127.')
  // 会把以 127. 开头的**域名**（127.example.com 等，可解析到任意公网地址）
  // 误判为回环，非回环绑定的安全警告被静默跳过。仅四段点分十进制且首段为
  // 127 的串（127.0.0.0/8 全域回环，RFC 1122）算回环。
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

  // 生产：阻塞直到进程被杀；测试：立即返回。
  if (ctx.hold === false) {
    await handle.close()
    return
  }
  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      // await close 确保 PGLite WASM 正常关闭刷写 WAL，否则下次启动 dataDir 损坏 abort。
      void handle.close().then(resolve)
    }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  })
}

export type { RunningHandle, ServeCommandContext }
export { runServeCommand }
