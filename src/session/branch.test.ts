import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db/client.js'
import { sessionEntries, sessions } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import { createHookRunner } from '../plugins/hooks.js'
import { generateId } from '../shared/index.js'
import type { MessageContent } from '../shared/types/message.js'
import { archiveOriginalEntries, listArchives } from './archive.js'
import { BranchPointOutOfRangeError, forkSession, getBranches, getTree } from './branch.js'
import { appendMessage, getEntries, getMessages, insertEntry } from './message.js'
import { createSession, listSessions, touchLastOpened } from './session.js'
import { getFileSnapshots, upsertFileSnapshot } from './snapshot.js'

// Hoisted flag 控制被 mock 的 insertEntry 是否抛错（fork 回滚用例注入中途失败）。
const failFlag = vi.hoisted(() => ({ failInsert: false }))

// Mock message.js：仅替换 insertEntry，其余原样透传。flag 开启时在事务中途
// （forked session 已建、条目复制开始处）抛错，证明 forkSession 整体回滚、
// 不残留半成品分支——沿用 squash.test.ts 的注入模式。
vi.mock('./message.js', async (importActual) => {
  const actual = await importActual<typeof import('./message.js')>()
  return {
    ...actual,
    insertEntry: vi.fn(async (handle: DB, values: Parameters<typeof actual.insertEntry>[1]) => {
      if (failFlag.failInsert) throw new Error('injected insertEntry failure')
      return actual.insertEntry(handle, values)
    }),
  }
})

async function setupDB(): Promise<DB> {
  return dbHandle
}

const textContent = (text: string): MessageContent[] => [{ _tag: 'text', text }]

let dbHandle: DB

beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
})

describe('branching', () => {
  let handle: DB

  beforeEach(async () => {
    failFlag.failInsert = false
    handle = await setupDB()
  })

  afterEach(async () => {
    failFlag.failInsert = false
  })

  it('forks a session copying messages up to the branch point', async () => {
    const parent = await createSession(handle, 'Parent')
    for (let i = 0; i < 5; i++) {
      await appendMessage(handle, parent.id, { role: 'user', content: textContent(`msg-${i}`) })
    }
    const forked = await forkSession(handle, parent.id, 2)
    expect(forked.parentId).toBe(parent.id)
    expect(forked.branchPoint).toBe(2)
    expect(forked.title).toContain('Parent')
  })

  it('forked session has the copied messages', async () => {
    const parent = await createSession(handle, 'Parent')
    for (let i = 0; i < 4; i++) {
      await appendMessage(handle, parent.id, { role: 'user', content: textContent(`msg-${i}`) })
    }
    const forked = await forkSession(handle, parent.id, 1)
    const forkedMessages = await getMessages(handle, forked.id)
    expect(forkedMessages).toHaveLength(2) // indices 0 and 1
    expect(forkedMessages[1]?.content[0]).toMatchObject({ text: 'msg-1' })
  })

  it('copies entry timestamps verbatim (no shared fork-time timestamp)', async () => {
    // entryToRow 曾丢弃 createdAt：复制出的条目全部拿到事务 now()（同一毫秒），
    // 分支会话内消息时间戳并列——顺序退化为物理行序，任何「删除+重插」
    //（shake/压缩摘要）都会把消息挪到时间线末尾，且时间显示全部变成 fork 时刻。
    const parent = await createSession(handle, 'Parent')
    for (let i = 0; i < 4; i++) {
      await appendMessage(handle, parent.id, { role: 'user', content: textContent(`msg-${i}`) })
    }
    const source = await getMessages(handle, parent.id)

    const forked = await forkSession(handle, parent.id, 3)
    const forkedMessages = await getMessages(handle, forked.id)

    expect(forkedMessages.map((m) => m.createdAt)).toEqual(source.map((m) => m.createdAt))
    expect(new Set(forkedMessages.map((m) => m.createdAt)).size).toBe(forkedMessages.length)
    // 分支摘要条目（fork 时刻追加）必须排在全部复制条目之后。
    const entries = await getEntries(handle, forked.id)
    expect(entries[entries.length - 1]).toMatchObject({ _tag: 'branch_summary' })
  })

  it('forked session includes a branch_summary entry', async () => {
    const parent = await createSession(handle, 'Parent')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })
    const forked = await forkSession(handle, parent.id, 0)
    const entries = await getEntries(handle, forked.id)
    const summary = entries.find((e) => '_tag' in e && e._tag === 'branch_summary')
    expect(summary).toBeDefined()
  })

  it('fork 复制分支点前的非 message 条目（tool 往返、compaction）', async () => {
    const parent = await createSession(handle, 'Parent')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })
    // 工具往返条目（steering 与 compaction 同样被复制）
    await insertEntry(handle, {
      id: generateId(),
      sessionId: parent.id,
      tag: 'steering',
      content: { text: 'use the task tool' },
    })
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('second') })

    const forked = await forkSession(handle, parent.id, 1)
    const entries = await getEntries(handle, forked.id)
    // user + steering + user + branch_summary
    expect(entries).toHaveLength(4)
    const steering = entries.find((e) => '_tag' in e && e._tag === 'steering')
    expect(steering).toBeDefined()
    const msgs = entries.filter((e) => !('_tag' in e))
    expect(msgs).toHaveLength(2)
  })

  it('fork 复制源会话最新文件快照', async () => {
    const parent = await createSession(handle, 'Parent')
    // 快照先于分支点消息创建（@文件上下文先于消息）——最新版本 ≤ 分支点时间，被复制
    await upsertFileSnapshot(handle, parent.id, 'a.ts', 'v1')
    await upsertFileSnapshot(handle, parent.id, 'a.ts', 'v2')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })

    const forked = await forkSession(handle, parent.id, 0)
    const snaps = await getFileSnapshots(handle, forked.id)
    const aSnaps = snaps.filter((s) => s.filePath === 'a.ts')
    // 仅复制最新版本
    expect(aSnaps).toHaveLength(1)
    expect(aSnaps[0]?.content).toBe('v2')
    expect(aSnaps[0]?.version).toBe(2)
  })

  it('C3：从较早消息点 fork 不复制分支点之后更新的快照', async () => {
    const parent = await createSession(handle, 'Parent')
    // 分支点（messageIndex=0）之前：快照 v1
    await upsertFileSnapshot(handle, parent.id, 'a.ts', 'v1')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('msg-0') })
    // 分支点之后：追加一条消息并更新快照 v2——v2 反映「未来」文件状态
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('msg-1') })
    await upsertFileSnapshot(handle, parent.id, 'a.ts', 'v2')

    const forked = await forkSession(handle, parent.id, 0)
    const snaps = await getFileSnapshots(handle, forked.id)
    const aSnaps = snaps.filter((s) => s.filePath === 'a.ts')
    // 只有 v1 的 createdAt ≤ 分支点时间，复制 v1；无合格版本的文件跳过
    expect(aSnaps).toHaveLength(1)
    expect(aSnaps[0]?.content).toBe('v1')
  })

  it('throws when forking a non-existent session', async () => {
    await expect(forkSession(handle, 'nonexistent', 0)).rejects.toThrow()
  })

  it('getBranches returns child sessions', async () => {
    const parent = await createSession(handle, 'Parent')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })
    await forkSession(handle, parent.id, 0)
    await forkSession(handle, parent.id, 0)
    const branches = await getBranches(handle, parent.id)
    expect(branches).toHaveLength(2)
  })

  it('getTree builds a hierarchical tree', async () => {
    const root = await createSession(handle, 'Root')
    await appendMessage(handle, root.id, { role: 'user', content: textContent('hi') })
    const child = await forkSession(handle, root.id, 0)
    await forkSession(handle, child.id, 0) // grandchild
    const tree = await getTree(handle)
    expect(tree).toHaveLength(1) // one root
    expect(tree[0]?.children).toHaveLength(1)
    expect(tree[0]?.children[0]?.children).toHaveLength(1)
  })

  it('getTree 按最近打开时间降序排列', async () => {
    // 创建顺序：s1 → s2 → s3
    const s1 = await createSession(handle, 'S1')
    const s2 = await createSession(handle, 'S2')
    const s3 = await createSession(handle, 'S3')

    // 打开顺序：s3 → s1 → s2（s2 最近打开）；逐次隔开毫秒边界，避免同一毫秒
    // 的 lastOpenedAt 并列后退化为 DB 返回行序。
    await touchLastOpened(handle, s3.id)
    await new Promise((r) => setTimeout(r, 5))
    await touchLastOpened(handle, s1.id)
    await new Promise((r) => setTimeout(r, 5))
    await touchLastOpened(handle, s2.id)

    const tree = await getTree(handle)
    expect(tree).toHaveLength(3)
    // 期望顺序：s2（最近打开）→ s1 → s3
    expect(tree[0]?.session.id).toBe(s2.id)
    expect(tree[1]?.session.id).toBe(s1.id)
    expect(tree[2]?.session.id).toBe(s3.id)
  })

  it('getTree 未打开过的会话按 updatedAt 降序排在已打开之后', async () => {
    const s1 = await createSession(handle, 'S1')
    await createSession(handle, 'S2')
    await createSession(handle, 'S3')

    // 隔开毫秒边界：并发的创建与 touch 落在同一毫秒时，lastOpenedAt 与
    // 未打开会话的 updatedAt 并列，排序退化为 DB 返回行序（不稳定）。
    await new Promise((r) => setTimeout(r, 5))
    // 只有 s1 被打开过
    await touchLastOpened(handle, s1.id)

    const tree = await getTree(handle)
    expect(tree).toHaveLength(3)
    // s1 最近打开，排第一；s3、s2 未打开过按 updatedAt（创建时间）降序
    expect(tree[0]?.session.id).toBe(s1.id)
  })

  // 回归：getTree 的递归构建无 visited 守卫，且 parentId 成环数据（a↔b 互指/
  // 自引用，快照恢复会保留环——update/snapshot.test.ts 有专测、手改 DB 亦可
  // 产生）的成员**永远不可从根到达**：根 = parentId 为 null 的行，环上每个
  // 成员的父指针都在环内，不存在指向环外根的边。于是 build(null) 完全够不到
  // 它们——不报错、不终止异常，会话从 /api/sessions/tree 里静默消失：列表
  // 看不到、无法打开、无法删除，只剩 DB 里永久不可达的行。
  // 契约：每个可见会话恰好出现一次（正常树结构不变，环成员作为根补挂）。
  it('getTree keeps cyclic sessions (a↔b / self-loop) visible instead of dropping them', async () => {
    const a = await createSession(handle, 'CycleA')
    const b = await createSession(handle, 'CycleB')
    const self = await createSession(handle, 'SelfLoop')
    await handle.db.update(sessions).set({ parentId: b.id }).where(eq(sessions.id, a.id))
    await handle.db.update(sessions).set({ parentId: a.id }).where(eq(sessions.id, b.id))
    await handle.db.update(sessions).set({ parentId: self.id }).where(eq(sessions.id, self.id))

    const tree = await getTree(handle)
    const ids: string[] = []
    const walk = (nodes: typeof tree): void => {
      for (const n of nodes) {
        ids.push(n.session.id)
        walk(n.children)
      }
    }
    walk(tree)
    // 三个会话各出现一次（此前整树为空——全部静默消失）
    expect(ids.slice().sort()).toEqual([a.id, b.id, self.id].sort())
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('getTree 正常链与环数据并存：链结构不变、环成员作为根补挂且不重复', async () => {
    const root = await createSession(handle, 'Root')
    const child = await createSession(handle, 'Child')
    await handle.db.update(sessions).set({ parentId: root.id }).where(eq(sessions.id, child.id))
    const a = await createSession(handle, 'CycleA')
    const b = await createSession(handle, 'CycleB')
    await handle.db.update(sessions).set({ parentId: b.id }).where(eq(sessions.id, a.id))
    await handle.db.update(sessions).set({ parentId: a.id }).where(eq(sessions.id, b.id))

    const tree = await getTree(handle)
    // 正常链结构不受影响
    const rootNode = tree.find((n) => n.session.id === root.id)
    expect(rootNode?.children.map((c) => c.session.id)).toEqual([child.id])
    // 环成员不再消失：以根形式出现，各出现一次
    const ids: string[] = []
    const walk = (nodes: typeof tree): void => {
      for (const n of nodes) {
        ids.push(n.session.id)
        walk(n.children)
      }
    }
    walk(tree)
    expect(ids.slice().sort()).toEqual([root.id, child.id, a.id, b.id].sort())
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('fork 复制分支点之前的归档，并重映射 archiveId 引用（归档面板不再为空）', async () => {
    const parent = await createSession(handle, 'Parent')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('old-0') })
    // 分支点之前的归档 + 引用它的 compaction 条目
    const archiveId = await archiveOriginalEntries(
      handle,
      parent.id,
      [],
      'compaction',
      'archived',
      generateId(),
    )
    await insertEntry(handle, {
      id: generateId(),
      sessionId: parent.id,
      tag: 'compaction',
      content: {
        summary: 'compacted',
        originalEntryIds: [],
        archiveId,
      },
    })
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('branch-here') })
    // 分支点之后的新归档（不应复制）
    await archiveOriginalEntries(handle, parent.id, [], 'compaction', 'post-branch', generateId())

    const forked = await forkSession(handle, parent.id, 1) // branch-here
    const archives = await listArchives(handle, forked.id)
    expect(archives).toHaveLength(1)
    expect(archives[0]?.summary).toBe('archived')
    // 归档换了新 id（不与源会话共享）
    expect(archives[0]?.id).not.toBe(archiveId)
    // fork 的 compaction 条目引用已重映射到新归档 id
    const entries = await getEntries(handle, forked.id)
    const compaction = entries.find((e) => '_tag' in e && e._tag === 'compaction')
    expect(compaction).toBeDefined()
    expect((compaction as { _tag: 'compaction'; archiveId: string }).archiveId).toBe(
      archives[0]?.id,
    )
  })

  it('fork 继承权限态（permissionMode/alwaysAllow）与 worktreePath', async () => {
    const parent = await createSession(
      handle,
      'Parent',
      undefined,
      undefined,
      'cli',
      undefined,
      '/tmp/cli-workdir',
    )
    await handle.db
      .update(sessions)
      .set({ metadata: { permissionMode: 'auto', alwaysAllow: ['bash', 42, 'edit'] } })
      .where(eq(sessions.id, parent.id))
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })

    const forked = await forkSession(handle, parent.id, 0)
    const meta = forked.metadata as { permissionMode?: string; alwaysAllow?: unknown }
    expect(meta.permissionMode).toBe('auto')
    // 白名单仅保留字符串工具名（与跨机器 import 同口径），非字符串被剥离
    expect(meta.alwaysAllow).toEqual(['bash', 'edit'])
    expect(forked.worktreePath).toBe('/tmp/cli-workdir')
  })

  it('fork 不继承非法权限态（源会话无权限元数据时回退默认）', async () => {
    const parent = await createSession(handle, 'Parent')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })
    const forked = await forkSession(handle, parent.id, 0)
    expect(forked.metadata.permissionMode).toBeUndefined()
    expect((forked.metadata as Record<string, unknown>).alwaysAllow).toBeUndefined()
  })

  it('fork 继承分支点之前的用量 segments（徽标显示继承成本）', async () => {
    const parent = await createSession(handle, 'Parent')
    const now = Date.now()
    await handle.db
      .update(sessions)
      .set({
        metadata: {
          segments: [
            {
              id: 'seg1',
              fingerprint: 'fp',
              provider: 'p',
              model: 'm',
              systemPrompt: 'sys',
              tools: [],
              startedAt: now,
              trigger: 'initial',
              calls: [
                {
                  id: 'c-old',
                  timestamp: now - 1000,
                  usage: { input: 100, output: 0 },
                  latency: { firstToken: 1, total: 1 },
                  cost: 0.5,
                  responseText: 'r',
                },
                {
                  id: 'c-future',
                  timestamp: now + 100_000,
                  usage: { input: 200, output: 0 },
                  latency: { firstToken: 1, total: 1 },
                  cost: 1.0,
                  responseText: 'r',
                },
              ],
            },
          ],
        },
      })
      .where(eq(sessions.id, parent.id))
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })

    const forked = await forkSession(handle, parent.id, 0)
    const meta = forked.metadata as { segments?: Array<{ calls: Array<{ id: string }> }> }
    // 仅继承分支点之前的调用
    expect(meta.segments).toHaveLength(1)
    expect(meta.segments?.[0]?.calls.map((c) => c.id)).toEqual(['c-old'])
  })

  it('fork 中途失败整体回滚，不残留半成品分支', async () => {
    const parent = await createSession(handle, 'Parent')
    for (let i = 0; i < 3; i++) {
      await appendMessage(handle, parent.id, { role: 'user', content: textContent(`msg-${i}`) })
    }

    // 在事务中途（forked session 已建、条目复制开始处）注入 insertEntry 失败。
    // 无事务时将残留已建的 forked session + parentId 更新；包事务后必须整体回滚。
    failFlag.failInsert = true
    await expect(forkSession(handle, parent.id, 1)).rejects.toThrow('injected insertEntry failure')
    failFlag.failInsert = false

    // sessions 表无残留：仅源会话一条
    expect(await listSessions(handle)).toHaveLength(1)
    expect(await getBranches(handle, parent.id)).toHaveLength(0)
    // sessionEntries 无孤儿行：源会话 3 条消息原样保留
    const entryRows = await handle.db.select().from(sessionEntries)
    expect(entryRows).toHaveLength(3)
    expect(entryRows.every((r) => r.sessionId === parent.id)).toBe(true)
  })

  it('fork 分支点越界抛 BranchPointOutOfRangeError（区别于会话不存在）', async () => {
    const parent = await createSession(handle, 'Parent')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hi') })

    // 超出上限：自定义错误类型 + 明确 message，供路由映射 400 而非 404
    await expect(forkSession(handle, parent.id, 5)).rejects.toBeInstanceOf(
      BranchPointOutOfRangeError,
    )
    await expect(forkSession(handle, parent.id, 5)).rejects.toThrow(/out of range/)
    // 负数同样越界（msgEntries[-1] 为 undefined）
    await expect(forkSession(handle, parent.id, -1)).rejects.toThrow(BranchPointOutOfRangeError)

    const e = (await forkSession(handle, parent.id, 99).catch((err: unknown) => err)) as Error
    expect(e.name).toBe('BranchPointOutOfRangeError')
    expect(e.message).toContain('99')
  })
})

describe('session lifecycle hooks', () => {
  let handle: DB

  beforeEach(async () => {
    handle = await setupDB()
  })

  it('createSession broadcasts session:create when hooks are provided', async () => {
    const hookRunner = createHookRunner()
    const handler = vi.fn()
    hookRunner.on('session:create', handler)

    const created = await createSession(
      handle,
      'hooked',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      hookRunner,
    )
    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({ session: expect.objectContaining({ id: created.id }) })
  })

  it('createSession stays silent without hooks', async () => {
    const hookRunner = createHookRunner()
    const handler = vi.fn()
    hookRunner.on('session:create', handler)
    await createSession(handle, 'unhooked')
    expect(handler).not.toHaveBeenCalled()
  })

  it('forkSession broadcasts session:fork with source and fork after commit', async () => {
    const hookRunner = createHookRunner()
    const handler = vi.fn()
    hookRunner.on('session:fork', handler)

    const parent = await createSession(handle, 'root')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hello') })
    const forked = await forkSession(handle, parent.id, 0, hookRunner)

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({
      source: expect.objectContaining({ id: parent.id }),
      fork: expect.objectContaining({ id: forked.id }),
    })
  })

  it('forkSession stays silent without hooks', async () => {
    const hookRunner = createHookRunner()
    const handler = vi.fn()
    hookRunner.on('session:fork', handler)
    const parent = await createSession(handle, 'root')
    await appendMessage(handle, parent.id, { role: 'user', content: textContent('hello') })
    await forkSession(handle, parent.id, 0)
    expect(handler).not.toHaveBeenCalled()
  })
})
