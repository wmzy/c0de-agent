import {
  isConfigSetFailure,
  KNOWN_CONFIG_KEYS,
  loadConfigScopes,
  mergeConfig,
  setConfigKey,
  warnUnknownConfigKeys,
} from '../../core/config.js'
import { coerce, getByPath, setPathPatch } from '../../core/config-path.js'
import type { Config } from '../../shared/types/config.js'
import type { CommandArgs } from '../parser.js'
import { resolveWrite } from './io.js'

async function refreshTrustFingerprint(cwd: string): Promise<void> {
  try {
    const { withPersistentDb } = await import('../dev-db.js')
    const { refreshTrustedProjectFingerprint } = await import('../../project/index.js')
    await withPersistentDb((db) => refreshTrustedProjectFingerprint(db, cwd))
  } catch {}
}

type ConfigCommandContext = {
  args: CommandArgs
  cwd: string
  write?: (s: string) => void
  refreshTrust?: (cwd: string) => Promise<void>
}

async function runConfigCommand(ctx: ConfigCommandContext): Promise<void> {
  const write = resolveWrite(ctx)
  const sub = ctx.args.positionals[0]
  const scopes = loadConfigScopes(ctx.cwd)
  const config: Config = mergeConfig(scopes.global, scopes.project)
  warnUnknownConfigKeys('global', scopes.global)
  warnUnknownConfigKeys('project', scopes.project)

  if (sub === 'get') {
    const key = ctx.args.positionals[1]
    const { redactedConfigValue, redactSecrets } = await import('../../core/redact.js')
    if (!key) {
      write(`${JSON.stringify(redactSecrets(config), null, 2)}\n`)
      return
    }
    const val = redactedConfigValue(config, key)
    write(`${typeof val === 'object' ? JSON.stringify(val) : String(val)}\n`)
    return
  }

  if (sub === 'set') {
    const key = ctx.args.positionals[1]
    const rawArg = ctx.args.positionals[2]
    if (!key) throw new Error('config set: a key is required')
    if (rawArg === undefined) throw new Error('config set: a value is required')
    const scope = (ctx.args.options.global as boolean | undefined) ? 'global' : 'project'
    let value: unknown
    try {
      value = await setConfigKey(scope, ctx.cwd, key, rawArg)
    } catch (error) {
      if (isConfigSetFailure(error)) {
        if (error.code === 'UNKNOWN_TOP_KEY') {
          throw new Error(
            `config set: 未知的顶层配置键 "${error.topKey}"。有效键：${[...KNOWN_CONFIG_KEYS].join(', ')}`,
          )
        }
        throw new Error(
          'config set: security 是服务端全局参数，仅在全局作用域生效。请加 --global 写入全局配置。',
        )
      }
      throw error
    }
    if (scope === 'project') {
      await (ctx.refreshTrust ?? refreshTrustFingerprint)(ctx.cwd)
    }
    write(`${value === null ? '已取消设置' : '已设置'} ${key} (scope: ${scope})\n`)
    return
  }

  throw new Error(`config: unknown subcommand "${sub ?? ''}" (expected get|set)`)
}

export type { ConfigCommandContext }
export { coerce, getByPath, runConfigCommand, setPathPatch }
