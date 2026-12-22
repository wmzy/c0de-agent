export function permissionTimeoutPauseReason(subject: '对话' | '工作流'): string {
  return `权限确认超时：该工具已被自动拒绝，${subject}已暂停。点击「恢复」后可直接要求 agent 重试该工具`
}
