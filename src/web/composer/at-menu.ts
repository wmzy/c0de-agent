import { subsequenceMatch } from '@shared/utils/string.js'
import { atEntryScore } from '@/composer/at-completion.js'
import type { FileSearchResult } from '@/hooks/useFiles.js'
import type { AgentListItem } from '@/services/agent.js'

export const AT_MAX_SUBAGENTS = 5
export const AT_MAX_FILES = 20

export type AtMenuItems = {
  subagents: AgentListItem[]
  files: FileSearchResult[]
}

export function atMenuItems({
  agents,
  results,
  query,
  stale = false,
}: {
  agents: AgentListItem[]
  results: FileSearchResult[]
  query: string
  stale?: boolean
}): AtMenuItems {
  const subagents = agents
    .filter((a) => a.mode !== 'primary')
    .filter((a) => !query || a.name.includes(query))
    .slice(0, AT_MAX_SUBAGENTS)
  if (!query) return { subagents, files: [] }

  const lowerQuery = query.toLowerCase()
  const pool = stale
    ? results.filter((r) => subsequenceMatch(lowerQuery, r.path.toLowerCase()))
    : results
  const files = pool
    .map((r) => ({ r, score: atEntryScore(query, r.path) }))
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      const aDir = a.r.type === 'directory' ? 0 : 1
      const bDir = b.r.type === 'directory' ? 0 : 1
      return aDir - bDir
    })
    .map((e) => e.r)
    .slice(0, AT_MAX_FILES)
  return { subagents, files }
}

export function atMenuSelection(
  items: AtMenuItems,
  index: number,
): { kind: 'agent'; agent: AgentListItem } | { kind: 'file'; file: FileSearchResult } | null {
  if (index < 0) return null
  if (index < items.subagents.length) {
    const agent = items.subagents[index]
    return agent ? { kind: 'agent', agent } : null
  }
  const file = items.files[index - items.subagents.length]
  return file ? { kind: 'file', file } : null
}
