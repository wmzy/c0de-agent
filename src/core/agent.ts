import { resolveRoute } from '../llm/registry.js'
import { appendMessage, getMessages } from '../session/message.js'
import { getLLMSegments } from '../session/segments.js'
import { generateId } from '../shared/index.js'
import type { AgentConfig, AgentEvent, AgentState } from '../shared/types/agent.js'
import type { MessageContent, Session } from '../shared/types/message.js'
import { getLatestTodoPhasesFromMessages } from '../tools/builtin/todo.js'
import { listTools } from '../tools/registry.js'
import { createTokenBudget, estimateBudget } from './context.js'
import { agentLoop } from './loop.js'
import { DEFAULT_SESSION_TITLE, generateSessionTitle } from './title.js'
import type { AgentDependencies } from './types.js'

async function createAgent(
  session: Session,
  config: AgentConfig,
  deps: AgentDependencies,
): Promise<AgentState> {
  const messages = await getMessages(deps.db, session.id)
  const used = estimateBudget(messages)
  const segments = await getLLMSegments(deps.db, session.id)

  const allTools = listTools(deps.toolRegistry, { config: {}, cwd: deps.cwd })
  const tools = allTools.filter((t) => config.tools.includes(t.name))

  let contextWindow = 128_000
  try {
    const { capabilities } = resolveRoute(deps.llmRegistry, config.provider, config.model)
    contextWindow = capabilities.contextWindow
  } catch {}
  const reserveTokens = deps.config.compaction.reserveTokens
  const tokenBudget = createTokenBudget(
    contextWindow,
    reserveTokens > 0 ? { reserved: reserveTokens } : undefined,
  )

  const storedLoaded = Array.isArray(session.metadata.loadedTools)
    ? session.metadata.loadedTools.filter((name): name is string => typeof name === 'string')
    : []
  const loadedTools = storedLoaded.filter((name) => tools.some((t) => t.name === name))

  return {
    id: generateId(),
    session,
    messages,
    tools,
    loadedTools,
    config,
    status: { _tag: 'idle' },
    abortController: new AbortController(),
    steeringQueue: [],
    segments,
    tokenBudget: { ...tokenBudget, used },
    calibrationFactor: 1.0,
    todoPhases: getLatestTodoPhasesFromMessages(messages),
    ...(deps.config.compaction.compactionModel
      ? { compactionModel: deps.config.compaction.compactionModel }
      : {}),
  }
}

async function* runAgent(
  state: AgentState,
  userInput: MessageContent[],
  deps: AgentDependencies,
): AsyncGenerator<AgentEvent> {
  if (deps.hookRunner) {
    try {
      await deps.hookRunner.fireHooks('agent:start', { config: state.config })
    } catch {}
  }
  try {
    const last = state.messages[state.messages.length - 1]
    const isDupUser =
      last?.role === 'user' &&
      last.content.length === userInput.length &&
      last.content.every((p, i) => {
        const q = userInput[i]
        if (p._tag === 'text' && q?._tag === 'text') return p.text === q.text
        if (p._tag === 'image' && q?._tag === 'image')
          return p.mediaType === q.mediaType && p.data === q.data
        return false
      })

    if (!isDupUser && userInput.length > 0) {
      await appendMessage(deps.db, state.session.id, {
        role: 'user',
        content: userInput,
      })
    }

    const titleText = userInput
      .filter((p) => p._tag === 'text')
      .map((p) => (p._tag === 'text' ? p.text : ''))
      .join('')

    if (state.session.title === DEFAULT_SESSION_TITLE && state.messages.length === 0) {
      void generateSessionTitle(
        {
          db: deps.db,
          llmRegistry: deps.llmRegistry,
          config: deps.config,
          projectId: state.session.projectId ?? null,
          ...(deps.titleChatFn ? { chatFn: deps.titleChatFn } : {}),
        },
        state.session.id,
        titleText,
        state.config.provider,
        state.config.model,
      ).catch(() => {})
    }

    state.status = { _tag: 'running', turnCount: 0 }

    yield* agentLoop(state, deps)
  } finally {
    if (deps.hookRunner) {
      try {
        await deps.hookRunner.fireHooks('agent:end', {})
      } catch {}
    }
  }
}

function pauseAgent(state: AgentState, reason?: string): void {
  if (state.status._tag !== 'running') return
  state.status = { _tag: 'paused', pauseReason: reason ?? 'User requested pause' }
}

function resumeAgent(state: AgentState): void {
  if (state.status._tag !== 'paused') return
  state.status = { _tag: 'running', turnCount: 0 }
}

function abortAgent(state: AgentState): void {
  state.abortController.abort()
  if (state.status._tag === 'running' || state.status._tag === 'paused') {
    state.status = { _tag: 'stopped', reason: 'aborted' }
  }
}

export { abortAgent, createAgent, pauseAgent, resumeAgent, runAgent }
