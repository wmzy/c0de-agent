import { css } from '@linaria/core'
import { headChars } from '@shared/utils/string.js'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal as XTerm } from '@xterm/xterm'
import { useCallback, useEffect, useRef, useState } from 'react'
import '@xterm/xterm/css/xterm.css'
import {
  parseTerminalControlMessage,
  type TerminalControlMessage,
} from '@/components/terminal-control.js'
import { trackCommandInput } from '@/components/terminal-input.js'

interface TerminalProps {
  ws: WebSocket | null
  visible: boolean
  onResize?: (cols: number, rows: number) => void
  onAddToChat?: (label: string, content: string) => void
  onControl?: (control: TerminalControlMessage) => void
}

interface CommandBlock {
  startRow: number
  command: string
}

const PROMPT_PATTERNS: RegExp[] = [
  /^\S+@[\w.-]+:[^\r\n$#]*[$#]\s/,
  /^➜\s/,
  /^[❯▶➤≫»]\s/,
  /^[$%#]\s/,
]

function rebuildBlocksFromBuffer(term: XTerm): CommandBlock[] {
  const buffer = term.buffer.active
  const blocks: CommandBlock[] = []
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i)
    if (!line) continue
    const text = line.translateToString(true)
    for (const re of PROMPT_PATTERNS) {
      if (re.test(text)) {
        blocks.push({ startRow: i, command: text.replace(re, '').trim() })
        break
      }
    }
  }
  return blocks
}

const addToChatBtnStyle = css`
  position: absolute;
  right: 8px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  font-size: 12px;
  color: var(--haze-color-text);
  background: var(--haze-color-bg-subtle, #1c2128);
  border: 1px solid var(--haze-color-primary, #4a9eff);
  border-radius: 6px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  transition: background 0.12s;

  /* 必须与 global.ts 的
     :where(button):hover:not(:disabled):not([aria-disabled='true']) 同形状（0,3,0）：
     单写 &:hover（0,2,0）会被全局中性底色压掉，只剩白字落在浅灰底上
     （实测 ≈1.14:1）——悬停时这颗「添加到对话」的按钮文字读不出来。 */
  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--haze-color-primary, #4a9eff);
    color: var(--c0de-primary-on-solid, #fff);
  }
`

const blockHighlightStyle = css`
  position: absolute;
  left: 0;
  right: 0;
  z-index: 5;
  background: rgba(74, 158, 255, 0.08);
  border-left: 2px solid var(--haze-color-primary, #4a9eff);
  pointer-events: none;
`

export function Terminal({ ws, visible, onResize, onAddToChat, onControl }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const onResizeRef = useRef(onResize)
  onResizeRef.current = onResize
  const visibleRef = useRef(visible)
  visibleRef.current = visible

  const blocksRef = useRef<CommandBlock[]>([])
  const currentInputRef = useRef('')
  const wasAlternateRef = useRef(false)
  const hasOsc133Ref = useRef(false)
  const [selection, setSelection] = useState<string | null>(null)
  const [selectionTop, setSelectionTop] = useState<number | null>(null)
  const [hoverBlock, setHoverBlock] = useState<{
    top: number
    height: number
    block: CommandBlock
  } | null>(null)

  const doFit = useCallback(() => {
    const fit = fitRef.current
    const term = termRef.current
    if (!fit || !term) return
    if (!visibleRef.current) return
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    try {
      fit.fit()
      onResizeRef.current?.(term.cols, term.rows)
    } catch {}
  }, [])

  useEffect(() => {
    if (!containerRef.current) return

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Source Code Pro', monospace",
      allowProposedApi: true,
      theme: {
        background: '#0d1117',
        foreground: '#e6edf3',
        cursor: '#e6edf3',
        cursorAccent: '#0d1117',
        selectionBackground: '#264f78',
        black: '#484f58',
        red: '#ff7b72',
        green: '#3fb950',
        yellow: '#d29922',
        blue: '#58a6ff',
        magenta: '#bc8cff',
        cyan: '#39c5cf',
        white: '#b1bac4',
        brightBlack: '#6e7681',
        brightRed: '#ffa198',
        brightGreen: '#56d364',
        brightYellow: '#e3b341',
        brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff',
        brightCyan: '#56d4dd',
        brightWhite: '#f0f6fc',
      },
    })

    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon())
    term.open(containerRef.current)

    const oscDisposable = term.parser.registerOscHandler(133, (data: string) => {
      if (data.startsWith('A')) {
        hasOsc133Ref.current = true
        const buffer = term.buffer.active
        const absRow = buffer.baseY + buffer.cursorY
        blocksRef.current.push({ startRow: absRow, command: '' })
        const maxRow = buffer.length
        blocksRef.current = blocksRef.current.filter((b) => b.startRow <= maxRow)
      }
      return true
    })

    termRef.current = term
    fitRef.current = fit

    term.onSelectionChange(() => {
      const sel = term.getSelection()
      if (sel && sel.length > 0) {
        setSelection(sel)
      } else {
        setSelection(null)
        setSelectionTop(null)
      }
    })

    requestAnimationFrame(() => doFit())

    return () => {
      oscDisposable.dispose()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [doFit])

  useEffect(() => {
    const term = termRef.current
    if (!term) return

    if (!ws) return

    const processData = (data: string) => {
      const control = parseTerminalControlMessage(data)
      if (control?.type === 'exit') {
        term.write(`\r\n\x1b[33m[Process exited with code ${control.exitCode}]\x1b[0m\r\n`)
        onControl?.(control)
        return
      }
      if (control?.type === 'error') {
        term.write(`\r\n\x1b[31m[Error: ${control.message}]\x1b[0m\r\n`)
        onControl?.(control)
        return
      }
      term.write(data)
    }

    const onMessage = (event: MessageEvent) => {
      const data = typeof event.data === 'string' ? event.data : event.data.toString('utf8')
      processData(data)
    }

    const onTermData = (data: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data)
      }
      const isAlt = term.buffer.active.type === 'alternate'
      if (isAlt) {
        wasAlternateRef.current = true
        currentInputRef.current = ''
        return
      }
      if (wasAlternateRef.current) {
        wasAlternateRef.current = false
        currentInputRef.current = ''
      }
      const tracked = trackCommandInput(currentInputRef.current, data)
      currentInputRef.current = tracked.text
      for (const command of tracked.commands) {
        if (hasOsc133Ref.current) {
          const lastBlock = blocksRef.current[blocksRef.current.length - 1]
          if (lastBlock) {
            lastBlock.command = command
          }
        } else {
          const absRow = term.buffer.active.baseY + term.buffer.active.cursorY
          blocksRef.current.push({
            startRow: absRow,
            command,
          })
          const maxRow = term.buffer.active.length
          blocksRef.current = blocksRef.current.filter((b) => b.startRow <= maxRow)
        }
      }
    }

    const earlyData = (ws as WebSocket & { __earlyData?: string[] }).__earlyData
    if (earlyData) {
      for (const data of earlyData) {
        processData(data)
      }
      earlyData.length = 0
      requestAnimationFrame(() => {
        const t = termRef.current
        if (t?.buffer.active.type !== 'normal') return
        if (!hasOsc133Ref.current) {
          blocksRef.current = rebuildBlocksFromBuffer(t)
        }
      })
    }
    ws.onmessage = null

    ws.addEventListener('message', onMessage)
    const disposable = term.onData(onTermData)

    requestAnimationFrame(() => doFit())

    return () => {
      ws.removeEventListener('message', onMessage)
      disposable.dispose()
    }
  }, [ws, doFit, onControl])

  useEffect(() => {
    if (!visible || !ws || !termRef.current) return
    termRef.current.focus()
  }, [visible, ws])

  useEffect(() => {
    if (!visible) return
    const timer = requestAnimationFrame(() => doFit())
    return () => cancelAnimationFrame(timer)
  }, [visible, doFit])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const observer = new ResizeObserver(() => doFit())
    observer.observe(container)
    return () => observer.disconnect()
  }, [doFit])

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (selection) {
        if (hoverBlock) setHoverBlock(null)
        return
      }
      const term = termRef.current
      const container = containerRef.current
      if (!term || !container) return
      if (term.buffer.active.type === 'alternate') {
        if (hoverBlock) setHoverBlock(null)
        return
      }
      const rect = container.getBoundingClientRect()
      const cellHeight = rect.height / term.rows
      const row = Math.floor((e.clientY - rect.top) / cellHeight)
      const absRow = term.buffer.active.baseY + row

      const blocks = blocksRef.current
      let foundIdx = -1
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        if (!block) continue
        const endRow = blocks[i + 1]?.startRow ?? Infinity
        if (absRow >= block.startRow && absRow < endRow) {
          foundIdx = i
          break
        }
      }
      if (foundIdx === blocks.length - 1 && blocks[foundIdx]?.command === '') {
        foundIdx = -1
      }
      if (foundIdx === -1) {
        if (hoverBlock) setHoverBlock(null)
        return
      }
      const block = blocks[foundIdx]
      if (!block) {
        if (hoverBlock) setHoverBlock(null)
        return
      }
      const nextStart = blocks[foundIdx + 1]?.startRow ?? term.buffer.active.baseY + term.rows
      const startViewportRow = block.startRow - term.buffer.active.baseY
      const endViewportRow = nextStart - term.buffer.active.baseY
      const top = Math.max(0, startViewportRow) * cellHeight
      const bottom = Math.min(term.rows, endViewportRow) * cellHeight
      const height = bottom - top
      if (height <= 0) {
        if (hoverBlock) setHoverBlock(null)
        return
      }
      setHoverBlock({ top, height, block })
    },
    [selection, hoverBlock],
  )

  const handleMouseLeave = useCallback(() => {
    if (hoverBlock) setHoverBlock(null)
  }, [hoverBlock])

  const handleMouseUp = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const term = termRef.current
    const container = containerRef.current
    if (!term || !container) return
    const sel = term.getSelection()
    if (!sel || sel.length === 0) return
    const rect = container.getBoundingClientRect()
    const cellHeight = rect.height / term.rows
    const row = Math.max(
      0,
      Math.min(term.rows - 1, Math.floor((e.clientY - rect.top) / cellHeight)),
    )
    setSelectionTop(row * cellHeight)
  }, [])

  const extractBlockText = useCallback((block: CommandBlock): string => {
    const term = termRef.current
    if (!term) return block.command
    const blocks = blocksRef.current
    const idx = blocks.indexOf(block)
    const endRow =
      blocks[idx + 1]?.startRow ?? term.buffer.active.baseY + term.buffer.active.cursorY
    const lines: string[] = []
    for (let i = block.startRow; i < endRow && i < term.buffer.active.length; i++) {
      const line = term.buffer.active.getLine(i)
      if (line) lines.push(line.translateToString(true))
    }
    return lines.join('\n').replace(/\n+$/, '')
  }, [])

  const handleAddToChat = useCallback(() => {
    if (selection) {
      onAddToChat?.('🖥 终端选区', selection)
      termRef.current?.clearSelection()
      setSelection(null)
    } else if (hoverBlock) {
      const content = extractBlockText(hoverBlock.block)
      const cmd = hoverBlock.block.command.trim()
      const label = cmd
        ? `🖥 命令: ${cmd.length > 30 ? `${headChars(cmd, 30)}…` : cmd}`
        : '🖥 终端输出'
      onAddToChat?.(label, content)
    }
  }, [selection, hoverBlock, extractBlockText, onAddToChat])

  const showAddToChat = onAddToChat && (selection || hoverBlock)

  const containerH = containerRef.current?.clientHeight ?? 0
  const BTN_H = 28
  const rawTop = selection && selectionTop != null ? selectionTop : hoverBlock ? hoverBlock.top : 4
  const addToChatTop = Math.min(rawTop, Math.max(4, containerH - BTN_H - 4))

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 终端容器需捕获鼠标事件用于命令块高亮
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        padding: '4px 8px',
        overflow: 'hidden',
        position: 'relative',
      }}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
    >
      {showAddToChat && (
        <button
          className={addToChatBtnStyle}
          style={{ top: addToChatTop }}
          onClick={handleAddToChat}
          type="button"
          aria-label="添加到会话"
        >
          ＋ Add to Chat
        </button>
      )}
      {!selection && hoverBlock && (
        <div
          className={blockHighlightStyle}
          style={{ top: hoverBlock.top, height: hoverBlock.height }}
        />
      )}
    </div>
  )
}
