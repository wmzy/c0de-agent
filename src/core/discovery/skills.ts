import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SKILL_FILE = 'SKILL.md'

type SkillFrontmatter = {
  name?: string
  description?: string
  disableModelInvocation: boolean
}

type DiscoveredExternalSkill = {
  name: string
  description?: string
  source: string
}

type ExternalSkillLayout = {
  dir: '.claude' | '.codex' | '.agents'
  recursive: boolean
}

const EXTERNAL_LAYOUTS: ExternalSkillLayout[] = [
  { dir: '.claude', recursive: false },
  { dir: '.codex', recursive: true },
  { dir: '.agents', recursive: true },
]

function parseSkillFrontmatter(md: string): SkillFrontmatter {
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

function readSkillDir(
  dir: string,
  fallbackName: string,
  source: string,
): DiscoveredExternalSkill | null {
  const skillMd = join(dir, SKILL_FILE)
  if (!existsSync(skillMd)) return null
  try {
    const fm = parseSkillFrontmatter(readFileSync(skillMd, 'utf8'))
    if (fm.disableModelInvocation) return null
    return {
      name: fm.name ?? fallbackName,
      ...(fm.description ? { description: fm.description } : {}),
      source,
    }
  } catch {
    return null
  }
}

function scanRecursive(
  dir: string,
  source: string,
  depth: number,
  out: DiscoveredExternalSkill[],
): void {
  if (depth > 4 || !existsSync(dir)) return
  const own = readSkillDir(dir, dir.split('/').pop() ?? 'skill', source)
  if (own) out.push(own)
  let entries: string[]
  try {
    entries = readdirSync(dir).sort()
  } catch {
    return
  }
  for (const entry of entries) {
    try {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) scanRecursive(full, source, depth + 1, out)
    } catch {}
  }
}

function scanClaudeSkills(dir: string, source: string): DiscoveredExternalSkill[] {
  if (!existsSync(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir).sort()
  } catch {
    return []
  }
  const out: DiscoveredExternalSkill[] = []
  for (const entry of entries) {
    try {
      const full = join(dir, entry)
      if (!statSync(full).isDirectory()) continue
      const skill = readSkillDir(full, entry, source)
      if (skill) out.push(skill)
    } catch {}
  }
  return out
}

function discoverExternalSkills(projectDir: string): DiscoveredExternalSkill[] {
  const out: DiscoveredExternalSkill[] = []
  for (const layout of EXTERNAL_LAYOUTS) {
    const skillsDir = join(projectDir, layout.dir, 'skills')
    const source = `project:${layout.dir}`
    if (layout.recursive) scanRecursive(skillsDir, source, 0, out)
    else out.push(...scanClaudeSkills(skillsDir, source))
  }
  return out
}

export type { DiscoveredExternalSkill, SkillFrontmatter }
export { discoverExternalSkills, parseSkillFrontmatter }
