import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import type { Registry } from '../../llm/registry.js'
import { listSessions } from '../../session/index.js'
import { getMessages } from '../../session/message.js'
import { createSession } from '../../session/session.js'
import type { AgentEvent } from '../../shared/types/agent.js'
import type { StreamChunk } from '../../shared/types/llm.js'
import type { MessageContent } from '../../shared/types/message.js'
import { createDefaultRegistry } from '../../tools/index.js'
import { autoAllowChecker } from '../../tools/permission.js'
import { createAgent, runAgent } from '../agent.js'
import { DEFAULT_CONFIG } from '../config.js'
import type { LoopDeps } from '../loop.js'
import { BUILTIN_AGENTS, createAgentRegistry } from './index.js'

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

function mockMultiAgentStream(): (() => AsyncGenerator<StreamChunk>) | undefined {
  let call = 0
  return () => {
    const n = call++
    async function* gen() {
      if (n === 0) {
        yield { _tag: 'tool_call_start', id: 'tc1', name: 'task' } as const
        yield {
          _tag: 'tool_call_end',
          id: 'tc1',
          argumentsFinal: JSON.stringify({
            subagent_type: 'researcher',
            prompt: 'find auth files',
            description: 'auth scout',
          }),
        } as const
        yield { _tag: 'done' } as const
      } else if (n === 1) {
        yield { _tag: 'tool_call_start', id: 'yc1', name: 'yield' } as const
        yield {
          _tag: 'tool_call_end',
          id: 'yc1',
          argumentsFinal: JSON.stringify({ data: { files: ['src/auth.ts', 'src/session.ts'] } }),
        } as const
        yield { _tag: 'done' } as const
      } else {
        yield { _tag: 'text', text: 'Research complete.' } as const
        yield { _tag: 'done' } as const
      }
    }
    return gen()
  }
}

function mockSchemaValidatedStream(): (() => AsyncGenerator<StreamChunk>) | undefined {
  let call = 0
  return () => {
    const n = call++
    async function* gen() {
      if (n === 0) {
        yield { _tag: 'tool_call_start', id: 'tc1', name: 'task' } as const
        yield {
          _tag: 'tool_call_end',
          id: 'tc1',
          argumentsFinal: JSON.stringify({
            subagent_type: 'schema-agent',
            prompt: 'report touched files',
            description: 'schema scout',
          }),
        } as const
        yield { _tag: 'done' } as const
      } else if (n === 1) {
        yield { _tag: 'tool_call_start', id: 'y1', name: 'yield' } as const
        yield {
          _tag: 'tool_call_end',
          id: 'y1',
          argumentsFinal: JSON.stringify({ data: { wrong: true } }),
        } as const
        yield { _tag: 'done' } as const
      } else if (n === 2) {
        yield { _tag: 'tool_call_start', id: 'y2', name: 'yield' } as const
        yield {
          _tag: 'tool_call_end',
          id: 'y2',
          argumentsFinal: JSON.stringify({ data: { files: ['src/a.ts'] } }),
        } as const
        yield { _tag: 'done' } as const
      } else if (n === 3) {
        yield { _tag: 'text', text: 'child done' } as const
        yield { _tag: 'done' } as const
      } else {
        yield { _tag: 'text', text: 'Parent complete.' } as const
        yield { _tag: 'done' } as const
      }
    }
    return gen()
  }
}

describe('multi-agent integration', () => {
  it('主 agent 派发 researcher 子 agent，子 agent yield 结构化结果回传父', async () => {
    const db = dbHandle

    const agentRegistry = createAgentRegistry()
    for (const def of BUILTIN_AGENTS) agentRegistry.register(def)

    const deps: LoopDeps = {
      db,
      llmRegistry: {} as Registry,
      toolRegistry: createDefaultRegistry(),
      permission: autoAllowChecker,
      config: DEFAULT_CONFIG,
      cwd: '/tmp',
      agentRegistry,
      chatStream: mockMultiAgentStream() as unknown as LoopDeps['chatStream'],
    }

    const parentSession = await createSession(db, 'integration test')
    const state = await createAgent(
      parentSession,
      { provider: 'mock', model: 'mock', tools: ['task'], plugins: [] },
      deps,
    )

    const events: AgentEvent[] = []
    for await (const ev of runAgent(state, [{ _tag: 'text', text: 'research auth' }], deps)) {
      events.push(ev)
    }

    const taskStart = events.find((e) => e._tag === 'tool_call_start' && e.tool === 'task')
    expect(taskStart).toBeTruthy()

    const subStart = events.find((e) => e._tag === 'subagent_start' && e.agentType === 'researcher')
    const subEnd = events.find((e) => e._tag === 'subagent_end' && e.agentType === 'researcher')
    expect(subStart).toBeTruthy()
    expect(subEnd).toBeTruthy()
    if (subEnd && subEnd._tag === 'subagent_end') expect(subEnd.success).toBe(true)

    const taskEnd = events.find((e) => e._tag === 'tool_call_end' && e.id === 'tc1')
    expect(taskEnd).toBeTruthy()
    if (taskEnd && taskEnd._tag === 'tool_call_end') {
      expect(taskEnd.result._tag).toBe('success')
      if (taskEnd.result._tag === 'success') {
        expect(taskEnd.result.metadata?.data).toEqual({
          files: ['src/auth.ts', 'src/session.ts'],
        })
      }
    }

    const all = await listSessions(db)
    const child = all.find((s) => s.agentType === 'researcher')
    expect(child).toBeTruthy()
    expect(child?.id).not.toBe(parentSession.id)
  })

  it('未注册 agentType 时 task 工具返回 error（e2e）', async () => {
    const db = dbHandle

    const deps: LoopDeps = {
      db,
      llmRegistry: {} as Registry,
      toolRegistry: createDefaultRegistry(),
      permission: autoAllowChecker,
      config: DEFAULT_CONFIG,
      cwd: '/tmp',
      agentRegistry: createAgentRegistry(),
      chatStream: mockMultiAgentStream() as unknown as LoopDeps['chatStream'],
    }

    const parentSession = await createSession(db, 'error test')
    const state = await createAgent(
      parentSession,
      { provider: 'mock', model: 'mock', tools: ['task'], plugins: [] },
      deps,
    )

    const events: AgentEvent[] = []
    for await (const ev of runAgent(state, [{ _tag: 'text', text: 'x' }], deps)) {
      events.push(ev)
    }

    const taskEnd = events.find((e) => e._tag === 'tool_call_end' && e.id === 'tc1')
    expect(taskEnd).toBeTruthy()
    if (taskEnd && taskEnd._tag === 'tool_call_end') {
      expect(taskEnd.result._tag).toBe('error')
      if (taskEnd.result._tag === 'error') {
        expect(taskEnd.result.error).toMatch(/Unknown agent type/i)
      }
    }
  })

  it('outputSchema 校验拒绝非法 yield，子 agent 修正后重试成功', async () => {
    const db = dbHandle

    const agentRegistry = createAgentRegistry()
    agentRegistry.register({
      name: 'schema-agent',
      description: 'test agent with outputSchema',
      systemPrompt: 'Return your result via yield.',
      tools: [],
      mode: 'subagent',
      source: 'builtin',
      outputSchema: {
        type: 'object',
        properties: { files: { type: 'array', items: { type: 'string' } } },
        required: ['files'],
      },
    })

    const deps: LoopDeps = {
      db,
      llmRegistry: {} as Registry,
      toolRegistry: createDefaultRegistry(),
      permission: autoAllowChecker,
      config: DEFAULT_CONFIG,
      cwd: '/tmp',
      agentRegistry,
      chatStream: mockSchemaValidatedStream() as unknown as LoopDeps['chatStream'],
    }

    const parentSession = await createSession(db, 'schema test')
    const state = await createAgent(
      parentSession,
      { provider: 'mock', model: 'mock', tools: ['task'], plugins: [] },
      deps,
    )
    const events: AgentEvent[] = []
    for await (const ev of runAgent(state, [{ _tag: 'text', text: 'report' }], deps)) {
      events.push(ev)
    }

    const taskEnd = events.find((e) => e._tag === 'tool_call_end' && e.id === 'tc1')
    expect(taskEnd).toBeTruthy()
    if (taskEnd && taskEnd._tag === 'tool_call_end') {
      expect(taskEnd.result._tag).toBe('success')
      if (taskEnd.result._tag === 'success') {
        expect(taskEnd.result.metadata?.data).toEqual({ files: ['src/a.ts'] })
      }
    }

    const child = (await listSessions(db)).find((s) => s.agentType === 'schema-agent')
    expect(child).toBeTruthy()
    if (child) {
      const msgs = await getMessages(db, child.id)
      const yieldResults = msgs
        .flatMap((m) => m.content)
        .filter(
          (p): p is Extract<MessageContent, { _tag: 'tool_result' }> => p._tag === 'tool_result',
        )
        .filter((p) => p.tool === 'yield')
      const invalid = yieldResults.find(
        (p) =>
          p.output._tag === 'error' &&
          (p.output.error.includes('outputSchema') ||
            p.output.error.includes('Invalid input for "yield"')),
      )
      expect(invalid).toBeTruthy()
      expect(
        yieldResults.some(
          (p) => p.output._tag === 'success' && p.output.output === 'Result submitted.',
        ),
      ).toBe(true)
    }
  })
})
