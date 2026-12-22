import { afterEach, describe, expect, it } from 'vitest'
import { getCursorPosition, getTextLength, setCursorPosition } from '@/composer/editor-dom.js'
import { parseFromDOM } from '@/composer/editor-sync.js'
import { promptToText } from '@/composer/types.js'

afterEach(() => document.body.replaceChildren())

function makeEditor(html: string): HTMLDivElement {
  const el = document.createElement('div')
  el.contentEditable = 'true'
  el.innerHTML = html
  document.body.appendChild(el)
  return el
}

describe('光标往返一致性', () => {
  it('纯文本 setCursor→getCursor 等值', () => {
    const el = makeEditor('hello world')
    setCursorPosition(el, 5)
    expect(getCursorPosition(el)).toBe(5)
    setCursorPosition(el, 0)
    expect(getCursorPosition(el)).toBe(0)
  })

  it('含 <br> 的偏移计算（BR 算 1）', () => {
    const el = makeEditor('aa<br>bb')
    setCursorPosition(el, 2)
    expect(getCursorPosition(el)).toBe(2)
    setCursorPosition(el, 3)
    expect(getCursorPosition(el)).toBe(3)
  })

  it('超出长度时落在末尾', () => {
    const el = makeEditor('abc')
    setCursorPosition(el, 999)
    expect(getCursorPosition(el)).toBe(3)
  })
})

describe('零宽空格 (\u200B) 光标处理', () => {
  it('含零宽空格时 setCursor→getCursor 往返一致', () => {
    const el = makeEditor('\u200Bhello')
    setCursorPosition(el, 5)
    expect(getCursorPosition(el)).toBe(5)
    setCursorPosition(el, 0)
    expect(getCursorPosition(el)).toBe(0)
    setCursorPosition(el, 2)
    expect(getCursorPosition(el)).toBe(2)
  })

  it('只有零宽空格时光标在开头', () => {
    const el = makeEditor('\u200B')
    setCursorPosition(el, 0)
    expect(getCursorPosition(el)).toBe(0)
  })

  it('零宽空格后单个字符（输入 / 的场景）', () => {
    const el = makeEditor('\u200B/')
    setCursorPosition(el, 1)
    expect(getCursorPosition(el)).toBe(1)
  })
})

describe('块级行分隔的偏移口径', () => {
  it('含 <div> 行分隔的 DOM 上 setCursor→getCursor 往返一致', () => {
    const el = makeEditor('aa<div>bb</div>')
    for (const pos of [0, 1, 2, 3, 4, 5]) {
      setCursorPosition(el, pos)
      expect(getCursorPosition(el)).toBe(pos)
    }
  })

  it('多行块 DOM 的往返一致（含空行块与块内 <br>）', () => {
    const el = makeEditor('l1<div>l2</div><div><br></div><div>l4<br>l5</div>')
    for (const pos of [0, 2, 3, 4, 5, 6, 7, 9, 10, 11]) {
      setCursorPosition(el, pos)
      expect(getCursorPosition(el)).toBe(pos)
    }
  })

  it('偏移长度与 parseFromDOM 的文本流长度一致', () => {
    const cases = [
      'a',
      'a<br>b',
      'l1<div>l2</div>',
      'l1<div>l2</div><div>l3</div>',
      '<div>a</div><div>b</div>',
      'p<div><br></div>',
      'a<div><br></div><div>b</div>',
      'a<div>l1<br>l2</div>',
      'a<span>x</span><div>y</div>',
      '<div>a<div>b</div></div>',
      'a<div>b<br></div>',
      '\u200B',
    ]
    for (const html of cases) {
      const el = makeEditor(html)
      expect(getTextLength(el), html).toBe(promptToText(parseFromDOM(el)).length)
    }
  })
})

describe('嵌套元素内的光标定位', () => {
  it('嵌套 span 内部偏移往返一致', () => {
    const el = makeEditor('aa<span>bbb</span>cc')
    for (const pos of [0, 1, 2, 3, 4, 5, 6, 7]) {
      setCursorPosition(el, pos)
      expect(getCursorPosition(el)).toBe(pos)
    }
  })

  it('高亮 span（data-wf）内/后的偏移往返一致', () => {
    const el = makeEditor('hello <span data-wf="1">workflowz</span> end')
    for (const pos of [0, 6, 8, 12, 15, 18]) {
      setCursorPosition(el, pos)
      expect(getCursorPosition(el)).toBe(pos)
    }
  })

  it('BR 与嵌套 span 混排的偏移往返一致', () => {
    const el = makeEditor('<br><span>baaaa a</span>')
    for (const pos of [0, 1, 2, 4, 7, 8]) {
      setCursorPosition(el, pos)
      expect(getCursorPosition(el)).toBe(pos)
    }
  })

  it('深层嵌套元素内偏移往返一致', () => {
    const el = makeEditor('x<span>a<span>b<span>c</span>d</span>e</span>y')
    for (const pos of [0, 1, 2, 3, 4, 5, 6, 7]) {
      setCursorPosition(el, pos)
      expect(getCursorPosition(el)).toBe(pos)
    }
  })
})

describe('随机 DOM 的偏移往返（模糊测试）', () => {
  function makeRandom(seed: number): () => number {
    let state = seed
    return () => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return (state >>> 0) / 0x100000000
    }
  }

  function randomHtml(rnd: () => number, depth = 0): string {
    let html = ''
    const count = 1 + Math.floor(rnd() * 4)
    for (let i = 0; i < count; i++) {
      const pick = rnd()
      if (pick < 0.4 || depth >= 2) {
        html += ['a', 'bc', 'l1', 'x y', '​', '中'][Math.floor(rnd() * 6)] ?? 'a'
      } else if (pick < 0.6) {
        html += '<br>'
      } else if (pick < 0.8) {
        const tag = rnd() < 0.7 ? 'div' : 'p'
        html += `<${tag}>${randomHtml(rnd, depth + 1)}</${tag}>`
      } else {
        html += `<span>${randomHtml(rnd, depth + 1)}</span>`
      }
    }
    return html
  }

  it('setCursor→getCursor 往返一致，且偏移长度与 prompt 文本流一致', () => {
    const rnd = makeRandom(0x5eed)
    for (let round = 0; round < 120; round++) {
      const html = randomHtml(rnd)
      const el = makeEditor(html)
      const text = promptToText(parseFromDOM(el))
      expect(getTextLength(el), html).toBe(text.length)
      const offsets = new Set<number>([0, 1, 2, 3])
      for (let p = 0; p <= text.length; p++) offsets.add(p)
      for (const p of offsets) {
        if (p > text.length) continue
        setCursorPosition(el, p)
        expect(getCursorPosition(el), `${html} @${p}`).toBe(p)
      }
    }
  })
})
