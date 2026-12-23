import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { disposeAllEvalSessions, hasEvalSession, runEvalCell } from '../../core/eval/worker.js'
import type { ToolContext, ToolResult } from '../../shared/types/tool.js'
import { evalTool } from './eval.js'

let seq = 0
function nextSessionId(): string {
  seq += 1
  return `eval-test-${process.pid}-${seq}`
}

function makeCtx(sessionId: string, cwd: string, signal?: AbortSignal): ToolContext {
  return {
    cwd,
    session: { id: sessionId, cwd },
    abort: signal ?? new AbortController().signal,
  }
}

async function run(code: string, ctx: ToolContext, reset?: boolean): Promise<ToolResult> {
  return evalTool.execute(reset === undefined ? { code } : { code, reset }, ctx)
}

function outputOf(result: ToolResult): string {
  expect(result._tag).toBe('success')
  return result._tag === 'success' ? result.output : ''
}

describe('eval tool', () => {
  const dirs: string[] = []
  const savedTimeout = process.env.C0DE_EVAL_TIMEOUT_MS

  function tmpDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-eval-test-'))
    dirs.push(dir)
    return dir
  }

  afterEach(async () => {
    await disposeAllEvalSessions()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    if (savedTimeout === undefined) delete process.env.C0DE_EVAL_TIMEOUT_MS
    else process.env.C0DE_EVAL_TIMEOUT_MS = savedTimeout
  })

  it('persists top-level variables across eval calls in the same session', async () => {
    const ctx = makeCtx(nextSessionId(), tmpDir())
    await run('const base = 20; let offset = 2; function sum(x) { return base + x + offset }', ctx)
    const second = outputOf(await run('sum(20)', ctx))
    expect(second).toBe('42')
    const third = outputOf(await run('offset = 5; sum(20)', ctx))
    expect(third).toBe('45')
  })

  it('passes console output and final expression value', async () => {
    const ctx = makeCtx(nextSessionId(), tmpDir())
    const result = outputOf(await run("console.log('hello', 7); ({ ok: true, n: 3 })", ctx))
    expect(result).toContain('hello 7')
    expect(result).toContain('"ok": true')
    expect(result).toContain('"n": 3')
  })

  it('exposes await tools.read / tools.glob via the main-thread tool bridge', async () => {
    const dir = tmpDir()
    writeFileSync(join(dir, 'sample.txt'), 'alpha\nbeta\ngamma\n')
    const ctx = makeCtx(nextSessionId(), dir)
    const result = outputOf(
      await run(
        "const text = await tools.read({ path: 'sample.txt' })\n" +
          "const files = await tools.glob({ pattern: '*.txt' })\n" +
          "console.log('HAS_BETA=' + text.includes('beta'))\n" +
          "console.log('FILES=' + files.includes('sample.txt'))",
        ctx,
      ),
    )
    expect(result).toContain('HAS_BETA=true')
    expect(result).toContain('FILES=true')
  })

  it('reports tool callback errors back to the kernel as rejected promises', async () => {
    const ctx = makeCtx(nextSessionId(), tmpDir())
    const result = await run(
      "try { await tools.read({ path: 'missing-file.txt' }) } catch (e) { console.log('CAUGHT:' + e.message) }",
      ctx,
    )
    expect(outputOf(result)).toContain('CAUGHT:')
  })

  it('reset terminates the kernel and clears persisted variables', async () => {
    const sessionId = nextSessionId()
    const ctx = makeCtx(sessionId, tmpDir())
    await run('const persistentValue = 123', ctx)
    expect(outputOf(await run('persistentValue', ctx))).toBe('123')
    expect(outputOf(await run('', ctx, true))).toBe('Eval kernel reset')
    expect(outputOf(await run('typeof persistentValue', ctx))).toBe('undefined')
  })

  it('restricts require/import and process access inside the sandbox', async () => {
    const ctx = makeCtx(nextSessionId(), tmpDir())
    const envName = 'C0DE_EVAL_SECRET_PROBE'
    process.env[envName] = 'top-secret'
    try {
      const probes = outputOf(
        await run(
          'JSON.stringify({ require: typeof require, module: typeof module, env: process.env, cwd: typeof process.cwd })',
          ctx,
        ),
      )
      expect(probes).toContain('"require":"undefined"')
      expect(probes).toContain('"module":"undefined"')
      expect(probes).toContain('"env":{}')
      expect(probes).toContain('"cwd":"function"')

      const blockedImport = await run('await import("node:fs")', ctx)
      expect(blockedImport._tag).toBe('error')

      const blockedFunction = await run("Function('return 1')()", ctx)
      expect(blockedFunction._tag).toBe('error')

      const blockedExit = await run('process.exit(0)', ctx)
      expect(blockedExit._tag).toBe('error')
      if (blockedExit._tag === 'error') expect(blockedExit.error).toContain('disabled in eval')
    } finally {
      delete process.env[envName]
    }
  })

  it('caps captured output and reports truncation', async () => {
    const sessionId = nextSessionId()
    const cwd = tmpDir()
    const ctx = makeCtx(sessionId, cwd)
    const huge = outputOf(await run("console.log('x'.repeat(100000)); 'tail'", ctx))
    expect(huge.length).toBeLessThan(64_500)
    expect(huge).toContain('[output truncated]')

    const limited = await runEvalCell(
      'eval-limit-session',
      "console.log('y'.repeat(500)); 'done'",
      {
        cwd,
        maxOutputChars: 100,
        callTool: async () => ({ ok: true, output: '' }),
      },
    )
    expect(limited.ok).toBe(true)
    if (limited.ok) {
      expect(limited.output.length).toBeLessThan(140)
      expect(limited.output).toContain('[output truncated]')
    }
  })

  it('times out and terminates the worker, then starts a fresh kernel on next call', async () => {
    process.env.C0DE_EVAL_TIMEOUT_MS = '120'
    const sessionId = nextSessionId()
    const ctx = makeCtx(sessionId, tmpDir())
    const result = await run('while (true) {}', ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('timed out')
      expect(result.metadata?.timedOut).toBe(true)
    }
    expect(hasEvalSession(sessionId)).toBe(false)
    delete process.env.C0DE_EVAL_TIMEOUT_MS
    expect(outputOf(await run('1 + 1', ctx))).toBe('2')
  })

  it('aborts and terminates the worker when the tool signal aborts', async () => {
    const controller = new AbortController()
    const sessionId = nextSessionId()
    const ctx = makeCtx(sessionId, tmpDir(), controller.signal)
    setTimeout(() => controller.abort(), 60)
    const result = await run('while (true) {}', ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('aborted')
      expect(result.metadata?.aborted).toBe(true)
    }
    expect(hasEvalSession(sessionId)).toBe(false)
  })

  it('has ask permission and is discoverable', () => {
    expect(evalTool.permission).toBe('ask')
    expect(evalTool.discoverable).toBe(true)
    expect(evalTool.parameters.required).toEqual(['code'])
    expect(Object.keys(evalTool.parameters.properties ?? {}).sort()).toEqual(['code', 'reset'])
  })
})

describe('eval worker kernel tool handler', () => {
  afterEach(async () => {
    await disposeAllEvalSessions()
    vi.restoreAllMocks()
  })

  it('forwards tool requests to the host handler and returns their output', async () => {
    const calls: Array<{ name: string; input: unknown }> = []
    const result = await runEvalCell(
      'eval-host-bridge',
      "const v = await tools.grep({ pattern: 'x' }); return v",
      {
        cwd: tmpdir(),
        callTool: async (name, input) => {
          calls.push({ name, input })
          return { ok: true, output: 'matched:1' }
        },
      },
    )
    expect(calls).toEqual([{ name: 'grep', input: { pattern: 'x' } }])
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.output).toContain('matched:1')
  })
})
