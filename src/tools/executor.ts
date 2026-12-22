import { clampTimerDelay } from '../shared/timer.js'
import type { ToolContext, ToolDef, ToolResult } from '../shared/types/tool.js'
import { errorMessage } from '../shared/utils/string.js'
import { getTool } from './registry.js'
import { truncateOutput } from './truncate.js'
import type { PermissionChecker, ToolRegistry } from './types.js'
import { validateInput } from './validate.js'

export async function executeTool(
  registry: ToolRegistry,
  name: string,
  input: unknown,
  ctx: ToolContext,
  permissionChecker: PermissionChecker,
): Promise<ToolResult> {
  if (ctx.abort.aborted) {
    return { _tag: 'error', error: 'Operation aborted before execution' }
  }

  const tool = getTool(registry, name, { config: {}, cwd: ctx.cwd })
  if (!tool) {
    return { _tag: 'error', error: `Tool not found: ${name}` }
  }

  const validation = validateInput(tool.parameters, input)
  if (!validation.valid) {
    return { _tag: 'error', error: `Invalid input for "${name}": ${validation.error}` }
  }

  const permission = await permissionChecker.check(tool, input, ctx)
  if (permission._tag === 'deny') {
    return { _tag: 'error', error: `Permission denied: ${permission.reason}` }
  }
  if (permission._tag === 'ask') {
    return { _tag: 'permission_required', reason: permission.reason }
  }

  try {
    const timeout = clampTimerDelay(tool.timeout, null, 1)
    const result =
      timeout !== null
        ? await executeWithTimeout(tool, input, ctx, timeout)
        : await tool.execute(input, ctx)

    if (result._tag === 'success') {
      const truncated = truncateOutput(result.output)
      if (truncated.truncated) {
        return {
          _tag: 'truncated',
          output: truncated.output,
          truncated: true,
          totalLines: truncated.totalLines,
        }
      }
    }

    return result
  } catch (error) {
    const message = errorMessage(error)
    return { _tag: 'error', error: `Tool "${name}" failed: ${message}` }
  }
}

async function executeWithTimeout(
  tool: ToolDef,
  input: unknown,
  ctx: ToolContext,
  timeout: number,
): Promise<ToolResult> {
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  ctx.abort.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      tool.execute(input, { ...ctx, abort: controller.signal }),
      new Promise<ToolResult>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error(`timed out after ${timeout}ms`))
        }, timeout)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    ctx.abort.removeEventListener('abort', onAbort)
  }
}
