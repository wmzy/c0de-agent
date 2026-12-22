import { headChars } from '@shared/utils/string.js'
import { str } from '@/components/session/utils/shapes.js'

const MAX = 60

function clip(s: string): string {
  const one = s.split('\n')[0]?.trim() ?? ''
  return one.length > MAX ? `${headChars(one, MAX)}…` : one
}

export function toolSummary(tool: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  switch (tool) {
    case 'read':
    case 'write':
    case 'edit':
      return str(i.path) ?? ''
    case 'bash': {
      const command = str(i.command)
      return command === undefined ? '' : `$ ${clip(command)}`
    }
    case 'grep': {
      const pattern = str(i.pattern)
      return pattern === undefined ? '' : `"${pattern}"`
    }
    case 'glob':
      return str(i.pattern) ?? ''
    case 'task': {
      if (Array.isArray(i.tasks) && i.tasks.length > 0) {
        const type = str(i.subagent_type) ?? 'general'
        return `${type} × ${i.tasks.length} agents`
      }
      const type = str(i.subagent_type) ?? ''
      const prompt = str(i.prompt)
      const desc = str(i.description) ?? (prompt === undefined ? '' : clip(prompt))
      return [type, desc].filter(Boolean).join(' · ')
    }
    case 'todo': {
      const op = str(i.op) ?? 'view'
      const task = str(i.task)
      const phase = str(i.phase)
      const target = [phase, task === undefined ? '' : clip(task)].filter(Boolean).join(' · ')
      return target || op
    }
    default: {
      const first = Object.values(i)
        .map((v) => str(v))
        .find((v) => v !== undefined)
      return first === undefined ? '' : clip(first)
    }
  }
}
