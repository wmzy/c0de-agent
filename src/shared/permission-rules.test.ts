// src/shared/permission-rules.test.ts — 参数级权限规则匹配（config.permission.rules）。
import { describe, expect, it } from 'vitest'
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
