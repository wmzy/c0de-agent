import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGlobalConfigDir } from './config.js'
import { discoverExternalSkills, parseSkillFrontmatter } from './discovery/skills.js'

const SKILL_FILE = 'SKILL.md'
const SKILLS_CACHE_TTL_MS = 5_000

type ModelSkill = { name: string; description?: string; source?: string }

function scanDir(dir: string, source: string): ModelSkill[] {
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
      const fm = parseSkillFrontmatter(readFileSync(skillMd, 'utf8'))
      if (fm.disableModelInvocation) continue
      out.push({
        name: fm.name ?? entry,
        ...(fm.description ? { description: fm.description } : {}),
        source,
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
  if (trusted) {
    for (const skill of scanDir(join(cwd, '.c0de', 'skills'), 'project:.c0de')) {
      merged.set(skill.name, skill)
    }
    for (const skill of discoverExternalSkills(cwd)) {
      if (!merged.has(skill.name)) merged.set(skill.name, skill)
    }
  }
  for (const skill of scanDir(join(resolveGlobalConfigDir(), 'skills'), 'user:.c0de')) {
    if (!merged.has(skill.name)) merged.set(skill.name, skill)
  }
  const skills = Array.from(merged.values())
  cache.set(cacheKey, { at: now(), skills })
  return skills
}

export type { ModelSkill }
export { discoverSkills, SKILLS_CACHE_TTL_MS }
