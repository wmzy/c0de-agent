import * as fs from 'node:fs/promises'
import { dirname } from 'node:path'
import { getLogger } from '../core/logger.js'
import type { ToolDef } from '../shared/types/tool.js'
import { redactSecretText } from '../shared/utils/secret-redact.js'
import { errorMessage, headChars } from '../shared/utils/string.js'
import type { SharpshooterBackend } from './backend.js'
import { acquireBankLock, memoryFilePath } from './storage.js'

const logger = getLogger('memory.learn')

export const LEARNED_FILE = 'learned.md'

export const LEARNED_MAX_ENTRIES = 100
export const LEARNED_MEMORY_LIMIT = 2000
export const LEARNED_CONTEXT_LIMIT = 400

// biome-ignore lint/suspicious/noControlCharactersInRegex: 刻意剔除 C0/DEL 控制字符，保证 learned 条目单行不变式
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F]/g

export function neutralizeInjection(text: string): string {
  return text
    .replace(/[<>`~]/g, '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeLearnedKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

export interface LearnedEntry {
  memory: string
  context?: string
}

export function parseLearned(content: string): LearnedEntry[] {
  const entries: LearnedEntry[] = []
  let current: LearnedEntry | null = null
  for (const line of content.split('\n')) {
    if (line.startsWith('- ')) {
      current = { memory: line.slice(2).trim() }
      entries.push(current)
    } else if (current && line.startsWith('  - ')) {
      current.context = line.slice(4).trim()
    }
  }
  return entries.filter((entry) => entry.memory.length > 0)
}

export function renderLearned(entries: readonly LearnedEntry[]): string {
  return entries
    .map((entry) =>
      entry.context ? `- ${entry.memory}\n  - ${entry.context}` : `- ${entry.memory}`,
    )
    .join('\n')
}

export function mergeLearned(
  entries: readonly LearnedEntry[],
  memory: string,
  context?: string,
  opts: { maxEntries?: number; memoryLimit?: number; contextLimit?: number } = {},
): { entries: LearnedEntry[]; added: boolean } {
  const maxEntries = opts.maxEntries ?? LEARNED_MAX_ENTRIES
  const memoryLimit = opts.memoryLimit ?? LEARNED_MEMORY_LIMIT
  const contextLimit = opts.contextLimit ?? LEARNED_CONTEXT_LIMIT

  const cleanedMemory = neutralizeInjection(memory)
  if (!cleanedMemory) return { entries: [...entries], added: false }
  const entry: LearnedEntry = {
    memory: truncateWithEllipsis(cleanedMemory, memoryLimit),
  }
  const cleanedContext = context !== undefined ? neutralizeInjection(context) : ''
  if (cleanedContext) entry.context = truncateWithEllipsis(cleanedContext, contextLimit)

  const key = normalizeLearnedKey(entry.memory)
  const twin = entries.find((existing) => normalizeLearnedKey(existing.memory) === key)
  if (twin?.context !== undefined && entry.context === undefined) entry.context = twin.context
  const kept = entries.filter((existing) => normalizeLearnedKey(existing.memory) !== key)
  return { entries: [entry, ...kept].slice(0, maxEntries), added: true }
}

function truncateWithEllipsis(text: string, limit: number): string {
  return text.length <= limit ? text : `${headChars(text, Math.max(0, limit - 1)).trimEnd()}…`
}

export function readLearned(memoriesRoot: string, cwd: string): Promise<LearnedEntry[]> {
  return fs
    .readFile(memoryFilePath(memoriesRoot, cwd, LEARNED_FILE), 'utf-8')
    .catch(() => '')
    .then((content) =>
      parseLearned(content).map((entry) => ({
        memory: redactSecretText(neutralizeInjection(entry.memory)),
        ...(entry.context !== undefined
          ? { context: redactSecretText(neutralizeInjection(entry.context)) }
          : {}),
      })),
    )
}

export async function appendLearned(
  memoriesRoot: string,
  cwd: string,
  memory: string,
  context?: string,
): Promise<{ added: boolean; total: number }> {
  const lock = await acquireBankLock(memoriesRoot, cwd, 'learn')
  if (!lock) throw new Error('learned memory is being written elsewhere; retry shortly')
  try {
    const existing = parseLearned(
      await fs.readFile(memoryFilePath(memoriesRoot, cwd, LEARNED_FILE), 'utf-8').catch(() => ''),
    )
    const merged = mergeLearned(existing, memory, context)
    if (!merged.added) return { added: false, total: existing.length }
    const onDisk = merged.entries.map((entry) => ({
      memory: redactSecretText(entry.memory),
      ...(entry.context !== undefined ? { context: redactSecretText(entry.context) } : {}),
    }))
    const file = memoryFilePath(memoriesRoot, cwd, LEARNED_FILE)
    await fs.mkdir(dirname(file), { recursive: true })
    await fs.writeFile(file, `${renderLearned(onDisk)}\n`, 'utf-8')
    return { added: true, total: onDisk.length }
  } finally {
    await lock.release()
  }
}

export function createLearnTool(backend: SharpshooterBackend): ToolDef {
  return {
    name: 'learn',
    description:
      'Record a durable project decision, preference, constraint, or lesson the user taught you, so future sessions remember it. Use ONLY for things the user explicitly stated or accepted — never for task state or speculation. Keep memory to one timeless normative sentence; put the reason in context.',
    parameters: {
      type: 'object',
      properties: {
        memory: {
          type: 'string',
          description:
            'One timeless normative sentence the user decided (no paths, no task state).',
        },
        context: {
          type: 'string',
          description: 'Optional short "because/when" clause for the decision.',
        },
      },
      required: ['memory'],
    },
    permission: 'ask',
    execute: async (input: unknown, ctx) => {
      const { memory, context } = (input ?? {}) as { memory?: unknown; context?: unknown }
      if (typeof memory !== 'string' || !memory.trim()) {
        return { _tag: 'error', error: 'learn requires a non-empty "memory" string' }
      }
      const contextText = typeof context === 'string' && context.trim() ? context : undefined
      try {
        const result = await backend.learn(ctx.cwd, memory, contextText)
        if (!result.added) {
          return { _tag: 'error', error: 'memory was empty after sanitization; nothing recorded' }
        }
        return {
          _tag: 'success',
          output: `Recorded. learned memory now holds ${result.total} entries.`,
        }
      } catch (error) {
        const message = errorMessage(error)
        logger.warn(`learn tool failed: ${message}`)
        return { _tag: 'error', error: message }
      }
    },
  }
}
