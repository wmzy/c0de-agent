const ZERO_WIDTH = /\u200B/g

const BLOCK_TAGS = new Set(['DIV', 'P'])

export function isBlockElement(node: Node): node is HTMLElement {
  return node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((node as HTMLElement).tagName)
}

export function blockBoundaryLength(node: Node): number {
  return isBlockElement(node) && node.previousSibling !== null ? 1 : 0
}

export function isRedundantTrailingBr(block: Node, child: Node): boolean {
  return (
    block.lastChild === child &&
    child.nodeType === Node.ELEMENT_NODE &&
    (child as HTMLElement).tagName === 'BR'
  )
}

function strippedLength(text: string): number {
  return text.includes('\u200B') ? text.replace(ZERO_WIDTH, '').length : text.length
}

function strippedPrefixLength(text: string, rawOffset: number): number {
  const end = Math.min(Math.max(rawOffset, 0), text.length)
  let stripped = 0
  for (let i = 0; i < end; i++) {
    if (text[i] !== '\u200B') stripped++
  }
  return stripped
}

function getTextLength(node: Node, isRoot = true): number {
  if (node.nodeType === Node.TEXT_NODE) return strippedLength(node.textContent ?? '')
  if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === 'BR') return 1
  let length = 0
  for (const child of textChildren(node, isRoot)) length += childTextLength(child)
  return length
}

function childTextLength(child: Node): number {
  return blockBoundaryLength(child) + getTextLength(child, false)
}

function textChildren(el: Node, isRoot: boolean): Node[] {
  const kids = Array.from(el.childNodes)
  return !isRoot && isBlockElement(el)
    ? kids.filter((child) => !isRedundantTrailingBr(el, child))
    : kids
}

function offsetOfPoint(parent: Node, container: Node, offset: number): number | null {
  let position = 0
  let found: number | null = null

  const walk = (node: Node, isRoot: boolean): void => {
    if (found !== null) return
    if (node.nodeType === Node.TEXT_NODE) {
      if (node === container) {
        found = position + strippedPrefixLength(node.textContent ?? '', offset)
        return
      }
      position += strippedLength(node.textContent ?? '')
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === 'BR') {
      if (node === container) {
        found = position + Math.min(offset, 1)
        return
      }
      position += 1
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    const kids = textChildren(el, isRoot)
    if (!isRoot) position += blockBoundaryLength(el)
    if (el === container) {
      const limit = Math.min(Math.max(offset, 0), kids.length)
      for (let i = 0; i < limit; i++) {
        const child = kids[i]
        if (child) position += childTextLength(child)
      }
      found = position
      return
    }
    for (const child of kids) {
      walk(child, false)
      if (found !== null) return
    }
  }

  walk(parent, true)
  return found
}

function getCursorPosition(parent: HTMLElement): number {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return 0
  const range = selection.getRangeAt(0)
  if (!parent.contains(range.startContainer)) return 0
  return offsetOfPoint(parent, range.startContainer, range.startOffset) ?? 0
}

function setCursorPosition(parent: HTMLElement, position: number, isRoot = true): void {
  let remaining = position
  let node: Node | null = parent.firstChild

  while (node) {
    const boundary = blockBoundaryLength(node)
    if (boundary > 0 && remaining === 0) {
      const range = document.createRange()
      const sel = window.getSelection()
      range.setStartBefore(node)
      range.collapse(true)
      sel?.removeAllRanges()
      sel?.addRange(range)
      return
    }
    remaining -= boundary
    if (!isRoot && isBlockElement(parent) && isRedundantTrailingBr(parent, node)) {
      node = node.nextSibling
      continue
    }
    let nodeLen: number
    if (node.nodeType === Node.TEXT_NODE) {
      nodeLen = (node.textContent ?? '').replace(ZERO_WIDTH, '').length
    } else if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === 'BR') {
      nodeLen = 1
    } else {
      nodeLen = getTextLength(node, false)
    }

    if (remaining <= nodeLen && node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange()
      const sel = window.getSelection()
      const textNode = node
      const text = textNode.textContent ?? ''
      let rawOffset = 0
      let stripped = 0
      while (rawOffset < text.length && stripped < remaining) {
        if (text[rawOffset] !== '\u200B') stripped++
        rawOffset++
      }
      range.setStart(textNode, rawOffset)
      range.collapse(true)
      sel?.removeAllRanges()
      sel?.addRange(range)
      return
    }
    if (
      remaining <= nodeLen &&
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).tagName === 'BR'
    ) {
      const range = document.createRange()
      const sel = window.getSelection()
      if (remaining === nodeLen) {
        range.setStartAfter(node)
      } else {
        range.setStartBefore(node)
      }
      range.collapse(true)
      sel?.removeAllRanges()
      sel?.addRange(range)
      return
    }
    if (remaining <= nodeLen && node.nodeType === Node.ELEMENT_NODE) {
      setCursorPosition(node as HTMLElement, remaining, false)
      return
    }
    remaining -= nodeLen
    node = node.nextSibling
  }

  const range = document.createRange()
  const sel = window.getSelection()
  range.selectNodeContents(parent)
  range.collapse(false)
  sel?.removeAllRanges()
  sel?.addRange(range)
}

export { getCursorPosition, getTextLength, setCursorPosition }
