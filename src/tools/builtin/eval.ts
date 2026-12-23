import {
  DEFAULT_EVAL_TIMEOUT_MS,
  type EvalToolHandler,
  resetEvalSession,
  runEvalCell,
} from '../../core/eval/worker.js'
import type { ToolContext, ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import type { EvalInput } from '../types.js'
import { globTool } from './glob.js'
import { grepTool } from './grep.js'
import { readTool } from './read.js'

const EVAL_TOOLS: Record<string, ToolDef> = {
  read: readTool,
  grep: grepTool,
  glob: globTool,
}

function resolveEvalTimeoutMs(): number {
  const raw = process.env.C0DE_EVAL_TIMEOUT_MS
  if (raw === undefined || raw.trim() === '') return DEFAULT_EVAL_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_EVAL_TIMEOUT_MS
  return Math.floor(parsed)
}

function bridgeToolContext(ctx: ToolContext, signal: AbortSignal): ToolContext {
  return { ...ctx, abort: signal }
}

const callEvalTool =
  (ctx: ToolContext): EvalToolHandler =>
  async (name, input, signal) => {
    const tool = EVAL_TOOLS[name]
    if (tool === undefined) {
      return { ok: false, error: `eval tools.${name} is not available` }
    }
    try {
      const result = await tool.execute(input, bridgeToolContext(ctx, signal))
      if (result._tag === 'success' || result._tag === 'truncated') {
        return { ok: true, output: result.output }
      }
      if (result._tag === 'error') return { ok: false, error: result.error }
      return { ok: false, error: `eval tools.${name} requires approval` }
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    }
  }

const evalTool: ToolDef = {
  name: 'eval',
  description:
    'Execute JavaScript in a persistent per-session Node kernel (state persists across calls; pass reset:true to start a fresh kernel). Async helpers: await tools.read({path, offset?, limit?, query?}), await tools.grep({pattern, path?, caseSensitive?, maxResults?}), await tools.glob({pattern, path?}). console output and the final expression value are returned. No require/import; process is restricted (no env/exit). Default timeout 30s.',
  permission: 'ask',
  discoverable: true,
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['code'],
    properties: {
      code: {
        type: 'string',
        description: 'JavaScript source to execute in the persistent kernel.',
      },
      reset: {
        type: 'boolean',
        description: 'Terminate the existing session kernel before running.',
      },
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const { code, reset } = input as EvalInput
    if (typeof code !== 'string') {
      return { _tag: 'error', error: 'eval: code must be a string' }
    }
    const sessionId = ctx.session.id
    if (reset === true) {
      await resetEvalSession(sessionId)
      if (code.trim().length === 0) {
        return { _tag: 'success', output: 'Eval kernel reset' }
      }
    }
    if (code.trim().length === 0) {
      return { _tag: 'error', error: 'eval: code must be non-empty' }
    }
    if (ctx.abort.aborted) {
      return { _tag: 'error', error: 'eval aborted' }
    }
    const result = await runEvalCell(sessionId, code, {
      cwd: ctx.cwd,
      callTool: callEvalTool(ctx),
      timeoutMs: resolveEvalTimeoutMs(),
      signal: ctx.abort,
    })
    if (!result.ok) {
      const detail = result.logs.length > 0 ? `\n${result.logs.join('\n')}` : ''
      return {
        _tag: 'error',
        error: `${result.error}${detail}`,
        metadata: {
          ...(result.timedOut === true ? { timedOut: true } : {}),
          ...(result.aborted === true ? { aborted: true } : {}),
        },
      }
    }
    return {
      _tag: 'success',
      output: result.output,
      metadata: { sessionId },
    }
  },
}

export type { EvalInput }
export { EVAL_TOOLS, evalTool }
