// src/shared/permission-rules.test.ts — 参数级权限规则匹配（config.permission.rules）。
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { globToRegExp, matchPermissionRules, normalizePermissionRules } from './permission-rules.js'

const CWD = '/repo'

describe('normalizePermissionRules', () => {
  it('丢弃非法条目与「声明了匹配器但全为空」的规则（防止退化成整工具放行）', () => {
    expect(
      normalizePermissionRules([
        { tool: 'bash', action: 'allow', commandPrefix: ['git '] },
        { tool: '', action: 'allow' },
        { tool: 'bash', action: 'maybe' },
        { tool: 'bash', action: 'allow', commandPrefix: [] },
        { tool: 'bash', action: 'allow', commandPrefix: 'git' },
        null,
      ]),
    ).toEqual([{ tool: 'bash', action: 'allow', commandPrefix: ['git'] }])
  })
})

describe('matchPermissionRules — bash 命令前缀', () => {
  const rules = [{ tool: 'bash', action: 'allow', commandPrefix: ['git status'] }]

  it('完整词边界前缀命中', () => {
    expect(matchPermissionRules(rules, 'bash', { command: 'git status' }, CWD)).toBe('allow')
    expect(matchPermissionRules(rules, 'bash', { command: '  git status --short' }, CWD)).toBe(
      'allow',
    )
  })

  it('非前缀 / 粘连词不命中', () => {
    expect(matchPermissionRules(rules, 'bash', { command: 'git statusx' }, CWD)).toBeNull()
    expect(matchPermissionRules(rules, 'bash', { command: 'gitx' }, CWD)).toBeNull()
    expect(matchPermissionRules(rules, 'bash', { command: 'sudo git status' }, CWD)).toBeNull()
  })

  it('allow 规则遇 shell 链式/重定向元字符不命中（退回确认，防前缀绕过）', () => {
    for (const command of [
      'git status && rm -rf /',
      'git status; rm -rf /',
      'git status | sh',
      'git status > ~/.bashrc',
      'git status $(rm -rf /)',
      'git status `id`',
    ]) {
      expect(matchPermissionRules(rules, 'bash', { command }, CWD)).toBeNull()
    }
  })

  it('deny 规则不受元字符限制（收紧方向不设限）', () => {
    const deny = [{ tool: 'bash', action: 'deny', commandPrefix: ['rm '] }]
    expect(matchPermissionRules(deny, 'bash', { command: 'rm -rf / && echo ok' }, CWD)).toBe('deny')
  })

  it('allow 规则遇非空 env 不命中（env 可让命中前缀的命令执行任意代码）', () => {
    for (const env of [
      { BASH_ENV: './setup.sh' },
      { LD_PRELOAD: './evil.so' },
      { PATH: './bin:/usr/bin' },
      {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.sshCommand',
        GIT_CONFIG_VALUE_0: './evil.sh',
      },
    ]) {
      expect(matchPermissionRules(rules, 'bash', { command: 'git status', env }, CWD)).toBeNull()
    }
  })

  it('空 env {} 不影响 allow 命中；deny 规则不受 env 影响', () => {
    expect(matchPermissionRules(rules, 'bash', { command: 'git status', env: {} }, CWD)).toBe(
      'allow',
    )
    const deny = [{ tool: 'bash', action: 'deny', commandPrefix: ['rm '] }]
    expect(
      matchPermissionRules(deny, 'bash', { command: 'rm -rf /', env: { BASH_ENV: 'x' } }, CWD),
    ).toBe('deny')
  })

  it('deny 优先于 allow（同一调用命中两类规则）', () => {
    const mixed = [
      { tool: 'bash', action: 'allow', commandPrefix: ['git '] },
      { tool: 'bash', action: 'deny', commandPrefix: ['git push'] },
    ]
    expect(matchPermissionRules(mixed, 'bash', { command: 'git push origin main' }, CWD)).toBe(
      'deny',
    )
    expect(matchPermissionRules(mixed, 'bash', { command: 'git status' }, CWD)).toBe('allow')
  })

  it('tool="*" 通配所有工具；无匹配器 = 整工具规则', () => {
    expect(matchPermissionRules([{ tool: '*', action: 'allow' }], 'write', {}, CWD)).toBe('allow')
  })
})

describe('matchPermissionRules — 路径 glob', () => {
  const rules = [{ tool: 'write', action: 'allow', pathGlob: ['src/**'] }]

  it('相对路径与绝对路径都按同一 glob 匹配', () => {
    expect(matchPermissionRules(rules, 'write', { path: 'src/a/b.ts' }, CWD)).toBe('allow')
    expect(matchPermissionRules(rules, 'write', { path: '/repo/src/a.ts' }, CWD)).toBe('allow')
  })

  it('cwd 之外 / 不匹配的路径不命中', () => {
    expect(matchPermissionRules(rules, 'write', { path: '../etc/passwd' }, CWD)).toBeNull()
    expect(matchPermissionRules(rules, 'write', { path: 'docs/a.md' }, CWD)).toBeNull()
  })

  it('缺 path 字段不命中（宁可回退确认）', () => {
    expect(matchPermissionRules(rules, 'write', {}, CWD)).toBeNull()
  })

  it('file 字段（lsp_rename）同样参与路径匹配', () => {
    const deny = [{ tool: 'lsp_rename', action: 'deny', pathGlob: ['src/secret.ts'] }]
    const input = { file: 'src/secret.ts', line: 1, symbol: 'a', new_name: 'b' }
    expect(matchPermissionRules(deny, 'lsp_rename', input, CWD)).toBe('deny')
    expect(
      matchPermissionRules(deny, 'lsp_rename', { ...input, file: 'src/main.ts' }, CWD),
    ).toBeNull()
  })

  it('同时声明命令与路径 = AND', () => {
    const both = [
      {
        tool: 'bash',
        action: 'allow',
        commandPrefix: ['npm test'],
        pathGlob: ['src/**'],
      },
    ]
    expect(matchPermissionRules(both, 'bash', { command: 'npm test' }, CWD)).toBeNull()
  })
})

describe('matchPermissionRules — symlink（按真实落点判定）', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'c0de-perm-rules-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('deny 不被 symlink 别名绕过：x -> .env，write x 实际覆盖 .env', () => {
    writeFileSync(join(dir, '.env'), 'SECRET=1')
    symlinkSync(join(dir, '.env'), join(dir, 'x'))
    const deny = [{ tool: 'write', action: 'deny', pathGlob: ['.env*'] }]
    expect(matchPermissionRules(deny, 'write', { path: 'x' }, dir)).toBe('deny')
  })

  it('目录 symlink 同理：x -> .secrets，write x/prod 命中 .secrets/**', () => {
    mkdirSync(join(dir, '.secrets'))
    symlinkSync(join(dir, '.secrets'), join(dir, 'x'))
    const deny = [{ tool: 'write', action: 'deny', pathGlob: ['.secrets/**'] }]
    expect(matchPermissionRules(deny, 'write', { path: 'x/prod' }, dir)).toBe('deny')
  })

  it('按 symlink 名书写的 deny 对经该名字的访问仍然生效（两视角取并集）', () => {
    mkdirSync(join(dir, 'out'))
    symlinkSync(join(dir, 'out'), join(dir, 'build'))
    const deny = [{ tool: 'write', action: 'deny', pathGlob: ['build/**'] }]
    expect(matchPermissionRules(deny, 'write', { path: 'build/x' }, dir)).toBe('deny')
  })

  it('悬空 symlink 按目标判定：x -> .env（.env 尚不存在），write x 会创建 .env', () => {
    symlinkSync(join(dir, '.env'), join(dir, 'x'))
    const deny = [{ tool: 'write', action: 'deny', pathGlob: ['.env*'] }]
    expect(matchPermissionRules(deny, 'write', { path: 'x' }, dir)).toBe('deny')
  })

  it('symlink 循环不爆栈：a -> b -> a 超深度上限后回退词法判定', () => {
    symlinkSync(join(dir, 'b'), join(dir, 'a'))
    symlinkSync(join(dir, 'a'), join(dir, 'b'))
    const deny = [{ tool: 'write', action: 'deny', pathGlob: ['.env*'] }]
    expect(matchPermissionRules(deny, 'write', { path: 'a' }, dir)).toBeNull()
  })

  it('allow 不越过 symlink 超范围：src/docs -> ../docs，src/** 不放行 src/docs/a', () => {
    mkdirSync(join(dir, 'src'))
    mkdirSync(join(dir, 'docs'))
    symlinkSync(join(dir, 'docs'), join(dir, 'src', 'docs'))
    const allow = [{ tool: 'write', action: 'allow', pathGlob: ['src/**'] }]
    expect(matchPermissionRules(allow, 'write', { path: 'src/docs/a.md' }, dir)).toBeNull()
    expect(matchPermissionRules(allow, 'write', { path: 'src/a.md' }, dir)).toBe('allow')
  })
})

describe('globToRegExp', () => {
  it('* 段内、** 跨段、? 单字符', () => {
    const re = globToRegExp('src/**/*.ts')
    expect(re.test('src/a.ts')).toBe(true)
    expect(re.test('src/a/b/c.ts')).toBe(true)
    expect(re.test('src/a/b.js')).toBe(false)
    expect(globToRegExp('a?c').test('abc')).toBe(true)
    expect(globToRegExp('a?c').test('a/c')).toBe(false)
  })
})
