import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import { createServerContext } from '../context.js'
import { createAgentRoute } from './agent.js'

type AgentRow = {
  name: string
  description: string
  mode: string
  source: string
  hasTools: boolean
}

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

async function setup() {
  const db = dbHandle
  const ctx = createServerContext({ db, llmRegistry: createRegistry() })
  const app = createAgentRoute(ctx)
  return { app, ctx }
}

describe('agent route', () => {
  it('GET / 返回所有 agent', async () => {
    const { app } = await setup()
    const res = await app.request('/', { method: 'GET' })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { agents: AgentRow[] }
    expect(data.agents.length).toBeGreaterThanOrEqual(6)
  })

  it('GET / 包含 primary 和 subagent', async () => {
    const { app } = await setup()
    const res = await app.request('/', { method: 'GET' })
    const data = (await res.json()) as { agents: AgentRow[] }
    const modes = data.agents.map((a) => a.mode)
    expect(modes).toContain('primary')
    expect(modes).toContain('subagent')
  })

  it('GET /active 返回指定父会话的子 agent（含模型/当前工具/耗时起点）', async () => {
    const { app, ctx } = await setup()
    ctx.agentManager.register({
      sessionId: 'child-1',
      parentSessionId: 'parent-1',
      agentType: 'coder',
      jobId: 'job-1',
      state: {
        config: { model: 'gpt-4o' },
        status: { _tag: 'running', currentTool: 'edit', turnCount: 1 },
        lastRunStartedAt: 1234,
        session: { id: 'child-1' },
      } as never,
      deps: {} as never,
    })
    const res = await app.request('/active?parentSessionId=parent-1')
    expect(res.status).toBe(200)
    const data = (await res.json()) as { active: unknown[] }
    expect(data.active).toEqual([
      {
        sessionId: 'child-1',
        agentType: 'coder',
        parentSessionId: 'parent-1',
        jobId: 'job-1',
        model: 'gpt-4o',
        startedAt: 1234,
        status: 'running',
        currentTool: 'edit',
      },
    ])
    const other = await app.request('/active?parentSessionId=other')
    expect(((await other.json()) as { active: unknown[] }).active).toEqual([])
  })

  it('GET / 每个 agent 有 name/description/mode/source', async () => {
    const { app } = await setup()
    const res = await app.request('/', { method: 'GET' })
    const data = (await res.json()) as { agents: AgentRow[] }
    for (const agent of data.agents) {
      expect(agent.name).toBeTruthy()
      expect(agent.description).toBeTruthy()
      expect(['subagent', 'primary', 'all']).toContain(agent.mode)
      expect(['builtin', 'user', 'project']).toContain(agent.source)
    }
  })
})
