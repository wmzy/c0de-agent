import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CLI_TOKEN_FILE,
  cliTokenAllowedPath,
  newCliToken,
  readCliToken,
  removeCliToken,
  writeCliToken,
} from './cli-token.js'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'c0de-cli-token-'))
}

describe('cliTokenAllowedPath — CLI 凭据的最小权限面', () => {
  it.each([
    ['/api/sessions', true],
    ['/api/sessions/s1/restore', true],
    ['/api/chat', true],
    ['/api/chat/abort', true],
    ['/api/tools/confirm', true],
    ['/api/projects/from-directory', true],
    ['/api/projects/p1/trust', true],
    // 前缀陷阱与越界路径
    ['/api/sessions-x', false],
    ['/api/chatbot', false],
    ['/api/permissions', false],
    ['/api/permissions/s1', false],
    ['/api/agents/s1/abort', false],
    ['/api/projects', false],
    ['/api/projects/p1', false],
    ['/api/projects/p1/relocate', false],
    ['/api/config', false],
    ['/api/terminal', false],
    ['/api/files/a/raw', false],
    ['/api/health', false],
  ])('%s → %s', (path, allowed) => {
    expect(cliTokenAllowedPath(path)).toBe(allowed)
  })
})

describe('cli-token', () => {
  it('newCliToken 生成 64 位 hex', () => {
    const token = newCliToken()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(newCliToken()).not.toBe(token)
  })

  it('write/read 往返，文件权限 0o600', () => {
    const dir = tempDir()
    const token = newCliToken()
    writeCliToken(dir, token)
    const path = join(dir, CLI_TOKEN_FILE)
    expect(readCliToken(dir)).toBe(token)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('缺失/空串 → undefined', () => {
    const dir = tempDir()
    expect(readCliToken(dir)).toBeUndefined()
    writeFileSync(join(dir, CLI_TOKEN_FILE), '  \n')
    expect(readCliToken(dir)).toBeUndefined()
  })

  it('removeCliToken 只删自己的值（热更新新实例覆盖后不误删）', () => {
    const dir = tempDir()
    const oldToken = newCliToken()
    const newToken = newCliToken()
    writeCliToken(dir, oldToken)
    removeCliToken(dir, oldToken)
    expect(readCliToken(dir)).toBeUndefined()

    writeCliToken(dir, newToken)
    removeCliToken(dir, oldToken)
    expect(readCliToken(dir)).toBe(newToken)
    expect(existsSync(join(dir, CLI_TOKEN_FILE))).toBe(true)
  })
})
