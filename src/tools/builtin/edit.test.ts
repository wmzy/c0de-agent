import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../../shared/types/tool.js'
import { editTool } from './edit.js'
import { readTool } from './read.js'

let workDir: string
let ctx: ToolContext

beforeEach(async () => {
  workDir = join(tmpdir(), `edit-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await mkdir(workDir, { recursive: true })
  ctx = {
    cwd: workDir,
    session: { id: 's1', cwd: workDir },
    abort: new AbortController().signal,
  }
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
})

describe('editTool', () => {
  it('replaces exact text', async () => {
    await writeFile(join(workDir, 'f.ts'), 'const x = 1\nconst y = 2\n')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'const x = 1', newText: 'const x = 42' },
      ctx,
    )
    expect(result._tag).toBe('success')
    const content = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(content).toBe('const x = 42\nconst y = 2\n')
  })

  it('replaces multiline text', async () => {
    await writeFile(join(workDir, 'f.ts'), 'function foo() {\n  return 1\n}\n')
    const result = await editTool.execute(
      {
        path: 'f.ts',
        oldText: 'function foo() {\n  return 1\n}',
        newText: 'function foo() {\n  return 42\n}',
      },
      ctx,
    )
    expect(result._tag).toBe('success')
    const content = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(content).toContain('return 42')
  })

  it('returns error when oldText not found', async () => {
    await writeFile(join(workDir, 'f.ts'), 'hello world\n')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'nonexistent', newText: 'x' },
      ctx,
    )
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('not found')
    }
  })

  it('rejects empty oldText with a clear error without churning', async () => {
    await writeFile(join(workDir, 'f.ts'), 'hello world\n')
    const started = Date.now()
    const result = await editTool.execute({ path: 'f.ts', oldText: '', newText: 'x' }, ctx)
    expect(Date.now() - started).toBeLessThan(1500)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('empty')
    }
    const content = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(content).toBe('hello world\n')
  })

  it('returns error when oldText matches multiple times', async () => {
    await writeFile(join(workDir, 'f.ts'), 'dup\ndup\n')
    const result = await editTool.execute({ path: 'f.ts', oldText: 'dup', newText: 'unique' }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('multiple')
    }
  })

  it('fuzzy matches with different whitespace', async () => {
    await writeFile(join(workDir, 'f.ts'), 'const x = 1\nconst y = 2\n')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'const  x  =  1', newText: 'const x = 42' },
      ctx,
    )
    expect(result._tag).toBe('success')
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('const x = 42\nconst y = 2\n')
  })

  it('keeps surrounding lines when the file uses a tab and oldText uses a space', async () => {
    await writeFile(join(workDir, 'f.ts'), 'const a\t= 1\nconst b = 2\n')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'const a = 1', newText: 'const a = 99' },
      ctx,
    )
    expect(result._tag).toBe('success')
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('const a = 99\nconst b = 2\n')
  })

  it('keeps following lines when a multiline fuzzy match contains a tab', async () => {
    await writeFile(join(workDir, 'f.ts'), 'x = 1\t;\ny = 2;\nz = 3;\n')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'x = 1 ;\ny = 2;', newText: 'x = 1; y = 2;' },
      ctx,
    )
    expect(result._tag).toBe('success')
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('x = 1; y = 2;\nz = 3;\n')
  })

  it('matches CRLF files with LF oldText and preserves CRLF line endings', async () => {
    await writeFile(join(workDir, 'f.ts'), 'const a = 1;\r\nconst b = 2;\r\n', 'utf-8')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'const a = 1;', newText: 'const a = 42;' },
      ctx,
    )
    expect(result._tag).toBe('success')
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('const a = 42;\r\nconst b = 2;\r\n')
  })

  it('keeps CRLF inside a multiline replaced region', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\r\nline2\r\nline3\r\n', 'utf-8')
    const result = await editTool.execute(
      {
        path: 'f.ts',
        oldText: 'line1\nline2',
        newText: 'alpha\nbeta',
      },
      ctx,
    )
    expect(result._tag).toBe('success')
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('alpha\r\nbeta\r\nline3\r\n')
  })

  it('keeps file line endings when a single-line region is replaced by multiline text', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\r\nline2\r\nline3\r\n', 'utf-8')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'line2', newText: 'alpha\nbeta' },
      ctx,
    )
    expect(result._tag).toBe('success')
    const after = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(after).toBe('line1\r\nalpha\r\nbeta\r\nline3\r\n')
    expect(after).not.toMatch(/[^\r]\n/)
  })

  it('keeps LF line endings for LF files', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\nline2\nline3\n', 'utf-8')
    await editTool.execute({ path: 'f.ts', oldText: 'line2', newText: 'alpha\nbeta' }, ctx)
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('line1\nalpha\nbeta\nline3\n')
  })

  it('normalizes CRLF newText into LF files', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\nline2\nline3\n', 'utf-8')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: 'line2', newText: 'alpha\r\nbeta' },
      ctx,
    )
    expect(result._tag).toBe('success')
    const after = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(after).toBe('line1\nalpha\nbeta\nline3\n')
    expect(after).not.toMatch(/\r\n/)
  })

  it('does not leave a stray CR when the matched region starts at a line break', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\r\nline2\r\nline3\r\n', 'utf-8')
    const result = await editTool.execute(
      { path: 'f.ts', oldText: '\nline2', newText: '\nLINE2' },
      ctx,
    )
    expect(result._tag).toBe('success')
    const after = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(after).toBe('line1\r\nLINE2\r\nline3\r\n')
    expect(after).not.toMatch(/\r\r/)
  })

  it('does not leave a stray CR when a line-break-anchored region shrinks to one line', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\r\nline2\r\nline3\r\n', 'utf-8')
    const result = await editTool.execute({ path: 'f.ts', oldText: '\nline2', newText: 'X' }, ctx)
    expect(result._tag).toBe('success')
    const after = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(after).toBe('line1X\r\nline3\r\n')
    expect(after).not.toMatch(/\r[^\n]/)
  })

  it('returns error for non-existent file', async () => {
    const result = await editTool.execute({ path: 'nope.ts', oldText: 'a', newText: 'b' }, ctx)
    expect(result._tag).toBe('error')
  })

  it('rejects a relative path that escapes the working directory', async () => {
    const result = await editTool.execute(
      { path: '../escape.txt', oldText: 'a', newText: 'b' },
      ctx,
    )
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('rejects an absolute path outside the working directory', async () => {
    const result = await editTool.execute({ path: '/etc/passwd', oldText: 'a', newText: 'b' }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('has correct tool definition', () => {
    expect(editTool.name).toBe('edit')
    expect(editTool.permission).toBe('ask')
    expect(editTool.parameters.required).toEqual(['path'])
  })
})

describe('editTool (hashline mode)', () => {
  it('applies a hashline patch when hash matches', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'line1\nline2\nline3\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const hash = computeHash(content)
    const patch = `[f.ts#${hash}]\nSWAP 2-2\nREPLACED\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('success')
    const out = await readFile(join(workDir, 'f.ts'), 'utf-8')
    expect(out).toBe('line1\nREPLACED\nline3\n')
  })

  it('rejects a stale hash (file changed) without modifying file', async () => {
    await writeFile(join(workDir, 'f.ts'), 'current\n')
    const result = await editTool.execute(
      { path: 'f.ts', patch: '[f.ts#ffff]\nSWAP 1-1\nx\n---\n' },
      ctx,
    )
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('hash mismatch')
    }
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('current\n')
  })

  it('builds a working hashline patch from read output header and line numbers', async () => {
    await writeFile(join(workDir, 'f.ts'), 'line1\nline2\nline3\n')
    const read = await readTool.execute({ path: 'f.ts' }, ctx)
    expect(read._tag).toBe('success')
    if (read._tag !== 'success') return
    const lines = read.output.split('\n')
    const header = lines[0]
    expect(header).toMatch(/^\[f\.ts#[0-9a-f]+\]$/)
    const line2 = lines.find((l) => l.startsWith('2:'))
    expect(line2).toBe('2:line2')
    const patch = `${header}\nSWAP 2-2\nREPLACED\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('success')
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('line1\nREPLACED\nline3\n')
  })

  it('reports the actual hash on mismatch', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'current\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const actual = computeHash(content)
    const wrong = actual === 'ffff' ? '0000' : 'ffff'
    const result = await editTool.execute(
      { path: 'f.ts', patch: `[f.ts#${wrong}]\nSWAP 1-1\nx\n---\n` },
      ctx,
    )
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain(`actual ${actual}`)
    }
  })

  it('rejects a patch header path that differs from the path parameter', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'only\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const patch = `[other.ts#${computeHash(content)}]\nSWAP 1-1\nx\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('does not match')
    }
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe(content)
  })

  it('rejects out-of-bounds line range without modifying file', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'only\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const hash = computeHash(content)
    const patch = `[f.ts#${hash}]\nSWAP 9-9\nx\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('out of bounds')
    }
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('only\n')
  })

  it('returns error when neither mode params provided', async () => {
    await writeFile(join(workDir, 'f.ts'), 'x\n')
    const result = await editTool.execute({ path: 'f.ts' } as never, ctx)
    expect(result._tag).toBe('error')
  })
})

describe('editTool hashline 成功回传行级变更', () => {
  it('success 结果带 metadata.hunks（被替换的原始行 + 新行）', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'line1\nline2\nline3\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const patch = `[f.ts#${computeHash(content)}]\nSWAP 2-2\nREPLACED\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag !== 'success') return
    expect(result.metadata?.hunks).toEqual([
      { _tag: 'SWAP', start: 2, end: 2, removed: ['line2'], added: ['REPLACED'] },
    ])
  })

  it('哈希不匹配的失败结果不带 hunks', async () => {
    await writeFile(join(workDir, 'f.ts'), 'current\n')
    const result = await editTool.execute(
      { path: 'f.ts', patch: '[f.ts#ffff]\nSWAP 1-1\nx\n---\n' },
      ctx,
    )
    expect(result._tag).toBe('error')
    expect((result as { metadata?: unknown }).metadata).toBeUndefined()
  })

  it('多块补丁的 hunks 行号统一为原文件坐标（前块删行，后块行号后移）', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'l1\nl2\nl3\nl4\nl5\nl6\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const mid = 'l3\nl4\nl5\nl6\n'
    const patch =
      `[f.ts#${computeHash(content)}]\nDEL 1-2\n---\n` +
      `[f.ts#${computeHash(mid)}]\nSWAP 3-3\nL5\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag !== 'success') return
    expect(result.metadata?.hunks).toEqual([
      { _tag: 'DEL', start: 1, end: 2, removed: ['l1', 'l2'], added: [] },
      { _tag: 'SWAP', start: 5, end: 5, removed: ['l5'], added: ['L5'] },
    ])
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('l3\nl4\nL5\nl6\n')
  })

  it('多块补丁前块插行时同样补偿（后块行号前移）', async () => {
    const { computeHash } = await import('../hashline/index.js')
    const content = 'a\nb\nc\nd\n'
    await writeFile(join(workDir, 'f.ts'), content)
    const mid = 'H1\nH2\na\nb\nc\nd\n'
    const patch =
      `[f.ts#${computeHash(content)}]\nINS.HEAD\nH1\nH2\n---\n` +
      `[f.ts#${computeHash(mid)}]\nSWAP 4-4\nB2\n---\n`
    const result = await editTool.execute({ path: 'f.ts', patch }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag !== 'success') return
    expect(result.metadata?.hunks).toEqual([
      { _tag: 'INS_HEAD', start: 1, end: 1, removed: [], added: ['H1', 'H2'] },
      { _tag: 'SWAP', start: 2, end: 2, removed: ['b'], added: ['B2'] },
    ])
    expect(await readFile(join(workDir, 'f.ts'), 'utf-8')).toBe('H1\nH2\na\nB2\nc\nd\n')
  })
})
