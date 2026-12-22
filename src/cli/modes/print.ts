import { resolve } from 'node:path'
import {
  type AdvisorRuntimeHandle,
  createAdvisorRuntime,
  renderAdvisoryNote,
  resolveAdvisorSettings,
} from '../../advisor/index.js'
import { abortAgent, createAgent, runAgent } from '../../core/agent.js'
import { collectAssistantText } from '../../core/loop/stream-collect.js'
import type { LoopDeps } from '../../core/loop.js'
import { buildMagicKeywordNotices } from '../../core/magic-keywords.js'
import { preflightRoute } from '../../core/provider-registry.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import { injectSteering } from '../../core/steering.js'
import { BUILTIN_WORKFLOWS } from '../../core/workflows/index.js'
import { createSharpshooterBackend, resolveMemorySettings } from '../../memory/index.js'
import { getByDirectory } from '../../project/index.js'
import { createSession, requireContinuableSession } from '../../session/session.js'
import { upgradeTemporarySession } from '../../session/trash.js'
import type { AgentConfig, AgentEvent } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import type { Session } from '../../shared/types/message.js'
import { PROJECT_BOUND_TOOLS, resolveEnabledToolNames } from '../../tools/index.js'

type PrintOptions = {
  model?: string
  format?: 'text' | 'json'
  maxTokens?: number
  sessionId?: string
  onEvent?: (event: AgentEvent) => void
  abortSignal?: AbortSignal
}

async function runPrintMode(
  config: Config,
  message: string,
  deps: LoopDeps,
  opts: PrintOptions = {},
): Promise<string> {
  let session: Session
  if (opts.sessionId) {
    const existing = await requireContinuableSession(deps.db, opts.sessionId)
    const worktree = existing.worktreePath
    if (worktree && resolve(worktree) !== resolve(deps.cwd)) {
      throw new Error(
        `该会话的工作目录（${worktree}）与当前目录（${deps.cwd}）不一致。` +
          `请先切换到会话目录再续接：\n  cd "${worktree}"\n` +
          `（会话绑定项目时，工具必须在原目录执行，否则看板与文件操作会分裂到两个目录）`,
      )
    }
    if (existing.agentType === 'print' || existing.agentType === 'workflow') {
      await upgradeTemporarySession(deps.db, opts.sessionId)
    }
    session = existing
  } else {
    const existing = await getByDirectory(deps.db, deps.cwd)
    session = await createSession(
      deps.db,
      'cli-print',
      existing?.id,
      'print',
      'cli',
      undefined,
      deps.cwd,
    )
  }

  const agentConfig: AgentConfig = {
    provider: config.defaultProvider,
    model: opts.model ?? config.defaultModel,
    tools: resolveEnabledToolNames(deps.toolRegistry, config).filter(
      (n) => Boolean(session.projectId) || !PROJECT_BOUND_TOOLS.has(n),
    ),
    plugins: config.plugins.enabled,
    ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
  }

  const pre = preflightRoute(
    deps.llmRegistry,
    config.providers,
    agentConfig.provider,
    agentConfig.model,
  )
  if (!pre.ok) {
    if (pre.reason === 'model-not-found') {
      throw new Error(
        `provider「${agentConfig.provider}」没有名为「${agentConfig.model}」的模型。` +
          `已配置模型：${pre.knownModels.join(', ')}（可用 \`c0de chat --model <model>\` 指定）。`,
      )
    }
    if (pre.reason === 'no-providers') {
      throw new Error(
        '未配置可用的 AI 服务。请运行 `c0de serve` 并在「设置 → Provider」中添加 API 服务并测试连接，' +
          '或使用 `c0de config set` 配置 providers。',
      )
    }
    throw new Error(
      `未找到名为「${agentConfig.provider}」的 AI 服务。已配置：${pre.configured.join(', ')}。` +
        `请检查拼写，或用 \`c0de config set defaultProvider <name>\` 修正默认服务。`,
    )
  }

  const state = await createAgent(session, agentConfig, deps)

  const memoryBackend =
    resolveMemorySettings(config).backend === 'sharpshooter'
      ? createSharpshooterBackend(config)
      : undefined
  if (memoryBackend) {
    try {
      memoryBackend.startExtractor({
        sessionId: session.id,
        projectId: session.projectId,
        cwd: deps.cwd,
        messages: state.messages.map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content
            .filter((p) => p._tag === 'text')
            .map((p) => (p._tag === 'text' ? p.text : ''))
            .join('\n'),
        })),
        current: { role: 'user', content: message },
      })
    } catch {}
  }

  let advisorRuntime: AdvisorRuntimeHandle | undefined
  if (resolveAdvisorSettings(deps.config).enabled) {
    const advisorUsage = createLlmUsageListener({
      db: deps.db,
      sessionId: session.id,
      projectId: session.projectId ?? null,
      registry: deps.llmRegistry,
      domain: 'advisor',
    })
    advisorRuntime = createAdvisorRuntime(deps.config, {
      onNote: (note) => injectSteering(state, renderAdvisoryNote(note)),
      ...(advisorUsage ? { onUsage: advisorUsage } : {}),
    })
    deps.advisorRuntime = advisorRuntime
  }

  for (const notice of buildMagicKeywordNotices(message, {
    tools: agentConfig.tools,
    config: config.magicKeywords,
    workflowList: BUILTIN_WORKFLOWS.map((w) => ({
      name: w.meta.name,
      description: w.meta.description,
    })),
  })) {
    injectSteering(state, notice.content)
  }

  const onAbort = (): void => {
    abortAgent(state)
  }
  if (opts.abortSignal) {
    if (opts.abortSignal.aborted) {
      throw new Error('已中止')
    }
    opts.abortSignal.addEventListener('abort', onAbort, { once: true })
  }

  try {
    const events: AgentEvent[] = []
    for await (const event of runAgent(state, [{ _tag: 'text', text: message }], deps)) {
      events.push(event)
      opts.onEvent?.(event)
    }

    if (opts.abortSignal?.aborted) {
      throw new Error('已中止')
    }

    const terminal = events.find((e) => e._tag === 'error' && e.error._tag === 'unexpected')
    if (terminal && terminal._tag === 'error' && terminal.error._tag === 'unexpected') {
      throw new Error(terminal.error.message)
    }

    return collectAssistantText(events)
  } finally {
    opts.abortSignal?.removeEventListener('abort', onAbort)
    await memoryBackend?.flushExtraction().catch(() => {})
    advisorRuntime?.dispose()
  }
}

export type { PrintOptions }
export { runPrintMode }
