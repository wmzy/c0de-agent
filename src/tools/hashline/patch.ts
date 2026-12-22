import { sha256Hex } from '../../shared/utils/hash.js'

type PatchOp =
  | { _tag: 'SWAP'; start: number; end: number; content: string }
  | { _tag: 'DEL'; start: number; end: number }
  | { _tag: 'INS_PRE'; line: number; content: string }
  | { _tag: 'INS_POST'; line: number; content: string }
  | { _tag: 'INS_HEAD'; content: string }
  | { _tag: 'INS_TAIL'; content: string }

type ParsedPatch = { path: string; hash: string; operations: PatchOp[] }

type ApplyResult =
  | { _tag: 'success'; content: string }
  | { _tag: 'hash_mismatch'; expected: string; actual: string }
  | { _tag: 'line_not_found'; operation: PatchOp }

type PatchHunk = {
  _tag: PatchOp['_tag']
  start: number
  end: number
  removed: string[]
  added: string[]
}

function computeHash(content: string): string {
  return sha256Hex(content).slice(0, 4)
}

const HEADER_RE = /^\[(.+?)#([0-9a-fA-F]+)\]\s*$/

function parseOps(lines: string[]): { ops: PatchOp[]; consumed: number } {
  const ops: PatchOp[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (line.trim() === '' || isSeparator(line)) {
      i++
      continue
    }
    if (HEADER_RE.test(line.trim())) break
    const tokens = line.split(/\s+/)
    const head = tokens[0]
    if (!head) throw new Error('hashline: empty operation line')

    const isContentLine = (at: number): boolean => {
      for (let k = at + 1; k < lines.length; k++) {
        const lk = lines[k] ?? ''
        if (isSeparator(lk)) return true
        if (isOpLine(lk) || HEADER_RE.test(lk.trim())) return false
      }
      return false
    }

    const collectContent = (): { content: string; next: number } => {
      const body: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const l = lines[j] ?? ''
        if (isSeparator(l)) return { content: body.join('\n'), next: j + 1 }
        if ((isOpLine(l) || HEADER_RE.test(l.trim())) && !isContentLine(j)) break
        body.push(l)
        j++
      }
      if (body.length > 0 && body[body.length - 1] === '') body.pop()
      return { content: body.join('\n'), next: j }
    }
    const skipToSeparator = (): number => {
      let j = i + 1
      while (j < lines.length) {
        const l = lines[j] ?? ''
        if (isSeparator(l)) return j + 1
        if (isOpLine(l) || HEADER_RE.test(l.trim())) return j
        j++
      }
      return j
    }

    if (head === 'SWAP') {
      const [s, e] = parseRange(tokens[1])
      const { content, next } = collectContent()
      ops.push({ _tag: 'SWAP', start: s, end: e ?? s, content })
      i = next
    } else if (head === 'DEL') {
      const [s, e] = parseRange(tokens[1])
      ops.push({ _tag: 'DEL', start: s, end: e ?? s })
      i = skipToSeparator()
    } else if (head === 'INS.PRE') {
      const { content, next } = collectContent()
      ops.push({ _tag: 'INS_PRE', line: parseLineNumber(tokens[1]), content })
      i = next
    } else if (head === 'INS.POST') {
      const { content, next } = collectContent()
      ops.push({ _tag: 'INS_POST', line: parseLineNumber(tokens[1]), content })
      i = next
    } else if (head === 'INS.HEAD') {
      const { content, next } = collectContent()
      ops.push({ _tag: 'INS_HEAD', content })
      i = next
    } else if (head === 'INS.TAIL') {
      const { content, next } = collectContent()
      ops.push({ _tag: 'INS_TAIL', content })
      i = next
    } else {
      throw new Error(`hashline: unknown operation "${head}"`)
    }
  }
  return { ops, consumed: i }
}

const OP_LINE_RE =
  /^(?:SWAP|DEL)\s+\d+(?:-\d+)?\s*$|^INS\.(?:PRE|POST)\s+\d+\s*$|^INS\.(?:HEAD|TAIL)\s*$/

function isOpLine(line: string): boolean {
  return OP_LINE_RE.test(line)
}

function isSeparator(line: string): boolean {
  return /^\s*---\s*$/.test(line)
}

function parseRange(spec: string | undefined): [number, number | undefined] {
  if (!spec) throw new Error('hashline: missing line range')
  const parts = spec.split('-')
  if (parts.length > 2 || parts.some((p) => !/^\d+$/.test(p))) {
    throw new Error(`hashline: invalid line range "${spec}" (decimal integers expected)`)
  }
  return [Number(parts[0]), parts[1] !== undefined ? Number(parts[1]) : undefined]
}

function parseLineNumber(spec: string | undefined): number {
  if (spec === undefined || !/^\d+$/.test(spec)) {
    throw new Error(`hashline: invalid line number "${spec ?? ''}" (decimal integer expected)`)
  }
  return Number(spec)
}

function parsePatch(input: string): ParsedPatch[] {
  const lines = input.split('\n')
  const patches: ParsedPatch[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line || line.trim() === '') {
      i++
      continue
    }
    const m = HEADER_RE.exec(line)
    if (!m) throw new Error(`hashline: malformed header "${line}"`)
    const path = m[1] ?? ''
    const hash = m[2] ?? ''
    const { ops, consumed } = parseOps(lines.slice(i + 1))
    patches.push({ path, hash, operations: ops })
    i = i + 1 + consumed
  }
  return patches
}

function anchor(op: PatchOp, lineCount: number): number {
  switch (op._tag) {
    case 'SWAP':
    case 'DEL':
      return op.start
    case 'INS_PRE':
      return op.line
    case 'INS_POST':
      return op.line + 1
    case 'INS_HEAD':
      return 1
    case 'INS_TAIL':
      return lineCount + 1
  }
}

function applyRank(op: PatchOp): number {
  return op._tag === 'SWAP' || op._tag === 'DEL' ? 0 : 1
}

function inBounds(op: PatchOp, lineCount: number): boolean {
  switch (op._tag) {
    case 'SWAP':
    case 'DEL':
      return op.start >= 1 && op.end <= lineCount && op.start <= op.end
    case 'INS_PRE':
    case 'INS_POST':
      return op.line >= 1 && op.line <= lineCount
    case 'INS_HEAD':
    case 'INS_TAIL':
      return true
  }
}

function applyPatch(
  file: string,
  patch: ParsedPatch,
  onHunk?: (hunk: PatchHunk) => void,
): ApplyResult {
  const actual = computeHash(file)
  if (actual !== patch.hash) {
    return { _tag: 'hash_mismatch', expected: patch.hash, actual }
  }

  const hadTrailingNewline = file.endsWith('\n')
  const src = hadTrailingNewline ? file.slice(0, -1) : file
  const eol = src.includes('\r\n') ? '\r\n' : '\n'
  const stripCR = (l: string): string => (l.endsWith('\r') ? l.slice(0, -1) : l)
  const lines = src.split('\n').map((l) => (eol === '\r\n' ? stripCR(l) : l))
  const lineCount = lines.length

  for (const op of patch.operations) {
    if (!inBounds(op, lineCount)) {
      return { _tag: 'line_not_found', operation: op }
    }
  }

  const ordered = [...patch.operations].sort((a, b) => {
    const lineCountFinal = lineCount
    return anchor(b, lineCountFinal) - anchor(a, lineCountFinal) || applyRank(a) - applyRank(b)
  })

  for (const op of ordered) {
    const contentLines =
      'content' in op && op.content !== '' ? op.content.split('\n').map(stripCR) : []
    const emit = (start: number, end: number, removed: string[], added: string[]): void => {
      onHunk?.({ _tag: op._tag, start, end, removed, added })
    }
    switch (op._tag) {
      case 'SWAP':
        emit(op.start, op.end, lines.slice(op.start - 1, op.end), contentLines)
        lines.splice(op.start - 1, op.end - op.start + 1, ...contentLines)
        break
      case 'DEL':
        emit(op.start, op.end, lines.slice(op.start - 1, op.end), [])
        lines.splice(op.start - 1, op.end - op.start + 1)
        break
      case 'INS_PRE':
        emit(op.line, op.line, [], contentLines)
        lines.splice(op.line - 1, 0, ...contentLines)
        break
      case 'INS_POST':
        emit(op.line, op.line, [], contentLines)
        lines.splice(op.line, 0, ...contentLines)
        break
      case 'INS_HEAD':
        emit(1, 1, [], contentLines)
        lines.unshift(...contentLines)
        break
      case 'INS_TAIL':
        emit(lineCount, lineCount, [], contentLines)
        lines.push(...contentLines)
        break
    }
  }

  let result = lines.join(eol)
  if (hadTrailingNewline) result += eol
  return { _tag: 'success', content: result }
}

export type { ApplyResult, ParsedPatch, PatchHunk, PatchOp }
export { applyPatch, computeHash, parsePatch }
