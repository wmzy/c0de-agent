// 记忆管线的 LLM 单发调用（提取/整合共用）：chatStream 非流式收集 + toolChoice
// required，逼模型以唯一工具调用产出结构化结果。参照 core/compact.ts 的
// summarizer 形态（registry + fallbackChatOptions），但按工具调用而非纯文本收口。

import { chatStream } from '../llm/provider.js'
import { DEFAULT_MODEL_CAPABILITIES, type Registry, resolveRoute } from '../llm/registry.js'
import { fallbackChatOptions } from '../llm/routing.js'
import type { Config } from '../shared/types/config.js'
import type {
  ChatRequest,
  ChatTool,
  FinishReason,
  LlmUsageListener,
  ModelCapabilities,
} from '../shared/types/llm.js'

/** 管线可见的 Config 子集：模型解析 + 回退链都从这里取。 */
export type MemoryLlmConfig = Pick<
  Config,
  'providers' | 'fallback' | 'memory' | 'defaultProvider' | 'defaultModel'
>

/** 模型覆写解析（单源）：raw 形如 { provider, model } 且两者均为非空字符串
 *  才算有效覆写，否则返回 undefined（回退策略由调用方组合——advisor 回退
 *  defaultProvider/defaultModel，memory settings 保持未设置键）。空串/半配置
 *  一律视为未设置：此前 advisor 拒空串、memory settings 不拒、llm-call 无
 *  校验直接透传，三处口径漂移，统一收敛到本函数。 */
export function resolveModelOverride(
  raw: unknown,
): { provider: string; model: string } | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const candidate = raw as { provider?: unknown; model?: unknown }
  if (typeof candidate.provider !== 'string' || candidate.provider === '') return undefined
  if (typeof candidate.model !== 'string' || candidate.model === '') return undefined
  return { provider: candidate.provider, model: candidate.model }
}

/** 模型选择：memory.sharpshooter.model 覆写（经 resolveModelOverride 校验），
 *  否则回退 defaultProvider/defaultModel。 */
export function resolveMemoryModel(config: MemoryLlmConfig): { provider: string; model: string } {
  return (
    resolveModelOverride(config.memory?.sharpshooter?.model) ?? {
      provider: config.defaultProvider,
      model: config.defaultModel,
    }
  )
}

/** 一次工具调用结果：全部 tool call（含解析后的 arguments）+ 结束原因。 */
export interface MemoryToolCall {
  name: string
  arguments: unknown
}

export interface MemoryToolCallResult {
  toolCalls: MemoryToolCall[]
  finishReason?: FinishReason
}

/** 侧调用默认截止时间：memory/advisor 是纯旁路，provider 挂死不能永久占住
 *  串行 runner（inFlight 链不清理会阻塞后续所有提取/审查）。 */
const SIDE_CALL_TIMEOUT_MS = 60_000

/** 单发「必须工具调用」的 LLM 请求；流中 error chunk 直接抛（管线无静默降级）。
 *  model 显式指定时优先（advisor 审查模型与 memory 覆写解耦），否则按
 *  memory.sharpshooter.model → default 解析。
 *  onUsage：调用结束后把 usage 报给记账监听器（budget/成本面板可见）；
 *  deadlineMs：缺省 60s，显式 0 = 不设截止（测试/特殊调用）。 */
export async function callToolRequired(opts: {
  registry: Registry
  config: MemoryLlmConfig
  system: string
  input: string
  tool: ChatTool
  maxTokens: number
  signal?: AbortSignal
  model?: { provider: string; model: string }
  onUsage?: LlmUsageListener
  deadlineMs?: number
}): Promise<MemoryToolCallResult> {
  const { provider, model } = opts.model ?? resolveMemoryModel(opts.config)
  const deadlineMs = opts.deadlineMs ?? SIDE_CALL_TIMEOUT_MS
  const timeoutSignal = deadlineMs > 0 ? AbortSignal.timeout(deadlineMs) : undefined
  const signal =
    opts.signal && timeoutSignal
      ? AbortSignal.any([opts.signal, timeoutSignal])
      : (opts.signal ?? timeoutSignal)
  const request: ChatRequest = {
    model,
    system: opts.system,
    messages: [{ role: 'user', content: opts.input }],
    tools: [opts.tool],
    toolChoice: 'required',
    stream: true,
    maxTokens: opts.maxTokens,
  }
  const stream = chatStream({ registry: opts.registry, signal }, request, {
    provider,
    model,
    ...fallbackChatOptions(opts.config, provider, model),
  })
  // tool_call_end 只带 id + 参数串，名字在 tool_call_start——先记名再在 end 配对。
  const names = new Map<string, string>()
  const toolCalls: MemoryToolCall[] = []
  let finishReason: FinishReason | undefined
  let usage: { inputTokens: number; outputTokens: number; cacheRead?: number } | undefined
  for await (const chunk of stream) {
    switch (chunk._tag) {
      case 'tool_call_start':
        names.set(chunk.id, chunk.name)
        break
      case 'tool_call_end': {
        const name = names.get(chunk.id)
        if (!name) break
        let args: unknown
        try {
          args = chunk.argumentsFinal !== undefined ? JSON.parse(chunk.argumentsFinal) : undefined
        } catch {
          args = undefined
        }
        toolCalls.push({ name, arguments: args })
        break
      }
      case 'done':
        finishReason = chunk.finishReason
        break
      case 'usage':
        usage = {
          inputTokens: chunk.inputTokens,
          outputTokens: chunk.outputTokens,
          ...(chunk.cacheRead !== undefined ? { cacheRead: chunk.cacheRead } : {}),
        }
        break
      case 'error':
        throw new Error(chunk.error.message)
      default:
        break
    }
  }
  if (usage && opts.onUsage) opts.onUsage({ provider, model, ...usage })
  return { toolCalls, finishReason }
}

/** 依赖注入用的调用签名（测试传 fake，不真打 provider）。 */
export type MemoryLlmCall = typeof callToolRequired

/** 解析模型能力；路由不可解析（provider 未配置）时回退保守默认。 */
export function resolveModelCaps(
  registry: Registry,
  provider: string,
  model: string,
): ModelCapabilities {
  try {
    return resolveRoute(registry, provider, model).capabilities
  } catch {
    return DEFAULT_MODEL_CAPABILITIES
  }
}

/** 路由是否可解析（provider 已配置）。不可解析 = 管线跳过本趟（no_model）。 */
export function routeAvailable(registry: Registry, provider: string, model: string): boolean {
  try {
    resolveRoute(registry, provider, model)
    return true
  } catch {
    return false
  }
}
