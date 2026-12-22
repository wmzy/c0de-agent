import { describe, expect, it } from 'vitest'
import { containsSecrets, isSecretKey, maskSecret, redactSecrets, scrubSecrets } from './redact.js'

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('isSecretKey', () => {
  it('matches secret-ish key names case-insensitively', () => {
    expect(isSecretKey('apiKey')).toBe(true)
    expect(isSecretKey('api_key')).toBe(true)
    expect(isSecretKey('token')).toBe(true)
    expect(isSecretKey('AUTH_TOKEN')).toBe(true)
    expect(isSecretKey('username')).toBe(false)
    expect(isSecretKey('tokenizer')).toBe(false)
  })
})

describe('maskSecret', () => {
  it('masks short values entirely', () => {
    expect(maskSecret('short')).toBe('****')
    expect(maskSecret(42)).toBe('****')
  })

  it('reveals first/last 4 chars of long values', () => {
    expect(maskSecret('abcdefghij')).toBe('abcd****ghij')
  })

  it('never splits surrogate pairs at the reveal boundary', () => {
    expect(maskSecret('abc😀defg')).toBe('abc****defg')
    expect(maskSecret('abcd😀efgh')).toBe('abcd****efgh')
    expect(LONE_SURROGATE_RE.test(String(maskSecret('abc😀defg')))).toBe(false)
  })
})

describe('redactSecrets', () => {
  it('recursively masks secret-keyed fields', () => {
    const out = redactSecrets({
      name: 'demo',
      apiKey: 'sk-secret-abcdefgh',
      nested: { password: 'pw' },
      list: [{ token: 'tok' }],
    })
    expect(out).toEqual({
      name: 'demo',
      apiKey: 'sk-s****efgh',
      nested: { password: '****' },
      list: [{ token: '****' }],
    })
  })

  it('leaves non-secret structure intact', () => {
    expect(redactSecrets({ a: 1, b: [true] })).toEqual({ a: 1, b: [true] })
  })
})

describe('scrubSecrets', () => {
  it('redacts each anchored secret pattern with a kind placeholder', () => {
    const cases: Array<[string, string]> = [
      ['AKIAABCDEFGHIJKLMNOP', 'aws-access-key'],
      [`ghp_${'a'.repeat(36)}`, 'github-token'],
      [`sk-${'b'.repeat(24)}`, 'api-key'],
      ['xoxb-1234567890-abcdef', 'slack-token'],
      [`AIza${'c'.repeat(35)}`, 'google-api-key'],
      ['Bearer abcdef0123456789', 'bearer'],
      [
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
        'private-key',
      ],
    ]
    for (const [secret, kind] of cases) {
      const out = scrubSecrets(`prefix ${secret} suffix`)
      expect(out.text).toBe(`prefix [REDACTED:${kind}] suffix`)
      expect(out.found).toEqual([kind])
      expect(out.text).not.toContain(secret.slice(0, 10))
    }
  })

  it('reports every occurrence kind in order', () => {
    const out = scrubSecrets(`a AKIAABCDEFGHIJKLMNOP b sk-${'x'.repeat(22)}`)
    expect(out.found).toEqual(['aws-access-key', 'api-key'])
    expect(out.text).toContain('[REDACTED:aws-access-key]')
    expect(out.text).toContain('[REDACTED:api-key]')
  })

  it('does not touch ordinary URLs, hashes, UUIDs, or short lookalikes', () => {
    const safe = [
      'https://example.com/api/v1/users?id=42',
      'sha256:' + 'a'.repeat(64),
      '550e8400-e29b-41d4-a716-446655440000',
      'sk-short',
      'Bearer short',
      'AKIA123',
      'task-scheduler-worker-v1',
    ].join('\n')
    const out = scrubSecrets(safe)
    expect(out.text).toBe(safe)
    expect(out.found).toEqual([])
  })
})

describe('containsSecrets', () => {
  it('detects non-empty secret values', () => {
    expect(containsSecrets({ providers: [{ apiKey: 'x' }] })).toBe(true)
  })

  it('ignores empty/absent secret values', () => {
    expect(containsSecrets({ apiKey: '' })).toBe(false)
    expect(containsSecrets({ name: 'x' })).toBe(false)
  })
})
