import { stripMarkdownCode } from '@shared/utils/markdown-code.js'

interface PartBase {
  start: number
  end: number
}

interface TextPart extends PartBase {
  type: 'text'
  content: string
}

interface FilePart extends PartBase {
  type: 'file'
  path: string
  content: string
}

interface SnippetPart extends PartBase {
  type: 'snippet'
  path: string
  lineStart: number
  lineEnd: number
  label: string
  snippet: string
}

interface TerminalPart extends PartBase {
  type: 'terminal'
  label: string
  content: string
}

interface ImagePart {
  type: 'image'
  mediaType: string
  data: string
}

type ContentPart = TextPart | FilePart | SnippetPart | TerminalPart | ImagePart
type Prompt = ContentPart[]

type ComposerSendPayload = {
  text: string
  files: string[]
  images: ImagePart[]
  prompt: Prompt
}

const DEFAULT_PROMPT: Prompt = [{ type: 'text', content: '', start: 0, end: 0 }]

function promptLength(prompt: Prompt): number {
  return prompt.reduce((len, part) => {
    if (part.type === 'text' || part.type === 'file') return len + part.content.length
    if (part.type === 'snippet') return len + part.label.length
    if (part.type === 'terminal') return len + part.label.length
    return len
  }, 0)
}

function promptToText(prompt: Prompt): string {
  return prompt
    .map((p) => {
      if (p.type === 'text' || p.type === 'file') return p.content
      if (p.type === 'snippet') return p.label
      if (p.type === 'terminal') return p.label
      return ''
    })
    .join('')
}

function snippetLabel(path: string, lineStart: number, lineEnd: number): string {
  const loc = lineStart === lineEnd ? `${lineStart}` : `${lineStart}-${lineEnd}`
  return `📄 ${path}:${loc}`
}

function promptToMessageText(prompt: Prompt): string {
  return prompt
    .map((p) => {
      if (p.type === 'text' || p.type === 'file') return p.content
      if (p.type === 'snippet') {
        const loc = p.lineStart === p.lineEnd ? `${p.lineStart}` : `${p.lineStart}-${p.lineEnd}`
        return `📄 \`${p.path}:${loc}\`:\n\`\`\`\n${p.snippet}\n\`\`\``
      }
      if (p.type === 'terminal') {
        return `\`\`\`terminal\n${p.content}\n\`\`\``
      }
      return ''
    })
    .join('')
}

function isPromptEmpty(prompt: Prompt): boolean {
  return !prompt.some(
    (p) =>
      (p.type === 'text' && p.content.trim().length > 0) ||
      p.type === 'file' ||
      p.type === 'snippet' ||
      p.type === 'terminal',
  )
}

function partFlatLength(part: ContentPart): number {
  if (part.type === 'text' || part.type === 'file') return part.content.length
  if (part.type === 'snippet' || part.type === 'terminal') return part.label.length
  return 0
}

function atTokenRange(text: string, cursor: number): { start: number; end: number } | null {
  const m = text.slice(0, cursor).match(/@(\S*)$/)
  if (!m) return null
  return { start: cursor - m[0].length, end: cursor }
}

function replacePromptRange(
  prompt: Prompt,
  start: number,
  end: number,
  replacement: Prompt,
): Prompt {
  const out: ContentPart[] = []
  let offset = 0
  let inserted = false
  const insertNow = () => {
    if (!inserted) {
      out.push(...replacement)
      inserted = true
    }
  }
  const pushText = (content: string) => {
    if (content.length > 0) out.push({ type: 'text', content, start: 0, end: content.length })
  }
  for (const part of prompt) {
    const len = partFlatLength(part)
    const partStart = offset
    const partEnd = offset + len
    offset = partEnd
    if (part.type === 'text' && partStart <= start && end <= partEnd) {
      const s = start - partStart
      const e = end - partStart
      pushText(part.content.slice(0, s))
      insertNow()
      pushText(part.content.slice(e))
      continue
    }
    if (partStart >= end || partEnd <= start) {
      if (start === end && !inserted && partStart >= start) insertNow()
      out.push(part)
      continue
    }
    if (part.type === 'text') {
      const s = Math.max(0, start - partStart)
      const e = Math.min(part.content.length, end - partStart)
      pushText(part.content.slice(0, s))
      insertNow()
      pushText(part.content.slice(e))
      continue
    }
    out.push(part)
  }
  insertNow()
  return out
}

function clonePromptParts(prompt: Prompt): Prompt {
  return prompt.filter((p) => p.type !== 'image').map((p) => ({ ...p }) as ContentPart)
}

function extractAgentMentions(prompt: Prompt, subagentNames: readonly string[]): string[] {
  const names = new Set(subagentNames)
  const out: string[] = []
  for (const part of prompt) {
    if (part.type !== 'text') continue
    for (const m of stripMarkdownCode(part.content).matchAll(/@([\w-]+)/g)) {
      const name = m[1] ?? ''
      if (names.has(name) && !out.includes(name)) out.push(name)
    }
  }
  return out
}

export type {
  ComposerSendPayload,
  ContentPart,
  FilePart,
  ImagePart,
  PartBase,
  Prompt,
  SnippetPart,
  TerminalPart,
  TextPart,
}

function textPrompt(text: string): Prompt {
  return [{ type: 'text', content: text, start: 0, end: text.length }]
}

export {
  atTokenRange,
  clonePromptParts,
  DEFAULT_PROMPT,
  extractAgentMentions,
  isPromptEmpty,
  promptLength,
  promptToMessageText,
  promptToText,
  replacePromptRange,
  snippetLabel,
  textPrompt,
}
