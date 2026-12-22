import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverProjectMCPFile } from './mcp.js'
import { discoverExternalSkills, parseSkillFrontmatter } from './skills.js'

const dirs: string[] = []
const prevConfigDir = process.env.C0DE_CONFIG_DIR

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (prevConfigDir === undefined) delete process.env.C0DE_CONFIG_DIR
  else process.env.C0DE_CONFIG_DIR = prevConfigDir
})

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writeSkill(path: string, content: string): void {
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'SKILL.md'), content)
}

describe('external skill discovery', () => {
  it('parses frontmatter and discovers claude/codex/agents skills', () => {
    expect(parseSkillFrontmatter('---\nname: x\ndescription: "d"\n---\n')).toEqual({
      name: 'x',
      description: 'd',
      disableModelInvocation: false,
    })
    const cwd = tmp('discovery-cwd-')
    writeSkill(
      join(cwd, '.claude', 'skills', 'alpha'),
      '---\nname: claude-skill\ndescription: from claude\n---\n# A',
    )
    writeSkill(join(cwd, '.codex', 'skills', 'nested', 'beta'), '---\nname: codex-skill\n---\n# B')
    writeSkill(join(cwd, '.agents', 'skills', 'gamma'), '# plain')
    writeSkill(
      join(cwd, '.claude', 'skills', 'hidden'),
      '---\nname: hidden\ndisable-model-invocation: true\n---\n',
    )
    const skills = discoverExternalSkills(cwd)
    expect(skills).toEqual([
      { name: 'claude-skill', description: 'from claude', source: 'project:.claude' },
      { name: 'codex-skill', source: 'project:.codex' },
      { name: 'gamma', source: 'project:.agents' },
    ])
  })

  it('merges external skills only when project is trusted via discoverSkills', async () => {
    const cwd = tmp('discovery-cwd-')
    const configDir = tmp('discovery-config-')
    process.env.C0DE_CONFIG_DIR = configDir
    writeSkill(join(cwd, '.agents', 'skills', 'gamma'), '---\nname: gamma\n---\n')
    const { discoverSkills } = await import('../skills.js')
    expect(discoverSkills(cwd, { projectTrusted: false })).toEqual([])
    expect(discoverSkills(cwd, { projectTrusted: true })).toEqual([
      { name: 'gamma', source: 'project:.agents' },
    ])
  })
})

describe('discoverProjectMCPFile', () => {
  it('parses .mcp.json servers with inferred transport and source', () => {
    const cwd = tmp('mcp-discovery-')
    writeFileSync(
      join(cwd, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          local: {
            command: 'npx',
            args: ['-y', 'demo'],
            env: { A: '1' },
            timeout: 5000,
          },
          remote: {
            type: 'sse',
            url: 'https://example.test/sse',
            headers: { Authorization: 'Bearer x' },
            enabled: false,
          },
          invalid: { foo: 1 },
        },
      }),
    )
    expect(discoverProjectMCPFile(cwd)).toEqual([
      {
        name: 'local',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'demo'],
        env: { A: '1' },
        timeoutMs: 5000,
        _source: 'project:.mcp.json',
      },
      {
        name: 'remote',
        transport: 'sse',
        url: 'https://example.test/sse',
        headers: { Authorization: 'Bearer x' },
        enabled: false,
        _source: 'project:.mcp.json',
      },
    ])
  })

  it('returns [] for missing or malformed files', () => {
    const cwd = tmp('mcp-discovery-missing-')
    expect(discoverProjectMCPFile(cwd)).toEqual([])
    writeFileSync(join(cwd, '.mcp.json'), '{"mcpServers": []}')
    expect(discoverProjectMCPFile(cwd)).toEqual([])
  })
})
