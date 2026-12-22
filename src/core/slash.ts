import { resolve } from 'node:path'
import type { DB } from '../db/client.js'
import { createSession, getSession, updateSessionLastRun } from '../session/session.js'
import { errorMessage, isUuid } from '../shared/utils/string.js'

import { createAgent } from './agent.js'
import type { CommandResult, SlashCommand, SlashRegistry } from './types.js'
import {
  BUILTIN_WORKFLOWS,
  buildWorkflowAgentConfig,
  createWorkflowRegistry,
  discoverWorkflows,
  executeWorkflow,
  reloadRegistry,
  saveWorkflow,
  workflowSessionTitle,
} from './workflows/index.js'

function parseSlashInput(input: string): { name: string; args: string } | null {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return null
  const spaceIdx = trimmed.indexOf(' ')
  if (spaceIdx === -1) {
    return { name: trimmed.slice(1), args: '' }
  }
  return { name: trimmed.slice(1, spaceIdx), args: trimmed.slice(spaceIdx + 1).trim() }
}

const slashError = (error: unknown): CommandResult => ({
  _tag: 'error',
  message: errorMessage(error),
})

const splitArgs = (args: string): string[] => args.split(/\s+/).filter(Boolean)

async function assertSameProjectSession(
  db: DB,
  currentId: string | undefined,
  targetId: string,
): Promise<void> {
  if (!isUuid(targetId)) throw new Error(`目标会话不存在：${targetId}`)
  const target = await getSession(db, targetId)
  if (!target) throw new Error(`目标会话不存在：${targetId}`)
  if (!currentId || currentId === targetId) return
  const current = await getSession(db, currentId)
  const currentProject = current?.projectId ?? null
  const targetProject = target.projectId ?? null
  if (currentProject !== null && targetProject !== null && currentProject !== targetProject) {
    throw new Error(`会话 ${targetId} 属于其他项目，不能从当前会话操作`)
  }
}

function createSlashRegistry(): SlashRegistry {
  const commands = new Map<string, SlashCommand>()
  for (const cmd of builtinCommands) {
    commands.set(cmd.name, cmd)
  }
  return {
    has: (name) => commands.has(name),
    get: (name) => commands.get(name),
    list: () => Array.from(commands.values()),
    register: (cmd) => commands.set(cmd.name, cmd),
    unregister: (name) => commands.delete(name),
  }
}

export function isSlashCommandEnabled(enabled: string[] | undefined, name: string): boolean {
  const list = enabled ?? []
  if (list.length === 0) return false
  if (list.includes('*')) return true
  const norm = name.startsWith('/') ? name.slice(1) : name
  return list.some((n) => (n.startsWith('/') ? n.slice(1) : n) === norm)
}

export function isSlashCommandRunEnabled(
  cmd: Pick<SlashCommand, 'name' | 'plugin'>,
  enabled: string[] | undefined,
): boolean {
  if (isSlashCommandEnabled(enabled, cmd.name)) return true
  if (!cmd.plugin) return false
  return !(Array.isArray(enabled) && enabled.length === 0)
}

const helpCommand: SlashCommand = {
  name: 'help',
  description: '列出可用斜杠命令',
  execute: async (_args, ctx) => {
    const enabledList = ctx.config.slashCommands?.enabled
    const commands = (ctx.slashRegistry ?? createSlashRegistry())
      .list()
      .filter((c) => isSlashCommandRunEnabled(c, enabledList))
    const width = Math.max(...commands.map((c) => `/${c.name}`.length))
    const lines = ['可用命令：']
    for (const cmd of commands) {
      const hint = cmd.argsHint ? ` ${cmd.argsHint}` : ''
      const pad = ' '.repeat(Math.max(1, width - `/${cmd.name}`.length))
      lines.push(`  /${cmd.name}${pad}${hint}  ${cmd.description}`)
    }
    return { _tag: 'text', text: lines.join('\n') }
  },
}

const compactCommand: SlashCommand = {
  name: 'compact',
  description: '手动触发上下文压缩',
  execute: async () => {
    return { _tag: 'compact' }
  },
}

const modelCommand: SlashCommand = {
  name: 'model',
  description: '查看当前会话使用的模型',
  argsHint: '',
  execute: async (_args, ctx) => {
    const model = async (): Promise<string | null> => {
      if (!ctx.sessionId) return null
      try {
        const { getLLMSegments } = await import('../session/segments.js')
        const segs = await getLLMSegments(ctx.deps.db, ctx.sessionId)
        const last = segs[segs.length - 1]
        if (last) return `${last.model}（provider: ${last.provider}）`
      } catch {}
      return null
    }
    const sessionModel = await model()
    if (ctx.channel === 'cli') {
      return {
        _tag: 'text',
        text:
          `${sessionModel ? `当前会话模型：${sessionModel}` : `默认模型：${ctx.config.defaultModel}（provider: ${ctx.config.defaultProvider}）`}\n` +
          'CLI 模式不支持会话内切换模型：新会话用 c0de chat --model <model>，' +
          '或 c0de config set defaultModel <model> 修改默认模型。',
      }
    }
    return {
      _tag: 'text',
      text:
        `${sessionModel ? `当前会话模型：${sessionModel}` : `默认模型：${ctx.config.defaultModel}（provider: ${ctx.config.defaultProvider}）`}\n` +
        '切换模型请使用聊天页底部的模型选择器。',
    }
  },
}

const clearCommand: SlashCommand = {
  name: 'clear',
  description: '清空会话消息（先归档原始内容）',
  argsHint: '[session-id] [--yes]',
  execute: async (args, ctx) => {
    const parts = splitArgs(args)
    const yes = parts.includes('--yes')
    const sessionId = parts.find((p) => p !== '--yes') ?? ctx.sessionId
    if (!sessionId) {
      return { _tag: 'error', message: 'Usage: /clear [session-id] --yes（当前会话可省略 id）' }
    }
    try {
      await assertSameProjectSession(ctx.deps.db, ctx.sessionId, sessionId)
    } catch (error) {
      return slashError(error)
    }
    if (!yes) {
      return {
        _tag: 'error',
        message:
          '清空消息不可逆。原始消息将归档到「会话归档」面板（会话页顶部「归档」按钮可查看/搜索），确认请执行 /clear --yes（或 /clear <session-id> --yes）。',
      }
    }
    const { getEntries, deleteEntriesByIds } = await import('../session/message.js')
    const entries = await getEntries(ctx.deps.db, sessionId)
    const ids = entries.map((e) => ('id' in e ? e.id : '')).filter(Boolean)
    if (ids.length > 0) {
      const { archiveOriginalEntries } = await import('../session/archive.js')
      const { generateId } = await import('../shared/index.js')
      await archiveOriginalEntries(
        ctx.deps.db,
        sessionId,
        entries,
        'clear',
        `Cleared ${ids.length} entries`,
        generateId(),
      )
      await deleteEntriesByIds(ctx.deps.db, ids)
    }
    return {
      _tag: 'success',
      message: `已清空 ${ids.length} 条消息（原内容已归档，可在会话页「归档」面板查看；历史 token/成本仍计入本会话用量统计）`,
    }
  },
}

const forkCommand: SlashCommand = {
  name: 'fork',
  description: '从指定消息处分支会话',
  argsHint: '[session-id] [message-index]',
  execute: async (args, ctx) => {
    const parts = splitArgs(args)
    let sessionId = ctx.sessionId
    let messageIndex: number | undefined
    for (const p of parts) {
      if (/^\d+$/.test(p)) {
        messageIndex = Number.parseInt(p, 10)
      } else {
        sessionId = p
      }
    }
    if (!sessionId) {
      return {
        _tag: 'error',
        message: 'Usage: /fork [session-id] [message-index]（当前会话可省略 id）',
      }
    }
    try {
      await assertSameProjectSession(ctx.deps.db, ctx.sessionId, sessionId)
    } catch (error) {
      return slashError(error)
    }
    if (messageIndex === undefined) {
      const { getMessages } = await import('../session/message.js')
      const messages = await getMessages(ctx.deps.db, sessionId)
      if (messages.length === 0) {
        return { _tag: 'error', message: 'EMPTY_SESSION: 空会话无法分支' }
      }
      messageIndex = messages.length - 1
    }
    const { forkSession } = await import('../session/branch.js')
    try {
      const forked = await forkSession(ctx.deps.db, sessionId, messageIndex, ctx.deps.hookRunner)
      return { _tag: 'success', message: `已分支到新会话：${forked.id}` }
    } catch (error) {
      return slashError(error)
    }
  },
}

const configCommand: SlashCommand = {
  name: 'config',
  description: '查看或设置配置（支持点路径）',
  argsHint: '[key] [value]',
  execute: async (args, ctx) => {
    const { redactedConfigValue, redactSecrets } = await import('./redact.js')
    if (!args) {
      return {
        _tag: 'text',
        text: `（合并视图：global + project 作用域；修改请用 /config <key> <value>，写入 project 作用域）\n${JSON.stringify(redactSecrets(ctx.config), null, 2)}`,
      }
    }
    const parts = splitArgs(args)
    const key = parts[0] ?? ''
    if (parts.length === 1) {
      try {
        const value = redactedConfigValue(ctx.config, key)
        return {
          _tag: 'text',
          text: `${key}: ${JSON.stringify(value)}（合并视图：global + project 作用域）`,
        }
      } catch (error) {
        return slashError(error)
      }
    }
    const { isConfigSetFailure, KNOWN_CONFIG_KEYS, setConfigKey } = await import('./config.js')
    try {
      const value = await setConfigKey('project', ctx.cwd, key, parts.slice(1).join(' '))
      const { refreshProjectFingerprintBestEffort } = await import('../project/index.js')
      await refreshProjectFingerprintBestEffort(ctx.deps.db, ctx.cwd)
      return {
        _tag: 'success',
        message: `${value === null ? '已取消设置' : '已设置'} ${key} (scope: project)`,
      }
    } catch (error) {
      if (isConfigSetFailure(error)) {
        if (error.code === 'SECURITY_PROJECT_SCOPE') {
          return {
            _tag: 'error',
            message:
              'security 是服务端全局参数，仅在全局作用域生效。请在全局配置（~/.c0de/config.json）中设置，或用 c0de config set --global 写入。',
          }
        }
        return {
          _tag: 'error',
          message: `未知的顶层配置键 "${error.topKey}"。有效键：${[...KNOWN_CONFIG_KEYS].join(', ')}`,
        }
      }
      return slashError(error)
    }
  },
}

const workflowCommand: SlashCommand = {
  name: 'workflow',
  description: '管理并运行工作流',
  argsHint: '[list|run|show|create|edit] [name] [args]',
  subcommands: [
    { name: 'list', description: 'List available workflows' },
    { name: 'run', description: 'Run a workflow', usage: '<name> [args]' },
    { name: 'show', description: 'Show workflow source', usage: '<name>' },
    { name: 'create', description: 'Create a workflow from file', usage: '<name> --file <path>' },
    { name: 'edit', description: 'Edit workflow source', usage: '<name>' },
  ],
  execute: async (args, ctx) => {
    const parts = splitArgs(args)
    const subcommand = parts[0] ?? 'list'

    let registry = ctx.workflowRegistry
    if (!registry) {
      registry = createWorkflowRegistry()
      for (const wf of BUILTIN_WORKFLOWS) {
        registry.register(wf)
      }
    }

    let projectWorkflows: Awaited<ReturnType<typeof discoverWorkflows>> = []
    try {
      const { resolveCwdProjectTrusted } = await import('../project/index.js')
      if (await resolveCwdProjectTrusted(ctx.deps.db, ctx.cwd)) {
        projectWorkflows = await discoverWorkflows(ctx.cwd)
      }
    } catch {}
    const projectByName = new Map(projectWorkflows.map((w) => [w.meta.name, w]))
    const resolveEntry = (name: string) => projectByName.get(name) ?? registry?.get(name)

    if (subcommand === 'list') {
      const byName = new Map(registry.list().map((w) => [w.meta.name, w]))
      for (const wf of projectWorkflows) byName.set(wf.meta.name, wf)
      const workflows = Array.from(byName.values())
      const lines = ['可用工作流：']
      for (const wf of workflows) {
        const phases = wf.meta.phases ? ` [${wf.meta.phases.join('→')}]` : ''
        lines.push(`  /${wf.meta.name}${phases}  — ${wf.meta.description} (${wf.source})`)
      }
      lines.push('')
      lines.push('用法：')
      lines.push('  /workflow run <name> [args]     — 执行工作流')
      lines.push('  /workflow create <name> --file <path>  — 从文件创建工作流')
      lines.push('  /workflow edit <name>           — 编辑工作流源码')
      lines.push('  /workflow show <name>           — 查看工作流源码')
      return { _tag: 'text', text: lines.join('\n') }
    }

    if (subcommand === 'show') {
      const name = parts[1]
      if (!name) return { _tag: 'error', message: 'Usage: /workflow show <name>' }
      const wf = resolveEntry(name)
      if (!wf) {
        return { _tag: 'error', message: `未知工作流：${name}` }
      }
      const code = wf.sourceCode ?? '// source not available'
      return {
        _tag: 'text',
        text: `// ${wf.meta.name}: ${wf.meta.description}\n\n${code}`,
      }
    }

    if (subcommand === 'create') {
      const name = parts[1]
      if (!name) return { _tag: 'error', message: 'Usage: /workflow create <name> --file <path>' }

      const fileIdx = parts.indexOf('--file')
      if (fileIdx === -1 || !parts[fileIdx + 1]) {
        return {
          _tag: 'error',
          message:
            'Usage: /workflow create <name> --file <path>\nTip: 也可通过 REST API POST /api/workflows { name, source } 创建',
        }
      }
      const filePath = parts[fileIdx + 1] ?? ''
      const resolvedPath = resolve(ctx.cwd, filePath)

      const existing = registry?.get(name) ?? projectByName.get(name)
      if (existing && !parts.includes('--yes')) {
        return {
          _tag: 'error',
          message:
            `工作流 "${name}" 已存在（${existing.source} 级），覆盖会替换其内容。` +
            '确认覆盖请加 --yes：/workflow create <name> --file <path> --yes',
        }
      }

      let source: string
      try {
        source = await import('node:fs/promises').then((fs) => fs.readFile(resolvedPath, 'utf-8'))
      } catch {
        return { _tag: 'error', message: `无法读取文件：${resolvedPath}` }
      }

      const result = await saveWorkflow(name, source, 'project', ctx.cwd)
      if (!result.ok) {
        return { _tag: 'error', message: result.error }
      }

      let projectTrusted = false
      try {
        const { refreshTrustedProjectFingerprint } = await import('../project/index.js')
        projectTrusted = await refreshTrustedProjectFingerprint(ctx.deps.db, ctx.cwd)
        if (ctx.workflowRegistry) {
          await reloadRegistry(ctx.workflowRegistry, ctx.cwd, { projectTrusted })
        }
      } catch {
        if (ctx.workflowRegistry) await reloadRegistry(ctx.workflowRegistry, ctx.cwd)
      }

      return {
        _tag: 'success',
        message: `工作流 "${name}" 已保存到 ${result.filePath}\n现在可以用 /workflow run ${name} 执行，或在对话中输入 /${name} 调用。`,
      }
    }

    if (subcommand === 'edit') {
      const name = parts[1]
      if (!name) return { _tag: 'error', message: 'Usage: /workflow edit <name>' }
      const wf = resolveEntry(name)
      if (!wf) {
        return { _tag: 'error', message: `未知工作流：${name}` }
      }
      if (wf.source === 'builtin') {
        return {
          _tag: 'error',
          message: '内置工作流不可编辑。请先复制：/workflow create <新名称> --file <路径>',
        }
      }
      if (!wf.filePath) {
        return { _tag: 'error', message: `工作流 "${name}" 的文件路径不可用` }
      }
      return {
        _tag: 'error',
        message:
          `Web 端不支持交互式编辑器。请用本地编辑器打开工作流文件后保存：\n` +
          `  ${wf.filePath}\n` +
          `保存后下次 /workflow run ${name} 会读取最新内容（项目工作流按需从磁盘发现）。` +
          `或使用 /workflow create <name> --file <path> 覆盖。`,
      }
    }

    if (subcommand === 'run') {
      const name = parts[1]
      if (!name) return { _tag: 'error', message: 'Usage: /workflow run <name> [args]' }
      const wfArgs = parts.slice(2).join(' ')

      const entry = resolveEntry(name)
      if (!entry) {
        const available = [
          ...registry.list().map((e) => e.meta.name),
          ...projectWorkflows.map((e) => e.meta.name),
        ].join(', ')
        return {
          _tag: 'error',
          message: `未知工作流："${name}"。可用：${available || '(无)'}`,
        }
      }

      let workflowProjectId: string | undefined
      try {
        const { getByDirectory } = await import('../project/index.js')
        workflowProjectId = (await getByDirectory(ctx.deps.db, ctx.cwd))?.id ?? undefined
      } catch {
        workflowProjectId = undefined
      }

      const agentConfig = buildWorkflowAgentConfig(
        ctx.config,
        ctx.deps.toolRegistry,
        workflowProjectId,
      )
      const session = await createSession(
        ctx.deps.db,
        workflowSessionTitle(name),
        workflowProjectId,
        'workflow',
        undefined,
        undefined,
        ctx.cwd,
        undefined,
        ctx.deps.hookRunner,
      )
      const startedAtMs = Date.now()
      await updateSessionLastRun(ctx.deps.db, session.id, {
        status: 'running',
        startedAt: startedAtMs,
      }).catch(() => {})
      try {
        const parent = await createAgent(session, agentConfig, ctx.deps)

        return await executeWorkflow({
          registry,
          name,
          entry,
          args: wfArgs,
          deps: ctx.deps,
          parent,
        })
      } finally {
        await updateSessionLastRun(ctx.deps.db, session.id, {
          status: 'completed',
          startedAt: startedAtMs,
        }).catch(() => {})
      }
    }

    return {
      _tag: 'error',
      message: `未知子命令：${subcommand}。可用：list, run, show, create, edit`,
    }
  },
}

const reviewCommand: SlashCommand = {
  name: 'review',
  description: '并行 diff 审查（P0-P3 分级 + ship/block 判定）',
  argsHint: '[--base <ref> | <commit>] [补充要求]',
  execute: async (args, ctx) => {
    return workflowCommand.execute(`run review ${args}`.trim(), ctx)
  },
}

const builtinCommands: SlashCommand[] = [
  helpCommand,
  compactCommand,
  modelCommand,
  clearCommand,
  forkCommand,
  configCommand,
  workflowCommand,
  reviewCommand,
]

export type { SlashRegistry }
export { builtinCommands, createSlashRegistry, parseSlashInput }
