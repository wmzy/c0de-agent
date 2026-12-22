import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverSkills } from './skills.js'

function writeSkill(base: string, dirName: string, md: string): string {
  const dir = join(base, dirName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), md)
  return dir
}

const prevConfigDir = process.env.C0DE_CONFIG_DIR
const cleanups: string[] = []

function makeTmp(prefix: string): string {
  const p = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(p)
  return p
}

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.C0DE_CONFIG_DIR
  else process.env.C0DE_CONFIG_DIR = prevConfigDir
  for (const p of cleanups.splice(0)) rmSync(p, { recursive: true, force: true })
})

describe('discoverSkills', () => {
  it('returns [] when no skill dirs exist', () => {
    const cwd = makeTmp('skills-cwd-')
    const globalDir = makeTmp('skills-global-')
    process.env.C0DE_CONFIG_DIR = globalDir
    expect(discoverSkills(join(cwd, 'none')).length).toBe(0)
  })

  it('discovers project and global skills, preferring frontmatter name', () => {
    const cwd = makeTmp('skills-cwd-')
    const globalDir = makeTmp('skills-global-')
    process.env.C0DE_CONFIG_DIR = globalDir
    const projSkills = join(cwd, '.c0de', 'skills')
    writeSkill(projSkills, 'alpha', '---\nname: my-alpha\ndescription: test\n---\n# Alpha')
    writeSkill(projSkills, 'no-frontmatter', '# plain markdown')
    writeSkill(join(globalDir, 'skills'), 'beta', '---\nname: my-beta\n---\n# Beta')
    mkdirSync(join(projSkills, 'empty-dir'), { recursive: true })
    writeFileSync(join(projSkills, 'stray.md'), 'x')

    const names = discoverSkills(cwd, { projectTrusted: true })
    expect(names).toEqual(['my-alpha', 'no-frontmatter', 'my-beta'])
  })

  it('skips project skills unless the project is trusted', () => {
    const cwd = makeTmp('skills-cwd-')
    const globalDir = makeTmp('skills-global-')
    process.env.C0DE_CONFIG_DIR = globalDir
    const projSkills = join(cwd, '.c0de', 'skills')
    writeSkill(projSkills, 'proj', '---\nname: proj-skill\n---\n# P')
    writeSkill(join(globalDir, 'skills'), 'glob', '---\nname: global-skill\n---\n# G')

    expect(discoverSkills(cwd)).toEqual(['global-skill'])
    expect(discoverSkills(cwd, { projectTrusted: true })).toEqual(['proj-skill', 'global-skill'])
  })

  it('caches per cwd within the process lifetime', () => {
    const cwd = makeTmp('skills-cwd-')
    const globalDir = makeTmp('skills-global-')
    process.env.C0DE_CONFIG_DIR = globalDir
    const projSkills = join(cwd, '.c0de', 'skills')
    writeSkill(projSkills, 'first', '---\nname: first\n---\n# 1')
    expect(discoverSkills(cwd, { projectTrusted: true })).toEqual(['first'])
    writeSkill(projSkills, 'second', '---\nname: second\n---\n# 2')
    expect(discoverSkills(cwd, { projectTrusted: true })).toEqual(['first'])
    expect(existsSync(join(projSkills, 'second'))).toBe(true)
  })
})
