import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../../shared/types/tool.js'
import { computeHash } from '../hashline/index.js'
import { createURLRegistry, registerURLResolver } from '../resolver.js'
import { readTool } from './read.js'

let workDir: string
let ctx: ToolContext

beforeEach(async () => {
  workDir = join(tmpdir(), `read-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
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

describe('readTool', () => {
  it('reads a file fully', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3')
    const result = await readTool.execute({ path: 'test.txt' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('line1')
      expect(result.output).toContain('line3')
    }
  })

  it('reads with offset', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const result = await readTool.execute({ path: 'test.txt', offset: 2 }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).not.toContain('line1')
      expect(result.output).toContain('line2')
    }
  })

  it('reads with limit', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const result = await readTool.execute({ path: 'test.txt', offset: 1, limit: 2 }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('line1')
      expect(result.output).toContain('line2')
      expect(result.output).not.toContain('line3')
    }
  })

  it('rejects offset < 1 instead of silently returning the wrong lines', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const zero = await readTool.execute({ path: 'test.txt', offset: 0 }, ctx)
    expect(zero._tag).toBe('error')
    if (zero._tag === 'error') {
      expect(zero.error).toContain('offset')
    }
    const neg = await readTool.execute({ path: 'test.txt', offset: -1 }, ctx)
    expect(neg._tag).toBe('error')
  })

  it('rejects a negative limit instead of silently mis-slicing', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const result = await readTool.execute({ path: 'test.txt', offset: 2, limit: -3 }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('limit')
    }
  })

  it('rejects a fractional offset instead of silently shifting lines', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const result = await readTool.execute({ path: 'test.txt', offset: 2.5 }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('offset')
    }
  })

  it('rejects Infinity offset/limit instead of silently returning the wrong slice', async () => {
    await writeFile(join(workDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const off = await readTool.execute({ path: 'test.txt', offset: Number.POSITIVE_INFINITY }, ctx)
    expect(off._tag).toBe('error')
    if (off._tag === 'error') {
      expect(off.error).toContain('offset')
    }
    const lim = await readTool.execute(
      { path: 'test.txt', offset: 1, limit: Number.POSITIVE_INFINITY },
      ctx,
    )
    expect(lim._tag).toBe('error')
    if (lim._tag === 'error') {
      expect(lim.error).toContain('limit')
    }
  })

  it('returns error for non-existent file', async () => {
    const result = await readTool.execute({ path: 'nope.txt' }, ctx)
    expect(result._tag).toBe('error')
  })

  it('reads from absolute path', async () => {
    const abs = join(workDir, 'abs.txt')
    await writeFile(abs, 'absolute')
    const result = await readTool.execute({ path: abs }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toBe(`[${abs}#${computeHash('absolute')}]\n1:absolute`)
    }
  })

  it('emits a [path#hash] header, original line numbers and continuation hint for ranged reads', async () => {
    const content = 'line1\nline2\nline3\nline4\nline5'
    await writeFile(join(workDir, 'test.txt'), content)
    const result = await readTool.execute({ path: 'test.txt', offset: 2, limit: 2 }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toBe(
        `[test.txt#${computeHash(content)}]\n2:line2\n3:line3\n[line 2-3 of 5; use offset=4 to read more]`,
      )
    }
  })

  it('defaults to 2000 lines with a continuation hint; limit 0 reads the full file', async () => {
    const lines = Array.from({ length: 2500 }, (_, i) => `line${i + 1}`)
    const content = lines.join('\n')
    await writeFile(join(workDir, 'big.txt'), content)
    const capped = await readTool.execute({ path: 'big.txt' }, ctx)
    expect(capped._tag).toBe('success')
    if (capped._tag === 'success') {
      expect(capped.output).toContain('1:line1')
      expect(capped.output).toContain('2000:line2000')
      expect(capped.output).not.toContain('2001:line2001')
      expect(capped.output).toContain('[line 1-2000 of 2500; use offset=2001 to read more]')
    }
    const full = await readTool.execute({ path: 'big.txt', limit: 0 }, ctx)
    expect(full._tag).toBe('success')
    if (full._tag === 'success') {
      expect(full.output).toContain('2500:line2500')
      expect(full.output).not.toContain('use offset=')
    }
  })

  it('supports comma-separated offset ranges with original line numbers', async () => {
    const content = Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n')
    await writeFile(join(workDir, 'multi.txt'), content)
    const result = await readTool.execute({ path: 'multi.txt', offset: '1, 5-6, 10' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('1:l1')
      expect(result.output).toContain('5:l5')
      expect(result.output).toContain('6:l6')
      expect(result.output).toContain('10:l10')
      expect(result.output).not.toContain('2:l2')
    }
    const bad = await readTool.execute({ path: 'multi.txt', offset: '5-2' }, ctx)
    expect(bad._tag).toBe('error')
    if (bad._tag === 'error') expect(bad.error).toContain('invalid range')
    const bad2 = await readTool.execute({ path: 'multi.txt', offset: 'abc' }, ctx)
    expect(bad2._tag).toBe('error')
  })

  it('queries .json files with a simple path and errors on misses', async () => {
    const content = JSON.stringify({ a: { b: [{ c: 42 }, { c: 7 }] } })
    await writeFile(join(workDir, 'data.json'), content)
    const result = await readTool.execute({ path: 'data.json', query: 'a.b[1].c' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toBe(`[data.json#${computeHash(content)}]\n7`)
    }
    const missing = await readTool.execute({ path: 'data.json', query: 'a.nope' }, ctx)
    expect(missing._tag).toBe('error')
    if (missing._tag === 'error') expect(missing.error).toContain('did not match')
    await writeFile(join(workDir, 'broken.json'), '{not json')
    const broken = await readTool.execute({ path: 'broken.json', query: 'a' }, ctx)
    expect(broken._tag).toBe('error')
  })

  it('returns a notice for binary files containing NUL bytes', async () => {
    await writeFile(join(workDir, 'data.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]))
    const result = await readTool.execute({ path: 'data.bin' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('binary file')
      expect(result.output).toContain('NUL')
      expect(result.metadata?.binary).toBe(true)
    }
  })

  it('returns image content for image files', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    await writeFile(join(workDir, 'pixel.png'), png)
    const result = await readTool.execute({ path: 'pixel.png' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('image (image/png')
      expect(result.images).toEqual([{ mediaType: 'image/png', data: png.toString('base64') }])
    }
  })

  it('does not emit a phantom line for a trailing newline', async () => {
    const content = 'a\nb\n'
    await writeFile(join(workDir, 'trail.txt'), content)
    const result = await readTool.execute({ path: 'trail.txt' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toBe(`[trail.txt#${computeHash(content)}]\n1:a\n2:b`)
    }
  })

  it('lists a directory with trailing slash on subdirectories', async () => {
    await writeFile(join(workDir, 'a.txt'), 'x')
    await mkdir(join(workDir, 'sub'))
    const result = await readTool.execute({ path: '.' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('a.txt')
      expect(result.output).toContain('sub/')
      expect(result.output).not.toMatch(/(^|\n)a\.txt\/$/)
    }
  })

  it('lists an empty directory without erroring', async () => {
    await mkdir(join(workDir, 'empty'))
    const result = await readTool.execute({ path: 'empty' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).not.toContain('EISDIR')
    }
  })

  it('rejects a relative path that escapes the working directory', async () => {
    const result = await readTool.execute({ path: '../../../etc/passwd' }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('rejects an absolute path outside the working directory', async () => {
    const result = await readTool.execute({ path: '/etc/passwd' }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('has correct tool definition', () => {
    expect(readTool.name).toBe('read')
    expect(readTool.permission).toBe('auto')
    expect(readTool.parameters.type).toBe('object')
    expect(readTool.parameters.required).toContain('path')
  })

  it('resolves skill:// URL via the registry and returns resolved content', async () => {
    const reg = createURLRegistry()
    registerURLResolver(reg, {
      scheme: 'skill',
      resolve: async () => '# Skill\nbrainstorming steps',
    })
    const urlCtx: ToolContext = { ...ctx, urlRegistry: reg }
    const result = await readTool.execute({ path: 'skill://brainstorming' }, urlCtx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') expect(result.output).toContain('brainstorming steps')
  })

  it('applies offset/limit to resolved URL content', async () => {
    const reg = createURLRegistry()
    registerURLResolver(reg, {
      scheme: 'agent',
      resolve: async () => 'l1\nl2\nl3\nl4',
    })
    const urlCtx: ToolContext = { ...ctx, urlRegistry: reg }
    const result = await readTool.execute({ path: 'agent://Task1', offset: 2, limit: 2 }, urlCtx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('l2')
      expect(result.output).toContain('l3')
      expect(result.output).not.toContain('l1')
      expect(result.output).not.toContain('l4')
    }
  })

  it('returns error for URL when no registry is wired', async () => {
    const result = await readTool.execute({ path: 'skill://x' }, ctx)
    expect(result._tag).toBe('error')
  })

  it('returns error for unregistered scheme', async () => {
    const reg = createURLRegistry()
    const urlCtx: ToolContext = { ...ctx, urlRegistry: reg }
    const result = await readTool.execute({ path: 'unknown://x' }, urlCtx)
    expect(result._tag).toBe('error')
  })

  it('appends a conflict footer listing registered conflicts for a conflicted file', async () => {
    const conflictCtx: ToolContext = {
      ...ctx,
      session: { id: 'read-conflict-1', cwd: workDir },
    }
    await writeFile(
      join(workDir, 'merged.txt'),
      [
        'intro',
        '<<<<<<< HEAD',
        'ours line',
        '=======',
        'theirs line',
        '>>>>>>> feature/x',
        'outro',
      ].join('\n'),
    )
    const result = await readTool.execute({ path: 'merged.txt' }, conflictCtx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('<<<<<<< HEAD')
      expect(result.output).toContain('[conflict] file has 1 unresolved conflict(s): #1 (L2-L6)')
      expect(result.output).toContain('ours = HEAD, theirs = feature/x')
      expect(result.output).toContain('read conflict://<id>')
      expect(result.output).toContain('write conflict://<id>')
    }
  })

  it('leaves clean files without a conflict footer', async () => {
    await writeFile(join(workDir, 'clean.txt'), 'a\nb\nc')
    const result = await readTool.execute({ path: 'clean.txt' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') expect(result.output).not.toContain('[conflict]')
  })

  it('registers all conflicts with absolute line numbers even on a ranged read', async () => {
    const conflictCtx: ToolContext = {
      ...ctx,
      session: { id: 'read-conflict-2', cwd: workDir },
    }
    await writeFile(
      join(workDir, 'two.txt'),
      [
        'x',
        '<<<<<<< A',
        'o1',
        '=======',
        't1',
        '>>>>>>> A',
        'mid',
        '<<<<<<< B',
        'o2',
        '=======',
        't2',
        '>>>>>>> B',
      ].join('\n'),
    )
    const result = await readTool.execute({ path: 'two.txt', offset: 8, limit: 5 }, conflictCtx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain(
        '[conflict] file has 2 unresolved conflict(s): #1 (L2-L6), #2 (L8-L12)',
      )
    }
  })

  it('does not mistake indented marker lookalikes for conflicts', async () => {
    await writeFile(
      join(workDir, 'lookalike.txt'),
      ['  <<<<<<< HEAD', '\t=======', ' >>>>>>> b', 'plain'].join('\n'),
    )
    const result = await readTool.execute({ path: 'lookalike.txt' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') expect(result.output).not.toContain('[conflict]')
  })
})
