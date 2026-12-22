import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGlobalConfigDir } from './config.js'

const SKILL_FILE = 'SKILL.md'
const SKILLS_CACHE_TTL_MS = 5_000

type ModelSkill = { name: string; description?: string }

type SkillFrontmatter = {
  name?: string
  description?: string
  disableModelInvocation: boolean
}

function parseFrontmatter(md: string): SkillFrontmatter {
  const fm = /^---\s*\n([\s\S]*?)\n---/.exec(md)
  if (!fm) return { disableModelInvocation: false }
  const block = fm[1] ?? ''
  const pick = (key: string): string | undefined => {
    const m = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(block)
    const raw = m?.[1]?.trim()
    if (!raw) return undefined
    return raw.replace(/^(['"])(.*)\1$/, '$2')
  }
  const name = pick('name')
  const description = pick('description')
  const disableModelInvocation = /^disable-model-invocation:\s*true\s*$/m.test(block)
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    disableModelInvocation,
  }
}

function scanDir(dir: string): ModelSkill[] {
  if (!existsSync(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const out: ModelSkill[] = []
  for (const entry of entries) {
    try {
      const path = join(dir, entry)
      if (!statSync(path).isDirectory()) continue
      const skillMd = join(path, SKILL_FILE)
      if (!existsSync(skillMd)) continue
      const fm = parseFrontmatter(readFileSync(skillMd, 'utf8'))
      if (fm.disableModelInvocation) continue
      out.push({
        name: fm.name ?? entry,
        ...(fm.description ? { description: fm.description } : {}),
      })
    } catch {}
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

type SkillDiscoveryOptions = {
  projectTrusted?: boolean
  now?: () => number
}

const cache = new Map<string, { at: number; skills: ModelSkill[] }>()

function discoverSkills(cwd: string, opts: SkillDiscoveryOptions = {}): ModelSkill[] {
  const trusted = opts.projectTrusted === true
  const now = opts.now ?? Date.now
  const cacheKey = `${cwd}\0${trusted ? '1' : '0'}`
  const cached = cache.get(cacheKey)
  if (cached && now() - cached.at < SKILLS_CACHE_TTL_MS) return cached.skills
  const merged = new Map<string, ModelSkill>()
  for (const skill of trusted ? scanDir(join(cwd, '.c0de', 'skills')) : []) {
    merged.set(skill.name, skill)
  }
  for (const skill of scanDir(join(resolveGlobalConfigDir(), 'skills'))) {
    if (!merged.has(skill.name)) merged.set(skill.name, skill)
  }
  const skills = Array.from(merged.values())
  cache.set(cacheKey, { at: now(), skills })
  return skills
}

export type { ModelSkill }
export { discoverSkills, SKILLS_CACHE_TTL_MS }
