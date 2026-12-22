import type { DB } from '../../db/client.js'
import {
  checkForUpdate,
  type HotUpdateOptions,
  performHotUpdate,
  performInstall,
  type SessionSnapshot,
  serializeSessions,
} from '../../update/index.js'
import type { CommandArgs } from '../parser.js'
import { resolveOutLine } from './io.js'

type UpdateCommandContext = {
  args: CommandArgs
  cwd: string
  db?: DB
  config?: unknown
  checkFn?: typeof checkForUpdate
  updateOpts?: HotUpdateOptions
  out?: (s: string) => void
}

async function runUpdateCommand(ctx: UpdateCommandContext): Promise<void> {
  const out = resolveOutLine(ctx)
  const check = ctx.checkFn ?? checkForUpdate

  const result = await check()
  if (result.checkError) {
    out('检查更新失败：无法连接 npm registry，请检查网络后重试')
    return
  }
  out(`当前版本 ${result.currentVersion}，最新版本 ${result.latestVersion}`)
  if (!result.hasUpdate) {
    out('已是最新版本')
    return
  }

  const apply = (ctx.args.options.apply as boolean | undefined) ?? false
  if (!apply) {
    out(`发现新版本 ${result.latestVersion}。加 --apply 执行热更新。`)
    return
  }

  if (!ctx.db) {
    out(`发现新版本 ${result.latestVersion}，开始安装…`)
    const r = await performInstall(ctx.updateOpts)
    if (r._tag === 'success') {
      out('安装完成。若 c0de serve 正在运行，请在页面顶部的更新横幅中应用热更新，或重启 serve。')
    } else if (r._tag === 'install_failed') {
      out(`安装失败：${r.error}`)
    } else {
      out(`无法自动安装（${r.error}）。请手动执行：${r.command}`)
    }
    return
  }

  out(`发现新版本 ${result.latestVersion}，开始热更新…`)
  const snapshot: SessionSnapshot = await serializeSessions(ctx.db, ctx.config)

  const r = await performHotUpdate(snapshot, ctx.updateOpts)
  if (r._tag === 'success') {
    out(`热更新完成，快照写入 ${r.snapshotPath}。新实例将接管。`)
  } else {
    out(`热更新失败（${r._tag}）：${'error' in r ? r.error : ''}`)
  }
}

export type { UpdateCommandContext }
export { runUpdateCommand }
