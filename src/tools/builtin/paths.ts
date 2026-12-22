import type { ToolResult } from '../../shared/types/tool.js'
import { safeResolve } from '../../shared/utils/path.js'

type ToolPathError = Extract<ToolResult, { _tag: 'error' }>

function resolveToolPath(
  ctx: { cwd: string },
  path: string | undefined,
  opts?: { label?: string },
): string | ToolPathError {
  if (!path) return ctx.cwd
  const resolved = safeResolve(ctx.cwd, path)
  if (resolved === null) {
    return {
      _tag: 'error',
      error: `${opts?.label ?? 'Path'} "${path}" escapes the working directory`,
    }
  }
  return resolved
}

export { resolveToolPath }
