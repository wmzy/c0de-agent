import { type ChildProcess, spawn } from 'node:child_process'
import { MAX_TIMER_MS } from '../../shared/timer.js'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { headChars } from '../../shared/utils/string.js'
import type { BashInput } from '../types.js'
import { resolveToolPath } from './paths.js'

const DEFAULT_TIMEOUT = 120_000

const MAX_OUTPUT_CHARS = 256 * 1024

function killProcessTree(child: ChildProcess): void {
  try {
    if (child.pid) {
      process.kill(-child.pid, 'SIGKILL')
    }
  } catch {}
}

export const bashTool: ToolDef = {
  name: 'bash',
  description:
    'Execute a shell command. Merges stdout+stderr. Supports custom cwd, env, and timeout (default 120s). Returns exit code in metadata.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command to execute.' },
      cwd: { type: 'string', description: 'Working directory (default: ctx.cwd).' },
      timeout: { type: 'integer', description: 'Timeout in milliseconds (default: 120000).' },
      env: {
        type: 'object',
        description: 'Additional environment variables.',
        additionalProperties: { type: 'string' },
      },
    },
    required: ['command'],
  },
  permission: 'ask',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { command, cwd, timeout = DEFAULT_TIMEOUT, env } = input as BashInput
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMER_MS) {
      return {
        _tag: 'error',
        error: `bash: timeout must be a positive integer (milliseconds, max ${MAX_TIMER_MS}), got ${timeout}`,
      }
    }
    const resolvedCwd = resolveToolPath(ctx, cwd, { label: 'cwd' })
    if (typeof resolvedCwd !== 'string') return resolvedCwd
    const workDir = resolvedCwd

    return new Promise<ToolResult>((resolvePromise) => {
      const childEnv = { ...process.env, ...env }

      const child = spawn(command, {
        cwd: workDir,
        shell: true,
        env: childEnv,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      let stdout = ''
      let stderr = ''
      let droppedChars = 0
      let timedOut = false

      const appendCapped = (target: 'stdout' | 'stderr', s: string): void => {
        const current = target === 'stdout' ? stdout : stderr
        if (current.length >= MAX_OUTPUT_CHARS) {
          droppedChars += s.length
          return
        }
        const next = current + s
        if (next.length > MAX_OUTPUT_CHARS) {
          droppedChars += next.length - MAX_OUTPUT_CHARS
        }
        if (target === 'stdout') {
          stdout = headChars(next, MAX_OUTPUT_CHARS)
        } else {
          stderr = headChars(next, MAX_OUTPUT_CHARS)
        }
      }

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (data: string) => {
        appendCapped('stdout', data)
      })
      child.stderr?.on('data', (data: string) => {
        appendCapped('stderr', data)
      })

      const timer = setTimeout(() => {
        timedOut = true
        killProcessTree(child)
      }, timeout)

      const onAbort = () => {
        clearTimeout(timer)
        killProcessTree(child)
      }
      if (ctx.abort.aborted) {
        killProcessTree(child)
        resolvePromise({ _tag: 'error', error: 'Operation aborted before execution' })
        return
      }
      ctx.abort.addEventListener('abort', onAbort, { once: true })

      child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer)
        ctx.abort.removeEventListener('abort', onAbort)

        if (ctx.abort.aborted) {
          resolvePromise({ _tag: 'error', error: 'Command aborted by user' })
          return
        }

        if (timedOut) {
          resolvePromise({
            _tag: 'error',
            error: `Command timeout after ${timeout}ms\nPartial output:\n${stdout}${stderr}${
              droppedChars > 0 ? `\n[... ${droppedChars} chars of output dropped ...]` : ''
            }`,
          })
          return
        }

        const output = stdout + (stderr ? `\n${stderr}` : '')

        if (signal !== null) {
          resolvePromise({
            _tag: 'error',
            error: `Command killed by signal ${signal}\n${output}${
              droppedChars > 0 ? `\n[... ${droppedChars} chars of output dropped ...]` : ''
            }`,
          })
          return
        }

        if (code !== null && code !== 0) {
          resolvePromise({
            _tag: 'error',
            error: `Command failed with exit code: ${code}\n${output}${
              droppedChars > 0 ? `\n[... ${droppedChars} chars of output dropped ...]` : ''
            }`,
          })
          return
        }

        resolvePromise({
          _tag: 'success',
          output:
            output +
              (droppedChars > 0 ? `\n[... ${droppedChars} chars of output dropped ...]` : '') ||
            '(no output)',
          metadata: {
            exitCode: code ?? 0,
            ...(droppedChars > 0 ? { droppedOutputChars: droppedChars } : {}),
          },
        })
      })

      child.on('error', (err: Error) => {
        clearTimeout(timer)
        ctx.abort.removeEventListener('abort', onAbort)
        resolvePromise({
          _tag: 'error',
          error: `Failed to spawn command: ${err.message}`,
        })
      })
    })
  },
}
