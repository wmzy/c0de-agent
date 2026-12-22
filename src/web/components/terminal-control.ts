export type TerminalControlMessage =
  { type: 'exit'; exitCode: number } | { type: 'error'; message: string }

export function parseTerminalControlMessage(data: string): TerminalControlMessage | null {
  if (!data.startsWith('{')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (JSON.stringify(parsed) !== data) return null
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  const keys = Object.keys(obj)
  if (keys.length !== 2 || keys[0] !== 'type') return null
  if (obj.type === 'exit' && typeof obj.exitCode === 'number') {
    return { type: 'exit', exitCode: obj.exitCode }
  }
  if (obj.type === 'error' && typeof obj.message === 'string') {
    return { type: 'error', message: obj.message }
  }
  return null
}

export function shellLabel(shell: string): string {
  return shell.split('/').pop() ?? shell
}
