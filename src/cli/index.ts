#!/usr/bin/env node

import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../core/config.js'
import type { LoopDeps } from '../core/loop.js'
import { createDB, migrateDB } from '../db/index.js'
import { enforceProjectTrust } from '../project/index.js'
import { readServeInfo } from '../server/server.js'
import { budgetGateEnabled } from '../session/usage.js'
import type { Config } from '../shared/types/config.js'
import { errorMessage } from '../shared/utils/string.js'
import { getCurrentVersion } from '../update/version.js'
import { runSessionsCommandRemote } from './client/remote-sessions.js'
import { discoverServe } from './client/serve-client.js'
import { runAcpCommand } from './commands/acp.js'
import { runAuthCommand } from './commands/auth.js'
import { remotePermission, runChatCommand } from './commands/chat.js'
import { runConfigCommand } from './commands/config.js'
import { runInitCommand } from './commands/init.js'
import { runPluginCommand } from './commands/plugin.js'
import { runServeCommand } from './commands/serve.js'
import { runSessionsCommand } from './commands/sessions.js'
import { runTrustCommand } from './commands/trust.js'
import { runUpdateCommand } from './commands/update.js'
import { buildAgentDeps, type PermissionStrategy, resolvePermission } from './deps.js'
import { withPersistentDb } from './dev-db.js'
import { type CommandSpec, parseCommand } from './parser.js'

const COMMANDS: CommandSpec[] = [
  {
    name: 'chat',
    description: 'Ask a one-shot question; print the answer.',
    options: [
      { name: 'model', type: 'string' },
      { name: 'format', type: 'string' },
      { name: 'yes', type: 'boolean', short: 'y' },
      { name: 'allow', type: 'string' },
      { name: 'continue', type: 'string' },
      { name: 'temp', type: 'boolean' },
      { name: 'budget-action', type: 'string' },
    ],
  },
  {
    name: 'serve',
    description: 'Start the HTTP server (default when no command given).',
    options: [
      { name: 'port', type: 'string' },
      { name: 'host', type: 'string' },
      { name: 'open', type: 'boolean' },
      { name: 'restore', type: 'string' },
      { name: 'handoff-port', type: 'string' },
    ],
  },
  {
    name: 'init',
    description: 'Create a .c0de/config.json in the current project.',
    options: [{ name: 'force', type: 'boolean', short: 'f' }],
  },
  {
    name: 'config',
    description: 'Get or set configuration values.',
    options: [{ name: 'global', type: 'boolean', short: 'g' }],
  },
  {
    name: 'plugin',
    description: 'List or enable plugins.',
    options: [],
  },
  {
    name: 'auth',
    description: 'Manage authorized devices (list / revoke / reset).',
    options: [],
  },
  {
    name: 'sessions',
    description: 'Manage CLI/web sessions (list / delete / restore / deleted / purge).',
    options: [
      { name: 'project', type: 'string' },
      { name: 'yes', type: 'boolean', short: 'y' },
      { name: 'all', type: 'boolean' },
    ],
  },
  {
    name: 'trust',
    description: 'Trust a project directory: enable its project-scope config and plugins.',
    options: [{ name: 'yes', type: 'boolean', short: 'y' }],
  },
  {
    name: 'acp',
    description: 'Run in Agent Client Protocol mode (editor integration).',
    options: [
      { name: 'temp', type: 'boolean' },
      { name: 'budget-action', type: 'string' },
    ],
  },
  {
    name: 'update',
    description: 'Check npm registry for a newer version (--apply to hot-update).',
    options: [{ name: 'apply', type: 'boolean' }],
  },
  {
    name: 'completions',
    description: 'Print shell completion script (bash|zsh|fish).',
    options: [],
  },
]

function renderHelp(): string {
  const lines = [
    'Usage: c0de [command] [options]',
    '',
    `c0de-agent ${getCurrentVersion()}`,
    '',
    'Commands:',
  ]
  const width = Math.max(...COMMANDS.map((c) => c.name.length))
  for (const cmd of COMMANDS) lines.push(`  ${cmd.name.padEnd(width)}  ${cmd.description}`)
  lines.push('', 'Global flags:')
  lines.push('  -h, --help     Show this help')
  lines.push('  -v, --version  Print version')
  return `${lines.join('\n')}\n`
}

function commandFlags(spec: CommandSpec): string[] {
  const flags: string[] = []
  for (const opt of spec.options ?? []) {
    flags.push(`--${opt.name}`)
    if (opt.short) flags.push(`-${opt.short}`)
  }
  return flags
}

function singleQuote(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function renderCompletions(shell: string): string {
  if (shell !== 'bash' && shell !== 'zsh' && shell !== 'fish') {
    throw new Error(`completions: unsupported shell "${shell}" (expected bash|zsh|fish)`)
  }
  const names = COMMANDS.map((c) => c.name)
  if (shell === 'bash') {
    const cases = COMMANDS.map((cmd) => {
      const words = [...commandFlags(cmd), '--help'].join(' ')
      return `    ${cmd.name}) COMPREPLY=( $(compgen -W "${words}" -- "$cur") ) ;;`
    }).join('\n')
    return `# bash completion for c0de (generated)
_c0de_completions() {
  local cur cmd
  cur="\${COMP_WORDS[COMP_CWORD]}"
  cmd="\${COMP_WORDS[1]}"
  case "$cmd" in
${cases}
    *) COMPREPLY=( $(compgen -W "${names.join(' ')} --help --version" -- "$cur") ) ;;
  esac
}
complete -F _c0de_completions c0de
`
  }
  if (shell === 'zsh') {
    const commandList = COMMANDS.map(
      (cmd) => `    ${singleQuote(`${cmd.name}:${cmd.description}`)}`,
    ).join('\n')
    const cases = COMMANDS.map((cmd) => {
      const args = [...commandFlags(cmd), '--help']
        .map((flag) => `${singleQuote(`${flag}[${flag.replace(/^-+/, '')}]`)}`)
        .join(' ')
      return `      ${cmd.name}) _arguments ${args} ;;`
    }).join('\n')
    return `#compdef c0de
_c0de() {
  local -a commands
  commands=(
${commandList}
  )
  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi
  case "$words[2]" in
${cases}
      *) _arguments '-h[show help]' '--help[show help]' '-v[print version]' '--version[print version]' ;;
  esac
}
_c0de "$@"
`
  }
  const lines: string[] = ['# fish completion for c0de (generated)']
  for (const cmd of COMMANDS) {
    lines.push(
      `complete -c c0de -n __fish_use_subcommand -a ${cmd.name} -d ${singleQuote(cmd.description)}`,
    )
  }
  for (const cmd of COMMANDS) {
    const cond = `__fish_seen_subcommand_from ${cmd.name}`
    for (const opt of cmd.options ?? []) {
      const flag = opt.short ? ` -s ${opt.short}` : ''
      lines.push(`complete -c c0de -n "${cond}" -l ${opt.name}${flag} -d ${singleQuote(opt.name)}`)
    }
  }
  lines.push('complete -c c0de -n __fish_use_subcommand -s h -l help -d "show help"')
  lines.push('complete -c c0de -n __fish_use_subcommand -s v -l version -d "print version"')
  return `${lines.join('\n')}\n`
}

type DispatchOverrides = {
  runServe?: () => Promise<void>
}

function parseBudgetActionOption(value: string | undefined): 'warn' | 'abort' | undefined {
  if (value === undefined) return undefined
  if (value === 'warn') return 'warn'
  if (value === 'abort' || value === 'pause') return 'abort'
  throw new Error(
    `--budget-action 仅支持 warn|abort（CLI 无恢复 UI，config 的 pause 在此等效 abort）`,
  )
}

function assertNoBudgetActionOverride(budgetAction: 'warn' | 'abort' | undefined): void {
  if (budgetAction) {
    throw new Error(
      'serve 运行中：--budget-action 由服务端配置决定，客户端模式无法覆盖。' +
        '请调整服务端配置，或加 --temp 使用本地临时模式。',
    )
  }
}

type AgentDepsOptions = {
  strategy?: PermissionStrategy
  allowTools?: string[]
  continueSessionId?: string
  requirePersistent?: boolean
  allowTemp?: boolean
  skipTrustGate?: boolean
  budgetAction?: 'warn' | 'abort'
}

async function withAgentDeps(
  cwd: string,
  opts: AgentDepsOptions,
  fn: (config: Config, deps: LoopDeps) => Promise<void>,
): Promise<void> {
  const config = await loadConfig(cwd)
  if (opts.budgetAction) {
    const action = opts.budgetAction === 'abort' ? ('abort' as const) : ('warn' as const)
    config.usage = { ...config.usage, budgetAction: action, tokenBudgetAction: action }
  }
  const budgetWillAbort = budgetGateEnabled(config.usage)
  const budgetConfigured =
    (config.usage?.monthlyBudgetUsd ?? 0) > 0 ||
    (config.usage?.globalMonthlyBudgetUsd ?? 0) > 0 ||
    (config.usage?.monthlyTokenBudget ?? 0) > 0 ||
    (config.usage?.globalMonthlyTokenBudget ?? 0) > 0
  if (opts.budgetAction === undefined && budgetWillAbort && budgetConfigured) {
    const effective =
      config.usage?.budgetAction === 'abort' || config.usage?.tokenBudgetAction === 'abort'
        ? 'abort'
        : 'pause'
    process.stderr.write(
      `[c0de] ⚠ 预算动作为 ${effective}：CLI 无「恢复」交互，超预算将中止本次 run（无断点续跑）。` +
        '如需仅告警不中止，加 `--budget-action warn`。\n',
    )
  }
  await withPersistentDb(
    async (db) => {
      const deps = await buildAgentDeps(config, {
        db,
        cwd,
        ...(opts.strategy ? { permissionStrategy: opts.strategy } : {}),
        ...(opts.allowTools ? { allowTools: opts.allowTools } : {}),
      })
      if (opts.skipTrustGate !== true) {
        await enforceProjectTrust(db, cwd)
      }
      await fn(config, deps)
    },
    {
      onLockConflict: async (_err, dataDir) => {
        const info = readServeInfo(dataDir)
        const webUrl =
          info && info.port > 0 ? `http://localhost:${info.port}/` : '启动日志中打印的地址'
        if (opts.requirePersistent) {
          throw new Error(
            `c0de serve 正在运行并占用会话库，CLI 会话管理暂不可用（单写者限制）。\n` +
              `  1) 在浏览器打开 ${webUrl} 管理会话；\n` +
              `  2) 或停止 serve（Ctrl+C）后重试本命令。`,
          )
        }
        if (opts.continueSessionId) {
          throw new Error(
            `无法续聊会话 ${opts.continueSessionId}：持久库被 c0de serve 占用，内存模式无法续聊。\n` +
              `请在浏览器打开 ${webUrl} 找到该会话继续对话；或停止 serve 后重试。`,
          )
        }
        if (!opts.allowTemp) {
          throw new Error(
            `c0de serve 正在运行并占用会话库，本次对话将无法保存。\n` +
              `  1) 在浏览器打开 ${webUrl} 继续对话（推荐，会话自动保存）；\n` +
              `  2) 或停止 serve 后重试（对话可持久化）；\n` +
              `  3) 或加 --temp 显式接受临时模式（消息与工具调用不会保存）。`,
          )
        }
        process.stderr.write(
          '[c0de] ⚠ 临时模式：消息与工具调用不会保存。停止 serve 后重试可持久化，或直接使用浏览器界面。\n',
        )
        const tempDb = await createDB({ driver: 'pglite' })
        await migrateDB(tempDb)
        return tempDb
      },
    },
  )
}

async function dispatch(argv: string[], overrides: DispatchOverrides = {}): Promise<void> {
  const [command, ...rest] = argv
  if (command === '--version' || command === '-v') {
    process.stdout.write(`${getCurrentVersion()}\n`)
    return
  }
  if (command === '--help' || command === '-h') {
    process.stdout.write(renderHelp())
    return
  }
  const name = command ?? 'serve'

  if (name === 'serve' && overrides.runServe) {
    await overrides.runServe()
    return
  }

  const spec = COMMANDS.find((c) => c.name === name)
  if (!spec) throw new Error(`cli: unknown command "${name}"`)

  const args = parseCommand(spec, rest)
  const cwd = process.cwd()

  switch (name) {
    case 'serve': {
      await runServeCommand({ args, cwd })
      return
    }
    case 'chat': {
      const strategy = args.options.yes ? ('full-auto' as const) : undefined
      const allowTools = args.options.allow
        ? String(args.options.allow)
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : undefined
      const continueId = args.options.continue as string | undefined
      const allowTemp = args.options.temp === true
      const budgetAction = parseBudgetActionOption(
        args.options['budget-action'] as string | undefined,
      )
      const remote = allowTemp ? null : await discoverServe()
      if (remote) {
        assertNoBudgetActionOverride(budgetAction)
        const config = await loadConfig(cwd)
        await runChatCommand({
          args,
          config,
          cwd,
          remote,
          ...remotePermission(strategy, allowTools),
        })
        return
      }
      await withAgentDeps(
        cwd,
        {
          ...(strategy ? { strategy } : {}),
          ...(allowTools && allowTools.length > 0 ? { allowTools } : {}),
          ...(continueId ? { continueSessionId: continueId } : {}),
          ...(allowTemp ? { allowTemp } : {}),
          ...(budgetAction ? { budgetAction } : {}),
        },
        (config, deps) =>
          runChatCommand({
            args,
            config,
            deps,
            cwd,
            waterLevel: resolvePermission(config, strategy, allowTools).waterLevel,
          }),
      )
      return
    }
    case 'init': {
      await runInitCommand({ args, cwd })
      return
    }
    case 'config': {
      await runConfigCommand({ args, cwd })
      return
    }
    case 'plugin': {
      await runPluginCommand({ args, cwd })
      return
    }
    case 'auth': {
      await runAuthCommand({ args })
      return
    }
    case 'sessions': {
      const remote = await discoverServe()
      if (remote) {
        await runSessionsCommandRemote({ args, endpoint: remote })
        return
      }
      await withAgentDeps(cwd, { requirePersistent: true, skipTrustGate: true }, (_config, deps) =>
        runSessionsCommand({ args, db: deps.db }),
      )
      return
    }
    case 'trust': {
      const remote = await discoverServe()
      if (remote) {
        await runTrustCommand({ args, cwd, remote })
        return
      }
      await withAgentDeps(cwd, { requirePersistent: true, skipTrustGate: true }, (_config, deps) =>
        runTrustCommand({ args, db: deps.db, cwd }),
      )
      return
    }
    case 'acp': {
      const budgetAction = parseBudgetActionOption(
        args.options['budget-action'] as string | undefined,
      )
      const remote = args.options.temp === true ? null : await discoverServe()
      if (remote) {
        assertNoBudgetActionOverride(budgetAction)
        const config = await loadConfig(cwd)
        await runAcpCommand({ config, cwd, remote })
        return
      }
      await withAgentDeps(
        cwd,
        {
          strategy: 'full-auto',
          ...(args.options.temp === true ? { allowTemp: true } : {}),
          ...(budgetAction ? { budgetAction } : {}),
        },
        (config, deps) => runAcpCommand({ config, deps, cwd }),
      )
      return
    }
    case 'update': {
      await runUpdateCommand({ args, cwd })
      return
    }
    case 'completions': {
      process.stdout.write(renderCompletions(args.positionals[0] ?? ''))
      return
    }
    default: {
      throw new Error(`cli: unknown command "${name}"`)
    }
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  try {
    await dispatch(argv)
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n`)
    process.exit(1)
  }
}

export { COMMANDS, dispatch, parseBudgetActionOption, renderCompletions, renderHelp }

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isMainModule()) {
  void main()
}
