import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGlobalConfigDir } from '../core/config.js'
import { parseStreamRule } from './parse.js'
import type { StreamRule } from './types.js'

export type StreamRuleIssue = { source: string; error: string }

export type StreamRuleDiscovery = {
  rules: StreamRule[]
  issues: StreamRuleIssue[]
}

export type DiscoverStreamRulesOptions = {
  projectTrusted?: boolean
}

function loadRuleDir(
  dir: string,
  byName: Map<string, StreamRule>,
  issues: StreamRuleIssue[],
): void {
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch {
    return
  }
  for (const file of files.sort()) {
    if (!file.endsWith('.md')) continue
    const source = join(dir, file)
    let md: string
    try {
      md = readFileSync(source, 'utf8')
    } catch (error) {
      issues.push({
        source,
        error: `读取失败：${error instanceof Error ? error.message : String(error)}`,
      })
      continue
    }
    const result = parseStreamRule(md, source)
    if (result.ok) byName.set(result.rule.name, result.rule)
    else issues.push({ source, error: result.error })
  }
}

export function discoverStreamRules(
  cwd: string,
  opts: DiscoverStreamRulesOptions = {},
): StreamRuleDiscovery {
  const byName = new Map<string, StreamRule>()
  const issues: StreamRuleIssue[] = []

  loadRuleDir(join(resolveGlobalConfigDir(), 'rules'), byName, issues)
  if (opts.projectTrusted) loadRuleDir(join(cwd, '.c0de', 'rules'), byName, issues)

  return { rules: [...byName.values()], issues }
}
