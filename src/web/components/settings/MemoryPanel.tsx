import { css } from '@linaria/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, ConfirmDialog } from 'haze-ui'
import { useState } from 'react'
import { hint, section, sectionTitle } from '@/components/settings/styles.js'
import { memoryAPI, memoryKey } from '@/services/memory.js'
import { messageOfOr } from '@/utils/errors.js'

const row = css`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 13px;
`

const meta = css`
  color: var(--haze-color-text-secondary);
`

const fileBox = css`
  margin: 6px 0;
  padding: 8px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  font-size: 12px;

  summary {
    cursor: pointer;
    color: var(--haze-color-text);
  }

  pre {
    margin: 8px 0 0;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--haze-color-text-secondary);
  }
`

const errorText = css`
  margin-bottom: 8px;
  color: var(--haze-color-error, #c62828);
  font-size: 13px;
`

function MemoryPanel({ projectId }: { projectId?: string | null }) {
  const qc = useQueryClient()
  const [confirmClear, setConfirmClear] = useState(false)
  const id = projectId ?? ''
  const query = useQuery({
    queryKey: memoryKey(id),
    queryFn: () => memoryAPI.get(id),
    enabled: Boolean(id),
  })
  const invalidate = () => void qc.invalidateQueries({ queryKey: memoryKey(id) })
  const consolidate = useMutation({
    mutationFn: () => memoryAPI.consolidate(id),
    onSuccess: invalidate,
  })
  const clear = useMutation({
    mutationFn: () => memoryAPI.clear(id),
    onSuccess: () => {
      setConfirmClear(false)
      invalidate()
    },
  })

  if (!projectId) {
    return (
      <div className={section}>
        <h2 className={sectionTitle}>记忆</h2>
        <div className={hint}>打开一个项目后可查看该项目 sharpshooter 记忆文件。</div>
      </div>
    )
  }

  const data = query.data
  const error = query.error ?? consolidate.error ?? clear.error
  const lastConsolidated = data?.lastConsolidatedAt
    ? new Date(data.lastConsolidatedAt).toLocaleString()
    : '尚未整合'

  return (
    <div className={section}>
      <h2 className={sectionTitle}>记忆</h2>
      <div className={hint}>
        sharpshooter 项目记忆（architecture / product / style / learned）；agent 工具 recall
        可检索会话归档与这些记忆文件。
      </div>
      {error ? (
        <div className={errorText} role="alert">
          {messageOfOr(error, '读取项目记忆失败')}
        </div>
      ) : null}
      {query.isLoading ? (
        <div className={meta}>正在读取项目记忆…</div>
      ) : data ? (
        <>
          <div className={row}>
            <span className={meta} data-testid="memory-tokens">
              注入 token：约 {data.totalTokens} / {data.injectionTokenLimit}
            </span>
            <span className={meta} data-testid="memory-last-consolidated">
              上次整合：{lastConsolidated}
            </span>
            <span className={meta} data-testid="memory-queue-depth">
              待整合 delta：{data.queueDepth}
            </span>
            {!data.configured ? (
              <span className={meta}>（memory.backend 未启用 sharpshooter）</span>
            ) : null}
          </div>
          <div className={row}>
            <Button
              data-testid="memory-consolidate"
              disabled={!data.canConsolidate || consolidate.isPending}
              onClick={() => consolidate.mutate()}
            >
              {consolidate.isPending ? '整合中…' : '立即整合'}
            </Button>
            <Button
              data-testid="memory-clear"
              disabled={clear.isPending}
              onClick={() => setConfirmClear(true)}
            >
              清空项目记忆
            </Button>
          </div>
          {data.lastError ? (
            <div className={errorText} role="alert">
              上次整合失败：{data.lastError.message}
            </div>
          ) : null}
          {data.files.map((file) => (
            <details key={file.name} className={fileBox} data-testid={`memory-file-${file.name}`}>
              <summary>
                {file.name}（约 {file.tokens} tokens）
              </summary>
              <pre>{file.content || '（空）'}</pre>
            </details>
          ))}
        </>
      ) : null}
      {confirmClear ? (
        <ConfirmDialog
          open
          onClose={() => setConfirmClear(false)}
          onConfirm={() => clear.mutate()}
          title="清空项目记忆？"
          confirmText={clear.isPending ? '清空中…' : '清空'}
          cancelText="取消"
          variant="danger"
        >
          将删除该项目 sharpshooter 记忆目录中的全部记忆文件、队列与整合状态，不可恢复。
        </ConfirmDialog>
      ) : null}
    </div>
  )
}

export { MemoryPanel }
