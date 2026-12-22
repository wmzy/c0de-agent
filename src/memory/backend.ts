import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { resolveGlobalConfigDir } from '../core/config.js'
import { getLogger } from '../core/logger.js'
import type { Registry } from '../llm/registry.js'
import type { Config } from '../shared/types/config.js'
import type { LlmUsageListener } from '../shared/types/llm.js'
import { errorMessage } from '../shared/utils/string.js'
import {
  type ConsolidationResult,
  nextConsolidationAt,
  runConsolidation,
  truncateApproxTokens,
} from './consolidate.js'
import {
  buildExtractionEnvelope,
  type MemoryMessage,
  passesExtractionGate,
  runExtraction,
} from './extract.js'
import { appendLearned, readLearned } from './learn.js'
import type { MemoryLlmCall } from './llm-call.js'
import { resolveMemorySettings } from './settings.js'
import { clearBank, memoryFilePath, projectBankSegment, queueDepth, readState } from './storage.js'
import type { SharpshooterMemoryFile } from './types.js'
import { createLazyRegistry, createSerialRunner } from './wiring.js'

const logger = getLogger('memory.backend')

export interface SharpshooterBackend {
  readonly memoriesRoot: string
  loadContext: (cwd: string) => Promise<string | null>
  startExtractor: (opts: {
    sessionId: string
    projectId: string | null
    cwd: string
    messages: readonly MemoryMessage[]
    current?: MemoryMessage
  }) => void
  flushExtraction: (timeoutMs?: number) => Promise<void>
  runConsolidationNow: (cwd: string) => Promise<ConsolidationResult>
  clearMemory: (cwd: string) => Promise<void>
  consolidateIfDue: (cwd: string) => Promise<ConsolidationResult>
  schedulerTick: () => Promise<void>
  learn: (
    cwd: string,
    memory: string,
    context?: string,
  ) => Promise<{ added: boolean; total: number }>
}

interface ContextCacheEntry {
  text: string | null
  dirty: boolean
}

const sharedContextCache = new Map<string, ContextCacheEntry>()

const CONTEXT_HEADER =
  '# Project decision memory (sharpshooter)\n\nFriction-earned project decisions — follow them unless the user explicitly overrides them in the current conversation.'

export function createSharpshooterBackend(
  config: Config,
  opts: {
    getRegistry?: () => Registry
    memoriesRoot?: string
    llmCall?: MemoryLlmCall
    usageListenerFor?: (
      sessionId: string | null,
      projectId: string | null,
    ) => LlmUsageListener | undefined
  } = {},
): SharpshooterBackend {
  const memoriesRoot = opts.memoriesRoot ?? join(resolveGlobalConfigDir(), 'memories')
  const settings = resolveMemorySettings(config)
  const llmConfig = config
  const getRegistry = createLazyRegistry(config, opts.getRegistry)

  const activeCwds = new Set<string>()

  const cacheKey = (cwd: string): string => `${memoriesRoot}:${projectBankSegment(cwd)}`

  const markDirty = (cwd: string): void => {
    const entry = sharedContextCache.get(cacheKey(cwd))
    if (entry) entry.dirty = true
  }

  const consolidate = async (cwd: string, force: boolean): Promise<ConsolidationResult> => {
    const result = await runConsolidation({
      registry: getRegistry(),
      config: llmConfig,
      memoriesRoot,
      cwd,
      force,
      ...(opts.llmCall ? { llmCall: opts.llmCall } : {}),
      ...(() => {
        const onUsage = opts.usageListenerFor?.(null, null)
        return onUsage ? { onUsage } : {}
      })(),
      onApplied: () => markDirty(cwd),
    })
    if (result.ran) markDirty(cwd)
    return result
  }

  async function buildContext(cwd: string): Promise<string | null> {
    const files = await Promise.all([
      readMemoryFile(cwd, 'architecture.md'),
      readMemoryFile(cwd, 'product.md'),
      readMemoryFile(cwd, 'style.md'),
      readLearned(memoriesRoot, cwd),
    ])
    const sections: string[] = []
    const push = (title: string, body: string): void => {
      if (body) sections.push(`## ${title}\n\n${body}`)
    }
    push('architecture', files[0])
    push('product', files[1])
    push('style', files[2])
    if (files[3].length > 0) {
      push(
        'learned',
        files[3].map((e) => (e.context ? `${e.memory} (${e.context})` : e.memory)).join('\n'),
      )
    }
    if (sections.length === 0) return null
    return truncateApproxTokens(
      [CONTEXT_HEADER, ...sections].join('\n\n'),
      settings.sharpshooter.injectionTokenLimit,
    )
  }

  async function readMemoryFile(cwd: string, file: SharpshooterMemoryFile): Promise<string> {
    return fs
      .readFile(memoryFilePath(memoriesRoot, cwd, file), 'utf-8')
      .then((text) => text.trim())
      .catch(() => '')
  }

  const consolidateIfDue = async (cwd: string): Promise<ConsolidationResult> => {
    const [depth, state] = await Promise.all([
      queueDepth(memoriesRoot, cwd),
      Promise.resolve(readState(memoriesRoot, cwd)),
    ])
    const due = Date.now() >= nextConsolidationAt(state, settings.sharpshooter.intervalMinutes)
    if (depth === 0 && !due) return { ran: false, reason: 'not_due' as const }
    return consolidate(cwd, false)
  }

  const extractionRunner = createSerialRunner()

  return {
    memoriesRoot,
    async loadContext(cwd) {
      activeCwds.add(cwd)
      const key = cacheKey(cwd)
      const cached = sharedContextCache.get(key)
      if (cached && !cached.dirty) return cached.text
      const text = await buildContext(cwd)
      sharedContextCache.set(key, { text, dirty: false })
      return text
    },
    startExtractor({ sessionId, projectId, cwd, messages, current }) {
      try {
        const envelope = buildExtractionEnvelope(messages, current)
        if (!envelope) return
        if (!passesExtractionGate(envelope.prompt, settings.sharpshooter.minPromptLength)) return
        activeCwds.add(cwd)
        extractionRunner.submit(
          () =>
            runExtraction({
              registry: getRegistry(),
              config: llmConfig,
              memoriesRoot,
              cwd,
              sessionId,
              envelope,
              ...(opts.llmCall ? { llmCall: opts.llmCall } : {}),
              ...(() => {
                const onUsage = opts.usageListenerFor?.(sessionId, projectId)
                return onUsage ? { onUsage } : {}
              })(),
              onDelta: () => markDirty(cwd),
            }),
          (error) => {
            logger.debug(`sharpshooter extraction failed: ${errorMessage(error)}`)
          },
        )
      } catch (error) {
        logger.debug(`sharpshooter extraction could not start: ${errorMessage(error)}`)
      }
    },
    flushExtraction: (timeoutMs) => extractionRunner.flush(timeoutMs),
    runConsolidationNow: (cwd) => consolidate(cwd, true),
    async clearMemory(cwd) {
      sharedContextCache.delete(cacheKey(cwd))
      await clearBank(memoriesRoot, cwd)
    },
    consolidateIfDue,
    async schedulerTick() {
      for (const cwd of activeCwds) {
        try {
          await consolidateIfDue(cwd)
        } catch (error) {
          logger.debug(`scheduler tick failed for ${cwd}: ${errorMessage(error)}`)
        }
      }
    },
    async learn(cwd, memory, context) {
      const result = await appendLearned(memoriesRoot, cwd, memory, context)
      markDirty(cwd)
      return result
    },
  }
}

export function startScheduler(
  backend: SharpshooterBackend,
  opts: { intervalMs?: number } = {},
): () => void {
  const timer = setInterval(() => void backend.schedulerTick(), opts.intervalMs ?? 60_000)
  timer.unref()
  return () => clearInterval(timer)
}
