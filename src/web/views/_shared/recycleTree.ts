import type { Session } from '@shared/types/message.js'

export type DeletedTreeIndex = ReadonlyMap<string, readonly Session[]>

export function buildDeletedTreeIndex(sessions: readonly Session[]): DeletedTreeIndex {
  const byParent = new Map<string, Session[]>()
  for (const s of sessions) {
    if (!s.parentId) continue
    const list = byParent.get(s.parentId)
    if (list) list.push(s)
    else byParent.set(s.parentId, [s])
  }
  return byParent
}

export function countDeletedDescendants(index: DeletedTreeIndex, id: string): number {
  const visited = new Set<string>([id])
  let count = 0
  const stack = [...(index.get(id) ?? [])]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (!cur || visited.has(cur.id)) continue
    visited.add(cur.id)
    count += 1
    stack.push(...(index.get(cur.id) ?? []))
  }
  return count
}
