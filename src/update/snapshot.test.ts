import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DB } from '../db/client.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import {
  appendMessage,
  createSession,
  forkSession,
  getMessages,
  listSessions,
} from '../session/index.js'
import type { MessageContent } from '../shared/types/message.js'
import { restoreSessions, type SessionSnapshot, serializeSessions } from './snapshot.js'

let sourceShared: DB | undefined
let targetShared: DB | undefined

beforeAll(async () => {
  sourceShared = await createTestDB()
})
afterEach(async () => {
  if (sourceShared) await resetTestDB(sourceShared)
  if (targetShared) await resetTestDB(targetShared)
})
afterAll(async () => {
  await sourceShared?.close()
  await targetShared?.close()
})

const textContent = (text: string): MessageContent[] => [{ _tag: 'text', text }]

describe('serialize / restore round-trip', () => {
  let source: DB
  let target: DB

  beforeEach(async () => {
    source = sourceShared ?? (await createTestDB())
    sourceShared ??= source
    target = targetShared ?? (await createTestDB())
    targetShared ??= target
  })

  it('round-trips sessions and messages across DBs', async () => {
    const s1 = await createSession(source, 'Session One')
    await appendMessage(source, s1.id, { role: 'user', content: textContent('hello') })
    await appendMessage(source, s1.id, { role: 'assistant', content: textContent('hi') })

    const snapshot: SessionSnapshot = await serializeSessions(source, { theme: 'dark' })
    expect(snapshot.sessions).toHaveLength(1)
    expect(snapshot.entries).toHaveLength(2)
    expect(snapshot.config).toEqual({ theme: 'dark' })

    await restoreSessions(target, snapshot)

    const restored = await listSessions(target)
    expect(restored).toHaveLength(1)
    expect(restored[0]?.title).toBe('Session One')
    const r0 = restored[0]
    if (!r0) throw new Error('restore failed: no session')
    const msgs = await getMessages(target, r0.id)
    expect(msgs).toHaveLength(2)
    expect(msgs[0]?.role).toBe('user')
  })

  it('restores fork tree with parent-before-child ordering', async () => {
    const root = await createSession(source, 'root')
    await appendMessage(source, root.id, { role: 'user', content: textContent('m') })
    await forkSession(source, root.id, 0)

    const snapshot = await serializeSessions(source)
    snapshot.sessions.reverse()

    await restoreSessions(target, snapshot)
    const restored = await listSessions(target)
    expect(restored.map((s) => s.title).sort()).toEqual(['Branch of root', 'root'])
    expect(restored.some((s) => s.parentId !== null)).toBe(true)
  })

  it('restore is idempotent (onConflictDoNothing)', async () => {
    const s = await createSession(source, 'dup')
    await appendMessage(source, s.id, { role: 'user', content: textContent('x') })
    const snapshot = await serializeSessions(source)
    await restoreSessions(target, snapshot)
    await restoreSessions(target, snapshot)
    expect(await listSessions(target)).toHaveLength(1)
  })

  it('restores cyclic parentId snapshots (a↔b / self-loop) without FK violation', async () => {
    const now = Date.now()
    const mk = (id: string, parentId: string | null) => ({
      id,
      title: `s-${id}`,
      parentId,
      projectId: null,
      branchPoint: null,
      metadata: {},
      agentType: null,
      worktreePath: null,
      source: 'web',
      deletedAt: null,
      deletedBatchId: null,
      createdAt: now,
      updatedAt: now,
    })
    const a = 'aaaaaaaa-1111-4111-8111-111111111111'
    const b = 'bbbbbbbb-2222-4222-8222-222222222222'
    const self = 'cccccccc-3333-4333-8333-333333333333'
    const snapshot: SessionSnapshot = {
      version: '0.1.0',
      sessions: [mk(a, b), mk(b, a), mk(self, self)],
      entries: [],
      config: null,
      timestamp: now,
    }

    await restoreSessions(target, snapshot)

    const restored = await listSessions(target)
    expect(restored).toHaveLength(3)
    expect(restored.find((s) => s.id === a)?.parentId).toBe(b)
    expect(restored.find((s) => s.id === b)?.parentId).toBe(a)
    expect(restored.find((s) => s.id === self)?.parentId).toBe(self)
  })

  it('P1：终端元信息随快照序列化（新实例据此原位重建 shell）', async () => {
    const terminals = [
      { id: 'pty_a', shell: '/bin/zsh', cwd: '/repo', title: 'dev server' },
      { id: 'pty_b', shell: '/bin/bash', cwd: '/repo/pkg', title: 'bash', projectId: 'p1' },
    ]
    const snapshot = await serializeSessions(source, undefined, terminals)
    expect(snapshot.terminals).toEqual(terminals)
    await restoreSessions(target, snapshot)
  })

  it('无终端时不携带 terminals 字段（旧快照兼容）', async () => {
    const snapshot = await serializeSessions(source)
    expect(snapshot.terminals).toBeUndefined()
  })
})
