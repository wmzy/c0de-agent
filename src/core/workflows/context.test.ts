import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubAgentResult } from '../../shared/types/tool.js'
import type { AgentDependencies, AgentState } from '../types.js'
import { buildWorkflowContext } from './context.js'

let tmpDir: string

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'wf-ctx-'))
})
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

function makeMockDeps(config: Record<string, unknown> = {}): AgentDependencies {
  return {
    db: {} as AgentDependencies['db'],
    llmRegistry: {} as AgentDependencies['llmRegistry'],
    toolRegistry: {} as AgentDependencies['toolRegistry'],
    permission: {} as AgentDependencies['permission'],
    config: config as AgentDependencies['config'],
    cwd: tmpDir,
    agentRegistry: {
      get: () => ({ name: 'test', description: '', systemPrompt: '', mode: 'subagent' }),
    },
  } as unknown as AgentDependencies
}

function makeMockParent(): AgentState {
  return {
    session: { id: 'test-session', title: 'test', projectId: null },
    messages: [],
    config: { provider: 'test', model: 'test', tools: [], plugins: [], agentName: 'default' },
    status: { _tag: 'idle' },
    tools: [],
    abortController: new AbortController(),
  } as unknown as AgentState
}

type RunSubAgentFn = NonNullable<Parameters<typeof buildWorkflowContext>[0]['runSubAgentFn']>

function countingRunSubAgent(failAtCall?: number): RunSubAgentFn {
  let callCount = 0
  return vi.fn().mockImplementation(() => {
    callCount++
    if (callCount === failAtCall) return Promise.reject(new Error('boom'))
    return Promise.resolve({
      _tag: 'success' as const,
      output: `result-${callCount}`,
      sessionId: `s-${callCount}`,
    })
  }) as RunSubAgentFn
}

function makeContext(runSubAgentFn: RunSubAgentFn) {
  return buildWorkflowContext({
    deps: makeMockDeps(),
    parent: makeMockParent(),
    args: '',
    onProgress: () => {},
    runSubAgentFn,
  })
}

describe('buildWorkflowContext', () => {
  it('creates context with project info', () => {
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: 'test-args',
      onProgress: () => {},
      projectName: 'my-project',
    })
    expect(ctx.project.rootDir).toBe(tmpDir)
    expect(ctx.project.name).toBe('my-project')
    expect(ctx.args).toBe('test-args')
  })

  it('runSubagent delegates to runSubAgent and maps success', async () => {
    const runSubAgentFn = vi.fn().mockResolvedValue({
      _tag: 'success',
      output: 'task done',
      sessionId: 'child-1',
      data: { result: 'ok' },
    } satisfies SubAgentResult)
    const deps = makeMockDeps()
    const ctx = buildWorkflowContext({
      deps,
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
      runSubAgentFn,
    })
    const result = await ctx.runSubagent('researcher', { assignment: 'do stuff' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.output).toBe('task done')
      expect(result.data).toEqual({ result: 'ok' })
    }
    expect(runSubAgentFn).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: 'researcher',
        prompt: 'do stuff',
      }),
    )
  })

  it('runSubagent maps error result', async () => {
    const runSubAgentFn = vi.fn().mockResolvedValue({
      _tag: 'error',
      error: 'agent failed',
    } satisfies SubAgentResult)
    const ctx = makeContext(runSubAgentFn)
    const result = await ctx.runSubagent('coder', { assignment: 'fail task' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toBe('agent failed')
    }
  })

  it('runSubagents runs all tasks and returns ordered results', async () => {
    const runSubAgentFn = countingRunSubAgent()
    const ctx = makeContext(runSubAgentFn)
    const results = await ctx.runSubagents('coder', [
      { assignment: 'task1' },
      { assignment: 'task2' },
      { assignment: 'task3' },
    ])
    expect(results.length).toBe(3)
    expect(results.every((r) => r.ok)).toBe(true)
  })

  it('runSubagents isolates a throwing task from its siblings (no fail-fast abort)', async () => {
    const runSubAgentFn = countingRunSubAgent(2)
    const ctx = makeContext(runSubAgentFn)
    const results = await ctx.runSubagents('coder', [
      { assignment: 'task1' },
      { assignment: 'task2-throws' },
      { assignment: 'task3' },
    ])
    expect(results.length).toBe(3)
    expect(runSubAgentFn).toHaveBeenCalledTimes(3)
    expect(results[1]?.ok).toBe(false)
    if (!results[1]?.ok) {
      expect(results[1]?.error).toBe('boom')
    }
    expect(results[0]?.ok).toBe(true)
    expect(results[2]?.ok).toBe(true)
    if (results[0]?.ok) {
      expect(results[0]?.output).toBe('result-1')
    }
    if (results[2]?.ok) {
      expect(results[2]?.output).toBe('result-3')
    }
  })

  it('runSubagents 并发度取 config.agents.subagentConcurrency（此前硬编码 3，配置项形同虚设）', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const runSubAgentFn = vi.fn(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 30))
      inFlight -= 1
      return { _tag: 'success' as const, output: 'ok', sessionId: 's' }
    })

    const serialCtx = buildWorkflowContext({
      deps: makeMockDeps({ agents: { subagentConcurrency: 1 } }),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
      runSubAgentFn,
    })
    await serialCtx.runSubagents('coder', [
      { assignment: 'a' },
      { assignment: 'b' },
      { assignment: 'c' },
    ])
    expect(maxInFlight).toBe(1)

    inFlight = 0
    maxInFlight = 0
    const parallelCtx = buildWorkflowContext({
      deps: makeMockDeps({ agents: { subagentConcurrency: 4 } }),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
      runSubAgentFn,
    })
    await parallelCtx.runSubagents('coder', [
      { assignment: 'a' },
      { assignment: 'b' },
      { assignment: 'c' },
    ])
    expect(maxInFlight).toBe(3)
  })

  it('progress callback fires', () => {
    const onProgress = vi.fn()
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress,
    })
    ctx.progress('step 1', { phase: 'scan' })
    expect(onProgress).toHaveBeenCalledWith('step 1', { phase: 'scan' })
  })

  it('utils.glob finds files', async () => {
    await mkdir(join(tmpDir, 'sub'), { recursive: true })
    await writeFile(join(tmpDir, 'a.ts'), 'x')
    await writeFile(join(tmpDir, 'b.ts'), 'y')
    await writeFile(join(tmpDir, 'sub', 'c.ts'), 'z')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const files = await ctx.utils.glob('*.ts')
    expect(files.length).toBeGreaterThanOrEqual(2)
  })

  it('utils.glob 支持 ** 跨目录（src/**/*.ts 命中嵌套路径）', async () => {
    await mkdir(join(tmpDir, 'src', 'nested'), { recursive: true })
    await mkdir(join(tmpDir, 'docs'), { recursive: true })
    await writeFile(join(tmpDir, 'src', 'a.ts'), 'x')
    await writeFile(join(tmpDir, 'src', 'nested', 'b.ts'), 'y')
    await writeFile(join(tmpDir, 'docs', 'c.ts'), 'z')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const files = await ctx.utils.glob('src/**/*.ts')
    expect(files.sort()).toEqual(['src/a.ts', 'src/nested/b.ts'].sort())
    const shallow = await ctx.utils.glob('src/*.ts')
    expect(shallow).toEqual(['src/a.ts'])
  })

  it('utils.glob 支持花括号与字符类（与 glob 工具同语义）', async () => {
    await mkdir(join(tmpDir, 'src'), { recursive: true })
    await writeFile(join(tmpDir, 'src', 'a.ts'), 'x')
    await writeFile(join(tmpDir, 'src', 'b.tsx'), 'y')
    await writeFile(join(tmpDir, 'src', 'c.md'), 'z')
    await writeFile(join(tmpDir, 'src', 'file1.ts'), '1')
    await writeFile(join(tmpDir, 'src', 'file2.ts'), '2')
    await writeFile(join(tmpDir, 'src', 'fileX.ts'), 'X')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const braces = await ctx.utils.glob('src/*.{ts,tsx}')
    expect(braces).toContain('src/a.ts')
    expect(braces).toContain('src/b.tsx')
    expect(braces).not.toContain('src/c.md')
    const clazz = await ctx.utils.glob('src/file[0-9].ts')
    expect(clazz.sort()).toEqual(['src/file1.ts', 'src/file2.ts'])
  })

  it('utils.read reads file content', async () => {
    await writeFile(join(tmpDir, 'hello.txt'), 'line1\nline2\nline3')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const content = await ctx.utils.read('hello.txt')
    expect(content).toContain('line1')
  })

  it('utils.read with range reads subset', async () => {
    await writeFile(join(tmpDir, 'ranged.txt'), 'l1\nl2\nl3\nl4\nl5')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const content = await ctx.utils.read('ranged.txt', { start: 2, end: 4 })
    expect(content).toContain('l2')
    expect(content).toContain('l3')
    expect(content).not.toContain('l5')
  })

  it('utils.read range start=0 → 显式报错而非静默返回最后一行', async () => {
    await writeFile(join(tmpDir, 'zero.txt'), 'l1\nl2\nl3\nl4\nl5')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    await expect(ctx.utils.read('zero.txt', { start: 0, end: 5 })).rejects.toThrow(/range/)
  })

  it('utils.read range 小数/负数行号 → 显式报错而非静默错行', async () => {
    await writeFile(join(tmpDir, 'frac.txt'), 'l1\nl2\nl3')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    await expect(ctx.utils.read('frac.txt', { start: 1.5, end: 3 })).rejects.toThrow(/range/)
    await expect(ctx.utils.read('frac.txt', { start: -2, end: 3 })).rejects.toThrow(/range/)
  })

  it('utils.read range end < start → 显式报错', async () => {
    await writeFile(join(tmpDir, 'inv.txt'), 'l1\nl2\nl3')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    await expect(ctx.utils.read('inv.txt', { start: 3, end: 2 })).rejects.toThrow(/range/)
  })

  it('utils.read range end 超出文件末尾 → 收敛到末行（与 slice 语义一致）', async () => {
    await writeFile(join(tmpDir, 'clamp.txt'), 'l1\nl2\nl3')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const content = await ctx.utils.read('clamp.txt', { start: 2, end: 99 })
    expect(content).toBe('l2\nl3')
  })

  it('utils.splitByDirectory splits subdirectories', async () => {
    await mkdir(join(tmpDir, 'modA'), { recursive: true })
    await mkdir(join(tmpDir, 'modB'), { recursive: true })
    await writeFile(join(tmpDir, 'modA', 'a.ts'), 'x')
    await writeFile(join(tmpDir, 'modB', 'b.ts'), 'y')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const modules = await ctx.utils.splitByDirectory(tmpDir, { depth: 1 })
    const names = modules.map((m) => m.name)
    expect(names).toContain('modA')
    expect(names).toContain('modB')
  })

  it('utils.splitByDirectory with depth=2 partitions by nested directories', async () => {
    await mkdir(join(tmpDir, 'a', 'b'), { recursive: true })
    await mkdir(join(tmpDir, 'a', 'c'), { recursive: true })
    await mkdir(join(tmpDir, 'd'), { recursive: true })
    await writeFile(join(tmpDir, 'a', 'b', 'b1.ts'), 'x')
    await mkdir(join(tmpDir, 'a', 'b', 'sub'), { recursive: true })
    await writeFile(join(tmpDir, 'a', 'b', 'sub', 'b2.ts'), 'y')
    await writeFile(join(tmpDir, 'a', 'c', 'c1.ts'), 'z')
    await writeFile(join(tmpDir, 'd', 'd1.ts'), 'w')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const modules = await ctx.utils.splitByDirectory(tmpDir, { depth: 2 })
    const names = modules.map((m) => m.name).sort()
    expect(names).toEqual(['a/b', 'a/c', 'd'])

    const dMod = modules.find((m) => m.name === 'd')
    expect(dMod).toBeDefined()
    expect(dMod?.files).toEqual(['d/d1.ts'])

    const abMod = modules.find((m) => m.name === 'a/b')
    expect(abMod).toBeDefined()
    expect(abMod?.files.sort()).toEqual(['a/b/b1.ts', 'a/b/sub/b2.ts'])

    const acMod = modules.find((m) => m.name === 'a/c')
    expect(acMod).toBeDefined()
    expect(acMod?.files).toEqual(['a/c/c1.ts'])
  })

  it('utils.splitByDirectory defaults to depth=1', async () => {
    await mkdir(join(tmpDir, 'x', 'y'), { recursive: true })
    await writeFile(join(tmpDir, 'x', 'x1.ts'), 'x')
    await writeFile(join(tmpDir, 'x', 'y', 'y1.ts'), 'y')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const modules = await ctx.utils.splitByDirectory(tmpDir)
    const names = modules.map((m) => m.name)
    expect(names).toEqual(['x'])
    expect(modules[0]?.files.sort()).toEqual(['x/x1.ts', 'x/y/y1.ts'])
  })

  it('utils.grep finds matching lines', async () => {
    await writeFile(join(tmpDir, 'search.ts'), 'const hello = "world"\nconst foo = "bar"')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const results = await ctx.utils.grep('hello')
    expect(results.length).toBeGreaterThanOrEqual(1)
    expect(results[0]?.text).toContain('hello')
  })

  it('utils.grep CRLF 文件的 ^...$ 锚定匹配不因行尾 \\r 失败', async () => {
    await writeFile(join(tmpDir, 'crlf.ts'), 'const hello = "world"\r\nconst foo = "bar"\r\n')
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const results = await ctx.utils.grep('^const hello = "world"$')
    expect(results).toHaveLength(1)
    expect(results[0]?.line).toBe(1)
  })

  it('utils.parseJsonArray extracts the key field, skipping failed and non-JSON results', () => {
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const results = [
        { ok: true as const, output: JSON.stringify({ findings: [{ file: 'a.ts' }] }) },
        { ok: true as const, output: 'not json' },
        { ok: false as const, error: 'agent failed' },
        { ok: true as const, output: JSON.stringify({ other: 1 }) },
      ]
      expect(ctx.utils.parseJsonArray(results, 'findings')).toEqual([{ file: 'a.ts' }])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('utils.parseJsonObjects parses whole objects, skipping non-JSON outputs', () => {
    const ctx = buildWorkflowContext({
      deps: makeMockDeps(),
      parent: makeMockParent(),
      args: '',
      onProgress: () => {},
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const results = [
        { ok: true as const, output: JSON.stringify({ confirmed: true }) },
        { ok: true as const, output: 'oops' },
        { ok: false as const, error: 'agent failed' },
      ]
      expect(ctx.utils.parseJsonObjects(results)).toEqual([{ confirmed: true }])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})
