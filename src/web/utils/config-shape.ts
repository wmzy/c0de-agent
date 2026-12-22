import { type Config, OPTIONAL_TOP_LEVEL_KEYS } from '@shared/types/config.js'

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const OBJECT_ARRAY_ELEMENT_TEMPLATES: Record<string, Record<string, unknown>> = {
  providers: { name: '', protocol: '', apiKey: '', baseURL: '', models: {} },
  mcpServers: { name: '', transport: '', command: '', args: [], url: '' },
}

type Kind = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null' | 'undefined'

const KIND_LABEL: Record<Kind, string> = {
  string: '字符串',
  number: '数字',
  boolean: '布尔值',
  object: '对象',
  array: '数组',
  null: 'null',
  undefined: '缺失',
}

function kindOf(value: unknown): Kind {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  const t = typeof value
  if (t === 'string' || t === 'number' || t === 'boolean') return t
  if (t === 'object') return 'object'
  return 'undefined'
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type WalkResult = { ok: true; value: unknown } | { ok: false; message: string }

function walk(raw: unknown, template: unknown, path: string, fill: boolean, key = ''): WalkResult {
  const tKind = kindOf(template)
  const rKind = kindOf(raw)
  if (tKind === 'undefined') return { ok: true, value: raw }
  if (rKind === 'null' || rKind === 'undefined') {
    return fill ? { ok: true, value: template } : { ok: true, value: raw }
  }
  if (tKind !== rKind) {
    return {
      ok: false,
      message: `${path || '配置'}：应为${KIND_LABEL[tKind]}，实际是${KIND_LABEL[rKind]}`,
    }
  }
  if (tKind === 'array') {
    const rawArr = raw as unknown[]
    let templateItem = (template as unknown[])[0]
    if (templateItem === undefined) templateItem = OBJECT_ARRAY_ELEMENT_TEMPLATES[key]
    if (templateItem === undefined) return { ok: true, value: raw }
    const expected = KIND_LABEL[kindOf(templateItem)]
    for (let i = 0; i < rawArr.length; i++) {
      const itemKind = kindOf(rawArr[i])
      if (itemKind === 'null' || itemKind === 'undefined') {
        return {
          ok: false,
          message: `${path}[${i}]：应为${expected}，实际是${KIND_LABEL[itemKind]}`,
        }
      }
      const item = walk(rawArr[i], templateItem, `${path}[${i}]`, false)
      if (!item.ok) return item
    }
    return { ok: true, value: raw }
  }
  if (tKind === 'object') {
    const tObj = template as Record<string, unknown>
    const rObj = raw as Record<string, unknown>
    const out: Record<string, unknown> = fill ? { ...tObj } : rObj
    for (const key of Object.keys(rObj)) {
      if (PROTO_KEYS.has(key)) continue
      const child = walk(rObj[key], tObj[key], path ? `${path}.${key}` : key, fill, key)
      if (!child.ok) return child
      if (fill) out[key] = child.value
    }
    return { ok: true, value: out }
  }
  return { ok: true, value: raw }
}

function mergeTemplate(base: unknown, overlay: unknown): unknown {
  if (overlay === undefined) return undefined
  if (overlay === null) return base
  if (!isPlainObject(overlay) || !isPlainObject(base)) return overlay
  const out: Record<string, unknown> = { ...base }
  for (const key of Object.keys(overlay)) {
    if (PROTO_KEYS.has(key)) continue
    out[key] = mergeTemplate(base[key], overlay[key])
  }
  return out
}

export function fillTemplateWithUnsets(base: Config, draft: Partial<Config>): Config {
  return mergeTemplate(base, draft) as Config
}

function unknownTopLevelKeys(raw: Record<string, unknown>, current: Config): string[] {
  const known = new Set([...Object.keys(current), ...OPTIONAL_TOP_LEVEL_KEYS])
  return Object.keys(raw).filter((k) => !known.has(k))
}

export function validateConfigShape(raw: unknown, current: Config): string | null {
  if (!isPlainObject(raw)) return '配置必须是一个 JSON 对象'
  const unknown = unknownTopLevelKeys(raw, current)
  if (unknown.length > 0) {
    return `未知配置键：${unknown.join(', ')}（有效键：${Object.keys(current).join(', ')}）`
  }
  const result = walk(raw, current, '', false)
  return result.ok ? null : result.message
}

export function normalizeConfigForForm(
  raw: unknown,
  current: Config,
): { ok: true; config: Config } | { ok: false; message: string } {
  const problem = validateConfigShape(raw, current)
  if (problem) return { ok: false, message: problem }
  const result = walk(raw, current, '', true)
  if (!result.ok) return { ok: false, message: result.message }
  return { ok: true, config: result.value as Config }
}
