import { Marked, type MarkedExtension, Renderer, type Token, type Tokens } from 'marked'
import { highlightCode } from '@/utils/highlight.js'

const marked = new Marked({ gfm: true, breaks: true })

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const SAFE_URL_SCHEMES = new Set([
  'http',
  'https',
  'mailto',
  'tel',
  'agent',
  'artifact',
  'history',
  'issue',
  'local',
  'mcp',
  'memory',
  'omp',
  'pr',
  'skill',
])

function fromCodePointOrEmpty(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  sol: '/',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, hex: string) =>
      fromCodePointOrEmpty(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d{1,7});?/g, (_, dec: string) => fromCodePointOrEmpty(Number(dec)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? whole)
}

export function isSafeUrl(url: string): boolean {
  const probe = decodeEntities(url)
    .replace(/[\p{Cc}\s]+/gu, '')
    .toLowerCase()
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(probe)?.[1]
  return scheme === undefined || SAFE_URL_SCHEMES.has(scheme)
}

const untrustedHtmlRenderer = {
  html(token: { text: string }): string {
    return escapeHtml(token.text)
  },
}

const externalLinkRenderer = {
  link(this: Renderer, token: Tokens.Link): string {
    return Renderer.prototype.link
      .call(this, token)
      .replace(/^<a /, '<a target="_blank" rel="noreferrer" ')
  },
}

function sanitizeToken(token: Token): void {
  if (token.type !== 'link' && token.type !== 'image') return
  const href = (token as { href?: unknown }).href
  if (typeof href === 'string' && !isSafeUrl(href)) {
    token.type = 'text'
  }
}

marked.use({
  renderer: { ...untrustedHtmlRenderer, ...externalLinkRenderer },
  walkTokens: sanitizeToken,
} as unknown as MarkedExtension)

export function renderMarkdownSync(content: string): string {
  return marked.parse(content) as string
}

const configuredMarked = new Marked({ gfm: true, breaks: true })
configuredMarked.use({
  async: true,
  async walkTokens(token: Token) {
    sanitizeToken(token)
    if (token.type === 'code' && typeof token.text === 'string') {
      const lang = token.lang ?? 'text'
      try {
        ;(token as Token & { _highlighted?: string })._highlighted = await highlightCode(
          token.text,
          lang,
        )
      } catch {}
    }
  },
  renderer: {
    ...untrustedHtmlRenderer,
    ...externalLinkRenderer,
    code(token: { _highlighted?: string; text: string; lang?: string }) {
      const lang = escapeHtml(token.lang ?? 'text')
      if (token._highlighted) {
        return `<div class="code-block" data-lang="${lang}">${token._highlighted}</div>`
      }
      return `<div class="code-block" data-lang="${lang}"><pre><code>${escapeHtml(token.text)}</code></pre></div>`
    },
  },
} as unknown as MarkedExtension)

export async function renderMarkdown(content: string): Promise<string> {
  return (await configuredMarked.parse(content, { async: true })) as string
}

const MARKDOWN_CACHE_MAX = 200

const markdownCache = new Map<string, string>()

export async function renderMarkdownCached(content: string): Promise<string> {
  const hit = markdownCache.get(content)
  if (hit !== undefined) return hit
  const html = await renderMarkdown(content)
  if (markdownCache.size >= MARKDOWN_CACHE_MAX) {
    const oldest = markdownCache.keys().next().value
    if (oldest !== undefined) markdownCache.delete(oldest)
  }
  markdownCache.set(content, html)
  return html
}

export function markdownCacheSize(): number {
  return markdownCache.size
}
