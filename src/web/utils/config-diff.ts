import { isPlainObject } from '@/utils/config-shape.js'

function shallowEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function diffConfig(
  base: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(next)) {
    const nextVal = next[key]
    const baseVal = base[key]
    if (nextVal === undefined) {
      if (baseVal !== undefined) patch[key] = null
      continue
    }
    if (isPlainObject(nextVal) && isPlainObject(baseVal)) {
      const sub = diffConfig(baseVal, nextVal)
      if (Object.keys(sub).length > 0) patch[key] = sub
      continue
    }
    if (!shallowEqual(nextVal, baseVal)) patch[key] = nextVal
  }
  for (const key of Object.keys(base)) {
    if (!(key in next)) patch[key] = null
  }
  return patch
}

export function isPatchEmpty(patch: Record<string, unknown>): boolean {
  for (const val of Object.values(patch)) {
    if (isPlainObject(val)) {
      if (!isPatchEmpty(val)) return false
    } else {
      return false
    }
  }
  return true
}

const WEBSEARCH_SECRET_KEYS = ['tavilyApiKey', 'braveApiKey'] as const

const PROVIDERS_DRIFTED_MESSAGE = 'provider 列表已被其他客户端修改，请刷新后重试'

export const PROVIDER_ROW_ID: unique symbol = Symbol('c0de.providerRowId')

const PROVIDER_ROW_ORIGIN: unique symbol = Symbol('c0de.providerRowOrigin')

export function tagProviderRowIds(rows: unknown): void {
  if (!Array.isArray(rows)) return
  rows.forEach((row, index) => {
    if (!isPlainObject(row)) return
    const tagged = row as Record<PropertyKey, unknown>
    if (typeof tagged[PROVIDER_ROW_ID] === 'symbol') return
    tagged[PROVIDER_ROW_ID] = Symbol.for(`c0de.providerRow@${index}`)
    tagged[PROVIDER_ROW_ORIGIN] = { name: row.name, baseURL: row.baseURL }
  })
}

export function restoreClearedSecrets(
  saved: Record<string, unknown>,
  draft: Record<string, unknown>,
): { draft: Record<string, unknown>; restored: number; error?: string } {
  let restored = 0
  let drifted = false
  const next = { ...draft }

  const draftSearch = draft.websearch
  if (isPlainObject(draftSearch)) {
    const savedSearch = isPlainObject(saved.websearch) ? saved.websearch : {}
    const mergedSearch = { ...draftSearch }
    for (const key of WEBSEARCH_SECRET_KEYS) {
      const prev = savedSearch[key]
      if (mergedSearch[key] === '' && typeof prev === 'string' && prev !== '') {
        mergedSearch[key] = prev
        restored++
      }
    }
    next.websearch = mergedSearch
  }

  if (Array.isArray(draft.providers)) {
    const savedProviders = Array.isArray(saved.providers) ? saved.providers : []
    const savedByRowId = new Map<symbol, Record<string, unknown>>()
    for (const row of savedProviders) {
      if (!isPlainObject(row)) continue
      const rowId = (row as Record<PropertyKey, unknown>)[PROVIDER_ROW_ID]
      if (typeof rowId === 'symbol') savedByRowId.set(rowId, row)
    }
    next.providers = draft.providers.map((provider, index) => {
      if (!isPlainObject(provider) || provider.apiKey !== '') return provider
      const rowId = (provider as Record<PropertyKey, unknown>)[PROVIDER_ROW_ID]
      const savedRow: unknown = savedProviders[index]
      const prev =
        typeof rowId === 'symbol'
          ? savedByRowId.get(rowId)
          : isPlainObject(savedRow) &&
              typeof (savedRow as Record<PropertyKey, unknown>)[PROVIDER_ROW_ID] !== 'symbol' &&
              savedRow.name === provider.name
            ? savedRow
            : undefined
      if (!isPlainObject(prev)) {
        if (typeof rowId === 'symbol') drifted = true
        return provider
      }
      const origin = (provider as Record<PropertyKey, unknown>)[PROVIDER_ROW_ORIGIN]
      if (
        typeof rowId === 'symbol' &&
        isPlainObject(origin) &&
        (prev.name !== origin.name || prev.baseURL !== origin.baseURL)
      ) {
        drifted = true
        return provider
      }
      if (typeof prev.apiKey !== 'string' || prev.apiKey === '') return provider
      restored++
      return { ...provider, apiKey: prev.apiKey }
    })
  }

  if (drifted) {
    return { draft: next, restored, error: PROVIDERS_DRIFTED_MESSAGE }
  }

  return { draft: next, restored }
}
