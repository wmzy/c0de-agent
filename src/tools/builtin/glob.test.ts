import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolContext } from '../../shared/types/tool.js'
import { globTool, globToRegex } from './glob.js'

let workDir: string
let ctx: ToolContext
const outsideDirs: string[] = []

beforeEach(async () => {
  workDir = join(tmpdir(), `glob-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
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

async function setupFiles() {
  await mkdir(join(workDir, 'src'), { recursive: true })
  await mkdir(join(workDir, 'src', 'utils'), { recursive: true })
  await mkdir(join(workDir, 'node_modules'), { recursive: true })
  await mkdir(join(workDir, '.git'), { recursive: true })
  await writeFile(join(workDir, 'src', 'a.ts'), 'x')
  await writeFile(join(workDir, 'src', 'b.ts'), 'x')
  await writeFile(join(workDir, 'src', 'c.js'), 'x')
  await writeFile(join(workDir, 'src', 'utils', 'd.ts'), 'x')
  await writeFile(join(workDir, 'readme.md'), 'x')
  await writeFile(join(workDir, 'node_modules', 'dep.js'), 'x')
  await writeFile(join(workDir, '.git', 'config'), 'x')
}

describe('globToRegex', () => {
  it('matches simple wildcard', () => {
    const re = globToRegex('*.ts')
    expect(re.test('foo.ts')).toBe(true)
    expect(re.test('foo.js')).toBe(false)
  })

  it('matches double-star across directories', () => {
    const re = globToRegex('src/**/*.ts')
    expect(re.test('src/a.ts')).toBe(true)
    expect(re.test('src/utils/d.ts')).toBe(true)
    expect(re.test('src/utils/sub/e.ts')).toBe(true)
    expect(re.test('src/a.js')).toBe(false)
  })

  it('** only crosses directories as a whole segment', () => {
    const nested = globToRegex('a/**/b')
    expect(nested.test('a/b')).toBe(true)
    expect(nested.test('a/x/b')).toBe(true)
    expect(nested.test('a/x/y/b')).toBe(true)
    expect(nested.test('a/xb')).toBe(false)

    const leading = globToRegex('**/b')
    expect(leading.test('b')).toBe(true)
    expect(leading.test('x/b')).toBe(true)
    expect(leading.test('foob')).toBe(false)

    const midToken = globToRegex('a**b')
    expect(midToken.test('ab')).toBe(true)
    expect(midToken.test('axb')).toBe(true)
    expect(midToken.test('a/x/b')).toBe(false)

    const noSep = globToRegex('**.ts')
    expect(noSep.test('a.ts')).toBe(true)
    expect(noSep.test('x/a.ts')).toBe(false)
  })

  it('matches brace expansion', () => {
    const re = globToRegex('*.{ts,js}')
    expect(re.test('a.ts')).toBe(true)
    expect(re.test('a.js')).toBe(true)
    expect(re.test('a.md')).toBe(false)
  })

  it('matches question mark', () => {
    const re = globToRegex('?.ts')
    expect(re.test('a.ts')).toBe(true)
    expect(re.test('ab.ts')).toBe(false)
  })

  it('treats wildcards inside brace alternatives as wildcards', () => {
    const re = globToRegex('{*.spec.ts,*.test.ts}')
    expect(re.test('foo.test.ts')).toBe(true)
    expect(re.test('foo.spec.ts')).toBe(true)
    expect(re.test('foo.ts')).toBe(false)
  })

  it('supports question mark inside brace alternatives', () => {
    const re = globToRegex('file-{a?,b}')
    expect(re.test('file-ab')).toBe(true)
    expect(re.test('file-b')).toBe(true)
    expect(re.test('file-abc')).toBe(false)
  })

  it('treats [!...] as negated character class', () => {
    const re = globToRegex('src/*[!0-9].ts')
    expect(re.test('src/a.ts')).toBe(true)
    expect(re.test('src/a0.ts')).toBe(false)
    expect(re.test('src/0.ts')).toBe(false)
  })

  it('treats leading ^ in class as literal (bash semantics)', () => {
    const re = globToRegex('src/[^a].ts')
    expect(re.test('src/^.ts')).toBe(true)
    expect(re.test('src/a.ts')).toBe(true)
    expect(re.test('src/b.ts')).toBe(false)
  })

  it('never throws on degenerate char classes', () => {
    const empty = globToRegex('[]')
    expect(empty.test('[]')).toBe(true)
    expect(empty.test('a')).toBe(false)
    const reversed = globToRegex('[z-a].ts')
    expect(reversed.test('[z-a].ts')).toBe(true)
    expect(reversed.test('b.ts')).toBe(false)
    const bracketMember = globToRegex('[]a]')
    expect(bracketMember.test(']')).toBe(true)
    expect(bracketMember.test('a')).toBe(true)
    expect(bracketMember.test('b')).toBe(false)
  })

  it('keeps lone [!] literal', () => {
    const re = globToRegex('[!]')
    expect(re.test('!')).toBe(true)
    expect(re.test('a')).toBe(false)
  })

  it('treats brace with empty alternative as literal', () => {
    const re = globToRegex('{a,}.ts')
    expect(re.test('{a,}.ts')).toBe(true)
    expect(re.test('a.ts')).toBe(false)
    expect(re.test('.ts')).toBe(false)
  })

  it('supports nested brace alternation', () => {
    const re = globToRegex('{a,{b,c}}')
    expect(re.test('a')).toBe(true)
    expect(re.test('b')).toBe(true)
    expect(re.test('c')).toBe(true)
    expect(re.test('{b,c')).toBe(false)
    expect(re.test('d')).toBe(false)
  })

  it('supports nested braces with wildcards and paths', () => {
    const re = globToRegex('**/*.{ts,{tsx,jsx}}')
    expect(re.test('a.ts')).toBe(true)
    expect(re.test('x/a.tsx')).toBe(true)
    expect(re.test('x/a.jsx')).toBe(true)
    expect(re.test('x/a.css')).toBe(false)
    expect(re.test('x/a.ts}')).toBe(false)
  })

  it('keeps comma inside nested brace out of the outer alternatives', () => {
    const re = globToRegex('{src,{test,spec}}/*.ts')
    expect(re.test('src/a.ts')).toBe(true)
    expect(re.test('test/a.ts')).toBe(true)
    expect(re.test('spec/a.ts')).toBe(true)
    expect(re.test('test/a.js')).toBe(false)
  })
})

describe('globTool', () => {
  it('finds files matching pattern', async () => {
    await setupFiles()
    const result = await globTool.execute({ pattern: 'src/**/*.ts' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('a.ts')
      expect(result.output).toContain('b.ts')
      expect(result.output).toContain('utils/d.ts')
      expect(result.output).not.toContain('c.js')
    }
  })

  it('finds files in root', async () => {
    await setupFiles()
    const result = await globTool.execute({ pattern: '*.md' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('readme.md')
    }
  })

  it('finds multiple extensions', async () => {
    await setupFiles()
    const result = await globTool.execute({ pattern: 'src/*.{ts,js}' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('a.ts')
      expect(result.output).toContain('c.js')
    }
  })

  it('ignores node_modules and .git', async () => {
    await setupFiles()
    const result = await globTool.execute({ pattern: '**/*' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).not.toContain('node_modules')
      expect(result.output).not.toContain('.git')
    }
  })

  it('returns empty result for no matches', async () => {
    await setupFiles()
    const result = await globTool.execute({ pattern: '**/*.xyz' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output.trim()).toBe('')
    }
  })

  it('has correct tool definition', () => {
    expect(globTool.name).toBe('glob')
    expect(globTool.permission).toBe('auto')
  })

  it('rejects a relative path that escapes the working directory', async () => {
    const outside = join(
      tmpdir(),
      `glob-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    outsideDirs.push(outside)
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'secret.txt'), 'x')
    const result = await globTool.execute(
      { pattern: '**/*', path: join('..', outside.split('/').pop() ?? '') },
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
      `glob-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    outsideDirs.push(outside)
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'secret.txt'), 'x')
    const result = await globTool.execute({ pattern: '**/*', path: outside }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })
})
