import { css } from '@linaria/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PaneSplitContainer } from '@/components/PaneSplitContainer.js'
import { shellLabel, type TerminalControlMessage } from '@/components/terminal-control.js'
import type { SplitDirection, UseTerminalReturn } from '@/hooks/useTerminal.js'
import { lockBodyCursor, restoreBodyCursor } from '@/utils/drag-cursor.js'

interface TerminalPanelProps {
  terminal: UseTerminalReturn
  cwd?: string
  projectId: string
  cwdLoadError?: { message: string; retry: () => void } | null
}

const panelStyle = css`
  display: flex;
  flex-direction: column;
  flex-shrink: 1;
  min-height: 40px;
  background: #0d1117;
  border-top: 1px solid var(--haze-color-border);
  overflow: hidden;
`

const headerStyle = css`
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  height: 36px;
  flex-shrink: 0;
  background: var(--haze-color-bg-subtle);
  border-bottom: 1px solid var(--haze-color-border);
  user-select: none;
`

const tabsStyle = css`
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;

  &::-webkit-scrollbar {
    height: 3px;
  }
  &::-webkit-scrollbar-thumb {
    background: var(--haze-color-border);
    border-radius: 2px;
  }
`

const tabWrapStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  /* 竖向内边距从 4px 收到 2px：命中区扩到 24px 的关闭钮后，药丸 = 2+24+2 = 28px
   * （原 4+18+4 = 26px），标签栏仍是 36px 高，不会把药丸挤出可视区。 */
  padding: 2px 8px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.1s, color 0.1s;

  &:hover {
    background: var(--haze-color-bg);
    color: var(--haze-color-text);
  }
`

const tabStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
  min-height: auto;
`

const tabActiveStyle = css`
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  border-color: var(--haze-color-border);
`

const tabBadgeStyle = css`
  font-size: 10px;
  background: var(--haze-color-border);
  color: var(--haze-color-text);
  border-radius: 3px;
  padding: 0 4px;
  line-height: 16px;
  min-width: 16px;
  text-align: center;
`

const tabCloseStyle = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* 命中区 24×24（WCAG 2.5.8 目标尺寸最低值）：此前 16×16，与相邻的标签切换钮
   * 中心距仅 23.3px（1440×900 实测），连「间距例外」都不满足——确实不达标。
   * 更实际的问题是这颗 × 会直接杀掉该标签的全部 PTY：一个 16px、紧贴「切换
   * 标签」的破坏性目标，触屏上几乎必然误触。24px 后与切换钮中心距 27.3px，
   * 两条路径（目标尺寸 / 间距例外）同时满足，× 字形本身不变。 */
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  font-size: 14px;
  cursor: pointer;
  border-radius: 4px;
  padding: 0;
  line-height: 1;
  /* 覆盖全局 button 的 44px 触控最小尺寸，否则 24px 关闭钮被撑大溢出标签行 */
  min-height: auto;
  min-width: auto;

  /* hover 必须与 global.ts 的
     :where(button):hover:not(:disabled):not([aria-disabled='true']) 同形状：
     :where() 只包住 button 本体，:hover 与两个 :not() 在其外，特异度 (0,3,0)
     高于单类 (0,2,0)——写成 &:hover 会被全局中性底色压掉，只剩这里声明的
     前景色落在浅灰底上。这颗 × 会直接杀掉该标签的全部 PTY，而鼠标移到它上面
     的那一瞬间字形就消失（实测浅色主题 #fff on ≈rgb(227,228,230) = 1.14:1）。
     同形状后按源序，本组件晚于 global.ts 求值，hover 底色才成立。 */
  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--haze-color-danger);
    color: var(--c0de-danger-on-solid, #fff);
  }
`

const iconBtnStyle = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  font-size: 15px;
  cursor: pointer;
  border-radius: 4px;
  flex-shrink: 0;
  /* 覆盖全局 button 的 44px 触控最小尺寸，保持 36px 工具栏行内的紧凑图标钮 */
  min-height: auto;
  min-width: auto;

  &:hover {
    background: var(--haze-color-bg);
    color: var(--haze-color-text);
  }

  &:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
`

const closePanelBtnStyle = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  font-size: 16px;
  cursor: pointer;
  border-radius: 4px;
  flex-shrink: 0;
  /* 覆盖全局 button 的 44px 触控最小尺寸，保持 36px 工具栏行内的紧凑图标钮 */
  min-height: auto;
  min-width: auto;

  /* 同 tabCloseStyle：必须写成与 global.ts 的 hover 规则同形状的选择器，
     否则被全局中性底色压掉，只剩白字落在浅底上（约 1.1:1）。 */
  &:hover:not(:disabled):not([aria-disabled='true']) {
    background: var(--haze-color-danger);
    color: var(--c0de-danger-on-solid, #fff);
  }
`

const termAreaStyle = css`
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
  display: flex;
`

const resizeHandleStyle = css`
  height: 4px;
  cursor: row-resize;
  background: var(--haze-color-border);
  flex-shrink: 0;
  transition: background 0.12s;
  border: none;
  padding: 0;
  margin: 0;

  &:hover {
    background: var(--haze-color-primary);
  }
`

const connectingStyle = css`
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  color: var(--haze-color-text-secondary);
  font-size: 13px;
`

const emptyNewBtnStyle = css`
  padding: 2px 10px;
  font: inherit;
  font-size: 12px;
  color: var(--haze-color-text);
  background: var(--haze-color-bg-subtle);
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  cursor: pointer;

  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const restoreFailTextStyle = css`
  color: var(--haze-color-danger);
  font-size: 12px;
`

const createFailRowStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--haze-color-danger);
  background: color-mix(in srgb, var(--haze-color-danger) 10%, transparent);
  border-top: 1px solid var(--haze-color-border);
`

const createFailDismissStyle = css`
  margin-left: auto;
  padding: 0 6px;
  font: inherit;
  line-height: 16px;
  color: inherit;
  background: transparent;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  cursor: pointer;

  &:hover {
    border-color: var(--haze-color-danger);
  }
`

function resizePair(
  sizes: number[],
  leftIdx: number,
  deltaFraction: number,
  minFlex: number,
): number[] | null {
  const left = sizes[leftIdx]
  const right = sizes[leftIdx + 1]
  if (left === undefined || right === undefined) return null
  const newLeft = left + deltaFraction
  const newRight = right - deltaFraction
  if (newLeft < minFlex || newRight < minFlex) return null
  const newSizes = [...sizes]
  newSizes[leftIdx] = newLeft
  newSizes[leftIdx + 1] = newRight
  return newSizes
}

interface DividerDrag {
  tabId: string
  leftIdx: number
  direction: SplitDirection
  startX: number
  startY: number
  totalSize: number
  sizes: number[]
}

function usePointerDragSession<S>(opts: {
  cursor: (session: S) => string
  onMove: (e: PointerEvent, session: S) => void
}) {
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [session, setSession] = useState<S | null>(null)
  useEffect(() => {
    if (session === null) return
    const onMove = (e: PointerEvent) => optsRef.current.onMove(e, session)
    const onUp = () => setSession(null)
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
    const snapshot = lockBodyCursor(optsRef.current.cursor(session))
    return () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      restoreBodyCursor(snapshot)
    }
  }, [session])
  return setSession
}

export function TerminalPanel({ terminal, cwd, projectId, cwdLoadError }: TerminalPanelProps) {
  const {
    sessions,
    tabs,
    activeTabId,
    activePaneId,
    height,
    open,
    restoring,
    restoreError,
    retryRestore,
    createError,
    clearCreateError,
    closeError,
    clearCloseError,
    setActiveTabId,
    setActivePaneId,
    createTerminal,
    splitTerminal,
    connect,
    markDead,
    closeTerminal,
    resize,
    getWebSocket,
    setSplitDirection,
    setPaneSizes,
    toggleOpen,
    setHeight,
    minPaneFlex,
  } = terminal

  const beginHeightDrag = usePointerDragSession<{ startY: number; startHeight: number }>({
    cursor: () => 'row-resize',
    onMove: (e, s) => setHeight(s.startHeight + (s.startY - e.clientY)),
  })

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null

  const autoCreatedRef = useRef(false)
  const tabRefs = useRef(new Map<string, HTMLButtonElement>())
  const autoCreatedProjectRef = useRef(projectId)
  if (autoCreatedProjectRef.current !== projectId) {
    autoCreatedProjectRef.current = projectId
    autoCreatedRef.current = false
  }
  useEffect(() => {
    if (!open || restoring) {
      return
    }
    if (restoreError) {
      return
    }
    if (tabs.length === 0 && cwd && !autoCreatedRef.current) {
      autoCreatedRef.current = true
      void createTerminal({ cwd })
    }
  }, [open, restoring, restoreError, tabs.length, cwd, createTerminal])

  useEffect(() => {
    if (
      open &&
      activeTab &&
      activeTab.panes.length > 0 &&
      !activeTab.panes.some((p) => p.id === activePaneId)
    ) {
      setActivePaneId(activeTab.panes[0]?.id ?? null)
    }
  }, [open, activeTab, activePaneId, setActivePaneId])

  useEffect(() => {
    if (!activeTabId || !open) return
    const tab = tabs.find((t) => t.id === activeTabId)
    if (!tab) return
    for (const pane of tab.panes) {
      if (!pane.ws && !pane.connecting && !pane.dead) {
        connect(pane.id)
      }
    }
  }, [activeTabId, open, tabs, connect])

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      e.preventDefault()
      beginHeightDrag({ startY: e.clientY, startHeight: height })
    },
    [beginHeightDrag, height],
  )

  const handleNewTab = useCallback(() => {
    void createTerminal(cwd ? { cwd } : undefined)
  }, [createTerminal, cwd])

  const handlePaneControl = useCallback(
    (paneId: string, control: TerminalControlMessage) => {
      if (control.type === 'exit') {
        markDead(paneId, 'exited', control.exitCode)
      } else {
        markDead(paneId, 'unreachable')
      }
    },
    [markDead],
  )

  const handleSplit = useCallback(
    (direction: SplitDirection) => {
      if (!activeTabId) return
      setSplitDirection(activeTabId, direction)
      void splitTerminal(cwd ? { cwd, direction } : { direction })
    },
    [activeTabId, splitTerminal, setSplitDirection, cwd],
  )

  const handleCloseTab = useCallback(
    (tabId: string, e: React.MouseEvent) => {
      e.stopPropagation()
      const tabPanes = sessions.filter((s) => s.tabId === tabId)
      void Promise.all(tabPanes.map((pane) => closeTerminal(pane.id))).then((closed) => {
        if (closed.every(Boolean) && tabs.length === 1 && open) {
          toggleOpen()
        }
      })
    },
    [sessions, tabs.length, open, closeTerminal, toggleOpen],
  )

  const handleClosePane = useCallback(
    async (paneId: string) => {
      const closed = await closeTerminal(paneId)
      if (closed && sessions.length === 1 && open) {
        toggleOpen()
      }
    },
    [closeTerminal, sessions.length, open, toggleOpen],
  )

  const handlePaneResize = useCallback(
    (id: string, cols: number, rows: number) => {
      void resize(id, cols, rows)
    },
    [resize],
  )

  const beginDividerDrag = usePointerDragSession<DividerDrag>({
    cursor: (s) => (s.direction === 'horizontal' ? 'col-resize' : 'row-resize'),
    onMove: (ev, s) => {
      const total = s.sizes.reduce((a, b) => a + b, 0) || 1
      const delta = s.direction === 'horizontal' ? ev.clientX - s.startX : ev.clientY - s.startY
      const deltaFraction = (delta / s.totalSize) * total
      const newSizes = resizePair(s.sizes, s.leftIdx, deltaFraction, minPaneFlex * total)
      if (newSizes) setPaneSizes(s.tabId, newSizes)
    },
  })

  const onDividerPointerDown = useCallback(
    (
      e: React.PointerEvent<HTMLElement>,
      tabId: string,
      leftIdx: number,
      direction: SplitDirection,
    ) => {
      e.preventDefault()
      e.stopPropagation()
      const container = e.currentTarget.parentElement
      if (!container) return
      const rect = container.getBoundingClientRect()
      const totalSize = direction === 'horizontal' ? rect.width : rect.height
      const tab = tabs.find((t) => t.id === tabId)
      if (!tab) return

      beginDividerDrag({
        tabId,
        leftIdx,
        direction,
        startX: e.clientX,
        startY: e.clientY,
        totalSize,
        sizes: [...tab.split.sizes],
      })
    },
    [tabs, beginDividerDrag],
  )

  const onDividerKeyDown = useCallback(
    (tabId: string, leftIdx: number, delta: number) => {
      const tab = tabs.find((t) => t.id === tabId)
      if (!tab) return
      const sizes = [...tab.split.sizes]
      const total = sizes.reduce((a, b) => a + b, 0) || 1
      const newSizes = resizePair(sizes, leftIdx, delta * total, minPaneFlex * total)
      if (newSizes) setPaneSizes(tabId, newSizes)
    },
    [tabs, setPaneSizes, minPaneFlex],
  )

  return (
    <>
      {open && (
        <hr
          className={resizeHandleStyle}
          onPointerDown={onPointerDown}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setHeight(height + 20)
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setHeight(Math.max(40, height - 20))
            }
          }}
          aria-orientation="horizontal"
          aria-label="调整终端面板高度"
          aria-valuemin={40}
          aria-valuemax={800}
          aria-valuenow={Math.round(height)}
          tabIndex={0}
        />
      )}
      <div className={panelStyle} style={open ? { height } : { display: 'none' }}>
        <div className={headerStyle}>
          <div className={tabsStyle} role="toolbar" aria-label="终端标签">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                role="presentation"
                className={`${tabWrapStyle} ${tab.id === activeTabId ? tabActiveStyle : ''}`}
              >
                <button
                  ref={(el) => {
                    if (el) tabRefs.current.set(tab.id, el)
                    else tabRefs.current.delete(tab.id)
                  }}
                  className={tabStyle}
                  onClick={() => setActiveTabId(tab.id)}
                  onKeyDown={(e) => {
                    if (
                      e.key !== 'ArrowLeft' &&
                      e.key !== 'ArrowRight' &&
                      e.key !== 'Home' &&
                      e.key !== 'End'
                    )
                      return
                    e.preventDefault()
                    const idx = tabs.findIndex((t) => t.id === tab.id)
                    let nextIdx: number
                    if (e.key === 'Home') nextIdx = 0
                    else if (e.key === 'End') nextIdx = tabs.length - 1
                    else
                      nextIdx =
                        (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
                    const next = tabs[nextIdx]
                    if (next) {
                      setActiveTabId(next.id)
                      const el = tabRefs.current.get(next.id)
                      requestAnimationFrame(() => el?.focus())
                    }
                  }}
                  aria-pressed={tab.id === activeTabId}
                  aria-label={`终端标签 ${shellLabel(tab.panes[0]?.shell ?? 'terminal')}`}
                  aria-controls={`term-panel-${tab.id}`}
                  type="button"
                >
                  <span>{shellLabel(tab.panes[0]?.shell ?? 'terminal')}</span>
                  {tab.panes.length > 1 && (
                    <span className={tabBadgeStyle}>{tab.panes.length}</span>
                  )}
                </button>
                <button
                  className={tabCloseStyle}
                  onClick={(e) => handleCloseTab(tab.id, e)}
                  aria-label={`关闭终端标签 ${shellLabel(tab.panes[0]?.shell ?? 'terminal')}`}
                  type="button"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button
            className={iconBtnStyle}
            onClick={() => handleSplit('horizontal')}
            disabled={!activeTabId}
            aria-label="水平分屏"
            type="button"
            title="水平分屏（左右）"
          >
            ⫶
          </button>
          <button
            className={iconBtnStyle}
            onClick={() => handleSplit('vertical')}
            disabled={!activeTabId}
            aria-label="垂直分屏"
            type="button"
            title="垂直分屏（上下）"
          >
            ⬓
          </button>
          <button
            className={iconBtnStyle}
            onClick={handleNewTab}
            aria-label="新建终端"
            type="button"
            title="新建终端"
          >
            +
          </button>
          <button
            className={closePanelBtnStyle}
            onClick={toggleOpen}
            aria-label="收起终端面板"
            type="button"
            title="收起"
          >
            ▾
          </button>
        </div>
        {cwdLoadError && (
          <div className={createFailRowStyle} role="alert" data-testid="terminal-cwd-error">
            <span>{`无法读取项目目录：${cwdLoadError.message}`}</span>
            <button
              type="button"
              className={createFailDismissStyle}
              onClick={cwdLoadError.retry}
              data-testid="terminal-cwd-retry"
              title="重试读取项目目录"
            >
              重试
            </button>
          </div>
        )}
        {createError && (
          <div className={createFailRowStyle} role="alert" data-testid="terminal-create-error">
            <span>{createError}</span>
            <button
              type="button"
              className={createFailDismissStyle}
              onClick={clearCreateError}
              data-testid="terminal-create-error-dismiss"
              aria-label="关闭失败提示"
              title="关闭"
            >
              ×
            </button>
          </div>
        )}
        {closeError && (
          <div className={createFailRowStyle} role="alert" data-testid="terminal-close-error">
            <span>{closeError}</span>
            <button
              type="button"
              className={createFailDismissStyle}
              onClick={clearCloseError}
              data-testid="terminal-close-error-dismiss"
              aria-label="关闭失败提示"
              title="关闭"
            >
              ×
            </button>
          </div>
        )}
        <div className={termAreaStyle}>
          {tabs.map((tab) => (
            <div
              key={tab.id}
              id={`term-panel-${tab.id}`}
              style={{
                display: tab.id === activeTabId ? 'flex' : 'none',
                width: '100%',
                height: '100%',
              }}
            >
              <PaneSplitContainer
                tab={tab}
                activePaneId={activePaneId}
                getWebSocket={getWebSocket}
                visible={open && tab.id === activeTabId}
                onPaneResize={handlePaneResize}
                onPaneClick={setActivePaneId}
                onPaneClose={handleClosePane}
                onNewTerminal={handleNewTab}
                onPaneControl={handlePaneControl}
                onDividerPointerDown={onDividerPointerDown}
                onDividerKeyDown={onDividerKeyDown}
                minPaneFlex={minPaneFlex}
              />
            </div>
          ))}
          {tabs.length === 0 && (
            <div className={connectingStyle}>
              {restoreError ? (
                <>
                  <span className={restoreFailTextStyle} role="alert">
                    {restoreError}
                  </span>
                  <button
                    type="button"
                    className={emptyNewBtnStyle}
                    onClick={retryRestore}
                    data-testid="terminal-restore-retry"
                  >
                    重试
                  </button>
                </>
              ) : (
                <>
                  <span>尚无终端</span>
                  {cwd ? (
                    <button
                      type="button"
                      className={emptyNewBtnStyle}
                      disabled={restoring}
                      onClick={() => void createTerminal({ cwd })}
                      title="在当前项目目录打开一个 shell"
                    >
                      新建终端
                    </button>
                  ) : null}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}
