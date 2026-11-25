#!/usr/bin/env node

// src/cli/index.ts — c0de CLI bin entry.

import { fileURLToPath } from 'node:url'
import { loadConfig } from '../core/config.js'
import type { LoopDeps } from '../core/loop.js'
import { createDB, migrateDB } from '../db/index.js'
import { enforceProjectTrust } from '../project/index.js'
import { readServeInfo } from '../server/server.js'
import { budgetGateEnabled } from '../session/usage.js'
import type { Config } from '../shared/types/config.js'
import { errorMessage } from '../shared/utils/string.js'
import { runSessionsCommandRemote } from './client/remote-sessions.js'
import { discoverServe } from './client/serve-client.js'
import { runAcpCommand } from './commands/acp.js'
import { runAuthCommand } from './commands/auth.js'
import { runChatCommand } from './commands/chat.js'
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
      // P2 修复：serve 运行时持久库被占用，此前静默退化为内存库（会话不保存，
      // 仅 stderr 一行提示极易错过）。现须显式 --temp 才允许临时模式。
      { name: 'temp', type: 'boolean' },
      // P1-2：CLI 无「恢复」交互，预算 pause 在此等效「超支中止」；允许本 run 覆盖。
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
      // serve 占用持久库时的显式临时模式开关（与 chat --temp 同语义）。
      { name: 'temp', type: 'boolean' },
      // P1-2：ACP 同样无恢复 UI（超支中止），允许本 run 覆盖 warn/abort。
      { name: 'budget-action', type: 'string' },
    ],
  },
  {
    name: 'update',
    description: 'Check npm registry for a newer version (--apply to hot-update).',
    options: [{ name: 'apply', type: 'boolean' }],
  },
]

type DispatchOverrides = {
  runServe?: () => Promise<void>
}

/** P1-2：解析 --budget-action 覆盖值。CLI 无「恢复」UI，config 的 pause 在此等效 abort；
 *  接受 warn|abort（pause 兼容映射到 abort）。非法值抛错并提示可取值。 */
function parseBudgetActionOption(value: string | undefined): 'warn' | 'abort' | undefined {
  if (value === undefined) return undefined
  if (value === 'warn') return 'warn'
  if (value === 'abort' || value === 'pause') return 'abort'
  throw new Error(
    `--budget-action 仅支持 warn|abort（CLI 无恢复 UI，config 的 pause 在此等效 abort）`,
  )
}

type AgentDepsOptions = {
  /** 权限策略：undefined → 按 config.permission.defaultMode 决定。 */
  strategy?: PermissionStrategy
  /** --allow 白名单（safe 模式下 ask 工具定向放行）。 */
  allowTools?: string[]
  /** --continue 指定的会话 id：依赖持久库，降级内存模式时无法续聊。 */
  continueSessionId?: string
  /** 必须使用持久库（如 sessions 命令）；锁冲突时不降级内存库而是直接报错。 */
  requirePersistent?: boolean
  /** 显式允许 serve 占用持久库时退化为内存库（--temp）；缺省时锁冲突直接报错。 */
  allowTemp?: boolean
  /** 跳过项目信任门禁（trust/sessions 等非 agent 执行命令使用；chat/acp 不跳过）。 */
  skipTrustGate?: boolean
  /** P1-2：本 run 的预算动作覆盖（warn=仅告警不中止；abort=超支中止，等效 config pause）。 */
  budgetAction?: 'warn' | 'abort'
}

/** 封装 agent 依赖生命周期：加载配置 → 建库迁移 → 组装 deps → 使用后关库。
 *  仅用于**本地模式**：dispatch 会先 discoverServe()，serve 运行中的
 *  chat/acp/sessions/trust 改走客户端模式（cli/client/），不打开数据库。
 *  chat / acp 两个命令复用同一套逻辑（此前在 dispatch 中各写一份）。
 *  数据库优先用全局 dataDir 持久库（会话可恢复，--continue 可用）；
 *  持久库生命周期（建目录/锁/建库迁移/关闭）收敛在 withPersistentDb
 *  （dev-db.ts，与 config 命令的指纹刷新共用序列），此处只保留锁冲突的
 *  调用方策略：仅当错误是锁冲突特征（dataDir 被 serve 实例占用）时按
 *  requirePersistent/--continue/--temp 决定降级或报错，其它持久库错误
 *  如实上抛（main 统一打印 + 非零退出）；
 *  带 --continue 时内存库不含历史会话，直接报错退出而非误导性的 session not found。 */
async function withAgentDeps(
  cwd: string,
  opts: AgentDepsOptions,
  fn: (config: Config, deps: LoopDeps) => Promise<void>,
): Promise<void> {
  const config = await loadConfig(cwd)
  // P1-2：--budget-action 覆盖（warn=不中止；abort=超支中止）。
  // 直接映射为 config 的 abort 动作（不再借 'pause' 中转）：
  // 预算预检、buildAgentDeps 的 budgetAbort 注入、超支判定文案三处口径一致。
  // CLI 无「恢复」UI，config 的 pause 在此等效 abort。
  if (opts.budgetAction) {
    const action = opts.budgetAction === 'abort' ? ('abort' as const) : ('warn' as const)
    config.usage = { ...config.usage, budgetAction: action, tokenBudgetAction: action }
  }
  // 预算「会中止」判定统一走 budgetGateEnabled（金额/token 任一轴动作会阻断）。
  const budgetWillAbort = budgetGateEnabled(config.usage)
  const budgetConfigured =
    (config.usage?.monthlyBudgetUsd ?? 0) > 0 ||
    (config.usage?.globalMonthlyBudgetUsd ?? 0) > 0 ||
    (config.usage?.monthlyTokenBudget ?? 0) > 0 ||
    (config.usage?.globalMonthlyTokenBudget ?? 0) > 0
  if (opts.budgetAction === undefined && budgetWillAbort && budgetConfigured) {
    // 文案按配置实际动作区分：pause 与 abort 在 CLI 下都等价于中止本次 run，
    // 但用户应知道自己配置的是什么。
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
      // P0：agent 执行路径（chat/acp）在无 Web 确认弹窗下硬拦未信任项目的风险配置，
      // 引导 c0de trust；trust/sessions 等非 agent 命令经 skipTrustGate 跳过。
      if (opts.skipTrustGate !== true) {
        await enforceProjectTrust(db, cwd)
      }
      await fn(config, deps)
    },
    {
      onLockConflict: async (_err, dataDir) => {
        // serve 运行时引导：读取运行中实例的端口（serve-info.json），直接给出可点击的
        // Web 地址，而不是让用户面对「单写者限制」无从下手。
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
          // P2 修复：锁冲突不再静默降级为不保存会话的内存模式（用户极易错过 stderr
          // 提示导致对话丢失）。必须显式 --temp 确认放弃持久化。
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
        // 降级库（内存模式）：与主序列同一建库迁移口径，返回后由 withPersistentDb
        // 统一执行 fn 并在 finally 关库（无锁可放）。
        const tempDb = await createDB({ driver: 'pglite' })
        await migrateDB(tempDb)
        return tempDb
      },
    },
  )
}

async function dispatch(argv: string[], overrides: DispatchOverrides = {}): Promise<void> {
  const [command, ...rest] = argv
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
      // --yes / -y 显式放行写操作；否则按 config.permission.defaultMode 决定（默认 safe）。
      // --allow 在此解析一次（P1-1）：实际放行（buildAgentDeps）与入口横幅共用
      // deps.resolvePermission 的同一决策树，chat 命令不再二次解析。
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
      // serve 运行中 → 客户端模式（持久库被单写者占用，本地模式必然失败）。
      // --temp 是显式「本地不落库」逃生口，优先于客户端模式。
      const remote = allowTemp ? null : await discoverServe()
      if (remote) {
        if (budgetAction) {
          throw new Error(
            'serve 运行中：--budget-action 由服务端配置决定，客户端模式无法覆盖。' +
              '请调整服务端配置，或加 --temp 使用本地临时模式。',
          )
        }
        const config = await loadConfig(cwd)
        const permission =
          strategy === 'full-auto'
            ? ('approve-all' as const)
            : allowTools && allowTools.length > 0
              ? { allow: allowTools }
              : ('deny-all' as const)
        await runChatCommand({
          args,
          config,
          cwd,
          remote,
          permission,
          waterLevel: resolvePermission(config, strategy, allowTools).waterLevel,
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
      // serve 运行中 → 客户端模式（REST）；否则本地库（serve 未运行时可独占写）。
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
      // serve 运行中 → 远程注册并落盘信任；否则本地库。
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
      // ACP 非交互：所有工具放行（编辑器侧自行控制执行授权）。
      const budgetAction = parseBudgetActionOption(
        args.options['budget-action'] as string | undefined,
      )
      const remote = args.options.temp === true ? null : await discoverServe()
      if (remote) {
        if (budgetAction) {
          throw new Error(
            'serve 运行中：--budget-action 由服务端配置决定，客户端模式无法覆盖。' +
              '请调整服务端配置，或加 --temp 使用本地临时模式。',
          )
        }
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

export { COMMANDS, dispatch, parseBudgetActionOption }

// bin 入口：仅在直接执行时运行 main（非被 import）。
const isMain = process.argv[1] === fileURLToPath(import.meta.url)
if (isMain) {
  void main()
}
