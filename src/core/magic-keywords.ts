import { stripMarkdownCode } from '../shared/utils/markdown-code.js'
import type { Config } from './config.js'
import { buildWorkflowNotice } from './workflow.js'

type MagicKeyword = {
  id: 'ultrathink' | 'orchestrate' | 'workflow' | 'chillax'
  word: string
  requires: readonly string[]
  notice: (ctx: MagicKeywordContext) => string
}

export type MagicKeywordContext = {
  tools: readonly string[]
  workflowList: ReadonlyArray<{ name: string; description: string }>
}

const ULTRATHINK_NOTICE = `<system-notice>
The user's message contains the keyword **ultrathink**: they request careful, deliberate multi-step reasoning for this turn. Think the problem through step by step before acting — decompose it, verify assumptions against the actual codebase (read before concluding), consider edge cases and failure modes, and prefer correctness over speed. Do not rush to the first plausible fix.
</system-notice>`

function renderOrchestrateNotice(ctx: MagicKeywordContext): string {
  return `<system-notice>
The user's message contains the keyword **orchestrate**: they want substantial independent work run through parallel sub-agents. Scope the full task first, split it into independent slices (shared contracts/interfaces pinned up front), fan them out concurrently via the \`task\` tool, verify each sub-agent's result yourself, and integrate. Work that can run in parallel MUST NOT be done serially inline. Tools available this turn: ${ctx.tools.join(', ')}.
</system-notice>`
}

const CHILLAX_NOTICE = `<system-notice>
The user's message contains the keyword **chillax**: keep this turn short and direct. Answer briefly, avoid long tool detours or over-engineering, and only dig deeper when strictly necessary.
</system-notice>`

const MAGIC_KEYWORDS: readonly MagicKeyword[] = [
  { id: 'ultrathink', word: 'ultrathink', requires: [], notice: () => ULTRATHINK_NOTICE },
  { id: 'chillax', word: 'chillax', requires: [], notice: () => CHILLAX_NOTICE },
  {
    id: 'orchestrate',
    word: 'orchestrate',
    requires: ['task'],
    notice: (ctx) => renderOrchestrateNotice(ctx),
  },
  {
    id: 'workflow',
    word: 'workflowz',
    requires: ['task'],
    notice: (ctx) => buildWorkflowNotice([...ctx.workflowList]),
  },
]

function stripHtml(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<([A-Za-z][^\s>/]*)[^>]*>[\s\S]*?<\/\1\s*>/g, ' ')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
}

function wordBoundaryRegex(word: string): RegExp {
  const left = '(?<![\\w./\\\\-])(?<!::)'
  const right = '(?![\\w/\\\\-])(?!\\.[\\w-])(?!\\()'
  return new RegExp(`${left}${word}${right}`, 'u')
}

export function containsKeyword(text: string, word: string): boolean {
  const re = wordBoundaryRegex(word)
  if (!re.test(text)) return false
  return re.test(stripHtml(stripMarkdownCode(text)))
}

export type MagicKeywordNotice = { id: string; content: string }

export function resolveMagicReasoningEffort(
  text: string,
  config?: Partial<Config['magicKeywords']>,
): 'low' | undefined {
  if (config?.enabled === false || config?.chillax === false) return undefined
  return containsKeyword(text, 'chillax') ? 'low' : undefined
}

export function buildMagicKeywordNotices(
  text: string,
  opts: {
    tools: readonly string[]
    config?: Partial<Config['magicKeywords']>
    workflowList?: ReadonlyArray<{ name: string; description: string }>
  },
): MagicKeywordNotice[] {
  const cfg = opts.config
  if (cfg?.enabled === false) return []
  const notices: MagicKeywordNotice[] = []
  let ctx: MagicKeywordContext | undefined
  for (const kw of MAGIC_KEYWORDS) {
    if (cfg?.[kw.id] === false) continue
    if (!containsKeyword(text, kw.word)) continue
    ctx ??= { tools: opts.tools, workflowList: opts.workflowList ?? [] }
    if (!kw.requires.every((t) => ctx?.tools.includes(t))) continue
    notices.push({ id: kw.id, content: kw.notice(ctx) })
  }
  return notices
}
