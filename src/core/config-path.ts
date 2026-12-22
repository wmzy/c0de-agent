const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function isPrototypeKey(key: string): boolean {
  return PROTOTYPE_KEYS.has(key)
}

function assertNoPrototypeKey(path: string, segment: string): void {
  if (isPrototypeKey(segment)) {
    throw new Error(
      `config: 键路径 "${path}" 含原型链段 "${segment}"——该段会改写原型链而非写入配置，已拒绝`,
    )
  }
}

function getByPath(obj: unknown, path: string): unknown {
  const parts = path.split('.')
  let cur: unknown = obj
  for (const p of parts) {
    assertNoPrototypeKey(path, p)
    if (cur === null || typeof cur !== 'object') throw new Error(`config: key "${path}" not found`)
    cur = (cur as Record<string, unknown>)[p]
    if (cur === undefined) throw new Error(`config: key "${path}" not found`)
  }
  return cur
}

function setByPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.')
  let cur: Record<string, unknown> = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i] as string
    assertNoPrototypeKey(path, k)
    const next = cur[k]
    cur[k] = (next !== null && typeof next === 'object' ? next : {}) as Record<string, unknown>
    cur = cur[k] as Record<string, unknown>
  }
  const leaf = parts[parts.length - 1] as string
  assertNoPrototypeKey(path, leaf)
  cur[leaf] = value
}

function coerce(value: string): unknown {
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return value
  }
  if (typeof parsed === 'number' && !Number.isFinite(parsed)) {
    throw new Error(`config: 值 "${value}" 是非有限数值（JSON 无法表示，拒绝写入）`)
  }
  return parsed
}

function setPathPatch(path: string, value: unknown): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  setByPath(root, path, value)
  return root
}

export { coerce, getByPath, isPrototypeKey, setByPath, setPathPatch }
