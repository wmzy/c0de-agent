import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../../shared/types/tool.js'
import { computeHash } from '../hashline/index.js'
import { grepTool } from './grep.js'

let workDir: string
let ctx: ToolContext
const outsideDirs: string[] = []

beforeEach(async () => {
  workDir = join(tmpdir(), `grep-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await mkdir(workDir, { recursive: true })
  ctx = {
    cwd: workDir,
    session: { id: 's1', cwd: workDir },
    abort: new AbortController().signal,
  }
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
  for (const dir of outsideDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('grepTool', () => {
  it('finds matching lines', async () => {
    await writeFile(join(workDir, 'a.ts'), 'const foo = 1\nconst bar = 2\nfoo()\n')
    const result = await grepTool.execute({ pattern: 'foo' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('a.ts')
      expect(result.output).toContain('const foo = 1')
      expect(result.output).toContain('foo()')
    }
  })

  it('prefixes each file group with [path#hash] from the file content', async () => {
    const content = 'const foo = 1\nconst bar = 2\n'
    await writeFile(join(workDir, 'a.ts'), content)
    const result = await grepTool.execute({ pattern: 'foo' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain(`[a.ts#${computeHash(content)}]\na.ts:1: const foo = 1`)
    }
  })

  it('searches extensionless files (Dockerfile/Makefile/README)', async () => {
    await writeFile(join(workDir, 'Dockerfile'), 'FROM node:22\nRUN echo dockerfile-marker\n')
    await writeFile(join(workDir, 'Makefile'), 'build:\n\techo makefile-marker\n')
    await writeFile(join(workDir, 'README'), 'readme-marker line\n')
    await writeFile(join(workDir, 'a.ts'), 'unrelated\n')
    for (const marker of ['dockerfile-marker', 'makefile-marker', 'readme-marker']) {
      const result = await grepTool.execute({ pattern: marker }, ctx)
      expect(result._tag).toBe('success')
      if (result._tag === 'success') {
        expect(result.output).toContain(marker)
      }
    }
  })

  it('supports regex patterns', async () => {
    await writeFile(join(workDir, 'a.ts'), 'const x123 = 1\nconst abc = 2\n')
    const result = await grepTool.execute({ pattern: 'x\\d+' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('x123')
      expect(result.output).not.toContain('abc')
    }
  })

  it('case insensitive search', async () => {
    await writeFile(join(workDir, 'a.ts'), 'const Hello = 1\nconst world = 2\n')
    const result = await grepTool.execute({ pattern: 'hello', caseSensitive: false }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('Hello')
    }
  })

  it('searches across multiple files', async () => {
    await mkdir(join(workDir, 'src'), { recursive: true })
    await writeFile(join(workDir, 'a.ts'), 'target line\n')
    await writeFile(join(workDir, 'src', 'b.ts'), 'another target\n')
    await writeFile(join(workDir, 'c.md'), 'nothing here\n')
    const result = await grepTool.execute({ pattern: 'target' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('a.ts')
      expect(result.output).toContain('src/b.ts')
      expect(result.output).not.toContain('c.md')
    }
  })

  it('respects maxResults', async () => {
    await writeFile(join(workDir, 'a.ts'), 'match\nmatch\nmatch\nmatch\nmatch\n')
    const result = await grepTool.execute({ pattern: 'match', maxResults: 2 }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      const lines = result.output.split('\n').filter((l) => l.includes('match'))
      expect(lines.length).toBe(2)
    }
  })

  it('CRLF 文件的 ^...$ 锚定匹配不因行尾 \\r 失败', async () => {
    await writeFile(join(workDir, 'a.ts'), 'const foo = 1\r\nconst bar = 2\r\n')
    const result = await grepTool.execute({ pattern: '^const foo = 1$' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('a.ts:1: const foo = 1')
      expect(result.output).not.toContain('a.ts:2')
    }
  })

  it('rejects maxResults < 1 instead of returning a bogus single match', async () => {
    await writeFile(join(workDir, 'a.ts'), 'match\nmatch\nmatch\n')
    const zero = await grepTool.execute({ pattern: 'match', maxResults: 0 }, ctx)
    expect(zero._tag).toBe('error')
    if (zero._tag === 'error') {
      expect(zero.error).toContain('maxResults')
    }
    const neg = await grepTool.execute({ pattern: 'match', maxResults: -1 }, ctx)
    expect(neg._tag).toBe('error')
  })

  it('rejects non-integer maxResults instead of silently disabling the cap', async () => {
    await writeFile(join(workDir, 'a.ts'), 'match\nmatch\nmatch\nmatch\nmatch\n')
    const inf = await grepTool.execute(
      { pattern: 'match', maxResults: Number.POSITIVE_INFINITY },
      ctx,
    )
    expect(inf._tag).toBe('error')
    if (inf._tag === 'error') {
      expect(inf.error).toContain('maxResults')
    }
    const frac = await grepTool.execute({ pattern: 'match', maxResults: 2.5 }, ctx)
    expect(frac._tag).toBe('error')
    if (frac._tag === 'error') {
      expect(frac.error).toContain('maxResults')
    }
  })

  it('returns empty for no matches', async () => {
    await writeFile(join(workDir, 'a.ts'), 'nothing\n')
    const result = await grepTool.execute({ pattern: 'xyz123' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output.trim()).toBe('')
    }
  })

  it('returns error for invalid regex', async () => {
    const result = await grepTool.execute({ pattern: '[' }, ctx)
    expect(result._tag).toBe('error')
  })

  it('has correct tool definition', () => {
    expect(grepTool.name).toBe('grep')
    expect(grepTool.permission).toBe('auto')
  })

  it('rejects a relative path that escapes the working directory', async () => {
    const outside = join(
      tmpdir(),
      `grep-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    outsideDirs.push(outside)
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'leak.txt'), 'PRIVATE KEY MATERIAL\n')
    const result = await grepTool.execute(
      { pattern: 'PRIVATE', path: join('..', outside.split('/').pop() ?? '') },
      ctx,
    )
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('rejects an absolute path outside the working directory', async () => {
    const outside = join(
      tmpdir(),
      `grep-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    outsideDirs.push(outside)
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'leak.txt'), 'PRIVATE KEY MATERIAL\n')
    const result = await grepTool.execute({ pattern: 'PRIVATE', path: outside }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('skips unreadable files instead of failing the whole search', async () => {
    await writeFile(join(workDir, 'good.ts'), 'const needle = 1\n')
    await symlink(join(workDir, 'missing-target.ts'), join(workDir, 'dangling.ts'))

    const result = await grepTool.execute({ pattern: 'needle' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('good.ts')
      expect(result.output).not.toContain('dangling.ts')
    }
  })

  it('skips oversized files without reading them first', async () => {
    await writeFile(join(workDir, 'good.ts'), 'const needle = 1\n')
    const big = join(workDir, 'big.ts')
    await writeFile(big, 'x'.repeat(1024 * 1024 + 1))
    await chmod(big, 0o000)

    const result = await grepTool.execute({ pattern: 'needle' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('good.ts')
      expect(result.output).not.toContain('big.ts')
    }
  })
})
