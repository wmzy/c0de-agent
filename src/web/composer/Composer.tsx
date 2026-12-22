import { css } from '@linaria/core'
import { useQuery } from '@tanstack/react-query'
import fuzzysort from 'fuzzysort'
import type { DragEvent, KeyboardEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AtFilePopover } from '@/composer/AtFilePopover.js'
import { AttachmentBar } from '@/composer/AttachmentBar.js'
import { atMenuItems, atMenuSelection } from '@/composer/at-menu.js'
import { ComposerEditor } from '@/composer/ComposerEditor.js'
import { PermissionDock } from '@/composer/PermissionDock.js'
import { SlashPopover, SubcommandPopover } from '@/composer/SlashPopover.js'
import type { ComposerSendPayload, ImagePart, Prompt } from '@/composer/types.js'
import { extractAgentMentions, textPrompt } from '@/composer/types.js'
import type { PopoverState } from '@/composer/useComposer.js'
import { useComposer } from '@/composer/useComposer.js'
import { WorkflowPopover } from '@/composer/WorkflowPopover.js'
import { useFileReferenceSetter } from '@/contexts/ReferenceContext.js'
import { useCommands } from '@/hooks/useCommands.js'
import type { FileSearchResult } from '@/hooks/useFiles.js'
import { useFileSearch } from '@/hooks/useFiles.js'
import { usePromptPrediction } from '@/hooks/usePromptPrediction.js'
import type { AgentListItem } from '@/services/agent.js'
import { workflowsQueryOptions } from '@/services/workflows.js'
import { MOBILE } from '@/styles/breakpoints.js'
import { messageOf } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const wrap = css`
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg);
`

const editorRow = css`
  position: relative;
  display: flex;
  gap: 8px;
  padding: 12px;
  ${MOBILE} {
    /* 窄屏：输入区独占一行（宽度=视口-padding），按钮换行到第二行平分 */
    flex-wrap: wrap;
    & > button {
      flex: 1;
    }
  }
`

const sendBtn = css`
  align-self: flex-end;
  padding: 8px 16px;
  border-radius: 8px;
  border: none;
  background: var(--haze-color-primary);
  /* 实底上的前景色走 token：primary 的 dark 值是为深底上的蓝**字**调的，
     当底色时白字仅 3.00:1（实测 axe color-contrast serious）——这是全应用
     最主要的动作按钮，却恰好是最难读的那个。见 global.ts 的说明。 */
  color: var(--c0de-primary-on-solid, #fff);
  cursor: pointer;
  font-size: 14px;
  flex-shrink: 0;
  &:hover:not(:disabled) {
    background: var(--haze-color-primary-hover);
  }
  &:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--haze-color-primary) 50%, transparent);
  }
  &:disabled {
    color: var(--haze-color-text-muted);
    background: var(--haze-color-bg-muted);
    cursor: not-allowed;
  }
`

const queuedBadge = css`
  align-self: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--haze-color-bg-subtle);
  border: 1px solid var(--haze-color-border);
  color: var(--haze-color-text-secondary);
  font-size: 11px;
  white-space: nowrap;
`

const appendBtn = css`
  align-self: flex-end;
  padding: 8px 16px;
  border-radius: 8px;
  border: 1px solid var(--haze-color-border);
  background: transparent;
  color: var(--haze-color-text);
  cursor: pointer;
  font-size: 14px;
  flex-shrink: 0;
  &:hover:not(:disabled) {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
  &:focus-visible {
    outline: none;
    border-color: var(--haze-color-primary);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--haze-color-primary) 50%, transparent);
  }
  &:disabled {
    color: var(--haze-color-text-muted);
    background: var(--haze-color-bg-muted);
    cursor: not-allowed;
  }
`

const stopBtn = css`
  align-self: flex-end;
  padding: 8px 16px;
  border-radius: 8px;
  border: none;
  background: var(--haze-color-danger);
  /* 同 sendBtn：danger 的 dark 值当实底时白字只有 3.76:1。 */
  color: var(--c0de-danger-on-solid, #fff);
  cursor: pointer;
  font-size: 14px;
  flex-shrink: 0;
`

const creatingBtn = css`
  align-self: flex-end;
  padding: 8px 16px;
  border-radius: 8px;
  border: none;
  background: var(--haze-color-bg-muted);
  color: var(--haze-color-text-muted);
  cursor: not-allowed;
  font-size: 14px;
  flex-shrink: 0;
`

const dragOverlay = css`
  position: absolute;
  inset: 0;
  background: rgba(74, 158, 255, 0.12);
  border: 2px dashed var(--haze-color-primary, #4a9eff);
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--haze-color-primary, #4a9eff);
  font-size: 14px;
  pointer-events: none;
  z-index: 20;
`

const popoverGroup = css`
  display: contents;
`

const pasteBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  font-size: 13px;
  color: var(--haze-color-text-secondary);
`

const pasteText = css`
  flex: 1;
  min-width: 0;
`

const pasteInsertBtn = css`
  flex-shrink: 0;
  padding: 4px 12px;
  border: none;
  border-radius: 6px;
  background: var(--haze-color-primary);
  /* 同 sendBtn：primary 实底上的前景色必须走 token。 */
  color: var(--c0de-primary-on-solid, #fff);
  font-size: 13px;
  cursor: pointer;
  &:hover {
    background: var(--haze-color-primary-hover);
  }
  &:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--haze-color-primary) 50%, transparent);
  }
`

const pasteCancelBtn = css`
  flex-shrink: 0;
  padding: 4px 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: transparent;
  color: var(--haze-color-text);
  font-size: 13px;
  cursor: pointer;
  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
  &:focus-visible {
    outline: none;
    border-color: var(--haze-color-primary);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--haze-color-primary) 50%, transparent);
  }
`

type PopoverKind = Exclude<PopoverState, null>

function fuzzyFilter<T extends { name: string }>(list: T[], query: string): T[] {
  if (!query) return list
  return fuzzysort.go(query, list, { key: 'name' }).map((r) => r.obj)
}

type SendPayload = ComposerSendPayload & {
  agents: string[]
}

type ComposerProps = {
  onSend: (payload: SendPayload) => boolean | undefined | Promise<boolean | undefined>
  restoreDraft?: { prompt: Prompt; images: ImagePart[] } | null
  onAbort?: () => void
  onSteer?: (message: string) => boolean | undefined | Promise<boolean | undefined>
  isStreaming: boolean
  queuedCount?: number
  creating?: boolean
  hasHistory: boolean
  supportsVision?: boolean
  permission?: { tool: string; input: unknown } | null
  permissionAllowAlways?: boolean
  onPermissionConfirm?: (alwaysAllow: boolean) => void
  onPermissionCancel?: () => void
  projectId?: string
  agents: AgentListItem[]
  draftScope?: string
  predictNext?: { sessionId: string; enabled: boolean }
  onEmptyChange?: (empty: boolean) => void
}

function draftKey(draft: { prompt: Prompt; images: ImagePart[] }): string {
  const images = draft.images.map((i) => `${i.mediaType}:${i.data.length}`).join(',')
  return `${JSON.stringify(draft.prompt)}|${images}`
}

function Composer(props: ComposerProps) {
  const handleSend = (payload: ComposerSendPayload) => {
    const subagentNames = props.agents.filter((a) => a.mode !== 'primary').map((a) => a.name)
    const agents = extractAgentMentions(payload.prompt, subagentNames)
    return props.onSend({ ...payload, agents })
  }
  const commandsQuery = useCommands()
  const commands = commandsQuery.data ?? []
  const composer = useComposer({
    onSend: handleSend,
    onAbort: props.onAbort,
    onSteer: props.onSteer,
    isStreaming: props.isStreaming,
    busy: props.creating,
    hasHistory: props.hasHistory,
    commands,
    draftScope: props.draftScope,
  })
  const fileSearch = useFileSearch(composer.popoverQuery, props.projectId)

  const { prediction, clearPrediction } = usePromptPrediction({
    sessionId: props.predictNext?.sessionId,
    enabled: !!props.predictNext?.enabled,
    isEmpty: composer.isEmpty,
    isStreaming: props.isStreaming,
    hasMessages: props.hasHistory,
  })

  useEffect(() => {
    props.onEmptyChange?.(composer.isEmpty)
  }, [composer.isEmpty, props.onEmptyChange])

  const restoredKeyRef = useRef<string | null>(null)
  useEffect(() => {
    const draft = props.restoreDraft
    if (!draft || draft.prompt.length === 0) return
    const key = draftKey(draft)
    if (restoredKeyRef.current === key) return
    restoredKeyRef.current = key
    composer.setPromptExternal(draft.prompt)
    composer.setImages?.(draft.images)
    composer.editorRef.current?.focus()
  }, [props.restoreDraft, composer])

  const workflowsQuery = useQuery({
    ...workflowsQueryOptions(props.projectId),
    staleTime: Infinity,
    select: (data) => data.workflows,
  })
  const workflows = workflowsQuery.data ?? []

  const activePopoverQuery = () => {
    switch (composer.popover) {
      case 'workflow':
        return workflowsQuery
      case 'slash':
      case 'subcommand':
        return commandsQuery
      case 'at':
        return fileSearch
      default:
        return null
    }
  }
  const popoverSource = activePopoverQuery()

  const popoverError = popoverSource?.isError ? messageOf(popoverSource.error) : null

  const filteredCommands = useMemo(
    () => fuzzyFilter(commands, composer.popoverQuery),
    [composer.popoverQuery, commands],
  )

  const filteredWorkflows = useMemo(
    () => fuzzyFilter(workflows, composer.popoverQuery),
    [composer.popoverQuery, workflows],
  )

  const filteredSubcommands = useMemo(() => {
    const cmd = commands.find((c) => c.name === composer.subcommandCmd)
    if (!cmd?.subcommands) return []
    if (!composer.popoverQuery) return cmd.subcommands
    const lower = composer.popoverQuery.toLowerCase()
    return cmd.subcommands.filter((s) => s.name.toLowerCase().startsWith(lower))
  }, [commands, composer.subcommandCmd, composer.popoverQuery])

  const setFileReferenceApi = useFileReferenceSetter()
  useEffect(() => {
    setFileReferenceApi({
      insertFileReference: composer.appendFileReference,
      insertSnippetReference: composer.appendSnippetReference,
      insertTerminalReference: composer.appendTerminalReference,
      insertPromptText: composer.insertPromptText,
    })
    return () => setFileReferenceApi(null)
  }, [
    composer.appendFileReference,
    composer.appendSnippetReference,
    composer.appendTerminalReference,
    composer.insertPromptText,
    setFileReferenceApi,
  ])

  const [activeByPopover, setActiveByPopover] = useState<Record<PopoverKind, number>>({
    slash: 0,
    at: 0,
    workflow: 0,
    subcommand: 0,
  })
  const [isDragging, setIsDragging] = useState(false)
  const pasteInsertRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (composer.showPasteConfirm) pasteInsertRef.current?.focus()
  }, [composer.showPasteConfirm])

  // biome-ignore lint/correctness/useExhaustiveDependencies: query 变化时重置当前浮层选中项到顶部
  useEffect(() => {
    const kind = composer.popover
    if (!kind) return
    setActiveByPopover((m) => (m[kind] === 0 ? m : { ...m, [kind]: 0 }))
  }, [composer.popover, composer.popoverQuery])

  const atMenu = atMenuItems({
    agents: props.agents,
    results: fileSearch.data ?? [],
    query: composer.popoverQuery,
    stale: fileSearch.isPlaceholderData === true,
  })
  const atSubagents = atMenu.subagents
  const atFiles = atMenu.files
  const atTotal = atSubagents.length + atFiles.length

  const pickAtEntry = (entry: FileSearchResult) =>
    entry.type === 'directory'
      ? composer.insertAtDirectory(entry.path)
      : composer.insertFile(entry.path)

  const fallThroughStalePopover = (e: KeyboardEvent) => {
    composer.setPopover(null)
    composer.handleKeyDown(e, true)
  }

  const moveActive = (kind: PopoverKind, delta: 1 | -1, len: number) => {
    setActiveByPopover((m) => ({
      ...m,
      [kind]: delta > 0 ? Math.min(m[kind] + 1, len - 1) : Math.max(m[kind] - 1, 0),
    }))
  }

  const pickActive = (kind: PopoverKind): boolean => {
    const i = activeByPopover[kind]
    if (kind === 'workflow') {
      const wf = filteredWorkflows[i]
      return !!wf && composer.insertWorkflow(wf.name)
    }
    if (kind === 'slash') {
      const cmd = filteredCommands[i]
      return !!cmd && composer.insertSlash(cmd.name)
    }
    if (kind === 'subcommand') {
      const sub = filteredSubcommands[i]
      return !!sub && composer.insertSubcommand(sub.name)
    }
    const selected = atMenuSelection(atMenu, i)
    if (selected?.kind === 'agent') return composer.insertAgentToken(selected.agent.name)
    if (selected?.kind === 'file') return pickAtEntry(selected.file)
    return false
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return
    if (prediction && composer.isEmpty && composer.popover === null) {
      if (e.key === 'ArrowRight' || e.key === 'End') {
        e.preventDefault()
        const text = prediction
        composer.setPromptExternal(textPrompt(text), true)
        clearPrediction()
        return
      }
      if (e.key === 'Escape') {
        clearPrediction()
        return
      }
    }
    const popoverCandidates =
      composer.popover === 'workflow'
        ? filteredWorkflows.length
        : composer.popover === 'slash'
          ? filteredCommands.length
          : composer.popover === 'subcommand'
            ? filteredSubcommands.length
            : composer.popover === 'at'
              ? atTotal
              : 0
    const popoverBusy = popoverSource ? popoverSource.isLoading || popoverSource.isError : false
    const popoverSuppressed = composer.popover !== null && popoverCandidates === 0
    const popoverDead = popoverSuppressed && !popoverBusy
    if (popoverDead) composer.dismissPopover()
    const popoverNavigable = composer.popover !== null && popoverCandidates > 0
    if (e.key === 'Tab' && composer.popover !== null) {
      composer.dismissPopover()
      return
    }
    if (popoverNavigable && composer.popover) {
      const kind = composer.popover
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        moveActive(kind, 1, popoverCandidates)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        moveActive(kind, -1, popoverCandidates)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        if (pickActive(kind)) e.preventDefault()
        else fallThroughStalePopover(e)
        return
      }
    }
    composer.handleKeyDown(e, popoverSuppressed)
  }

  const handleDrop = (e: DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const dropped = Array.from(e.dataTransfer.files)
    for (const f of dropped) {
      if (f.type.startsWith('image/')) composer.addImage(f)
    }
    composer.insertText(e.dataTransfer.getData('text/plain'), true)
  }

  const sendLabel = props.isStreaming ? '终止' : props.creating ? '创建中…' : '发送'
  const pasteConfirm = composer.showPasteConfirm

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: composer 拖放区，容器需捕获 drag/drop 事件
    <div
      className={wrap}
      onDragOver={(e) => {
        e.preventDefault()
        if (!isDragging) setIsDragging(true)
      }}
      onDragLeave={(e) => {
        e.preventDefault()
        setIsDragging(false)
      }}
      onDrop={handleDrop}
    >
      {isDragging && <div className={dragOverlay}>拖放图片或文本到此处</div>}
      {props.permission && props.onPermissionConfirm && props.onPermissionCancel && (
        <PermissionDock
          tool={props.permission.tool}
          input={props.permission.input}
          allowAlways={props.permissionAllowAlways ?? false}
          onConfirm={props.onPermissionConfirm}
          onCancel={props.onPermissionCancel}
        />
      )}
      <AttachmentBar
        images={composer.images}
        supportsVision={props.supportsVision ?? true}
        onRemove={composer.removeImage}
      />
      {composer.imageError && (
        <div
          className={css`
            padding: 4px 12px 0;
            font-size: 12px;
            color: var(--haze-color-danger);
          `}
          data-testid="image-error"
        >
          {composer.imageError}
        </div>
      )}
      {pasteConfirm && (
        // biome-ignore lint/a11y/useSemanticElements: role="group" 仅承载可访问名称，确认条非表单分组，fieldset 不适用
        <div
          className={pasteBar}
          role="group"
          aria-label="大段内容确认"
          data-testid="paste-confirm"
        >
          <span className={pasteText}>
            内容较大（{pasteConfirm.chars} 字符 / {pasteConfirm.lines} 行），插入输入框？
          </span>
          <button
            ref={pasteInsertRef}
            type="button"
            className={pasteInsertBtn}
            onClick={composer.confirmPaste}
            data-testid="paste-confirm-insert"
          >
            插入
          </button>
          <button
            type="button"
            className={pasteCancelBtn}
            onClick={composer.cancelPaste}
            data-testid="paste-confirm-cancel"
          >
            取消
          </button>
        </div>
      )}
      <div className={editorRow}>
        {composer.popover === 'slash' && (
          // biome-ignore lint/a11y/useSemanticElements: role="group" 仅承载可访问名称，fieldset 不适用于绝对定位浮层
          <div className={popoverGroup} role="group" aria-label="斜杠命令">
            <SlashPopover
              commands={filteredCommands}
              activeIndex={activeByPopover.slash}
              loading={commandsQuery.isLoading}
              error={popoverError}
              onRetry={() => void commandsQuery.refetch()}
              onSelect={(name) => composer.insertSlash(name)}
            />
          </div>
        )}
        {composer.popover === 'subcommand' && composer.subcommandCmd && (
          // biome-ignore lint/a11y/useSemanticElements: role="group" 仅承载可访问名称，fieldset 不适用于绝对定位浮层
          <div className={popoverGroup} role="group" aria-label="子命令">
            <SubcommandPopover
              subcommands={filteredSubcommands}
              activeIndex={activeByPopover.subcommand}
              loading={commandsQuery.isLoading}
              error={popoverError}
              onRetry={() => void commandsQuery.refetch()}
              onSelect={(name) => composer.insertSubcommand(name)}
              parentCommand={composer.subcommandCmd}
            />
          </div>
        )}
        {composer.popover === 'workflow' && (
          // biome-ignore lint/a11y/useSemanticElements: role="group" 仅承载可访问名称，fieldset 不适用于绝对定位浮层
          <div className={popoverGroup} role="group" aria-label="工作流">
            <WorkflowPopover
              workflows={filteredWorkflows}
              activeIndex={activeByPopover.workflow}
              loading={workflowsQuery.isLoading}
              error={popoverError}
              onRetry={() => void workflowsQuery.refetch()}
              onSelect={(name) => composer.insertWorkflow(name)}
            />
          </div>
        )}
        {composer.popover === 'at' && (
          // biome-ignore lint/a11y/useSemanticElements: role="group" 仅承载可访问名称，fieldset 不适用于绝对定位浮层
          <div className={popoverGroup} role="group" aria-label="文件与提及">
            <AtFilePopover
              subagents={atSubagents}
              files={atFiles}
              activeIndex={activeByPopover.at}
              loading={fileSearch.isLoading}
              error={popoverError}
              onRetry={() => void fileSearch.refetch()}
              onSelect={pickAtEntry}
              onAgentSelect={composer.insertAgentToken}
            />
          </div>
        )}
        <ComposerEditor
          editorRef={composer.editorRef}
          composingRef={composer.composingRef}
          streaming={props.isStreaming}
          hasHistory={props.hasHistory}
          isEmpty={composer.isEmpty}
          ghost={prediction}
          onInput={composer.handleInput}
          onKeyDown={handleKeyDown}
          onPaste={composer.handlePaste}
        />
        {props.queuedCount !== undefined && props.queuedCount > 0 ? (
          <span className={queuedBadge} data-testid="queued-count">
            排队中 {props.queuedCount} 条
          </span>
        ) : null}
        <button
          className={appendBtn}
          onClick={composer.steer}
          type="button"
          disabled={!props.isStreaming || props.creating || composer.steerPending}
          data-testid="append"
        >
          追加指令
        </button>
        <button
          className={props.isStreaming ? stopBtn : props.creating ? creatingBtn : sendBtn}
          onClick={composer.send}
          type="button"
          aria-label={props.isStreaming ? '终止生成' : '发送消息'}
          data-testid="send"
          disabled={
            props.creating ||
            (!props.isStreaming && composer.isEmpty && composer.images.length === 0)
          }
        >
          {sendLabel}
        </button>
      </div>
    </div>
  )
}

export type { SendPayload }
export { Composer }
