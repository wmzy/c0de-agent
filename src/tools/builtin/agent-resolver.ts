import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DB } from '../../db/client.js'
import { sessions } from '../../db/schema.js'
import { getMessages } from '../../session/message.js'
import type { Message, SessionMetadata } from '../../shared/types/message.js'
import type { URLResolveContext, URLResolver } from '../../shared/types/tool.js'
import { isUuid } from '../../shared/utils/string.js'

type AgentSessionRow = {
  id: string
  title: string
  parentId: string | null
  agentType: string | null
  metadata: unknown
}

type AgentMessagesFn = (sessionId: string) => Promise<Message[]>

type AgentResolverOpts = {
  db: DB
  getAgentMessages?: AgentMessagesFn
}

const MAX_ID_SUGGESTIONS = 5

function stripScheme(url: string): string {
  const idx = url.indexOf('://')
  return idx < 0 ? url : url.slice(idx + 3)
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function parseAgentUrl(url: string): { sessionId: string; segments: string[] } {
  const parts = stripScheme(url).split('/').map(decodeSegment)
  const [sessionId = '', ...rest] = parts
  return { sessionId, segments: rest.filter((s) => s.length > 0) }
}

function extractJsonPath(data: unknown, segments: string[]): unknown {
  let current: unknown = data
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined
    if (Array.isArray(current)) {
      current = /^\d+$/.test(segment) ? current[Number(segment)] : undefined
      continue
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

type YieldSection = {
  labels?: string
  data: unknown
}

function yieldSections(messages: readonly Message[]): YieldSection[] {
  const callsById = new Map<string, { data?: unknown; type?: unknown }>()
  const sections: YieldSection[] = []
  for (const message of messages) {
    for (const part of message.content) {
      if (part._tag === 'tool_call' && part.tool === 'yield') {
        const input = part.input as { data?: unknown; type?: unknown } | undefined
        if (input && typeof input === 'object') callsById.set(part.id, input)
        continue
      }
      if (part._tag !== 'tool_result' || part.tool !== 'yield') continue
      if (part.output._tag !== 'success') continue
      const input = callsById.get(part.id)
      if (!input || input.data === undefined) continue
      const type = input.type
      const labels = Array.isArray(type)
        ? type.join(', ')
        : typeof type === 'string' && type
          ? type
          : undefined
      sections.push({ ...(labels ? { labels } : {}), data: input.data })
    }
  }
  return sections
}

function lastAssistantText(messages: readonly Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'assistant') continue
    const text = message.content
      .flatMap((part) => (part._tag === 'text' ? [part.text] : []))
      .join('\n')
      .trim()
    if (text) return text
  }
  return undefined
}

function jsonPretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

async function findAgentSession(db: DB, id: string): Promise<AgentSessionRow | null> {
  if (!isUuid(id)) return null
  const [row] = await db.db
    .select({
      id: sessions.id,
      title: sessions.title,
      parentId: sessions.parentId,
      agentType: sessions.agentType,
      metadata: sessions.metadata,
    })
    .from(sessions)
    .where(eq(sessions.id, id))
  return row ?? null
}

async function siblingSessionIds(db: DB, ctx: URLResolveContext): Promise<string[]> {
  const callerId = ctx.session.id
  if (!isUuid(callerId)) return []
  const [caller] = await db.db
    .select({ parentId: sessions.parentId })
    .from(sessions)
    .where(eq(sessions.id, callerId))
  const parentIds = [callerId, caller?.parentId ?? null].filter(
    (v): v is string => typeof v === 'string' && isUuid(v),
  )
  if (parentIds.length === 0) return []
  const rows = await db.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(inArray(sessions.parentId, parentIds), isNull(sessions.deletedAt)))
  return rows.map((r) => r.id)
}

function fuzzyScore(query: string, target: string): number {
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  if (q === t) return Number.MAX_SAFE_INTEGER
  if (t.startsWith(q)) return 1000 - (t.length - q.length)
  const substringAt = t.indexOf(q)
  if (substringAt >= 0) return 500 - substringAt - (t.length - q.length) * 0.1
  let cursor = 0
  let contiguous = 0
  let maxContiguous = 0
  for (const ch of q) {
    const found = t.indexOf(ch, cursor)
    if (found < 0) return -1
    contiguous = found === cursor ? contiguous + 1 : 0
    maxContiguous = Math.max(maxContiguous, contiguous)
    cursor = found + 1
  }
  return maxContiguous * 10 - (t.length - q.length)
}

async function notFoundError(db: DB, sessionId: string, ctx: URLResolveContext): Promise<Error> {
  const siblings = await siblingSessionIds(db, ctx)
  const suggestions = siblings
    .filter((id) => id !== sessionId)
    .map((id) => ({ id, score: fuzzyScore(sessionId, id) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ID_SUGGESTIONS)
    .map((s) => `agent://${s.id}`)
  const hint =
    suggestions.length > 0
      ? `Did you mean: ${suggestions.join(', ')}`
      : 'Tip: the session id comes from the task tool result (sessionId field of a completed sub-agent run).'
  return new Error(`agent session not found: ${sessionId}\n${hint}`)
}

function renderFullView(
  row: AgentSessionRow,
  sections: readonly YieldSection[],
  lastText: string | undefined,
  messageCount: number,
): string {
  const meta = (row.metadata ?? {}) as Partial<SessionMetadata>
  const status = meta.lastRun?.status ?? 'unknown'
  const lines: string[] = [
    `# Agent session: ${row.title}`,
    '',
    `- Session: ${row.id}`,
    `- Agent type: ${row.agentType ?? 'main'}`,
    `- Run status: ${status}`,
  ]
  if (sections.length > 0) {
    lines.push(
      '',
      `## Yield output (${sections.length} section${sections.length === 1 ? '' : 's'})`,
    )
    for (const [i, section] of sections.entries()) {
      lines.push(
        '',
        `### ${section.labels ? section.labels : `section ${i + 1}`}`,
        '',
        '```json',
        jsonPretty(section.data),
        '```',
      )
    }
  }
  if (lastText !== undefined) {
    lines.push('', '## Last assistant message', '', lastText)
  }
  if (sections.length === 0 && lastText === undefined) {
    lines.push(
      '',
      `No output yet (${messageCount} message(s) persisted so far; the agent may still be running).`,
    )
  }
  lines.push('')
  return lines.join('\n')
}

function renderPathExtraction(
  sessionId: string,
  segments: string[],
  sections: readonly YieldSection[],
): string {
  if (sections.length === 0) {
    throw new Error(
      `agent://${sessionId}/${segments.join('/')}: no accepted yield output to extract from. Read agent://${sessionId} for the session view.`,
    )
  }
  const only = sections.length === 1 ? sections[0] : undefined
  const root = only ? only.data : sections.map((s) => s.data)
  const extracted = extractJsonPath(root, segments)
  if (extracted === undefined) {
    throw new Error(
      `agent://${sessionId}/${segments.join('/')}: JSON path not found (absent) in the yield output. Read agent://${sessionId} for the full payload.`,
    )
  }
  if (typeof extracted === 'string') return extracted
  return jsonPretty(extracted)
}

function createAgentResolver(opts: AgentResolverOpts): URLResolver {
  const readMessages: AgentMessagesFn =
    opts.getAgentMessages ?? ((sessionId) => getMessages(opts.db, sessionId))
  return {
    scheme: 'agent',
    resolve: async (url, ctx) => {
      const { sessionId, segments } = parseAgentUrl(url)
      if (!sessionId) {
        throw new Error('agent:// URL requires a session id: agent://<sessionId>[/<json-path>]')
      }
      const row = await findAgentSession(opts.db, sessionId)
      if (!row) throw await notFoundError(opts.db, sessionId, ctx)
      const messages = await readMessages(sessionId)
      const sections = yieldSections(messages)
      if (segments.length === 0) {
        return renderFullView(row, sections, lastAssistantText(messages), messages.length)
      }
      return renderPathExtraction(sessionId, segments, sections)
    },
  }
}

export { createAgentResolver, decodeSegment, stripScheme }
