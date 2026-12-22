import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db/client.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import type { MessageContent } from '../shared/types/message.js'

const failFlag = vi.hoisted(() => ({ failInsert: false }))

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

import { generateId } from '../shared/index.js'
import { appendMessage, getEntries, getMessages, insertEntry } from './message.js'
import { createSession } from './session.js'
import { squashRecent } from './squash.js'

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

describe('squashRecent', () => {
  let handle: DB
  let sessionId: string

  beforeEach(async () => {
    failFlag.failInsert = false
    handle = await setupDB()
    sessionId = (await createSession(handle, 'Test')).id
  })

  afterEach(async () => {
    failFlag.failInsert = false
  })

  async function seed(n: number) {
    for (let i = 0; i < n; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
      })
    }
  }

  it('returns compacted:false with reason too_few_messages when not enough messages', async () => {
    await seed(3)
    const result = await squashRecent(handle, sessionId, 4, async () => 'summary')
    expect(result).toEqual({ compacted: false, reason: 'too_few_messages' })
    expect(await getMessages(handle, sessionId)).toHaveLength(3)
  })

  it('returns compacted:false with reason nothing_to_compact when toSquash is empty', async () => {
    await seed(4)
    const result = await squashRecent(handle, sessionId, 2, async () => 'summary')
    expect(result).toEqual({ compacted: false, reason: 'nothing_to_compact' })
    expect(await getMessages(handle, sessionId)).toHaveLength(4)
  })

  it('squashes the middle window, deletes originals, and keeps the tail verbatim', async () => {
    await seed(6)

    const summarizer = vi.fn(async (prompt: string) => `SUMMARY(${prompt.length})`)
    const result = await squashRecent(handle, sessionId, 4, summarizer)

    expect(result.compacted).toBe(true)
    if (result.compacted) {
      expect(result.summary).toContain('SUMMARY')
      expect(result.compactedCount).toBe(2)
      expect(result.keptCount).toBe(2)
      expect(result.archiveId).toBeTruthy()
      expect(result.fileSnapshots).toEqual([])
    }
    expect(summarizer).toHaveBeenCalledTimes(1)

    const remaining = await getMessages(handle, sessionId)
    expect(remaining).toHaveLength(4)
    expect(remaining[0]?.content[0]).toMatchObject({ _tag: 'text', text: 'msg-0' })
    expect(remaining[2]?.content[0]).toMatchObject({ _tag: 'text', text: 'msg-4' })

    const entries = await getEntries(handle, sessionId)
    const squash = entries.find((e) => '_tag' in e && e._tag === 'squash')
    expect(squash).toBeDefined()
  })

  it('places the squash summary before the kept tail even when timestamps tie', async () => {
    const tied = new Date('2026-01-01T00:00:00.000Z')
    for (let i = 0; i < 6; i++) {
      await insertEntry(handle, {
        id: generateId(),
        sessionId,
        tag: 'message',
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
        tokenCount: 100,
        createdAt: tied,
      })
    }
    await squashRecent(handle, sessionId, 4, async () => 'squash summary')
    const entries = await getEntries(handle, sessionId)
    const summaryIndex = entries.findIndex((e) => '_tag' in e && e._tag === 'squash')
    const firstTailIndex = entries.findIndex(
      (e) => !('_tag' in e) && (e.content[0] as { text?: string }).text === 'msg-4',
    )
    expect(summaryIndex).toBeGreaterThanOrEqual(0)
    expect(summaryIndex).toBeLessThan(firstTailIndex)
  })

  it('rolls back the whole rewrite when a write fails, leaving history intact', async () => {
    await seed(6)
    expect(await getMessages(handle, sessionId)).toHaveLength(6)

    failFlag.failInsert = true
    await expect(
      squashRecent(handle, sessionId, 4, async () => 'will-never-persist'),
    ).rejects.toThrow('injected insertEntry failure')

    const after = await getMessages(handle, sessionId)
    expect(after).toHaveLength(6)
    expect(after.map((m) => (m.content[0]?._tag === 'text' ? m.content[0].text : ''))).toEqual(
      Array.from({ length: 6 }, (_, i) => `msg-${i}`),
    )

    const entries = await getEntries(handle, sessionId)
    expect(entries.some((e) => '_tag' in e && e._tag === 'squash')).toBe(false)
  })

  it('stays atomic even when archiveOriginal is disabled (delete+insert only)', async () => {
    await seed(6)

    failFlag.failInsert = true
    await expect(
      squashRecent(handle, sessionId, 4, async () => 'x', {
        archiveOriginal: false,
        preserveFileSnapshots: false,
      }),
    ).rejects.toThrow('injected insertEntry failure')

    expect(await getMessages(handle, sessionId)).toHaveLength(6)
    const entries = await getEntries(handle, sessionId)
    expect(entries.some((e) => '_tag' in e && e._tag === 'squash')).toBe(false)
  })
})
