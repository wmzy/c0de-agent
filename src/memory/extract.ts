import { getLogger } from '../core/logger.js'
import type { Registry } from '../llm/registry.js'
import type { ChatTool, LlmUsageListener } from '../shared/types/llm.js'
import { redactSecretText } from '../shared/utils/secret-redact.js'
import { callToolRequired, type MemoryLlmCall, type MemoryLlmConfig } from './llm-call.js'
import { EXTRACT_SYSTEM_PROMPT, renderExtractInput } from './prompts.js'
import { appendDelta } from './storage.js'
import type {
  SharpshooterDelta,
  SharpshooterDeltaKind,
  SharpshooterDeltaSource,
  SharpshooterFriction,
} from './types.js'

const logger = getLogger('memory.extract')

export interface MemoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface SharpshooterEnvelope {
  prompt: string
  previousHuman?: string
  assistantContext?: string
}

const SHARPSHOOTER_DELTA_KINDS: Record<SharpshooterDeltaKind, true> = {
  architecture_decision: true,
  product_decision: true,
  style_decision: true,
  constraint: true,
  rejected_approach: true,
  correction: true,
}

const SHARPSHOOTER_DELTA_SOURCES: Record<SharpshooterDeltaSource, true> = {
  explicit_user: true,
  contextual_resolution: true,
}

export const RECORD_DELTAS_TOOL: ChatTool = {
  name: 'record_deltas',
  description: 'Record every durable project-decision delta supported by the current user prompt.',
  parameters: {
    type: 'object',
    properties: {
      deltas: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: [
                'architecture_decision',
                'product_decision',
                'style_decision',
                'constraint',
                'rejected_approach',
                'correction',
              ],
            },
            statement: { type: 'string' },
            rejectedAlternative: { type: 'string' },
            rationale: { type: 'string' },
            source: { type: 'string', enum: ['explicit_user', 'contextual_resolution'] },
            evidence: { type: 'string' },
            friction: {
              type: 'object',
              properties: {
                corrective: { type: 'boolean' },
                regression: { type: 'boolean' },
                subtle: { type: 'boolean' },
              },
              required: ['corrective', 'regression', 'subtle'],
            },
          },
          required: ['kind', 'statement', 'source', 'evidence', 'friction'],
        },
      },
    },
    required: ['deltas'],
  },
}

const MIN_PROMPT_LENGTH_FLOOR = 2

let segmenter: Intl.Segmenter | undefined

function getSegmenter(): Intl.Segmenter {
  segmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' })
  return segmenter
}

export function countGraphemes(text: string): number {
  let count = 0
  for (const _ of getSegmenter().segment(text)) count += 1
  return count
}

export function passesExtractionGate(prompt: string, minLength: number): boolean {
  const trimmed = prompt.trim()
  if (!trimmed || trimmed.startsWith('/')) return false
  return countGraphemes(trimmed) >= Math.max(MIN_PROMPT_LENGTH_FLOOR, minLength)
}

export function cleanEnvelopeContext(text: string, maxChars: number): string | undefined {
  const cleaned = text
    .replace(/(```|~~~)[\s\S]*?\1/g, '[code omitted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  return cleaned.slice(0, maxChars)
}

export function buildExtractionEnvelope(
  messages: readonly MemoryMessage[],
  current?: MemoryMessage,
): SharpshooterEnvelope | undefined {
  let currentUserIndex = messages.length
  if (current) {
    const index = messages.lastIndexOf(current)
    currentUserIndex = index >= 0 ? index : messages.length
  } else {
    currentUserIndex = -1
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index]?.role === 'user') {
        currentUserIndex = index
        break
      }
    }
    if (currentUserIndex < 0) return undefined
  }

  const currentMessage = current ?? messages[currentUserIndex]
  if (currentMessage?.role !== 'user') return undefined
  const currentPrompt = currentMessage.content.trim()
  if (!currentPrompt) return undefined

  let previousHuman: string | undefined
  let assistantContext: string | undefined
  for (let index = currentUserIndex - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message) continue
    if (previousHuman === undefined && message.role === 'user') {
      previousHuman = cleanEnvelopeContext(message.content, 400)
    }
    if (assistantContext === undefined && message.role === 'assistant') {
      assistantContext = cleanEnvelopeContext(message.content, 800)
    }
    if (previousHuman !== undefined && assistantContext !== undefined) break
  }

  return {
    prompt: currentPrompt,
    ...(previousHuman !== undefined ? { previousHuman } : {}),
    ...(assistantContext !== undefined ? { assistantContext } : {}),
  }
}

interface DeltaCandidate {
  kind?: unknown
  statement?: unknown
  rejectedAlternative?: unknown
  rationale?: unknown
  source?: unknown
  evidence?: unknown
  friction?: unknown
}

function parseFriction(value: unknown): SharpshooterFriction | undefined {
  if (!value || typeof value !== 'object') return undefined
  const friction = value as Record<string, unknown>
  if (
    typeof friction.corrective !== 'boolean' ||
    typeof friction.regression !== 'boolean' ||
    typeof friction.subtle !== 'boolean'
  ) {
    return undefined
  }
  return {
    corrective: friction.corrective,
    regression: friction.regression,
    subtle: friction.subtle,
  }
}

export function admitDelta(
  candidate: unknown,
  currentPrompt: string,
  sessionId: string,
  now: number = Date.now(),
): SharpshooterDelta | undefined {
  if (!candidate || typeof candidate !== 'object') {
    logger.debug('extraction rejected non-object delta')
    return undefined
  }
  const raw = candidate as DeltaCandidate
  if (typeof raw.statement !== 'string' || !raw.statement.trim()) {
    logger.debug('extraction rejected delta with empty statement')
    return undefined
  }
  if (typeof raw.evidence !== 'string' || !raw.evidence || !currentPrompt.includes(raw.evidence)) {
    logger.debug('extraction rejected delta with unverifiable evidence')
    return undefined
  }
  if (typeof raw.kind !== 'string' || !Object.hasOwn(SHARPSHOOTER_DELTA_KINDS, raw.kind)) {
    logger.debug('extraction rejected delta with invalid kind')
    return undefined
  }
  if (typeof raw.source !== 'string' || !Object.hasOwn(SHARPSHOOTER_DELTA_SOURCES, raw.source)) {
    logger.debug('extraction rejected delta with invalid source')
    return undefined
  }
  const friction = parseFriction(raw.friction)
  if (!friction) {
    logger.debug('extraction rejected delta with invalid friction')
    return undefined
  }

  return {
    v: 1,
    kind: raw.kind as SharpshooterDeltaKind,
    statement: redactSecretText(raw.statement.trim()),
    ...(typeof raw.rejectedAlternative === 'string' && raw.rejectedAlternative.trim()
      ? { rejectedAlternative: redactSecretText(raw.rejectedAlternative.trim()) }
      : {}),
    ...(typeof raw.rationale === 'string' && raw.rationale.trim()
      ? { rationale: redactSecretText(raw.rationale.trim()) }
      : {}),
    source: raw.source as SharpshooterDeltaSource,
    evidence: redactSecretText(raw.evidence),
    friction,
    sessionId,
    ts: now,
  }
}

const EXTRACTION_MAX_TOKENS = 2048

export async function runExtraction(opts: {
  registry: Registry
  config: MemoryLlmConfig
  memoriesRoot: string
  cwd: string
  sessionId: string
  envelope: SharpshooterEnvelope
  llmCall?: MemoryLlmCall
  onDelta?: (delta: SharpshooterDelta) => void
  onUsage?: LlmUsageListener
  signal?: AbortSignal
}): Promise<number> {
  const llm = opts.llmCall ?? callToolRequired
  const response = await llm({
    registry: opts.registry,
    config: opts.config,
    system: EXTRACT_SYSTEM_PROMPT,
    input: renderExtractInput(opts.envelope),
    tool: RECORD_DELTAS_TOOL,
    maxTokens: EXTRACTION_MAX_TOKENS,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onUsage ? { onUsage: opts.onUsage } : {}),
  })

  let admitted = 0
  for (const call of response.toolCalls) {
    if (call.name !== RECORD_DELTAS_TOOL.name) continue
    const args = call.arguments as { deltas?: unknown } | null
    if (!args || typeof args !== 'object' || !Array.isArray(args.deltas)) {
      logger.debug('extraction rejected malformed record_deltas call')
      continue
    }
    for (const candidate of args.deltas) {
      const delta = admitDelta(candidate, opts.envelope.prompt, opts.sessionId)
      if (!delta) continue
      await appendDelta(opts.memoriesRoot, opts.cwd, delta)
      admitted += 1
      opts.onDelta?.(delta)
    }
  }
  return admitted
}
