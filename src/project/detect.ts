import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ProjectInfo } from '../core/types.js'
import { readJsonFileSafe } from '../shared/utils/json-file.js'
import { IGNORED_DIR_NAMES } from '../shared/utils/path.js'
import { resolveProject } from './resolve.js'

const FRAMEWORK_MAP: Record<string, string> = {
  react: 'react',
  'react-dom': 'react',
  vue: 'vue',
  svelte: 'svelte',
  '@angular/core': 'angular',
  next: 'next.js',
  nuxt: 'nuxt',
  '@nestjs/core': 'nest',
  '@hono/node-server': 'hono',
  hono: 'hono',
  express: 'express',
  fastify: 'fastify',
}

const EXT_LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.py': 'Python',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.cs': 'C#',
  '.swift': 'Swift',
}

function readPackageJson(cwd: string): Record<string, unknown> | null {
  return readJsonFileSafe<Record<string, unknown>>(join(cwd, 'package.json'))
}

function inferFramework(pkg: Record<string, unknown>): string | undefined {
  const deps = {
    ...((pkg.dependencies as Record<string, string>) ?? {}),
    ...((pkg.devDependencies as Record<string, string>) ?? {}),
  }
  if (!deps) return undefined
  for (const depName of Object.keys(deps)) {
    const mapped = FRAMEWORK_MAP[depName]
    if (mapped) return mapped
  }
  return undefined
}

function inferLanguage(cwd: string): string {
  const counts: Record<string, number> = {}
  const queue: string[] = [join(cwd, 'src')]
  let scanned = 0
  const MAX_SCAN = 500

  while (queue.length > 0 && scanned < MAX_SCAN) {
    const current = queue.shift() as string
    scanned++
    let entries: string[]
    try {
      entries = readdirSync(current)
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = join(current, entry)
      let st: { isDirectory(): boolean; isFile(): boolean }
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(entry)) continue
        queue.push(full)
      } else if (st.isFile()) {
        const dot = entry.lastIndexOf('.')
        if (dot < 0) continue
        const ext = entry.slice(dot).toLowerCase()
        const lang = EXT_LANGUAGE_MAP[ext]
        if (lang) counts[lang] = (counts[lang] ?? 0) + 1
      }
    }
  }

  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1])
  return sorted[0]?.[0] ?? 'unknown'
}

function detectProjectInfo(cwd: string): ProjectInfo {
  const pkg = readPackageJson(cwd)
  const name = ((pkg && typeof pkg.name === 'string' && pkg.name) || 'project') as string
  const framework = pkg ? inferFramework(pkg) : undefined

  let language = 'unknown'
  if (existsSync(join(cwd, 'src'))) {
    language = inferLanguage(cwd)
  } else if (pkg) {
    language = 'JavaScript'
  }

  const resolved = resolveProject(cwd)
  const gitBranch = resolved.vcs === 'git' ? (resolved.gitBranch ?? undefined) : undefined

  return {
    name,
    language,
    framework,
    rootDir: cwd,
    gitBranch,
  }
}

export { detectProjectInfo }
