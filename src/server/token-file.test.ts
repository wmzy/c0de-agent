// token 文件原语（auth-token / cli-token 共用）的读写契约。

import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readTokenFile, writeTokenFile } from './token-file.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'c0de-tokenfile-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('readTokenFile — token 文件读取单源（bootstrap 加载、serve handoff 握手、CLI 凭据共用）', () => {
  it('缺失/空白文件 → undefined；非空内容 → trim 后返回', () => {
    const path = join(dir, 'auth-token')
    expect(readTokenFile(path)).toBeUndefined()
    writeFileSync(path, '  abc123 \n')
    expect(readTokenFile(path)).toBe('abc123')
    writeFileSync(path, '   \n')
    expect(readTokenFile(path)).toBeUndefined()
  })
})

describe('writeTokenFile', () => {
  it('落盘 0o600（仅同用户可读），父目录不存在时一并创建', () => {
    const path = join(dir, 'nested', 'auth-token')
    writeTokenFile(path, 'abc123')
    expect(readTokenFile(path)).toBe('abc123')
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })
})
