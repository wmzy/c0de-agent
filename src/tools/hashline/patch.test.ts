import { describe, expect, it } from 'vitest'
import { applyPatch, computeHash, type ParsedPatch, parsePatch } from './patch.js'

function firstPatch(patches: ParsedPatch[]): ParsedPatch {
  if (!patches[0]) throw new Error('expected at least one patch')
  return patches[0]
}

describe('computeHash', () => {
  it('returns 4-char hex', () => {
    const h = computeHash('hello')
    expect(h).toMatch(/^[0-9a-f]{4}$/)
  })

  it('is deterministic for identical content', () => {
    expect(computeHash('abc\n')).toBe(computeHash('abc\n'))
  })

  it('differs for different content', () => {
    expect(computeHash('abc')).not.toBe(computeHash('abd'))
  })
})

describe('parsePatch', () => {
  it('parses header + single SWAP op', () => {
    const src = '[src/main.ts#a1b2]\nSWAP 1-2\nnew a\nnew b\n---\n'
    const patches = parsePatch(src)
    expect(patches).toHaveLength(1)
    expect(patches[0]).toEqual({
      path: 'src/main.ts',
      hash: 'a1b2',
      operations: [{ _tag: 'SWAP', start: 1, end: 2, content: 'new a\nnew b' }],
    })
  })

  it('parses DEL op (single line)', () => {
    const patches = parsePatch('[f.ts#0000]\nDEL 3\n---\n')
    expect(patches[0]?.operations).toEqual([{ _tag: 'DEL', start: 3, end: 3 }])
  })

  it('parses DEL op (range)', () => {
    const patches = parsePatch('[f.ts#0000]\nDEL 2-4\n---\n')
    expect(patches[0]?.operations).toEqual([{ _tag: 'DEL', start: 2, end: 4 }])
  })

  it('parses INS.PRE / INS.POST', () => {
    const patches = parsePatch('[f.ts#0000]\nINS.PRE 2\nbefore\n---\nINS.POST 2\nafter\n---\n')
    expect(patches[0]?.operations).toEqual([
      { _tag: 'INS_PRE', line: 2, content: 'before' },
      { _tag: 'INS_POST', line: 2, content: 'after' },
    ])
  })

  it('parses INS.HEAD / INS.TAIL', () => {
    const patches = parsePatch('[f.ts#0000]\nINS.HEAD\ntop\n---\nINS.TAIL\nbottom\n---\n')
    expect(patches[0]?.operations).toEqual([
      { _tag: 'INS_HEAD', content: 'top' },
      { _tag: 'INS_TAIL', content: 'bottom' },
    ])
  })

  it('content at block end (no ---) does not gain a phantom trailing empty line', () => {
    const patches = parsePatch('[f.ts#0000]\nSWAP 1-1\nX\n')
    expect(patches[0]?.operations).toEqual([{ _tag: 'SWAP', start: 1, end: 1, content: 'X' }])
  })

  it('multi-block separated by blank lines (no ---) keeps content clean', () => {
    const patches = parsePatch('[a.ts#0000]\nSWAP 1-1\nX\n\n[b.ts#1111]\nINS.TAIL\nY\n')
    expect(patches[0]?.operations).toEqual([{ _tag: 'SWAP', start: 1, end: 1, content: 'X' }])
    expect(patches[1]?.operations).toEqual([{ _tag: 'INS_TAIL', content: 'Y' }])
  })

  it('parses multiple patch blocks', () => {
    const patches = parsePatch('[a.ts#1111]\nDEL 1\n---\n[b.ts#2222]\nDEL 2\n---\n')
    expect(patches).toHaveLength(2)
    expect(patches[0]?.path).toBe('a.ts')
    expect(patches[1]?.path).toBe('b.ts')
  })

  it('throws on malformed header', () => {
    expect(() => parsePatch('not a header\nDEL 1\n---\n')).toThrow()
  })

  it('throws on non-integer line numbers', () => {
    expect(() => parsePatch('[a.ts#abcd]\nSWAP 1.5-2\nx\n---\n')).toThrow()
    expect(() => parsePatch('[a.ts#abcd]\nINS.PRE 1.5\nx\n---\n')).toThrow()
    expect(() => parsePatch('[a.ts#abcd]\nSWAP 0x10\ny\n---\n')).toThrow()
    expect(() => parsePatch('[a.ts#abcd]\nDEL 1e2\n---\n')).toThrow()
  })

  it('SWAP content line looking like a block header stays content (--- terminated)', () => {
    const patches = parsePatch('[f.ts#abcd]\nSWAP 1-1\n[a.md#1234]\nsecond line\n---\n')
    expect(patches).toHaveLength(1)
    expect(patches[0]?.operations).toEqual([
      { _tag: 'SWAP', start: 1, end: 1, content: '[a.md#1234]\nsecond line' },
    ])
  })

  it('INS.TAIL content containing a header-like line stays content (--- terminated)', () => {
    const patches = parsePatch('[f.ts#abcd]\nINS.TAIL\n[x.ts#2222]\n---\n')
    expect(patches[0]?.operations).toEqual([{ _tag: 'INS_TAIL', content: '[x.ts#2222]' }])
  })

  it('DEL without --- does not swallow the following operation', () => {
    const patches = parsePatch('[f.ts#0000]\nDEL 2\nINS.TAIL\nX\n')
    expect(patches[0]?.operations).toEqual([
      { _tag: 'DEL', start: 2, end: 2 },
      { _tag: 'INS_TAIL', content: 'X' },
    ])
  })

  it('SWAP without --- stops its content at the next operation line', () => {
    const patches = parsePatch('[f.ts#0000]\nSWAP 1-1\nA\nDEL 3\nINS.HEAD\nH\n')
    expect(patches[0]?.operations).toEqual([
      { _tag: 'SWAP', start: 1, end: 1, content: 'A' },
      { _tag: 'DEL', start: 3, end: 3 },
      { _tag: 'INS_HEAD', content: 'H' },
    ])
  })

  it('treats whitespace-padded --- as a separator, not content', () => {
    const patches = parsePatch('[f.ts#0000]\nSWAP 1-1\nX\n--- \nDEL 3\n')
    expect(patches[0]?.operations).toEqual([
      { _tag: 'SWAP', start: 1, end: 1, content: 'X' },
      { _tag: 'DEL', start: 3, end: 3 },
    ])
    const indented = parsePatch('[f.ts#0000]\nSWAP 1-1\nX\n --- \nDEL 3\n')
    expect(indented[0]?.operations).toEqual([
      { _tag: 'SWAP', start: 1, end: 1, content: 'X' },
      { _tag: 'DEL', start: 3, end: 3 },
    ])
  })
})

describe('applyPatch', () => {
  it('applies SWAP when hash matches', () => {
    const file = 'line1\nline2\nline3\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 2-2\nREPLACED\n---\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'line1\nREPLACED\nline3\n' })
  })

  it('SWAP without trailing --- does not insert a phantom blank line', () => {
    const file = 'line1\nline2\nline3\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 2-2\nREPLACED\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'line1\nREPLACED\nline3\n' })
  })

  it('INS.TAIL without trailing --- does not append a phantom blank line', () => {
    const file = 'mid\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.TAIL\nTAIL\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'mid\nTAIL\n' })
  })

  it('explicit blank line before --- remains part of SWAP content', () => {
    const file = 'a\nb\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 1-1\nX\n\n---\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'X\n\nb\n' })
  })

  it('returns hash_mismatch when hash differs', () => {
    const file = 'line1\nline2\n'
    const patches = parsePatch('[f.ts#ffff]\nSWAP 1-1\nx\n---\n')
    const result = applyPatch(file, firstPatch(patches))
    expect(result._tag).toBe('hash_mismatch')
    if (result._tag === 'hash_mismatch') {
      expect(result.expected).toBe('ffff')
      expect(result.actual).toBe(computeHash(file))
    }
  })

  it('returns line_not_found when range exceeds file', () => {
    const file = 'only\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 5-6\nx\n---\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result._tag).toBe('line_not_found')
  })

  it('applies DEL', () => {
    const file = 'a\nb\nc\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nDEL 2\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({ _tag: 'success', content: 'a\nc\n' })
  })

  it('SWAP applies header-like content lines verbatim', () => {
    const file = 'old line\nkeep\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 1-1\n[a.md#1234]\nmore\n---\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: '[a.md#1234]\nmore\nkeep\n' })
  })

  it('DEL without --- still applies the following INS.TAIL', () => {
    const file = 'a\nb\nc\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nDEL 2\nINS.TAIL\nX\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'a\nc\nX\n' })
  })

  it('SWAP without --- still applies the following operations', () => {
    const file = 'l1\nl2\nl3\nl4\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 1-1\nA\nDEL 3\nINS.HEAD\nH\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'H\nA\nl2\nl4\n' })
  })

  it('applies ops separated by whitespace-padded ---', () => {
    const file = 'a\nb\nc\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 1-1\nX\n --- \nDEL 3\n`)
    const result = applyPatch(file, firstPatch(patches))
    expect(result).toEqual({ _tag: 'success', content: 'X\nb\n' })
  })

  it('applies INS.PRE / INS.POST', () => {
    const file = 'a\nb\nc\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.PRE 2\nPRE\n---\nINS.POST 2\nPOST\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'a\nPRE\nb\nPOST\nc\n',
    })
  })

  it('applies INS.HEAD / INS.TAIL', () => {
    const file = 'mid\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.HEAD\nHEAD\n---\nINS.TAIL\nTAIL\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'HEAD\nmid\nTAIL\n',
    })
  })

  it('applies multiple ops using original line anchors (descending)', () => {
    const file = 'l1\nl2\nl3\nl4\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 1-1\nONE\n---\nSWAP 4-4\nFOUR\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'ONE\nl2\nl3\nFOUR\n',
    })
  })

  it('preserves CRLF line endings on SWAP', () => {
    const file = 'line1\r\nline2\r\nline3\r\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 2-2\nREPLACED\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'line1\r\nREPLACED\r\nline3\r\n',
    })
  })

  it('uses CRLF for inserted lines in CRLF files', () => {
    const file = 'a\r\nb\r\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.POST 1\nX\nY\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'a\r\nX\r\nY\r\nb\r\n',
    })
  })

  it('DEL on CRLF file keeps remaining line endings intact', () => {
    const file = 'a\r\nb\r\nc\r\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nDEL 2\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'a\r\nc\r\n',
    })
  })

  it('normalizes CRLF patch content into LF files', () => {
    const file = 'a\nb\nc\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 2-2\nX\r\nY\r\n---\nINS.TAIL\nZ\r\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'a\nX\nY\nc\nZ\n',
    })
  })

  it('keeps lone CR characters in LF files untouched', () => {
    const file = 'a\nb\r'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 1-1\nX\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'X\nb\r',
    })
  })

  it('同锚点的 INS.HEAD 与 SWAP 1-1：先替换后插入（插入内容不被吞掉）', () => {
    const file = '1\n2\n3\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.HEAD\nHEADER\n---\nSWAP 1-1\nONE\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'HEADER\nONE\n2\n3\n',
    })
  })

  it('同锚点的 INS.PRE 与 SWAP：插入行落在替换后的行之前', () => {
    const file = 'a\nb\nc\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.PRE 2\nX\n---\nSWAP 2-2\nB\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'a\nX\nB\nc\n',
    })
  })

  it('同锚点的 INS.PRE 与 DEL：插入行保留、被删行确实消失', () => {
    const file = '1\n2\n3\n4\n5\n6\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.PRE 3\nX\n---\nDEL 3-5\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: '1\n2\nX\n6\n',
    })
  })

  it('同锚点的 INS.POST 与下一行 SWAP：插入行落在被替换行之前', () => {
    const file = '1\n2\n3\n4\n5\n6\n'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nINS.POST 4\nX\n---\nSWAP 5-5\nFIVE\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: '1\n2\n3\n4\nX\nFIVE\n6\n',
    })
  })

  it('preserves missing trailing newline on CRLF files', () => {
    const file = 'a\r\nb\r\nc'
    const hash = computeHash(file)
    const patches = parsePatch(`[f.ts#${hash}]\nSWAP 2-2\nB\n---\n`)
    expect(applyPatch(file, firstPatch(patches))).toEqual({
      _tag: 'success',
      content: 'a\r\nB\r\nc',
    })
  })
})

describe('applyPatch 的 onHunk 行级变更', () => {
  function collect(file: string, patchText: string) {
    const patches = parsePatch(patchText)
    const hunks: Parameters<NonNullable<Parameters<typeof applyPatch>[2]>>[0][] = []
    const result = applyPatch(file, firstPatch(patches), (h) => hunks.push(h))
    return { result, hunks }
  }

  it('SWAP 回报被替换的原始行与写入的新行', () => {
    const file = 'line1\nline2\nline3\n'
    const { result, hunks } = collect(
      file,
      `[f.ts#${computeHash(file)}]\nSWAP 2-2\nREPLACED\n---\n`,
    )
    expect(result).toEqual({ _tag: 'success', content: 'line1\nREPLACED\nline3\n' })
    expect(hunks).toEqual([
      { _tag: 'SWAP', start: 2, end: 2, removed: ['line2'], added: ['REPLACED'] },
    ])
  })

  it('DEL 只回报被删的原始行', () => {
    const file = 'a\nb\nc\n'
    const { hunks } = collect(file, `[f.ts#${computeHash(file)}]\nDEL 2-2\n---\n`)
    expect(hunks).toEqual([{ _tag: 'DEL', start: 2, end: 2, removed: ['b'], added: [] }])
  })

  it('纯插入只回报新增行，且多操作时每块的行号都相对原文件', () => {
    const file = 'a\nb\nc\n'
    const { hunks } = collect(
      file,
      `[f.ts#${computeHash(file)}]\nINS.TAIL\ntail\n---\nINS.PRE 2\nhead\n---\nSWAP 3-3\nC2\n---\n`,
    )
    expect(hunks).toEqual([
      { _tag: 'INS_TAIL', start: 3, end: 3, removed: [], added: ['tail'] },
      { _tag: 'SWAP', start: 3, end: 3, removed: ['c'], added: ['C2'] },
      { _tag: 'INS_PRE', start: 2, end: 2, removed: [], added: ['head'] },
    ])
  })

  it('哈希不匹配 / 越界：不回报任何变更', () => {
    expect(collect('a\n', '[f.ts#ffff]\nSWAP 1-1\nx\n---\n').hunks).toEqual([])
    expect(collect('a\n', `[f.ts#${computeHash('a\n')}]\nSWAP 9-9\nx\n---\n`).hunks).toEqual([])
  })
})
