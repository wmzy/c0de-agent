import { chatStream, collectStreamResult, usageRecord } from '../llm/provider.js'
import type { Registry } from '../llm/registry.js'
import { type FallbackChain, fallbackChatOptions } from '../llm/routing.js'
import type { Summarizer } from '../session/types.js'
import type { ChatRequest, LlmUsageListener } from '../shared/types/llm.js'
import type { Config } from './config.js'

function createSummarizer(
  registry: Registry,
  provider: string,
  model: string,
  opts?: {
    maxTokens?: number
    signal?: AbortSignal
    fallback?: FallbackChain
    onUsage?: LlmUsageListener
  },
): Summarizer {
  return async (prompt: string): Promise<string> => {
    const request: ChatRequest = {
      model,
      messages: [{ role: 'user', content: prompt }],
      stream: true,
      ...(opts?.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    }
    const collected = await collectStreamResult(
      chatStream({ registry, signal: opts?.signal }, request, {
        provider,
        model,
        ...(opts?.fallback ? { fallback: opts.fallback } : {}),
      }),
      { throwOnErrorChunk: true },
    )
    if (collected.usage && opts?.onUsage) {
      opts.onUsage(usageRecord(collected.usage, { provider, model }))
    }
    return collected.text
  }
}

function createSummarizerWithFallback(
  registry: Registry,
  config: Pick<Config, 'providers' | 'fallback'>,
  provider: string,
  model: string,
  opts?: { maxTokens?: number; signal?: AbortSignal; onUsage?: LlmUsageListener },
): Summarizer {
  return createSummarizer(registry, provider, model, {
    ...(opts ?? {}),
    ...fallbackChatOptions(config, provider, model, registry),
  })
}

export { createSummarizer, createSummarizerWithFallback }
