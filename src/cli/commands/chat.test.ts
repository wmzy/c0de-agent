import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import type { ChatOptions, ProviderContext } from '../../llm/index.js'
import type { Config } from '../../shared/types/config.js'
import type { ChatRequest, StreamChunk } from '../../shared/types/llm.js'
import { buildAgentDeps } from '../deps.js'
import { remotePermission, runChatCommand } from './chat.js'

let db: DB
beforeAll(async () => {
  db = await createTestDB()
})
afterAll(async () => {
  await db.close()
})
afterEach(async () => {
  await resetTestDB(db)
})

const config: Config = {
  providers: [{ name: 'demo', protocol: 'openai', apiKey: 'k', baseURL: 'https://demo/v1' }],
  defaultProvider: 'demo',
  defaultModel: 'demo-model',
  roleRouting: {},
  fallback: { enabled: false, maxRetries: 0, retryDelay: 0 },
  compaction: { enabled: false, threshold: 0.8, reserveTokens: 8000, keepRecentTokens: 4000 },
  tools: { enabled: ['*'], disabled: [] },
  plugins: { enabled: [] },
  mcpServers: [],
  slashCommands: { enabled: ['*'] },
  contextFiles: { enabled: true, extra: [] },
  magicKeywords: { enabled: true, ultrathink: true, orchestrate: true, workflow: true },
  lsp: { servers: {} },
  theme: 'system',
  toolMetrics: { enabled: true, threshold: 0.8, minSamples: 5 },
  security: { authEnabled: false, allowedOrigins: [] },
  websearch: { provider: 'auto' },
  agents: { subagentConcurrency: 3 },
  permission: { defaultMode: 'default' },
  usage: { monthlyBudgetUsd: 0 },
  update: { enabled: false, intervalMs: 3_600_000, initialDelayMs: 10_000 },
}

// chatStream 产出 StreamChunk；'text' 经 loop 转为 AgentEvent 'text_delta'
async function* mockStream(
  _ctx: ProviderContext,
  _req: ChatRequest,
  _opts: ChatOptions,
): AsyncGenerator<StreamChunk> {
  yield { _tag: 'text', text: 'answer' }
  yield { _tag: 'done' }
}

// ctx.waterLevel 由 dispatch 经 deps.resolvePermission 产出（与放行同源的
// 权限水位横幅，P1-1）；测试配置无 -y/--allow 且 defaultMode=default → 安全档文案。
const WATER_LEVEL =
  '只读工具自动放行，写/执行工具将被拒绝（非交互）。加 -y 全量放行或 --allow <工具> 定向放行'

describe('runChatCommand', () => {
  it('prints assistant text to stdout', async () => {
    const lines: string[] = []
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    await runChatCommand({
      args: { options: {}, positionals: ['hello'] },
      config,
      deps,
      waterLevel: WATER_LEVEL,
      cwd: process.cwd(),
      stdout: (s: string) => lines.push(s),
      stderr: () => {},
    })
    expect(lines.join('')).toContain('answer')
  })

  it('outputs json when format=json', async () => {
    const lines: string[] = []
    const errs: string[] = []
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    await runChatCommand({
      args: { options: { format: 'json' }, positionals: ['hello'] },
      config,
      deps,
      waterLevel: WATER_LEVEL,
      cwd: process.cwd(),
      stdout: (s: string) => lines.push(s),
      stderr: (s: string) => errs.push(s),
    })
    const parsed = JSON.parse(lines.join(''))
    expect(parsed.text).toBe('answer')
    // P2-5：一次性问答会话提示走 stderr，不污染 JSON stdout
    expect(errs.join('')).toContain('c0de sessions list')
  })

  it('errors when no message positional', async () => {
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    await expect(
      runChatCommand({
        args: { options: {}, positionals: [] },
        config,
        deps,
        waterLevel: WATER_LEVEL,
        cwd: process.cwd(),
        stdout: () => {},
        stderr: () => {},
      }),
    ).rejects.toThrow(/message/i)
  })

  describe('斜杠命令拦截（与 Web 端同语义）', () => {
    it('/help 本地执行：输出命令列表，不发给 LLM', async () => {
      const lines: string[] = []
      const errs: string[] = []
      const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
      await runChatCommand({
        args: { options: {}, positionals: ['/help'] },
        config,
        deps,
        waterLevel: WATER_LEVEL,
        cwd: process.cwd(),
        stdout: (s: string) => lines.push(s),
        stderr: (s: string) => errs.push(s),
      })
      expect(lines.join('')).toContain('可用命令')
      expect(lines.join('')).toContain('/model')
      // 未走 LLM：chatStream 产物 answer 不应出现
      expect(lines.join('')).not.toContain('answer')
      expect(errs.join('')).toBe('')
    })

    it('/config <key> 本地执行：输出配置值', async () => {
      const lines: string[] = []
      const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
      await runChatCommand({
        args: { options: {}, positionals: ['/config', 'defaultModel'] },
        config,
        deps,
        waterLevel: WATER_LEVEL,
        cwd: process.cwd(),
        stdout: (s: string) => lines.push(s),
      })
      expect(lines.join('')).toContain('demo-model')
    })

    it('/clear 缺 --yes：输出确认指引到 stderr，不发给 LLM', async () => {
      const lines: string[] = []
      const errs: string[] = []
      const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
      await runChatCommand({
        args: { options: {}, positionals: ['/clear'] },
        config,
        deps,
        waterLevel: WATER_LEVEL,
        cwd: process.cwd(),
        stdout: (s: string) => lines.push(s),
        stderr: (s: string) => errs.push(s),
      })
      expect(errs.join('')).toContain('--yes')
      expect(lines.join('')).not.toContain('answer')
    })

    it('未知斜杠命令：回退为普通消息发给 LLM', async () => {
      const lines: string[] = []
      const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
      await runChatCommand({
        args: { options: {}, positionals: ['/nope'] },
        config,
        deps,
        waterLevel: WATER_LEVEL,
        cwd: process.cwd(),
        stdout: (s: string) => lines.push(s),
      })
      expect(lines.join('')).toContain('answer')
    })

    it('/workflow list 展示用户级工作流（CLI 注入三级注册表）', async () => {
      const originalHome = process.env.HOME
      const tmpHome = await mkdtemp(join(tmpdir(), 'cli-wf-home-'))
      process.env.HOME = tmpHome
      try {
        await mkdir(join(tmpHome, '.c0de', 'workflows'), { recursive: true })
        await writeFile(
          join(tmpHome, '.c0de', 'workflows', 'cli-user-wf.js'),
          `export const meta = { name: 'cli-user-wf', description: 'user level for CLI' }\nexport default async function wf(ctx) { return { output: 'ok' } }`,
          'utf-8',
        )
        const lines: string[] = []
        const deps = await buildAgentDeps(config, {
          db,
          cwd: process.cwd(),
          chatStream: mockStream,
        })
        await runChatCommand({
          args: { options: {}, positionals: ['/workflow', 'list'] },
          config,
          deps,
          waterLevel: WATER_LEVEL,
          cwd: process.cwd(),
          stdout: (s: string) => lines.push(s),
          stderr: () => {},
        })
        // 此前 CLI 回退仅内置注册表，用户级工作流完全不可见
        expect(lines.join('')).toContain('cli-user-wf')
        expect(lines.join('')).toContain('(user)')
      } finally {
        if (originalHome === undefined) {
          delete process.env.HOME
        } else {
          process.env.HOME = originalHome
        }
        await rm(tmpHome, { recursive: true, force: true })
      }
    })
  })
})

describe('remotePermission（客户端模式：策略与横幅同源）', () => {
  it('-y → approve-all；--allow → 定向放行；缺省 → deny-all', () => {
    const full = remotePermission('full-auto', ['read'])
    expect(full.permission).toBe('approve-all')
    expect(full.waterLevel).toContain('全部放行')
    const targeted = remotePermission(undefined, ['read', 'grep'])
    expect(targeted.permission).toEqual({ allow: ['read', 'grep'] })
    expect(targeted.waterLevel).toContain('read、grep')
    const denied = remotePermission(undefined, [])
    expect(denied.permission).toBe('deny-all')
    expect(denied.waterLevel).toContain('将被拒绝')
  })
})
