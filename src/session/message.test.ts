import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DB } from '../db/client.js'
import { sessionEntries } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import { generateId } from '../shared/index.js'
import type { MessageContent } from '../shared/types/message.js'
import { appendMessage, getMessageCount, getMessages, insertEntry } from './message.js'
import { createSession } from './session.js'
import { estimateMessageTokens } from './token.js'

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

describe('message operations', () => {
  let handle: DB
  let sessionId: string

  beforeEach(async () => {
    handle = await setupDB()
    const session = await createSession(handle, 'Test')
    sessionId = session.id
  })

  it('appends a message and returns it with generated id/timestamp', async () => {
    const msg = await appendMessage(handle, sessionId, {
      role: 'user',
      content: textContent('Hello'),
    })
    expect(msg.id).toBeTruthy()
    expect(msg.sessionId).toBe(sessionId)
    expect(msg.role).toBe('user')
    expect(msg.content).toEqual(textContent('Hello'))
    expect(msg.tokenCount).toBeGreaterThan(0)
    expect(msg.createdAt).toBeGreaterThan(0)
  })

  it('preserves explicit tokenCount when provided', async () => {
    const msg = await appendMessage(handle, sessionId, {
      role: 'user',
      content: textContent('Hi'),
      tokenCount: 42,
    })
    expect(msg.tokenCount).toBe(42)
  })

  it('stores tool_call and tool_result content parts', async () => {
    const content: MessageContent[] = [
      { _tag: 'tool_call', id: 'call-1', tool: 'read', input: { path: '/a.ts' } },
    ]
    const msg = await appendMessage(handle, sessionId, { role: 'assistant', content })
    expect(msg.content[0]?._tag).toBe('tool_call')
  })

  it('retrieves messages in insertion order', async () => {
    await appendMessage(handle, sessionId, { role: 'user', content: textContent('first') })
    await appendMessage(handle, sessionId, { role: 'assistant', content: textContent('second') })
    const messages = await getMessages(handle, sessionId)
    expect(messages).toHaveLength(2)
    expect(messages[0]?.content[0]).toMatchObject({ text: 'first' })
    expect(messages[1]?.content[0]).toMatchObject({ text: 'second' })
  })

  it('appends with a strictly increasing timestamp inside the session', async () => {
    // 会话内已有条目的时间戳可能晚于当前时刻（跨机导入、时钟偏移、快照恢复）：
    // 后续 append 若直接用 DB now()，新消息会排到已有消息之前——时间线顺序错乱，
    // LLM 上下文里「新问题」出现在「旧回复」之前。
    const future = Date.now() + 60_000
    await insertEntry(handle, {
      id: generateId(),
      sessionId,
      tag: 'message',
      role: 'user',
      content: textContent('imported-later'),
      tokenCount: 1,
      createdAt: new Date(future),
    })

    const appended = await appendMessage(handle, sessionId, {
      role: 'assistant',
      content: textContent('new-reply'),
    })

    expect(appended.createdAt).toBeGreaterThan(future)
    const messages = await getMessages(handle, sessionId)
    expect(messages.map((m) => (m.content[0] as { text: string }).text)).toEqual([
      'imported-later',
      'new-reply',
    ])
  })

  it('counts messages', async () => {
    await appendMessage(handle, sessionId, { role: 'user', content: textContent('a') })
    await appendMessage(handle, sessionId, { role: 'user', content: textContent('b') })
    expect(await getMessageCount(handle, sessionId)).toBe(2)
  })

  it('respects limit and offset', async () => {
    for (let i = 0; i < 5; i++) {
      await appendMessage(handle, sessionId, { role: 'user', content: textContent(`msg-${i}`) })
    }
    const page = await getMessages(handle, sessionId, { limit: 2, offset: 1 })
    expect(page).toHaveLength(2)
    expect(page[0]?.content[0]).toMatchObject({ text: 'msg-1' })
  })
})

describe('畸形条目解码（旧版本/导入/手改库的形状漂移）', () => {
  it('content 非数组 / role 非法 → 降级为占位文本而不是让会话加载 500', async () => {
    const handle = dbHandle
    const session = await createSession(handle, 'malformed')
    await handle.db.insert(sessionEntries).values({
      sessionId: session.id,
      tag: 'message',
      role: 'bogus-role',
      // jsonb：写入非法形状（字符串而非 parts 数组）
      content: 'not-an-array' as never,
      tokenCount: 0,
    })
    const messages = await getMessages(handle, session.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.role).toBe('assistant')
    expect(messages[0]?.content).toEqual([
      { _tag: 'text', text: '[malformed message content omitted]' },
    ])
  })

  it('部分 part 非法 → 只保留合法 part', async () => {
    const handle = dbHandle
    const session = await createSession(handle, 'mixed')
    await handle.db.insert(sessionEntries).values({
      sessionId: session.id,
      tag: 'message',
      role: 'user',
      content: [
        { _tag: 'text', text: 'ok' },
        { nope: true },
        { _tag: 'unknown-tag', text: 'x' },
      ] as never,
      tokenCount: 0,
    })
    const messages = await getMessages(handle, session.id)
    expect(messages[0]?.content).toEqual([{ _tag: 'text', text: 'ok' }])
  })

  it('_tag 合法但字段形状违规的分片 → 丢弃（此前放行，续聊在 estimateTokens(123) 处 TypeError）', async () => {
    const handle = dbHandle
    const session = await createSession(handle, 'shape-drift')
    await handle.db.insert(sessionEntries).values({
      sessionId: session.id,
      tag: 'message',
      role: 'assistant',
      content: [
        { _tag: 'text' },
        { _tag: 'text', text: 123 },
        { _tag: 'tool_call', tool: 'bash', input: { cmd: 'ls' } },
        { _tag: 'tool_result', id: 'c1', tool: 'bash', output: 'not-an-object' },
        { _tag: 'text', text: 'ok' },
      ] as never,
      tokenCount: 0,
    })
    const messages = await getMessages(handle, session.id)
    expect(messages[0]?.content).toEqual([{ _tag: 'text', text: 'ok' }])
    // token 估算走的就是解码结果：不再因非字符串 text 抛错。
    expect(estimateMessageTokens(messages[0]?.content ?? [])).toBeGreaterThan(0)
  })
})
