import { spawn } from 'node:child_process'

type OpenerSpec = { command: string; prefixArgs: string[] }

function platformOpener(platform: string): OpenerSpec {
  if (platform === 'darwin') return { command: 'open', prefixArgs: [] }
  if (platform === 'win32') return { command: 'cmd', prefixArgs: ['/c', 'start', ''] }
  return { command: 'xdg-open', prefixArgs: [] }
}

type SpawnLike = (cmd: string, args: string[]) => unknown

type OpenBrowserOptions = {
  platform?: string
  spawnFn?: SpawnLike
}

async function openBrowser(url: string, opts: OpenBrowserOptions = {}): Promise<void> {
  const platform = opts.platform ?? process.platform
  const doSpawn: SpawnLike =
    opts.spawnFn ??
    ((c, a) => {
      const child = spawn(c, a, { detached: true, stdio: 'ignore' })
      child.on('error', (e) => {
        process.stderr.write(`[open] 无法自动打开浏览器（${c}：${(e as Error).message}）\n`)
      })
      child.unref()
      return child
    })
  const { command, prefixArgs } = platformOpener(platform)
  doSpawn(command, [...prefixArgs, url])
}

function printStartupBanner(
  url: string,
  write: (s: string) => void = process.stderr.write.bind(process.stderr),
): void {
  write(`\nc0de-agent server running at ${url}\nOpen this URL in your browser.\n\n`)
}

export type { OpenBrowserOptions, SpawnLike }
export { openBrowser, platformOpener, printStartupBanner }
