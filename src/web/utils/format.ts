import { roundTo } from '@shared/round.js'
import { isUuid } from '@shared/utils/string.js'
import type { CodeReference } from '@/types/index.js'
import { storageGet } from '@/utils/storage.js'

export function parseCodeReference(text: string): CodeReference | null {
  const rangeMatch = text.match(/^@\[([^:]+):(\d+)-(\d+)\]$/)
  if (rangeMatch) {
    const [, path, start, end] = rangeMatch
    return {
      _tag: 'file',
      path: path ?? '',
      startLine: Number(start),
      endLine: Number(end),
    }
  }
  const singleMatch = text.match(/^@\[([^:]+):(\d+)\]$/)
  if (singleMatch) {
    const [, id, idx] = singleMatch
    if (isUuid(id ?? '')) {
      return { _tag: 'message', messageId: id ?? '', blockIndex: Number(idx) }
    }
    return { _tag: 'file', path: id ?? '', startLine: Number(idx), endLine: Number(idx) }
  }
  return null
}

export function extOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? ''
}

export function formatTokenCount(n: number): string {
  if (n < 1000) return `${n}`
  return `${(n / 1000).toFixed(1)}k`
}

export function formatNumber(n: number): string {
  return n.toLocaleString('en-US')
}

export const BYTES_PER_MB = 1024 * 1024

export function formatMb(bytes: number): string {
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`
}

export function formatTimestamp(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

export function formatLatency(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

export function formatCost(cost: number): string {
  if (cost < 0.0001) return '$0'
  if (cost < 0.01) return `$${roundTo(cost, 4).toFixed(4)}`
  return `$${roundTo(cost, 2).toFixed(2)}`
}

export function formatCostUSD(cost: number): string {
  return `US$${formatCost(cost).slice(1)}`
}

export function parseFiniteNumber(value: string, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function parseBoundedNumber(
  value: string,
  fallback: number,
  bounds: { min?: number; max?: number } = {},
): number {
  const n = parseFiniteNumber(value, fallback)
  const { min, max } = bounds
  if (min !== undefined && n < min) return min
  if (max !== undefined && n > max) return max
  return n
}

export function loadClampedNumber(
  key: string,
  opts: { min: number; max: number; fallback: number },
): number {
  const raw = storageGet(key)
  if (raw == null) return opts.fallback
  const n = Number(raw)
  return Number.isFinite(n) ? Math.min(opts.max, Math.max(opts.min, n)) : opts.fallback
}
