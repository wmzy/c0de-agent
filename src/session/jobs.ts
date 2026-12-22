import { and, inArray, isNotNull, sql } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { sessions } from '../db/schema.js'
import { appendMessage, buildTaskNotification } from './message.js'
import { updateSessionLastRun } from './session.js'

export async function markDeadBackgroundJobs(handle: DB): Promise<number> {
  const rows = await handle.db
    .select({
      id: sessions.id,
      parentId: sessions.parentId,
      agentType: sessions.agentType,
    })
    .from(sessions)
    .where(
      and(
        isNotNull(sessions.agentType),
        isNotNull(sessions.parentId),
        sql`${sessions.metadata}->'lastRun'->>'status' = 'running'`,
      ),
    )
  const parentIds = Array.from(new Set(rows.map((r) => r.parentId).filter((p): p is string => !!p)))
  const trashedParents = new Set<string>()
  if (parentIds.length > 0) {
    const parents = await handle.db
      .select({ id: sessions.id, deletedAt: sessions.deletedAt })
      .from(sessions)
      .where(inArray(sessions.id, parentIds))
    for (const p of parents) if (p.deletedAt) trashedParents.add(p.id)
  }

  for (const row of rows) {
    await updateSessionLastRun(handle, row.id, {
      status: 'completed',
      agentName: row.agentType ?? undefined,
      startedAt: Date.now(),
    })
    if (row.parentId && !trashedParents.has(row.parentId)) {
      const synthetic = buildTaskNotification(row.id, {
        ok: false,
        error: '后台任务在服务重启前未完成，已标记为失败（可重新派发）',
      })
      await appendMessage(handle, row.parentId, {
        role: 'user',
        content: [{ _tag: 'text', text: synthetic }],
      }).catch(() => {})
    }
  }
  return rows.length
}
