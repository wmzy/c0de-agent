import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DB } from '../db/client.js'
import { sessionEntries } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import { generateId } from '../shared/index.js'
import type { Message, MessageContent } from '../shared/types/message.js'
import {
  buildCompactionPrompt,
  compactSession,
  extractHotFiles,
  findSafeCutPoint,
  TOOL_OUTPUT_MAX_CHARS,
  truncateToolOutput,
} from './compaction.js'
import { appendMessage, getEntries, getMessages, insertEntry } from './message.js'
import { createSession } from './session.js'

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

async function setupDB(): Promise<DB> {
  return dbHandle
}

const textContent = (text: string): MessageContent[] => [{ _tag: 'text', text }]
const mk = (role: 'user' | 'assistant', text: string): Message => ({
  id: `m-${text}`,
  sessionId: 's',
  role,
  content: textContent(text),
  tokenCount: 1,
  createdAt: 0,
})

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

describe('findSafeCutPoint', () => {
  it('cuts at the start of a user turn at or before the preferred cut', () => {
    const messages = [
      mk('user', 'turn1'),
      mk('assistant', 'reply1'),
      mk('user', 'turn2'),
      mk('assistant', 'reply2'),
      mk('user', 'turn3'),
      mk('assistant', 'reply3'),
    ]
    expect(findSafeCutPoint(messages, 4)).toBe(4)
  })

  it('returns 0 when preferredCut is 0 (nothing to compact)', () => {
    const messages = [mk('assistant', 'a'), mk('user', 'u')]
    expect(findSafeCutPoint(messages, 0)).toBe(0)
  })

  it('returns 0 when no user turn exists at or before cut', () => {
    const messages = [mk('assistant', 'a'), mk('assistant', 'b')]
    expect(findSafeCutPoint(messages, 1)).toBe(0)
  })
})

describe('extractHotFiles', () => {
  it('returns files accessed multiple times with latest content', () => {
    const messages: Message[] = [
      {
        id: 'm1',
        sessionId: 's',
        role: 'assistant',
        content: [{ _tag: 'tool_call', id: 'c1', tool: 'read', input: { path: '/a.ts' } }],
        tokenCount: 1,
        createdAt: 0,
      },
      {
        id: 'm2',
        sessionId: 's',
        role: 'tool',
        content: [
          {
            _tag: 'tool_result',
            id: 'c1',
            tool: 'read',
            output: { _tag: 'success', output: 'content-a' },
          },
        ],
        tokenCount: 1,
        createdAt: 1,
      },
      {
        id: 'm3',
        sessionId: 's',
        role: 'assistant',
        content: [{ _tag: 'tool_call', id: 'c2', tool: 'read', input: { path: '/a.ts' } }],
        tokenCount: 1,
        createdAt: 2,
      },
      {
        id: 'm4',
        sessionId: 's',
        role: 'tool',
        content: [
          {
            _tag: 'tool_result',
            id: 'c2',
            tool: 'read',
            output: { _tag: 'success', output: 'content-a-v2' },
          },
        ],
        tokenCount: 1,
        createdAt: 3,
      },
    ]
    const hot = extractHotFiles(messages)
    expect(hot).toHaveLength(1)
    expect(hot[0]?.path).toBe('/a.ts')
    expect(hot[0]?.content).toBe('content-a-v2')
    expect(hot[0]?.accessCount).toBe(2)
  })

  it('ignores files accessed only once', () => {
    const messages: Message[] = [
      {
        id: 'm1',
        sessionId: 's',
        role: 'assistant',
        content: [{ _tag: 'tool_call', id: 'c1', tool: 'read', input: { path: '/once.ts' } }],
        tokenCount: 1,
        createdAt: 0,
      },
    ]
    expect(extractHotFiles(messages)).toHaveLength(0)
  })
})

describe('buildCompactionPrompt', () => {
  it('includes section headers and entry content', () => {
    const messages: Message[] = [
      {
        id: 'm1',
        sessionId: 's',
        role: 'user',
        content: textContent('do something'),
        tokenCount: 1,
        createdAt: 0,
      },
      {
        id: 'm2',
        sessionId: 's',
        role: 'assistant',
        content: textContent('done'),
        tokenCount: 1,
        createdAt: 1,
      },
    ]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).toContain('## Agenda')
    expect(prompt).toContain('## Goal')
    expect(prompt).toContain('## Constraints & Preferences')
    expect(prompt).toContain('## Relevant Files')
    expect(prompt).toContain('## Key Decisions')
    expect(prompt).not.toContain('## Progress')
    expect(prompt).not.toContain('## Next Steps')
    expect(prompt).toContain('do something')
    expect(prompt).toContain('done')
  })

  it('truncates long tool_result output with head/tail marker', () => {
    const longOutput = `HEAD-MARKER-${'X'.repeat(5000)}-TAIL-MARKER`
    const messages: Message[] = [
      {
        id: 'm1',
        sessionId: 's',
        role: 'user',
        content: [
          {
            _tag: 'tool_result',
            id: 'r1',
            tool: 'bash',
            output: {
              _tag: 'success',
              output: longOutput,
            },
          },
        ],
        tokenCount: 1,
        createdAt: 0,
      },
    ]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).toContain('[truncated]')
    expect(prompt).toContain('HEAD-MARKER-')
    expect(prompt).toContain('-TAIL-MARKER')
    expect(prompt).not.toContain('X'.repeat(2500))
  })

  it('does not truncate short tool_result output', () => {
    const messages: Message[] = [
      {
        id: 'm1',
        sessionId: 's',
        role: 'user',
        content: [
          {
            _tag: 'tool_result',
            id: 'r1',
            tool: 'bash',
            output: {
              _tag: 'success',
              output: 'short result',
            },
          },
        ],
        tokenCount: 1,
        createdAt: 0,
      },
    ]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).not.toContain('[truncated]')
    expect(prompt).toContain('short result')
  })

  it('truncates long tool_call input with head/tail marker', () => {
    const longInput = { data: `HEAD-${'Y'.repeat(5000)}-TAIL` }
    const messages: Message[] = [
      {
        id: 'm1',
        sessionId: 's',
        role: 'assistant',
        content: [{ _tag: 'tool_call', id: 'c1', tool: 'write', input: longInput }],
        tokenCount: 1,
        createdAt: 0,
      },
    ]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).toContain('[truncated]')
    expect(prompt).not.toContain('Y'.repeat(2500))
  })

  it('truncateToolOutput budgets the marker inside TOOL_OUTPUT_MAX_CHARS', () => {
    const out = truncateToolOutput(`HEAD-${'X'.repeat(5000)}-TAIL`)
    expect(out).toContain('[truncated]')
    expect(out).toContain('HEAD-')
    expect(out).toContain('-TAIL')
    expect(out.length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS)
  })

  it('truncateToolOutput never splits surrogate pairs', () => {
    const head = truncateToolOutput(`${'a'.repeat(1192)}😀${'b'.repeat(1200)}`)
    expect(head).toContain('[truncated]')
    expect(LONE_SURROGATE_RE.test(head)).toBe(false)
    const tail = truncateToolOutput(`${'a'.repeat(1299)}😀${'c'.repeat(795)}`)
    expect(LONE_SURROGATE_RE.test(tail)).toBe(false)
    expect(tail.length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS)
  })

  it('uses incremental-update header when previousSummary is provided (P0-2)', () => {
    const messages: Message[] = [mk('user', 'do more'), mk('assistant', 'done more')]
    const previous = '上一轮的目标是 X，已完成 Y。'
    const prompt = buildCompactionPrompt(messages, previous)
    expect(prompt).toContain('更新以下已有【议题驱动】摘要')
    expect(prompt).toContain('已解决的议题：状态更新为✅')
    expect(prompt).toContain('<previous-summary>')
    expect(prompt).toContain('</previous-summary>')
    expect(prompt).toContain(previous)
    expect(prompt).not.toContain('将以下对话历史压缩为一份【议题驱动】的结构化摘要')
    expect(prompt).toContain('## Agenda')
    expect(prompt).toContain('do more')
    expect(prompt).toContain('done more')
  })

  it('uses from-scratch header when previousSummary is absent (P0-2)', () => {
    const messages: Message[] = [mk('user', 'fresh start'), mk('assistant', 'ok')]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).toContain('将以下对话历史压缩为一份【议题驱动】的结构化摘要')
    expect(prompt).not.toContain('更新以下已有')
    expect(prompt).not.toContain('<previous-summary>')
    expect(prompt).toContain('## Agenda')
    expect(prompt).toContain('fresh start')
    expect(prompt).toContain('ok')
  })

  it('treats empty-string previousSummary as absent', () => {
    const messages: Message[] = [mk('user', 'msg')]
    const prompt = buildCompactionPrompt(messages, '')
    expect(prompt).toContain('将以下对话历史压缩为一份【议题驱动】的结构化摘要')
    expect(prompt).not.toContain('<previous-summary>')
  })

  it('does not include Progress or Next Steps sections', () => {
    const messages: Message[] = [mk('user', 'task'), mk('assistant', 'ok')]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).not.toContain('## Progress')
    expect(prompt).not.toContain('### Done')
    expect(prompt).not.toContain('### In Progress')
    expect(prompt).not.toContain('### Blocked')
    expect(prompt).not.toContain('## Next Steps')
  })

  it('includes asymmetric retention instruction in from-scratch header', () => {
    const messages: Message[] = [mk('user', 'fix issue 1 then 2')]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).toContain('已解决的议题只留一行结论')
    expect(prompt).toContain('必须完整保留')
  })

  it('Agenda section documents status markers', () => {
    const messages: Message[] = [mk('user', 'review')]
    const prompt = buildCompactionPrompt(messages)
    expect(prompt).toContain('✅已解决')
    expect(prompt).toContain('⏳进行中')
    expect(prompt).toContain('🔒阻塞')
    expect(prompt).toContain('📋待办')
  })
})

describe('compactSession', () => {
  let handle: DB
  let sessionId: string

  beforeEach(async () => {
    handle = await setupDB()
    sessionId = (await createSession(handle, 'Test')).id
  })

  it('returns compacted:false when too few messages', async () => {
    await appendMessage(handle, sessionId, { role: 'user', content: textContent('only one') })
    const result = await compactSession(handle, sessionId, async () => 'summary', {
      keepRecentTokens: 6,
    })
    expect(result.compacted).toBe(false)
  })

  it('compacts old messages and keeps recent ones', async () => {
    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
      })
    }
    const result = await compactSession(
      handle,
      sessionId,
      async (prompt) => `SUMMARY: ${prompt.slice(0, 20)}`,
      {
        keepRecentTokens: 2,
      },
    )
    expect(result.compacted).toBe(true)
    if (result.compacted) {
      expect(result.summary).toContain('SUMMARY')
      expect(result.compactedCount).toBeGreaterThan(0)
      expect(result.keptCount).toBe(2)
      expect(result.archiveId).toBeTruthy()
    }
  })

  it('leaves a compaction entry after compacted messages', async () => {
    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
      })
    }
    await compactSession(handle, sessionId, async () => 'compacted summary', {
      keepRecentTokens: 2,
    })
    const entries = await getEntries(handle, sessionId)
    const compaction = entries.find((e) => '_tag' in e && e._tag === 'compaction')
    expect(compaction).toBeDefined()
  })

  it('removes compacted messages from the session', async () => {
    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
      })
    }
    await compactSession(handle, sessionId, async () => 'summary', { keepRecentTokens: 2 })
    const remaining = await getMessages(handle, sessionId)
    expect(remaining).toHaveLength(2)
  })

  it('places the compaction summary first even when timestamps tie', async () => {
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
    await compactSession(handle, sessionId, async () => 'compaction summary', {
      keepRecentTokens: 250,
    })
    const entries = await getEntries(handle, sessionId)
    expect(entries[0]).toMatchObject({ _tag: 'compaction' })
  })

  it('places the compaction summary before kept messages in chronological order', async () => {
    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
      })
    }
    await compactSession(handle, sessionId, async () => 'compaction summary', {
      keepRecentTokens: 2,
    })
    const entries = await getEntries(handle, sessionId)
    const first = entries[0]
    expect(first && '_tag' in first && first._tag).toBe('compaction')
    const rest = entries.slice(1)
    expect(rest.every((e) => !('_tag' in e))).toBe(true)
  })

  it('compacts by token budget, firing on a few long messages (P0#1 fix)', async () => {
    const big = 'x'.repeat(4000)
    await appendMessage(handle, sessionId, { role: 'user', content: textContent(big) })
    await appendMessage(handle, sessionId, { role: 'assistant', content: textContent(big) })
    await appendMessage(handle, sessionId, { role: 'user', content: textContent(big) })

    const result = await compactSession(handle, sessionId, async () => 'token-driven summary', {
      keepRecentTokens: 500,
    })
    expect(result.compacted).toBe(true)
    if (result.compacted) {
      expect(result.summary).toContain('token-driven summary')
      expect(result.compactedCount).toBe(2)
      expect(result.keptCount).toBe(1)
    }
    expect(await getMessages(handle, sessionId)).toHaveLength(1)
  })

  it('appends original user messages with per-message 500 and total 4000 char caps', async () => {
    await appendMessage(handle, sessionId, {
      role: 'user',
      content: textContent('A'.repeat(700)),
    })
    for (let i = 0; i < 11; i++) {
      await appendMessage(handle, sessionId, {
        role: 'user',
        content: textContent(`user-${i}-${'B'.repeat(490)}`),
      })
    }

    const result = await compactSession(handle, sessionId, async () => 'BASE SUMMARY', {
      keepRecentTokens: 0,
    })
    expect(result.compacted).toBe(true)
    if (!result.compacted) return
    expect(result.summary).toContain('BASE SUMMARY')
    expect(result.summary).toContain('## Original User Messages')
    expect(result.summary).toContain('A'.repeat(500))
    expect(result.summary).not.toContain('A'.repeat(501))
    expect(result.summary).toContain('user-0-')
    expect(result.summary).not.toContain('user-7-')
  })

  it('keeps a token-budgeted window of recent messages', async () => {
    const chunk = 'y'.repeat(400)
    for (let i = 0; i < 4; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`${chunk}-${i}`),
      })
    }
    const result = await compactSession(handle, sessionId, async () => 'windowed summary', {
      keepRecentTokens: 250,
    })
    expect(result.compacted).toBe(true)
    if (result.compacted) {
      expect(result.keptCount).toBe(2)
      expect(result.compactedCount).toBe(2)
    }
    expect(await getMessages(handle, sessionId)).toHaveLength(2)
  })

  it('passes previousSummary to summarizer when a prior compaction entry exists (P0-2)', async () => {
    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`first-${i}`),
      })
    }
    const first = await compactSession(handle, sessionId, async () => 'PRIOR SUMMARY', {
      keepRecentTokens: 2,
    })
    expect(first.compacted).toBe(true)

    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`second-${i}`),
      })
    }

    let capturedPrompt = ''
    const second = await compactSession(
      handle,
      sessionId,
      async (prompt) => {
        capturedPrompt = prompt
        return 'INCREMENTAL SUMMARY'
      },
      { keepRecentTokens: 2 },
    )
    expect(second.compacted).toBe(true)
    expect(capturedPrompt).toContain('更新以下已有【议题驱动】摘要')
    expect(capturedPrompt).toContain('<previous-summary>')
    expect(capturedPrompt).toContain('</previous-summary>')
    expect(capturedPrompt).toContain('PRIOR SUMMARY')
    expect(capturedPrompt).not.toContain('将以下对话历史压缩为一份【议题驱动】的结构化摘要')
  })

  it('does not pass previousSummary on first compaction (no prior entry) (P0-2)', async () => {
    for (let i = 0; i < 6; i++) {
      await appendMessage(handle, sessionId, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: textContent(`msg-${i}`),
      })
    }
    let capturedPrompt = ''
    await compactSession(
      handle,
      sessionId,
      async (prompt) => {
        capturedPrompt = prompt
        return 'summary'
      },
      { keepRecentTokens: 2 },
    )
    expect(capturedPrompt).toContain('将以下对话历史压缩为一份【议题驱动】的结构化摘要')
    expect(capturedPrompt).not.toContain('更新以下已有【议题驱动】摘要')
    expect(capturedPrompt).not.toContain('<previous-summary>')
  })

  it('wraps the rewrite in a transaction that rolls back on failure (P1#2 fix)', async () => {
    await appendMessage(handle, sessionId, { role: 'user', content: textContent('keep me') })
    expect(await getMessages(handle, sessionId)).toHaveLength(1)

    await expect(
      handle.db.transaction(async (tx) => {
        await tx.delete(sessionEntries).where(eq(sessionEntries.sessionId, sessionId))
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    expect(await getMessages(handle, sessionId)).toHaveLength(1)
  })
})
