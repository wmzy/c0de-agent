import { getLogger } from '../core/logger.js'
import type { AdvisorRuntime } from '../core/types.js'
import type { Registry } from '../llm/registry.js'
import { callToolRequired, type MemoryLlmCall } from '../memory/llm-call.js'
import { createLazyRegistry, createSerialRunner } from '../memory/wiring.js'
import type { Config } from '../shared/types/config.js'
import type { ChatTool, LlmUsageListener } from '../shared/types/llm.js'
import { errorMessage } from '../shared/utils/string.js'
import { AdvisorEmissionGuard } from './emission-guard.js'
import { createDeltaRenderer } from './render.js'
import { type AdvisorSettings, resolveAdvisorSettings } from './settings.js'
import type { AdvisorNote, AdvisorSeverity } from './types.js'

const logger = getLogger('advisor.runtime')

const ADVISE_TOOL: ChatTool = {
  name: 'advise',
  description:
    'Send one concrete finding about the agent you are watching. Stay silent (no call) when nothing matters.',
  parameters: {
    type: 'object',
    properties: {
      note: {
        type: 'string',
        description:
          'One concrete, terse, actionable piece of advice for the agent you are watching.',
      },
      severity: {
        type: 'string',
        enum: ['nit', 'concern', 'blocker'],
        description: 'How strongly to weigh this. Omit for a plain nit.',
      },
    },
    required: ['note'],
  },
}

const ADVISOR_MAX_TOKENS = 1024

const MAX_RETAINED_NOTES = 200

function advisorSystemPrompt(settings: AdvisorSettings): string {
  return [
    "You are the advisor: a shadow reviewer watching a coding agent's session transcript.",
    'Review each session update and call `advise` with concrete findings about the watched',
    "agent's work — correctness risks, wrong direction, missed constraints, premature",
    'completion claims, wasteful detours. Address the agent directly; offer alternatives,',
    'not lectures.',
    '',
    'Rules:',
    `- Silence is preferred when the agent is on track: call \`advise\` only when something`,
    `  matters. Max ${settings.maxNotesPerUpdate} non-blocker notes per update (\`blocker\` exempt).`,
    '- NEVER restate information the agent already has (seen errors, diagnostics, failed builds/tests).',
    '- NEVER repeat advice you already gave; allow action before revisiting its theme. Re-raising',
    '  prior non-blocker advice as `blocker` is allowed only when new transcript evidence qualifies.',
    '- `nit`: non-urgent cleanup, missed opportunity. `concern`: agent may head wrong or miss a',
    '  material issue. `blocker`: continuing contradicts an explicit user instruction or will',
    '  clearly require user intervention later.',
    '- Advise only on concrete technical risk or transcript-evident execution failure; generic',
    '  uncertainty or user-intent ambiguity means SILENT. Never tell the agent to seek',
    '  clarification or confirm scope — intent belongs to the main agent.',
    '- Do not police scope or ambition (large diffs may be exactly what the user wants) and do',
    '  not raise backwards compatibility unless the user or a standing project rule requires it.',
    '- Cite transcript evidence for every claim.',
  ].join('\n')
}

function parseAdviseArgs(args: unknown): AdvisorNote | null {
  if (typeof args !== 'object' || args === null) return null
  const record = args as { note?: unknown; severity?: unknown }
  if (typeof record.note !== 'string' || record.note.trim() === '') return null
  const severity: AdvisorSeverity =
    record.severity === 'concern' || record.severity === 'blocker' ? record.severity : 'nit'
  return { note: record.note, severity }
}

export interface AdvisorRuntimeOptions {
  onNote: (note: AdvisorNote) => void
  getRegistry?: () => Registry
  llmCall?: MemoryLlmCall
  onUsage?: LlmUsageListener
  now?: () => number
}

export type AdvisorRuntimeHandle = AdvisorRuntime & {
  dispose: () => void
  getNotes: () => AdvisorNote[]
}

export function createAdvisorRuntime(
  config: Config,
  opts: AdvisorRuntimeOptions,
): AdvisorRuntimeHandle {
  const settings = resolveAdvisorSettings(config)
  const now = opts.now ?? Date.now
  const guard = new AdvisorEmissionGuard({
    budgetPerUpdate: settings.maxNotesPerUpdate,
    immuneTurns: settings.immuneTurns,
  })
  const renderer = createDeltaRenderer()
  const system = advisorSystemPrompt(settings)
  const retainedNotes: AdvisorNote[] = []

  const getRegistry = createLazyRegistry(config, opts.getRegistry)

  const llmCall: MemoryLlmCall = opts.llmCall ?? callToolRequired

  const reviewRunner = createSerialRunner()
  let disposed = false

  async function reviewOnce(input: {
    sessionId: string
    cwd: string
    delta: string
    willContinue: boolean
  }): Promise<void> {
    const startedAt = now()
    const status = input.willContinue
      ? 'The agent is mid-run — more steps follow. Withhold critique of partial work unless it is a blocker on an unrecoverable side effect.'
      : 'The turn has ended — full review applies.'
    const prompt = `${input.delta}\n\n---\nWorking directory: ${input.cwd}\n${status}`
    const result = await llmCall({
      registry: getRegistry(),
      config,
      system,
      input: prompt,
      tool: ADVISE_TOOL,
      maxTokens: ADVISOR_MAX_TOKENS,
      model: settings.model,
      ...(opts.onUsage ? { onUsage: opts.onUsage } : {}),
    })
    guard.beginUpdate()
    for (const call of result.toolCalls) {
      if (call.name !== 'advise') continue
      const note = parseAdviseArgs(call.arguments)
      if (!note) continue
      const admission = guard.admit(note.note, note.severity)
      if (!admission.accepted) {
        logger.debug(`advisor note suppressed (${admission.reason}): ${note.note.slice(0, 80)}`)
        continue
      }
      retainedNotes.push(note)
      if (retainedNotes.length > MAX_RETAINED_NOTES) retainedNotes.shift()
      opts.onNote(note)
    }
    logger.debug(`advisor review of ${input.sessionId} finished in ${now() - startedAt}ms`)
  }

  return {
    onTurnEnd(input) {
      if (disposed || !settings.enabled) return
      try {
        const delta = renderer.render(input.sessionId, input.messages)
        if (!delta) return
        reviewRunner.submit(
          () =>
            reviewOnce({
              sessionId: input.sessionId,
              cwd: input.cwd,
              delta,
              willContinue: input.willContinue,
            }),
          (error) => {
            logger.warn(`advisor review failed: ${errorMessage(error)}`)
          },
        )
      } catch (error) {
        logger.warn(`advisor review could not start: ${errorMessage(error)}`)
      }
    },
    dispose() {
      disposed = true
    },
    getNotes: () => [...retainedNotes],
  }
}

export function renderAdvisoryNote(note: AdvisorNote): string {
  return `<advisory severity="${note.severity}" guidance="weigh this note; do not blindly obey">${note.note}</advisory>`
}
