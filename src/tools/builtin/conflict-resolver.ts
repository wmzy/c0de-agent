import type { URLResolver } from '../../shared/types/tool.js'
import { displayPath } from '../../shared/utils/path.js'
import {
  type ParsedConflictUri,
  parseConflictUri,
  renderConflictRegion,
  requireConflictEntry,
  resolveConflict,
} from './conflict.js'

function parseTarget(raw: string): ParsedConflictUri {
  const parsed = parseConflictUri(raw)
  if (!parsed) {
    throw new Error(
      `Invalid conflict URI '${raw}': must be 'conflict://<N>', 'conflict://<N>/<scope>', or 'conflict://*'.`,
    )
  }
  return parsed
}

function createConflictResolver(): URLResolver {
  return {
    scheme: 'conflict',
    resolve: async (url, ctx) => {
      const target = parseTarget(url)
      if (target.id === '*') {
        throw new Error(
          "Reading 'conflict://*' is not supported — wildcards are write-only. Read 'conflict://<N>' to inspect a single block.",
        )
      }
      const entry = await requireConflictEntry(ctx.session.id, target.id)
      const region = renderConflictRegion(entry, target.scope)
      const last = region.startLine + region.lines.length - 1
      const range =
        region.startLine === last ? `L${region.startLine}` : `L${region.startLine}-L${last}`
      const side = target.scope ? ` (${target.scope})` : ''
      const header = `#${entry.id} ${displayPath(entry.absolutePath, ctx.cwd)} ${range}${side}`
      return [header, ...region.lines].join('\n')
    },
    write: async (url, content, ctx) => {
      const target = parseTarget(url)
      if (target.scope) {
        throw new Error(
          `Conflict URI scope '/${target.scope}' is read-only — read 'conflict://${target.id}/${target.scope}' to inspect that side. ` +
            `To write, drop the scope ('conflict://${target.id}') and put the chosen content (or shorthand like '@${target.scope}') in content.`,
        )
      }
      return resolveConflict(target.id, content, { cwd: ctx.cwd, sessionId: ctx.session.id })
    },
  }
}

export { createConflictResolver }
