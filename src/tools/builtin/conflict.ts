import { readFile, writeFile } from 'node:fs/promises'
import { displayPath } from '../../shared/utils/path.js'
import { errorMessage } from '../../shared/utils/string.js'

const OURS_PREFIX = '<<<<<<<'
const BASE_PREFIX = '|||||||'
const SEPARATOR = '======='
const THEIRS_PREFIX = '>>>>>>>'

interface ConflictBlock {
  startLine: number
  separatorLine: number
  endLine: number
  baseLine?: number
  oursLabel?: string
  baseLabel?: string
  theirsLabel?: string
  oursLines: string[]
  baseLines?: string[]
  theirsLines: string[]
}

interface ConflictEntry extends ConflictBlock {
  id: number
  absolutePath: string
}

type ConflictScope = 'ours' | 'theirs' | 'base'

interface ParsedConflictUri {
  id: number | '*'
  scope?: ConflictScope
}

function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

function matchMarker(line: string, prefix: string): string | null {
  if (!line.startsWith(prefix)) return null
  if (line.length === prefix.length) return ''
  if (line.charCodeAt(prefix.length) !== 32) return null
  return line.slice(prefix.length + 1)
}

function scanConflictMarkers(lines: readonly string[], firstLine: number): ConflictBlock[] {
  const blocks: ConflictBlock[] = []
  let phase: 'idle' | 'ours' | 'base' | 'theirs' = 'idle'
  let partial: {
    startLine: number
    oursLabel?: string
    oursLines: string[]
    baseLine?: number
    baseLabel?: string
    baseLines?: string[]
    separatorLine?: number
    theirsLines?: string[]
  } | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = stripTrailingCr(lines[i] ?? '')
    const ln = firstLine + i

    const oursLabel = matchMarker(line, OURS_PREFIX)
    if (oursLabel !== null) {
      partial = { startLine: ln, oursLabel: oursLabel || undefined, oursLines: [] }
      phase = 'ours'
      continue
    }

    if (phase === 'idle' || partial === null) continue

    const baseLabel = matchMarker(line, BASE_PREFIX)
    if (baseLabel !== null) {
      if (phase !== 'ours') {
        partial = null
        phase = 'idle'
        continue
      }
      partial.baseLine = ln
      partial.baseLabel = baseLabel || undefined
      partial.baseLines = []
      phase = 'base'
      continue
    }

    if (line === SEPARATOR) {
      if (phase === 'ours' || phase === 'base') {
        partial.separatorLine = ln
        partial.theirsLines = []
        phase = 'theirs'
      } else {
        partial = null
        phase = 'idle'
      }
      continue
    }

    const theirsLabel = matchMarker(line, THEIRS_PREFIX)
    if (theirsLabel !== null) {
      if (phase === 'theirs' && partial.separatorLine !== undefined && partial.theirsLines) {
        blocks.push({
          startLine: partial.startLine,
          separatorLine: partial.separatorLine,
          endLine: ln,
          baseLine: partial.baseLine,
          oursLabel: partial.oursLabel,
          baseLabel: partial.baseLabel,
          theirsLabel: theirsLabel || undefined,
          oursLines: partial.oursLines,
          baseLines: partial.baseLines,
          theirsLines: partial.theirsLines,
        })
      }
      partial = null
      phase = 'idle'
      continue
    }

    if (phase === 'ours') partial.oursLines.push(line)
    else if (phase === 'base' && partial.baseLines) partial.baseLines.push(line)
    else if (phase === 'theirs' && partial.theirsLines) partial.theirsLines.push(line)
  }

  return blocks
}

function buildRecordedRegion(entry: ConflictBlock): string[] {
  const out: string[] = []
  out.push(entry.oursLabel ? `${OURS_PREFIX} ${entry.oursLabel}` : OURS_PREFIX)
  out.push(...entry.oursLines)
  if (entry.baseLines !== undefined) {
    out.push(entry.baseLabel ? `${BASE_PREFIX} ${entry.baseLabel}` : BASE_PREFIX)
    out.push(...entry.baseLines)
  }
  out.push(SEPARATOR)
  out.push(...entry.theirsLines)
  out.push(entry.theirsLabel ? `${THEIRS_PREFIX} ${entry.theirsLabel}` : THEIRS_PREFIX)
  return out
}

function conflictRegionsEqual(a: ConflictBlock, b: ConflictBlock): boolean {
  const ra = buildRecordedRegion(a)
  const rb = buildRecordedRegion(b)
  return ra.length === rb.length && ra.every((line, i) => line === rb[i])
}

function locateRegion(
  lines: readonly string[],
  expected: readonly string[],
  preferredIdx: number,
): { startIdx: number; endIdx: number } | null {
  if (expected.length === 0 || expected.length > lines.length) return null
  if (preferredIdx >= 0 && matchesAt(lines, preferredIdx, expected)) {
    return { startIdx: preferredIdx, endIdx: preferredIdx + expected.length - 1 }
  }
  let best: number | null = null
  let bestDist = Number.POSITIVE_INFINITY
  const limit = lines.length - expected.length
  for (let i = 0; i <= limit; i++) {
    if (!matchesAt(lines, i, expected)) continue
    const dist = Math.abs(i - preferredIdx)
    if (dist < bestDist) {
      best = i
      bestDist = dist
    }
  }
  if (best === null) return null
  return { startIdx: best, endIdx: best + expected.length - 1 }
}

function matchesAt(
  lines: readonly string[],
  startIdx: number,
  expected: readonly string[],
): boolean {
  if (startIdx < 0 || startIdx + expected.length > lines.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (stripTrailingCr(lines[startIdx + i] ?? '') !== expected[i]) return false
  }
  return true
}

const MAX_BLOCKS_PER_SESSION = 200
const MAX_SESSIONS = 32

class ConflictRegistry {
  private nextId = 1
  private entriesById = new Map<number, ConflictEntry>()

  register(absolutePath: string, blocks: readonly ConflictBlock[]): ConflictEntry[] {
    const out: ConflictEntry[] = []
    for (const block of blocks) {
      out.push(this.registerOne(absolutePath, block))
    }
    while (this.entriesById.size > MAX_BLOCKS_PER_SESSION) {
      const oldest = this.entriesById.keys().next().value
      if (oldest === undefined) break
      this.entriesById.delete(oldest)
    }
    return out
  }

  private registerOne(absolutePath: string, block: ConflictBlock): ConflictEntry {
    for (const existing of this.entriesById.values()) {
      if (existing.absolutePath !== absolutePath || existing.startLine !== block.startLine) continue
      if (conflictRegionsEqual(existing, block)) {
        const merged: ConflictEntry = { ...block, id: existing.id, absolutePath }
        this.entriesById.set(existing.id, merged)
        return merged
      }
      this.entriesById.delete(existing.id)
    }
    const id = this.nextId++
    const entry: ConflictEntry = { ...block, id, absolutePath }
    this.entriesById.set(id, entry)
    return entry
  }

  async reconcile(absolutePath: string): Promise<void> {
    let text: string
    try {
      text = await readFile(absolutePath, 'utf-8')
    } catch {
      this.invalidatePath(absolutePath)
      return
    }
    this.reconcileScanned(absolutePath, scanConflictMarkers(text.split('\n'), 1))
  }

  reconcileScanned(absolutePath: string, blocks: readonly ConflictBlock[]): void {
    const entries = this.entries().filter((entry) => entry.absolutePath === absolutePath)
    const available = new Set(blocks)
    const matched = new Map<ConflictEntry, ConflictBlock>()
    for (const entry of entries) {
      for (const block of available) {
        if (block.startLine === entry.startLine && conflictRegionsEqual(entry, block)) {
          matched.set(entry, block)
          available.delete(block)
          break
        }
      }
    }
    for (const entry of entries) {
      if (matched.has(entry)) continue
      let nearest: ConflictBlock | undefined
      let distance = Number.POSITIVE_INFINITY
      for (const block of available) {
        const delta = Math.abs(block.startLine - entry.startLine)
        if (delta < distance && conflictRegionsEqual(entry, block)) {
          nearest = block
          distance = delta
        }
      }
      if (nearest) {
        matched.set(entry, nearest)
        available.delete(nearest)
      }
    }
    for (const entry of entries) {
      const block = matched.get(entry)
      if (block) this.entriesById.set(entry.id, { ...entry, ...block, id: entry.id, absolutePath })
      else this.entriesById.delete(entry.id)
    }
  }

  get(id: number): ConflictEntry | undefined {
    return this.entriesById.get(id)
  }

  entries(): ConflictEntry[] {
    return [...this.entriesById.values()]
  }

  invalidate(id: number): void {
    this.entriesById.delete(id)
  }

  invalidatePath(absolutePath: string): void {
    for (const [id, entry] of this.entriesById) {
      if (entry.absolutePath === absolutePath) this.entriesById.delete(id)
    }
  }
}

const sessionRegistries = new Map<string, ConflictRegistry>()

function getConflictRegistry(sessionId: string): ConflictRegistry {
  const existing = sessionRegistries.get(sessionId)
  if (existing) {
    sessionRegistries.delete(sessionId)
    sessionRegistries.set(sessionId, existing)
    return existing
  }
  const registry = new ConflictRegistry()
  sessionRegistries.set(sessionId, registry)
  while (sessionRegistries.size > MAX_SESSIONS) {
    const oldest = sessionRegistries.keys().next().value
    if (oldest === undefined) break
    sessionRegistries.delete(oldest)
  }
  return registry
}

function registerConflicts(
  sessionId: string,
  absolutePath: string,
  blocks: readonly ConflictBlock[],
): ConflictEntry[] {
  if (blocks.length === 0) return []
  return getConflictRegistry(sessionId).register(absolutePath, blocks)
}

async function requireConflictEntry(sessionId: string, id: number): Promise<ConflictEntry> {
  const registry = getConflictRegistry(sessionId)
  const registered = registry.get(id)
  if (registered) await registry.reconcile(registered.absolutePath)
  const entry = registry.get(id)
  if (!entry) throw conflictNotFoundError(registry, id)
  return entry
}

function conflictNotFoundError(registry: ConflictRegistry, id: number): Error {
  const byPath = new Map<string, number[]>()
  for (const entry of registry.entries()) {
    const ids = byPath.get(entry.absolutePath) ?? []
    ids.push(entry.id)
    byPath.set(entry.absolutePath, ids)
  }
  const known =
    byPath.size > 0
      ? `Registered: ${[...byPath].map(([p, ids]) => `${ids.map((n) => `#${n}`).join(', ')} in ${p}`).join('; ')}.`
      : 'No conflicts are registered.'
  return new Error(
    `Conflict #${id} not found: it was resolved, became stale, or no read has surfaced its block yet. ` +
      `Re-read the conflicted file to re-register its blocks. ${known}`,
  )
}

const CONFLICT_SCOPES = new Set<string>(['ours', 'theirs', 'base'])
const CONFLICT_URI_RE = /^conflict:\/\/(.+)$/

function parseConflictUri(raw: string): ParsedConflictUri | null {
  const match = raw.match(CONFLICT_URI_RE)
  if (!match) return null
  const tail = match[1] ?? ''
  const slashIdx = tail.indexOf('/')
  const idPart = slashIdx === -1 ? tail : tail.slice(0, slashIdx)
  const scopePart = slashIdx === -1 ? undefined : tail.slice(slashIdx + 1)

  if (idPart === '*') {
    if (scopePart !== undefined) {
      throw new Error(
        `Invalid conflict URI '${raw}': wildcard 'conflict://*' does not accept a scope segment. Drop '/${scopePart}' or use a numeric id.`,
      )
    }
    return { id: '*' }
  }
  if (!/^\d+$/.test(idPart)) {
    throw new Error(
      `Invalid conflict URI '${raw}': must be 'conflict://<N>', 'conflict://<N>/<scope>', or 'conflict://*' where N is a positive integer surfaced by a prior read.`,
    )
  }
  const id = Number.parseInt(idPart, 10)
  if (!Number.isFinite(id) || id < 1) {
    throw new Error(`Invalid conflict URI '${raw}': id must be >= 1.`)
  }

  let scope: ConflictScope | undefined
  if (scopePart !== undefined) {
    if (!CONFLICT_SCOPES.has(scopePart)) {
      throw new Error(
        `Invalid conflict URI '${raw}': scope must be one of 'ours', 'theirs', 'base', or omitted (e.g. 'conflict://${id}/theirs').`,
      )
    }
    scope = scopePart as ConflictScope
  }
  return { id, scope }
}

function normalizeTrailingNewline(text: string): string {
  if (text.endsWith('\r\n')) return text.slice(0, -2)
  if (text.endsWith('\n')) return text.slice(0, -1)
  return text
}

function expandContentTokens(content: string, entry: ConflictEntry): string[] {
  const out: string[] = []
  for (const rawLine of normalizeTrailingNewline(content).split('\n')) {
    const line = stripTrailingCr(rawLine)
    switch (line) {
      case '@ours':
        out.push(...entry.oursLines)
        break
      case '@theirs':
        out.push(...entry.theirsLines)
        break
      case '@base':
        if (!entry.baseLines) {
          throw new Error(
            `Conflict #${entry.id} has no base section (2-way merge). '@base' is only valid for diff3 conflicts.`,
          )
        }
        out.push(...entry.baseLines)
        break
      case '@both':
        out.push(...entry.oursLines, ...entry.theirsLines)
        break
      default:
        out.push(line)
    }
  }
  return out
}

function spliceConflict(
  originalText: string,
  entry: ConflictEntry,
  replacementLines: readonly string[],
): string {
  const lines = originalText.split('\n')
  const expected = buildRecordedRegion(entry)
  const match = locateRegion(lines, expected, entry.startLine - 1)
  if (!match) {
    throw new Error(
      `Conflict #${entry.id} is no longer present in ${entry.absolutePath}: the recorded marker block cannot be located. ` +
        'The file changed since the conflict was registered — re-read it to re-register conflicts.',
    )
  }

  let spliced = [...replacementLines]
  const hasFollowingLine = match.endIdx + 1 < lines.length
  if ((lines[match.startIdx] ?? '').endsWith('\r')) {
    spliced = spliced.map((line, i) =>
      i < spliced.length - 1 || hasFollowingLine ? `${line}\r` : line,
    )
  }
  const before = lines.slice(0, match.startIdx)
  if (spliced.length === 0 && !hasFollowingLine && before.length > 0) {
    before[before.length - 1] = stripTrailingCr(before[before.length - 1] ?? '')
  }
  return [...before, ...spliced, ...lines.slice(match.endIdx + 1)].join('\n')
}

interface ConflictWriteContext {
  cwd: string
  sessionId: string
}

async function resolveConflict(
  target: number | '*',
  content: string,
  ctx: ConflictWriteContext,
): Promise<string> {
  return target === '*'
    ? resolveAllConflicts(content, ctx)
    : resolveOneConflict(target, content, ctx)
}

async function resolveOneConflict(
  id: number,
  content: string,
  ctx: ConflictWriteContext,
): Promise<string> {
  const entry = await requireConflictEntry(ctx.sessionId, id)
  let original: string
  try {
    original = await readFile(entry.absolutePath, 'utf-8')
  } catch (error) {
    throw new Error(`Conflict #${id} target no longer exists: ${errorMessage(error)}`)
  }
  const replacement = expandContentTokens(content, entry)
  const next = spliceConflict(original, entry, replacement)
  await writeFile(entry.absolutePath, next, 'utf-8')

  const registry = getConflictRegistry(ctx.sessionId)
  registry.invalidate(id)
  const remaining = scanConflictMarkers(next.split('\n'), 1)
  registry.reconcileScanned(entry.absolutePath, remaining)

  const display = displayPath(entry.absolutePath, ctx.cwd)
  const range =
    entry.startLine === entry.endLine
      ? `line ${entry.startLine}`
      : `lines ${entry.startLine}-${entry.endLine}`
  const restNote =
    remaining.length > 0 ? ` ${remaining.length} unresolved conflict(s) remain in the file.` : ''
  return `Resolved conflict #${id} at ${range} in ${display}.${restNote}`
}

const BULK_DIRECTIVE_RE = /^(?:\d+:)?#?(\d+)\s*[:=]\s*(@ours|@theirs|@base|@both)$/
const BULK_DIRECTIVE_HEAD_RE = /^(?:\d+:)?#?(\d+)\s*[:=]/

function truncateDirectiveLine(line: string): string {
  return line.length > 60 ? `${line.slice(0, 57)}…` : line
}

function parseBulkDirectives(
  content: string,
  registeredIds: ReadonlySet<number>,
): Map<number, string> | null {
  const map = new Map<number, string>()
  const stray: string[] = []
  let sawDirective = false
  for (const raw of content.split('\n')) {
    const line = raw.trim()
    if (line.length === 0) continue
    const match = line.match(BULK_DIRECTIVE_RE)
    if (!match) {
      stray.push(line)
      continue
    }
    sawDirective = true
    const id = Number.parseInt(match[1] ?? '', 10)
    if (map.has(id)) {
      throw new Error(`Bulk directive lists conflict #${id} twice — each id may appear once.`)
    }
    map.set(id, match[2] ?? '')
  }
  if (!sawDirective) {
    const heads = stray.map((line) => {
      const head = line.match(BULK_DIRECTIVE_HEAD_RE)
      return head ? Number.parseInt(head[1] ?? '', 10) : undefined
    })
    const registeredHeads = heads.filter((id) => id !== undefined && registeredIds.has(id))
    const literalPerIdBlock =
      heads[0] !== undefined &&
      registeredIds.has(heads[0]) &&
      heads.every((id) => id === undefined || registeredIds.has(id)) &&
      (registeredHeads.length === heads.length || new Set(registeredHeads).size >= 2)
    if (!literalPerIdBlock) return null
  }
  if (stray.length > 0) {
    const sample = stray[0] ?? ''
    const tokenHint = BULK_DIRECTIVE_HEAD_RE.test(sample)
      ? 'Per-id bulk only accepts the tokens @ours/@theirs/@base/@both — one side per id, single line. '
      : ''
    throw new Error(
      `Malformed 'conflict://*' per-id block: ${stray.length} line(s) are not '<id>: @side' directives (first: '${truncateDirectiveLine(sample)}'). ` +
        tokenHint +
        "Literal or multi-line replacement content isn't supported in a per-id block — resolve those blocks with individual 'conflict://<N>' writes. " +
        "For a pure pick-a-side pass, make every non-empty line '<id>: @ours' (or @theirs/@base/@both).",
    )
  }
  return map
}

async function resolveAllConflicts(content: string, ctx: ConflictWriteContext): Promise<string> {
  const registry = getConflictRegistry(ctx.sessionId)
  const paths = [...new Set(registry.entries().map((entry) => entry.absolutePath))]
  await Promise.all(paths.map((path) => registry.reconcile(path)))
  const all = registry.entries()
  if (all.length === 0) {
    throw new Error(
      "'conflict://*' has nothing to resolve — no conflicts are currently registered. Re-read the conflicted file(s) first.",
    )
  }

  const known = new Set(all.map((entry) => entry.id))
  const directives = parseBulkDirectives(content, known)
  if (directives) {
    const unknown = [...directives.keys()].filter((id) => !known.has(id))
    if (unknown.length > 0) {
      throw new Error(
        `Bulk directive references unknown conflict id(s) ${unknown.map((id) => `#${id}`).join(', ')}. ` +
          `Currently registered: ${all.map((entry) => `#${entry.id}`).join(', ')}.`,
      )
    }
  }
  const selected = directives ? all.filter((entry) => directives.has(entry.id)) : all
  const contentFor = (entry: ConflictEntry): string => directives?.get(entry.id) ?? content

  const byFile = new Map<string, ConflictEntry[]>()
  for (const entry of selected) {
    const bucket = byFile.get(entry.absolutePath) ?? []
    bucket.push(entry)
    byFile.set(entry.absolutePath, bucket)
  }

  const succeeded: { display: string; count: number }[] = []
  const failed: { display: string; count: number; error: string }[] = []
  let resolvedTotal = 0

  for (const [absolutePath, fileEntries] of byFile) {
    const display = displayPath(absolutePath, ctx.cwd)
    let text: string
    try {
      text = await readFile(absolutePath, 'utf-8')
    } catch (error) {
      failed.push({ display, count: fileEntries.length, error: errorMessage(error) })
      continue
    }
    const ordered = [...fileEntries].sort((a, b) => b.startLine - a.startLine)
    const resolved: ConflictEntry[] = []
    let failure: string | undefined
    for (const entry of ordered) {
      try {
        text = spliceConflict(text, entry, expandContentTokens(contentFor(entry), entry))
        resolved.push(entry)
      } catch (error) {
        failure = errorMessage(error)
        break
      }
    }
    if (failure !== undefined) {
      failed.push({ display, count: fileEntries.length, error: failure })
      continue
    }
    await writeFile(absolutePath, text, 'utf-8')
    for (const entry of resolved) registry.invalidate(entry.id)
    registry.reconcileScanned(absolutePath, scanConflictMarkers(text.split('\n'), 1))
    succeeded.push({ display, count: resolved.length })
    resolvedTotal += resolved.length
  }

  const lines: string[] = []
  const conflictWord = (n: number) => (n === 1 ? 'conflict' : 'conflicts')
  if (succeeded.length > 0) {
    lines.push(
      `Resolved ${resolvedTotal} ${conflictWord(resolvedTotal)} across ${succeeded.length} file(s):`,
    )
    for (const file of succeeded)
      lines.push(`  ${file.display}: ${file.count} ${conflictWord(file.count)}`)
  }
  if (directives) {
    const remaining = registry
      .entries()
      .filter((entry) => !directives.has(entry.id))
      .map((entry) => `#${entry.id}`)
    if (remaining.length > 0) {
      lines.push(
        `Directive mode: ${remaining.length} unlisted ${conflictWord(remaining.length)} still registered (${remaining.join(', ')}).`,
      )
    }
  }
  if (failed.length > 0) {
    lines.push(
      `Failed to resolve ${failed.length} file(s) — registered entries left intact for retry:`,
    )
    for (const file of failed) {
      lines.push(`  ${file.display}: ${file.count} ${conflictWord(file.count)} (${file.error})`)
    }
  }
  const summary = lines.join('\n')
  if (failed.length > 0 && succeeded.length === 0) throw new Error(summary)
  return summary
}

function renderConflictRegion(
  entry: ConflictEntry,
  scope: ConflictScope | undefined,
): { lines: string[]; startLine: number } {
  if (scope === 'ours') {
    return { lines: [...entry.oursLines], startLine: entry.startLine + 1 }
  }
  if (scope === 'theirs') {
    return { lines: [...entry.theirsLines], startLine: entry.separatorLine + 1 }
  }
  if (scope === 'base') {
    if (entry.baseLines === undefined || entry.baseLine === undefined) {
      throw new Error(
        `Conflict #${entry.id} has no base section (2-way merge). 'conflict://${entry.id}/base' is only valid for diff3 conflicts.`,
      )
    }
    return { lines: [...entry.baseLines], startLine: entry.baseLine + 1 }
  }
  return { lines: buildRecordedRegion(entry), startLine: entry.startLine }
}

function formatConflictFooter(entries: readonly ConflictEntry[]): string {
  if (entries.length === 0) return ''
  const list = entries
    .map((entry) => {
      const range =
        entry.startLine === entry.endLine
          ? `L${entry.startLine}`
          : `L${entry.startLine}-L${entry.endLine}`
      return `#${entry.id} (${range})`
    })
    .join(', ')
  const labels: string[] = []
  const oursLabel = entries.find((entry) => entry.oursLabel?.trim())?.oursLabel
  const theirsLabel = entries.find((entry) => entry.theirsLabel?.trim())?.theirsLabel
  if (oursLabel) labels.push(`ours = ${oursLabel}`)
  if (theirsLabel) labels.push(`theirs = ${theirsLabel}`)
  const labelNote = labels.length > 0 ? ` [${labels.join(', ')}]` : ''
  return [
    `[conflict] file has ${entries.length} unresolved conflict(s): ${list}${labelNote}`,
    'Inspect with read conflict://<id> (add /ours, /theirs or /base for one side). ' +
      'Resolve with write conflict://<id> — content replaces ONLY the marker block (never repeat surrounding lines); ' +
      'a line that is exactly @ours/@theirs/@base/@both expands to that recorded side. ' +
      'Bulk: write conflict://* applies content to every registered block, or per-id lines like "1: @ours".',
  ].join('\n')
}

export {
  type ConflictBlock,
  type ConflictEntry,
  ConflictRegistry,
  type ConflictScope,
  type ConflictWriteContext,
  expandContentTokens,
  formatConflictFooter,
  getConflictRegistry,
  type ParsedConflictUri,
  parseConflictUri,
  registerConflicts,
  renderConflictRegion,
  requireConflictEntry,
  resolveConflict,
  scanConflictMarkers,
  spliceConflict,
}
