const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLowSurrogate = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

function safeHeadEnd(text: string, end: number): number {
  while (
    end > 0 &&
    end < text.length &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end--
  }
  return end
}

function safeTailStart(text: string, start: number): number {
  while (
    start > 0 &&
    start < text.length &&
    isHighSurrogate(text.charCodeAt(start - 1)) &&
    isLowSurrogate(text.charCodeAt(start))
  ) {
    start++
  }
  return start
}

export function headChars(text: string, n: number): string {
  if (n <= 0) return ''
  if (n >= text.length) return text
  return text.slice(0, safeHeadEnd(text, n))
}

export function tailChars(text: string, n: number): string {
  if (n <= 0) return ''
  if (n >= text.length) return text
  return text.slice(safeTailStart(text, text.length - n))
}

export function truncateHead(text: string, max: number, ellipsis: string): string {
  return text.length > max ? headChars(text, max - ellipsis.length) + ellipsis : text
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function subsequenceMatch(query: string, target: string): boolean {
  if (query.length === 0) return true
  if (query.length > target.length) return false

  let qi = 0
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (query[qi] === target[ti]) qi++
  }
  return qi === query.length
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function readableErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message)
  }
  return String(err)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}
