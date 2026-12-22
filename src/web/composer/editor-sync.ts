import { css } from '@linaria/core'
import {
  blockBoundaryLength,
  getCursorPosition,
  isBlockElement,
  isRedundantTrailingBr,
  setCursorPosition,
} from '@/composer/editor-dom.js'
import type { Prompt, SnippetPart, TerminalPart } from '@/composer/types.js'
import { DEFAULT_PROMPT } from '@/composer/types.js'

const wfHighlight = css`
  background: linear-gradient(135deg, #f59e0b, #10b981);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  color: transparent;
  font-weight: 600;
`

const WORKFLOW_GLOBAL = /(?<![\w./-])workflowz(?![\w./-])/g

function decorateWorkflowz(editor: HTMLElement): void {
  const hasKeyword = /workflowz/.test(editor.textContent ?? '')
  const hasStaleSpan = editor.querySelector('[data-wf]') !== null
  if (!hasKeyword && !hasStaleSpan) return

  const cursor = getCursorPosition(editor)

  for (const el of Array.from(editor.querySelectorAll('[data-wf]'))) {
    const text = el.textContent ?? ''
    el.replaceWith(document.createTextNode(text))
  }
  editor.normalize()

  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.parentElement?.closest('[contenteditable="false"]')) return NodeFilter.FILTER_REJECT
      return /workflowz/.test(node.textContent ?? '')
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT
    },
  })

  const targets: Text[] = []
  let n: Node | null = walker.nextNode()
  while (n) {
    targets.push(n as Text)
    n = walker.nextNode()
  }

  for (const textNode of targets) {
    const text = textNode.textContent ?? ''
    const segments: { text: string; highlight: boolean }[] = []
    let lastEnd = 0
    WORKFLOW_GLOBAL.lastIndex = 0
    let m: RegExpExecArray | null = WORKFLOW_GLOBAL.exec(text)
    while (m) {
      if (m.index > lastEnd) segments.push({ text: text.slice(lastEnd, m.index), highlight: false })
      segments.push({ text: m[0], highlight: true })
      lastEnd = m.index + m[0].length
      m = WORKFLOW_GLOBAL.exec(text)
    }
    if (segments.length === 0) continue
    if (lastEnd < text.length) segments.push({ text: text.slice(lastEnd), highlight: false })

    const frag = document.createDocumentFragment()
    for (const seg of segments) {
      if (seg.highlight) {
        const span = document.createElement('span')
        span.dataset.wf = '1'
        span.className = wfHighlight
        span.textContent = seg.text
        frag.appendChild(span)
      } else {
        frag.appendChild(document.createTextNode(seg.text))
      }
    }
    textNode.replaceWith(frag)
  }

  setCursorPosition(editor, cursor)
}

function createFilePill(path: string, label: string): HTMLSpanElement {
  const span = document.createElement('span')
  span.setAttribute('data-type', 'file')
  span.setAttribute('data-path', path)
  span.setAttribute('contenteditable', 'false')
  span.className = pillStyle
  span.textContent = label
  return span
}

const pillStyle = css`
  display: inline-block;
  padding: 1px 6px;
  margin: 0 2px;
  border-radius: 4px;
  background: var(--haze-color-bg-subtle, #e8e8e8);
  color: var(--haze-color-primary, #4a9eff);
  font-size: 0.92em;
  user-select: none;
  cursor: pointer;
  &:hover {
    background: var(--haze-color-primary, #4a9eff);
    color: var(--c0de-primary-on-solid, #fff);
  }
`

function createSnippetPill(part: SnippetPart): HTMLSpanElement {
  const span = document.createElement('span')
  span.setAttribute('data-type', 'snippet')
  span.setAttribute('data-path', part.path)
  span.setAttribute('data-line-start', String(part.lineStart))
  span.setAttribute('data-line-end', String(part.lineEnd))
  span.setAttribute('data-snippet', part.snippet)
  span.setAttribute('contenteditable', 'false')
  span.className = pillStyle
  span.textContent = part.label
  return span
}

function createTerminalPill(part: TerminalPart): HTMLSpanElement {
  const span = document.createElement('span')
  span.setAttribute('data-type', 'terminal')
  span.setAttribute('data-content', part.content)
  span.setAttribute('contenteditable', 'false')
  span.className = pillStyle
  span.textContent = part.label
  return span
}

function parseFromDOM(editor: HTMLElement): Prompt {
  const parts: Prompt = []
  let position = 0
  let buffer = ''

  const flushText = () => {
    let content = buffer
    if (content.includes('\r')) content = content.replace(/\r\n?/g, '\n')
    if (content.includes('\u200B')) content = content.replace(/\u200B/g, '')
    buffer = ''
    if (!content) return
    parts.push({ type: 'text', content, start: position, end: position + content.length })
    position += content.length
  }

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      buffer += node.textContent ?? ''
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    if (el.dataset.type === 'file') {
      flushText()
      const content = el.textContent ?? ''
      const path = el.dataset.path ?? ''
      parts.push({ type: 'file', path, content, start: position, end: position + content.length })
      position += content.length
      return
    }
    if (el.dataset.type === 'snippet') {
      flushText()
      const label = el.textContent ?? ''
      parts.push({
        type: 'snippet',
        path: el.dataset.path ?? '',
        lineStart: Number(el.dataset.lineStart ?? '1'),
        lineEnd: Number(el.dataset.lineEnd ?? '1'),
        label,
        snippet: el.dataset.snippet ?? '',
        start: position,
        end: position + label.length,
      })
      position += label.length
      return
    }
    if (el.dataset.type === 'terminal') {
      flushText()
      const label = el.textContent ?? ''
      parts.push({
        type: 'terminal',
        label,
        content: el.dataset.content ?? '',
        start: position,
        end: position + label.length,
      })
      position += label.length
      return
    }
    if (el.tagName === 'BR') {
      buffer += '\n'
      return
    }
    if (isBlockElement(el)) {
      buffer += '\n'.repeat(blockBoundaryLength(el))
      for (const child of Array.from(el.childNodes)) {
        if (isRedundantTrailingBr(el, child)) continue
        visit(child)
      }
      return
    }
    for (const child of Array.from(node.childNodes)) visit(child)
  }

  for (const child of Array.from(editor.childNodes)) visit(child)

  flushText()
  if (parts.length === 0) return [...DEFAULT_PROMPT]
  return parts
}

function renderPrompt(editor: HTMLElement, prompt: Prompt): void {
  editor.textContent = ''
  for (const part of prompt) {
    if (part.type === 'text') {
      const lines = part.content.split('\n')
      lines.forEach((line, i) => {
        if (i > 0) editor.appendChild(document.createElement('br'))
        if (line) editor.appendChild(document.createTextNode(line))
      })
    } else if (part.type === 'file') {
      editor.appendChild(createFilePill(part.path, part.content || `📄 ${part.path}`))
    } else if (part.type === 'snippet') {
      editor.appendChild(createSnippetPill(part))
    } else if (part.type === 'terminal') {
      editor.appendChild(createTerminalPill(part))
    }
  }
  if (editor.childNodes.length === 0) editor.appendChild(document.createTextNode('\u200B'))
}

function reconcile(editor: HTMLElement, prompt: Prompt, savedCursor: number): void {
  renderPrompt(editor, prompt)
  setCursorPosition(editor, savedCursor)
}

function currentCursor(editor: HTMLElement): number {
  return getCursorPosition(editor)
}

export { currentCursor, decorateWorkflowz, parseFromDOM, reconcile, renderPrompt }
