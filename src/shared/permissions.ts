export function permissionTimeoutPauseReason(subject: '对话' | '工作流'): string {
  return `权限确认超时：该工具已被自动拒绝，${subject}已暂停。点击「恢复」后可直接要求 agent 重试该工具`
}

type SessionMode = 'normal' | 'plan'

const PLAN_MODE_READONLY_TOOLS = new Set([
  'read',
  'grep',
  'glob',
  'lsp',
  'websearch',
  'todo',
  'ask',
  'load_tools',
  'propose_plan',
  'recall',
])

function isSessionMode(value: unknown): value is SessionMode {
  return value === 'normal' || value === 'plan'
}

function planModeDenial(toolName: string, input?: unknown): string | null {
  if (PLAN_MODE_READONLY_TOOLS.has(toolName)) return null
  if (toolName === 'bash_job') {
    const op = (input as { op?: unknown } | null)?.op
    if (op === 'list' || op === 'read' || op === 'wait') return null
  }
  return `Plan 模式仅允许只读工具（read/grep/glob/lsp/websearch/todo/ask/propose_plan）：工具 "${toolName}" 已拒绝。请先调研并调用 propose_plan 提交计划，待用户批准后再执行修改。`
}

export type { SessionMode }
export { isSessionMode, PLAN_MODE_READONLY_TOOLS, planModeDenial }
