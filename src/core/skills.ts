import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGlobalConfigDir } from './config.js'

const SKILL_FILE = 'SKILL.md'

function parseSkillName(md: string, fallback: string): string {
  const fm = /^---\s*\n([\s\S]*?)\n---/.exec(md)
  if (fm) {
    const name = /^name:\s*(.+)$/m.exec(fm[1] ?? '')
    if (name?.[1]) return name[1].trim()
  }
  return fallback
}

function scanDir(dir: string): string[] {
  if (!existsSync(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries) {
    try {
      const path = join(dir, entry)
      if (!statSync(path).isDirectory()) continue
      const skillMd = join(path, SKILL_FILE)
      if (!existsSync(skillMd)) continue
      out.push(parseSkillName(readFileSync(skillMd, 'utf8'), entry))
    } catch {}
  }
  return out.sort()
}

const cache = new Map<string, string[]>()

export function discoverSkills(cwd: string): string[] {
  const cached = cache.get(cwd)
  if (cached) return cached
  const names = Array.from(
    new Set([
      ...scanDir(join(cwd, '.c0de', 'skills')),
      ...scanDir(join(resolveGlobalConfigDir(), 'skills')),
    ]),
  )
  cache.set(cwd, names)
  return names
}
