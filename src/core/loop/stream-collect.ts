import { type chatStream as llmChatStream, usageOfChunk } from '../../llm/provider.js'
import { isContextOverflowFailure } from '../../llm/provider-error.js'
import { fallbackChatOptions } from '../../llm/routing.js'
import { parseErrorMarker } from '../../llm/schema/errors.js'
import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import type { ChatRequest, FinishReason, StreamChunk } from '../../shared/types/llm.js'
import { readableErrorMessage } from '../../shared/utils/string.js'
import type { LoopDeps } from '../loop.js'
import type { CollectedToolCall } from '../tool-exec.js'
import { recoverFromOverflow } from './compaction.js'

export function isParseErrorInput(input: unknown): boolean {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false
  const obj = input as Record<string, unknown>
  return '_parseError' in obj || '_raw' in obj
}

export function collectAssistantText(events: AgentEvent[]): string {
  let text = ''
  for (const e of events) {
    if (e._tag === 'text_delta') text += e.text
  }
  return text
}

export type StreamCollectResult = {
  chunks: StreamChunk[]
  text: string[]
  thinking: string[]
  toolCalls: Map<string, CollectedToolCall>
  usage: ReturnType<typeof usageOfChunk> | null
  truncated: FinishReason | null
  hadError: boolean
  firstTokenTime: number | null
  overflowRecoveries: number
  overflowRecovered: boolean
  fatalError: boolean
  ruleInterruption?: { ruleName: string; injection: string; matchedText: string }
}

function parseToolCallArgs(finalArgs: string): unknown {
  try {
    return JSON.parse(finalArgs)
  } catch (e) {
    return parseErrorMarker(e, finalArgs)
  }
}

export async function* collectStreamChunks(
  state: AgentState,
  deps: LoopDeps,
  streamFn: typeof llmChatStream,
  request: ChatRequest,
  overflowRecoveries: number,
): AsyncGenerator<AgentEvent, StreamCollectResult> {
  const chunks: StreamChunk[] = []
  const text: string[] = []
  const thinking: string[] = []
  const toolCalls: Map<string, CollectedToolCall> = new Map()
  const toolCallArgs: Map<string, string> = new Map()
  let usage: StreamCollectResult['usage'] = null
  let hadError = false
  let truncated: FinishReason | null = null
  let firstTokenTime: number | null = null
  let recoveries = overflowRecoveries

  const finish = (over: Partial<StreamCollectResult>): StreamCollectResult => ({
    chunks,
    text,
    thinking,
    toolCalls,
    usage,
    truncated,
    hadError,
    firstTokenTime,
    overflowRecoveries: recoveries,
    overflowRecovered: false,
    fatalError: false,
    ...over,
  })

  const tryOverflowRecovery = async (): Promise<StreamCollectResult | null> => {
    if (recoveries >= 2 || text.length > 0 || toolCalls.size > 0) return null
    const outcome = await recoverFromOverflow(state, deps)
    if (outcome === false) return null
    recoveries = outcome === 'shake' ? recoveries + 1 : 2
    return finish({ overflowRecovered: true })
  }

  try {
    for await (const chunk of streamFn(
      {
        registry: deps.llmRegistry,
        signal: state.abortController.signal,
      },
      request,
      {
        provider: state.config.provider,
        model: state.config.model,
        ...fallbackChatOptions(
          deps.config,
          state.config.provider,
          state.config.model,
          deps.llmRegistry,
        ),
      },
    )) {
      if (firstTokenTime === null && chunk._tag !== 'done') {
        firstTokenTime = Date.now()
      }
      chunks.push(chunk)
      if (state.abortController.signal.aborted) {
        yield { _tag: 'error', error: { _tag: 'aborted' } }
        return finish({ fatalError: true })
      }

      switch (chunk._tag) {
        case 'text': {
          const hit = deps.streamRuleChecker?.checkTextDelta(chunk.text)
          if (hit) {
            deps.streamRuleChecker?.resetStream()
            return finish({
              ruleInterruption: {
                ruleName: hit.ruleName,
                injection: hit.injection,
                matchedText: chunk.text,
              },
            })
          }
          text.push(chunk.text)
          yield { _tag: 'text_delta', text: chunk.text }
          break
        }
        case 'tool_call_start':
          toolCalls.set(chunk.id, {
            id: chunk.id,
            tool: chunk.name,
            input: {},
          })
          toolCallArgs.set(chunk.id, '')
          break
        case 'tool_call_delta': {
          const existing = toolCallArgs.get(chunk.id) ?? ''
          toolCallArgs.set(chunk.id, existing + chunk.argumentsDelta)
          break
        }
        case 'tool_call_end': {
          const finalArgs = chunk.argumentsFinal ?? toolCallArgs.get(chunk.id) ?? '{}'
          const tc = toolCalls.get(chunk.id)
          if (tc) tc.input = parseToolCallArgs(finalArgs)
          break
        }
        case 'thinking':
          thinking.push(chunk.text)
          yield { _tag: 'thinking', text: chunk.text }
          break
        case 'usage':
          usage = usageOfChunk(chunk) ?? null
          yield {
            _tag: 'usage',
            input: chunk.inputTokens,
            output: chunk.outputTokens,
            cacheRead: chunk.cacheRead,
          }
          break
        case 'done':
          if (chunk.finishReason === 'length' || chunk.finishReason === 'content-filter') {
            truncated = chunk.finishReason
          }
          break
        case 'error': {
          if (chunk.error.classification === 'context-overflow') {
            const recoveredResult = await tryOverflowRecovery()
            if (recoveredResult) return recoveredResult
          }
          yield {
            _tag: 'error',
            error: {
              _tag: 'provider',
              message: chunk.error.message,
              retryable: chunk.error.retryable ?? false,
            },
          }
          hadError = true
          break
        }
      }
    }
  } catch (err) {
    if (isContextOverflowFailure(err)) {
      const recoveredResult = await tryOverflowRecovery()
      if (recoveredResult) return recoveredResult
    }
    const message = readableErrorMessage(err)
    yield {
      _tag: 'error',
      error: {
        _tag: 'unexpected',
        message,
      },
    }
    state.status = {
      _tag: 'stopped',
      reason: 'error',
      error: {
        _tag: 'unexpected',
        message,
      },
    }
    return finish({ fatalError: true })
  }
  return finish({})
}
