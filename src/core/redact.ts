import { headChars, tailChars } from '../shared/utils/string.js'
import { getByPath } from './config-path.js'

const SECRET_KEY_RE = /(api[_-]?key|token|password|passwd|secret|authorization|auth[_-]?token)$/i

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key)
}

export function maskSecret(value: unknown): unknown {
  if (typeof value !== 'string') return '****'
  if (value.length <= 8) return '****'
  return `${headChars(value, 4)}****${tailChars(value, 4)}`
}

export function redactSecrets(value: unknown, key?: string): unknown {
  if (typeof key === 'string' && isSecretKey(key)) return maskSecret(value)
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactSecrets(v, k)
    }
    return out
  }
  return value
}

export { SCRUB_RULES, type ScrubResult }

export function redactedConfigValue(config: unknown, key: string): unknown {
  const leaf = key.split('.').pop()
  return redactSecrets(getByPath(config, key), leaf)
}

export function containsSecrets(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((v) => containsSecrets(v))
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (isSecretKey(k)) {
        if (typeof v === 'string' ? v.length > 0 : v != null) return true
        continue
      }
      if (containsSecrets(v)) return true
    }
  }
  return false
}

type ScrubResult = { text: string; found: string[] }

const SCRUB_RULES: Array<{ kind: string; pattern: RegExp }> = [
  {
    kind: 'private-key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { kind: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { kind: 'api-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'slack-token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { kind: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35,}\b/g },
]

export function scrubSecrets(input: string): ScrubResult {
  const found: string[] = []
  let text = input
  for (const rule of SCRUB_RULES) {
    text = text.replace(rule.pattern, () => {
      found.push(rule.kind)
      return `[REDACTED:${rule.kind}]`
    })
  }
  return { text, found }
}
