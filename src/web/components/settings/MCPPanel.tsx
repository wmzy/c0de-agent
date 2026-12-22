import { css } from '@linaria/core'
import type { MCPServerConfig } from '@shared/types/config.js'
import { Button, ConfirmDialog } from 'haze-ui'
import { useState } from 'react'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import { CommaListInput } from '@/components/settings/CommaListInput.js'
import { section, sectionTitle } from '@/components/settings/styles.js'
import { btnDanger } from '@/styles/tokens.js'

const mcpRow = css`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding: 8px;
  margin-bottom: 6px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
`

const mcpNotice = css`
  display: block;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--haze-color-warning);
`

const mcpEnabled = css`
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  white-space: nowrap;
`

const mcpSource = css`
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  color: var(--haze-color-text-secondary);
  font-size: 10px;
`

function entriesToList(record?: Record<string, string>): string[] {
  return Object.entries(record ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(', ')
    .split(', ')
    .filter(Boolean)
}

function listToRecord(items: string[]): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const item of items) {
    const idx = item.indexOf('=')
    if (idx <= 0) continue
    const key = item.slice(0, idx).trim()
    const value = item.slice(idx + 1).trim()
    if (key.length > 0) out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

interface MCPPanelProps {
  mcpServers: MCPServerConfig[]
  onMcpServersChange: (updater: (servers: MCPServerConfig[]) => MCPServerConfig[]) => void
}

function MCPPanel({ mcpServers, onMcpServersChange }: MCPPanelProps) {
  const [pendingRemove, setPendingRemove] = useState<MCPServerConfig | null>(null)

  const addMcpServer = () => {
    onMcpServersChange((prev) => [...prev, { name: '', transport: 'stdio' }])
  }

  const updateMcpServer = (index: number, patch: Partial<MCPServerConfig>) => {
    onMcpServersChange((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)))
  }

  const removeMcpServer = (server: MCPServerConfig) => {
    setPendingRemove(null)
    onMcpServersChange((prev) => prev.filter((s) => s !== server))
  }

  return (
    <div className={section}>
      <h2 className={sectionTitle}>MCP 服务器</h2>
      <span className={mcpNotice} data-testid="mcp-scope-notice">
        全局作用域的服务器始终连接；项目作用域（随 git clone 传播的任意命令执行面）仅在
        项目被显式信任后连接。连接成功即向 AI 暴露其工具（声明 readOnlyHint 的只读工具自动放行，
        其余每次调用需确认）；连接失败只跳过该服务器并告警，enabled=false 的服务器不连接。
        工具列表变化通知（notifications/tools/list_changed）会在下次对话前刷新工具表。
        注意：服务器只在 c0de serve 启动时注册一次，此处增删改保存后需重启 c0de serve 才生效。
      </span>
      {mcpServers.map((server, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 受控表单列表，name 输入会改 key 导致重挂载失焦
        <div key={index} className={mcpRow} data-testid="mcp-row">
          {server._source ? (
            <span className={mcpSource} data-testid="mcp-source">
              {server._source}
            </span>
          ) : null}
          <SyncedInput
            value={server.name}
            onChange={(v) => updateMcpServer(index, { name: v })}
            placeholder="名称"
          />
          <SyncedSelect
            value={server.transport}
            onValuesChange={(v) =>
              updateMcpServer(index, { transport: v as MCPServerConfig['transport'] })
            }
          >
            <option value="stdio">stdio</option>
            <option value="sse">sse</option>
            <option value="http">http</option>
          </SyncedSelect>
          <label className={mcpEnabled}>
            <input
              type="checkbox"
              checked={server.enabled !== false}
              onChange={(e) => updateMcpServer(index, { enabled: e.target.checked })}
              data-testid="mcp-enabled"
            />
            启用
          </label>
          {server.transport === 'stdio' ? (
            <>
              <SyncedInput
                value={server.command ?? ''}
                onChange={(v) => updateMcpServer(index, { command: v })}
                placeholder="command"
              />
              <CommaListInput
                value={server.args ?? []}
                onCommit={(v) => updateMcpServer(index, { args: v })}
                separator=" "
                placeholder="args（空格分隔）"
              />
              <CommaListInput
                value={entriesToList(server.env)}
                onCommit={(v) => updateMcpServer(index, { env: listToRecord(v) })}
                placeholder="env（KEY=VALUE，逗号分隔）"
              />
            </>
          ) : (
            <>
              <SyncedInput
                value={server.url ?? ''}
                onChange={(v) => updateMcpServer(index, { url: v })}
                placeholder="https://..."
              />
              <CommaListInput
                value={entriesToList(server.headers)}
                onCommit={(v) => updateMcpServer(index, { headers: listToRecord(v) })}
                placeholder="headers（Key=Value，逗号分隔）"
              />
            </>
          )}
          <SyncedInput
            value={server.timeoutMs !== undefined ? String(server.timeoutMs) : ''}
            onChange={(v) => {
              const raw = v.trim()
              if (raw === '') {
                updateMcpServer(index, { timeoutMs: undefined })
                return
              }
              const parsed = Number(raw)
              if (Number.isInteger(parsed) && parsed > 0) {
                updateMcpServer(index, { timeoutMs: parsed })
              }
            }}
            placeholder="timeout ms"
          />
          <Button
            className={btnDanger}
            variant="outline"
            onClick={() => setPendingRemove(server)}
            data-testid="mcp-remove"
          >
            删除
          </Button>
        </div>
      ))}
      <Button onClick={addMcpServer} data-testid="mcp-add" variant="outline">
        + 添加服务器
      </Button>
      {pendingRemove !== null && mcpServers.includes(pendingRemove) && (
        <ConfirmDialog
          open
          onClose={() => setPendingRemove(null)}
          onConfirm={() => removeMcpServer(pendingRemove)}
          title={`删除 MCP 服务器「${pendingRemove.name || '未命名'}」`}
          confirmText="删除"
          cancelText="取消"
          variant="danger"
        >
          将从配置中移除该服务器，其
          {pendingRemove.transport === 'stdio' ? ' command 与参数' : '连接地址'}
          不会自动备份。保存设置后该服务器不再向 AI 暴露工具。确定删除？
        </ConfirmDialog>
      )}
    </div>
  )
}

export { MCPPanel }
