import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { readDevicesFile, writeDevicesFile } from '../../server/auth-manager.js'
import { resolveDbDir } from '../../server/server.js'
import { errorMessage } from '../../shared/utils/string.js'
import type { CommandArgs } from '../parser.js'
import { resolveWrite } from './io.js'

type AuthCommandContext = {
  args: CommandArgs
  write?: (s: string) => void
}

function devicesPath(): string {
  return join(resolveDbDir(), 'devices.json')
}

function authTokenPath(): string {
  return join(resolveDbDir(), 'auth-token')
}

async function runAuthCommand(ctx: AuthCommandContext): Promise<void> {
  const write = resolveWrite(ctx)
  const sub = ctx.args.positionals[0] ?? 'list'

  if (sub === 'list') {
    const devices = readDevicesFile(devicesPath())
    if (devices.length === 0) {
      write('无已授权设备。\n')
      return
    }
    for (const d of devices) {
      write(`- ${d.name}  (id: ${d.id}, 注册于 ${new Date(d.createdAt).toISOString()})\n`)
    }
    return
  }

  if (sub === 'revoke') {
    const id = ctx.args.positionals[1]
    if (!id) throw new Error('auth revoke: a device id is required (use `c0de auth list`)')
    const devices = readDevicesFile(devicesPath())
    const target = devices.find((d) => d.id === id)
    if (!target) throw new Error(`auth revoke: device not found: ${id}`)
    writeDevicesFile(
      devicesPath(),
      devices.filter((d) => d.id !== id),
    )
    write(`已撤销设备 "${target.name}"（${id}）。运行中的 serve 将立即生效。\n`)
    return
  }

  if (sub === 'reset') {
    try {
      rmSync(devicesPath(), { force: true })
      rmSync(authTokenPath(), { force: true })
    } catch (err) {
      throw new Error(`auth reset: ${errorMessage(err)}`)
    }
    write('已清除全部已授权设备与认证 token。\n')
    write('恢复步骤：重启 c0de serve，然后打开启动日志中打印的带 ?token= 的 URL 注册首台设备。\n')
    return
  }

  throw new Error(`auth: unknown subcommand "${sub}" (expected list|revoke|reset)`)
}

export type { AuthCommandContext }
export { runAuthCommand }
