import { css } from '@linaria/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, ConfirmDialog } from 'haze-ui'
import { useRef, useState } from 'react'
import { DangerConfirmDialog } from '@/components/DangerConfirmDialog.js'
import { Dialog } from '@/components/Dialog.js'
import { DialogInlineError } from '@/components/DialogInlineError.js'
import { SyncedInput, SyncedSelect, SyncedTextarea } from '@/components/SyncedControls.js'
import { ListErrorBox } from '@/components/settings/ListErrorBox.js'
import { field, fieldInput, hint, section, sectionTitle } from '@/components/settings/styles.js'
import { useBeforeUnloadGuard } from '@/hooks/useBeforeUnloadGuard.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import type { WorkflowInfo } from '@/services/workflows.js'
import { workflowsAPI, workflowsKey, workflowsQueryOptions } from '@/services/workflows.js'
import { ellipsisCss } from '@/styles/shared.js'
import { messageOfOr } from '@/utils/errors.js'

const row = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--haze-color-border);
  font-size: 13px;

  &:last-child {
    border-bottom: none;
  }
`

const rowMain = css`
  flex: 1;
  min-width: 0;
`

const rowName = css`
  font-weight: 500;
  color: var(--haze-color-text);
`

const rowDesc = css`
  ${ellipsisCss}
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const badge = css`
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  font-size: 10px;
  color: var(--haze-color-text-secondary);
`

const overrideBadge = css`
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--haze-color-primary);
  border-radius: 4px;
  font-size: 10px;
  color: var(--haze-color-primary);
`

const actionBtn = css`
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  padding: 3px 8px;
  min-height: auto;
  cursor: pointer;

  &:hover:not(:disabled) {
    color: var(--haze-color-text);
  }

  &:disabled {
    opacity: 0.45;
    cursor: default;
  }
`

const dangerAction = css`
  color: var(--haze-color-danger);

  &:hover:not(:disabled) {
    color: var(--haze-color-danger);
  }
`

const editorArea = css`
  width: 100%;
  min-height: 260px;
  padding: 8px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  font-family: ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
  box-sizing: border-box;

  &:focus {
    outline: none;
    border-color: var(--haze-color-primary);
  }
`

const WORKFLOW_NAME_RE = /^[a-z0-9-]+$/

const NEW_WORKFLOW_TEMPLATE = `export const meta = {
  name: 'my-workflow',          // 小写 kebab-case，与文件名一致
  description: '描述这个工作流做什么',
  phases: ['step1', 'step2'],
  // timeout: 300,               // 可选：秒，超时中止执行
}

export default async function workflow(ctx) {
  const { runSubagents, utils, progress, args } = ctx

  progress('开始...')
  // 可用：ctx.runSubagent(type, { assignment, description, model })
  //      ctx.runSubagents(type, [{ assignment, description, role }], context)
  //      ctx.utils.glob / grep / read / splitByDirectory
  return { output: '完成' }
}
`

function sourceLabel(source: string): string {
  switch (source) {
    case 'builtin':
      return '内置'
    case 'user':
      return '用户'
    case 'project':
      return '项目'
    default:
      return source
  }
}

type EditorState =
  | { mode: 'view'; name: string; readOnly: true; loading?: boolean }
  | { mode: 'create' }
  | { mode: 'edit'; name: string; source: 'user' | 'project'; loading?: boolean }

type WorkflowsPanelProps = {
  projectId?: string
}

function WorkflowsPanel({ projectId }: WorkflowsPanelProps) {
  const qc = useQueryClient()
  const {
    data,
    isError: listError,
    error: listErr,
    isLoading: listLoading,
    refetch: refetchList,
  } = useQuery({
    ...workflowsQueryOptions(projectId),
    staleTime: 30_000,
  })
  const workflows = data?.workflows ?? []
  const trustRequired = data?.trustRequired

  const [editor, setEditor] = useState<EditorState | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftSource, setDraftSource] = useState('')
  const [draftTarget, setDraftTarget] = useState<'project' | 'user'>('project')
  const [error, setError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const baselineRef = useRef<{ name: string; source: string; target: 'project' | 'user' }>({
    name: '',
    source: '',
    target: 'project',
  })
  const openGuard = useScopeGuard()
  const [pendingDelete, setPendingDelete] = useState<WorkflowInfo | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const editorLoading = editor !== null && editor.mode !== 'create' && editor.loading === true

  const editorDirty =
    editor !== null &&
    !editorLoading &&
    (draftName !== baselineRef.current.name ||
      draftSource !== baselineRef.current.source ||
      draftTarget !== baselineRef.current.target)

  useBeforeUnloadGuard(editorDirty)

  const invalidate = () => void qc.invalidateQueries({ queryKey: workflowsKey(projectId) })

  const saveMut = useMutation({
    mutationFn: workflowsAPI.save,
    onSuccess: () => {
      invalidate()
      setEditor(null)
    },
    onError: (e) => setError(messageOfOr(e, '未知错误')),
  })

  const removeMut = useMutation({
    mutationFn: ({ name, target }: { name: string; target: 'project' | 'user' }) =>
      workflowsAPI.remove(name, projectId, target),
    onMutate: () => setRemoveError(null),
    onSuccess: () => {
      invalidate()
      setPendingDelete(null)
      setRemoveError(null)
    },
    onError: (e) => setRemoveError(messageOfOr(e, '未知错误')),
  })

  const openCreate = () => {
    setError(null)
    setDraftName('')
    setDraftSource(NEW_WORKFLOW_TEMPLATE)
    const target: 'project' | 'user' = projectId ? 'project' : 'user'
    setDraftTarget(target)
    baselineRef.current = { name: '', source: NEW_WORKFLOW_TEMPLATE, target }
    openGuard.invalidate()
    setEditor({ mode: 'create' })
  }

  const openView = async (name: string) => {
    setError(null)
    setDraftName('')
    setDraftSource('')
    baselineRef.current = { name: '', source: '', target: draftTarget }
    openGuard.invalidate()
    const token = openGuard.token()
    setEditor({ mode: 'view', name, readOnly: true, loading: true })
    try {
      const detail = await workflowsAPI.get(name, projectId)
      if (openGuard.stale(token)) return
      setDraftName(detail.name)
      setDraftSource(detail.sourceCode)
      baselineRef.current = {
        name: detail.name,
        source: detail.sourceCode,
        target: baselineRef.current.target,
      }
      setEditor((cur) => (cur ? { ...cur, loading: false } : cur))
    } catch (e) {
      if (openGuard.stale(token)) return
      setError(messageOfOr(e, '未知错误'))
      setEditor(null)
    }
  }

  const openEdit = async (wf: WorkflowInfo) => {
    setError(null)
    setDraftName('')
    setDraftSource('')
    const target: 'project' | 'user' = wf.source === 'user' ? 'user' : 'project'
    setDraftTarget(target)
    baselineRef.current = { name: '', source: '', target }
    openGuard.invalidate()
    const token = openGuard.token()
    setEditor({
      mode: 'edit',
      name: wf.name,
      source: wf.source === 'user' ? 'user' : 'project',
      loading: true,
    })
    try {
      const detail = await workflowsAPI.get(wf.name, projectId)
      if (openGuard.stale(token)) return
      setDraftName(detail.name)
      setDraftSource(detail.sourceCode)
      baselineRef.current = { name: detail.name, source: detail.sourceCode, target }
      setEditor((cur) => (cur ? { ...cur, loading: false } : cur))
    } catch (e) {
      if (openGuard.stale(token)) return
      setError(messageOfOr(e, '未知错误'))
      setEditor(null)
    }
  }

  const requestCloseEditor = () => {
    if (saveMut.isPending) return
    if (editorDirty) {
      setConfirmDiscard(true)
      return
    }
    setEditor(null)
  }

  const submitSave = () => {
    if (!editor) return
    if (editorLoading) return
    const name = draftName.trim()
    if (!WORKFLOW_NAME_RE.test(name)) {
      setError(`名称 "${name}" 不合法：仅小写字母、数字、连字符（[a-z0-9-]+）`)
      return
    }
    if (!draftSource.trim()) {
      setError('源码不能为空')
      return
    }
    setError(null)
    saveMut.mutate({
      name,
      source: draftSource,
      target: draftTarget,
      ...(editor.mode === 'edit' ? { overwrite: true } : {}),
      ...(draftTarget === 'project' && projectId ? { projectId } : {}),
    })
  }

  return (
    <div className={section}>
      <h2 className={sectionTitle}>工作流</h2>
      {error && !editor ? (
        <DialogInlineError testId="workflow-panel-error">{error}</DialogInlineError>
      ) : null}
      {trustRequired ? (
        <div className={hint} data-testid="workflow-trust-required">
          项目未信任（或信任后配置漂移）：项目级工作流（.c0de/workflows/）已被隐藏。
          信任该项目后可在聊天中列出与运行。
        </div>
      ) : null}
      {listError ? (
        <ListErrorBox
          title={`工作流列表读取失败：${messageOfOr(listErr, '未知错误')}`}
          testId="workflow-list-error"
          onRetry={() => void refetchList()}
          retrying={listLoading}
          retryTestId="workflow-list-retry"
        />
      ) : workflows.length === 0 ? (
        <div className={hint}>
          暂无工作流。新建一个工作流脚本后可在聊天中用 /workflow run 执行。
        </div>
      ) : (
        workflows.map((wf) => (
          <div key={wf.name} className={row} data-testid="workflow-row">
            <div className={rowMain}>
              <div className={rowName}>{wf.name}</div>
              <div className={rowDesc}>{wf.description}</div>
            </div>
            <span className={badge}>{sourceLabel(wf.source)}</span>
            {wf.overrides ? (
              <span className={overrideBadge}>
                覆盖{wf.overrides === 'builtin' ? '内置' : '用户'}
              </span>
            ) : null}
            <button
              type="button"
              className={actionBtn}
              onClick={() => void openView(wf.name)}
              data-testid="workflow-view"
            >
              查看
            </button>
            {wf.source !== 'builtin' ? (
              <>
                <button
                  type="button"
                  className={actionBtn}
                  onClick={() => void openEdit(wf)}
                  data-testid="workflow-edit"
                >
                  编辑
                </button>
                <button
                  type="button"
                  className={`${actionBtn} ${dangerAction}`}
                  onClick={() => {
                    setRemoveError(null)
                    setPendingDelete(wf)
                  }}
                  data-testid="workflow-delete"
                >
                  删除
                </button>
              </>
            ) : null}
          </div>
        ))
      )}
      <button type="button" className={actionBtn} onClick={openCreate} data-testid="workflow-add">
        + 新建工作流
      </button>
      <div className={hint}>
        项目级工作流写入 .c0de/workflows/（随仓库分发，受项目信任门禁保护）；用户级写入
        ~/.c0de/workflows/。
      </div>

      {editor ? (
        <Dialog
          open
          onClose={requestCloseEditor}
          closeDisabled={saveMut.isPending}
          title={
            editor.mode === 'create'
              ? '新建工作流'
              : editor.mode === 'view'
                ? `查看：${editor.name}`
                : `编辑：${editor.name}`
          }
          testId="workflow-dialog"
          footer={
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
              {editorDirty ? (
                <span className={hint} data-testid="workflow-unsaved-hint">
                  有未保存的修改
                </span>
              ) : null}
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  justifyContent: 'flex-end',
                  marginLeft: 'auto',
                }}
              >
                {editor.mode === 'view' ? (
                  <Button variant="outline" onClick={requestCloseEditor}>
                    关闭
                  </Button>
                ) : (
                  <>
                    <Button variant="outline" onClick={requestCloseEditor}>
                      取消
                    </Button>
                    <Button
                      onClick={submitSave}
                      disabled={saveMut.isPending || editorLoading}
                      data-testid="workflow-save"
                      variant="outline"
                    >
                      {editorLoading ? '加载中…' : saveMut.isPending ? '保存中…' : '保存'}
                    </Button>
                  </>
                )}
              </div>
            </div>
          }
        >
          <div className={field}>
            <span>名称</span>
            <SyncedInput
              className={fieldInput}
              value={draftName}
              disabled={editor.mode !== 'create'}
              onChange={(v) => setDraftName(v)}
              placeholder="my-workflow"
              data-testid="workflow-name-input"
            />
          </div>
          {editor.mode === 'create' ? (
            <div className={field}>
              <span>保存到</span>
              <SyncedSelect
                value={draftTarget}
                onValuesChange={(v) => setDraftTarget(v as 'project' | 'user')}
                data-testid="workflow-target-select"
              >
                {projectId ? <option value="project">当前项目</option> : null}
                <option value="user">全局（用户级）</option>
              </SyncedSelect>
            </div>
          ) : null}
          <SyncedTextarea
            className={editorArea}
            value={draftSource}
            readOnly={editor.mode === 'view' || editorLoading}
            disabled={editorLoading}
            onChange={(v) => setDraftSource(v)}
            spellCheck={false}
            data-testid="workflow-source-editor"
          />
          {editorLoading ? (
            <div className={hint} data-testid="workflow-loading">
              正在读取源码…（读取完成前不可保存）
            </div>
          ) : null}
          {error ? (
            <DialogInlineError testId="workflow-panel-error">{error}</DialogInlineError>
          ) : null}
        </Dialog>
      ) : null}

      {confirmDiscard ? (
        <ConfirmDialog
          open
          onClose={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false)
            setEditor(null)
          }}
          title="放弃未保存的工作流？"
          confirmText="放弃修改"
          cancelText="继续编辑"
          variant="danger"
        >
          {editor?.mode === 'create' ? '新建' : '编辑'}
          的脚本尚未保存，关闭后这些修改无法恢复。
        </ConfirmDialog>
      ) : null}

      <DangerConfirmDialog
        open={pendingDelete !== null}
        title={pendingDelete ? `删除工作流 ${pendingDelete.name}` : '删除工作流'}
        description="工作流文件将被永久删除（不可恢复；项目级文件位于 .c0de/workflows/）。"
        confirmWord={pendingDelete?.name ?? ''}
        confirmLabel="删除"
        busy={removeMut.isPending}
        error={removeError}
        onConfirm={() => {
          if (pendingDelete) {
            removeMut.mutate({
              name: pendingDelete.name,
              target: pendingDelete.source === 'user' ? 'user' : 'project',
            })
          }
        }}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  )
}

export { WorkflowsPanel }
