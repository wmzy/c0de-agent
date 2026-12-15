import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildAgentDeps } from '../../cli/deps.js'
import type { Config } from '../../core/config.js'
import { DEFAULT_CONFIG } from '../../core/config.js'
import type { LoopDeps } from '../../core/loop.js'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import type { SharpshooterBackend } from '../../memory/backend.js'
import { fromDirectory, trustProject } from '../../project/index.js'
import { autoAllowChecker } from '../../tools/permission.js'
import { createServerContext } from '../context.js'
import { buildLoopDeps } from './loop-deps.js'

let db: DB
let cwd: string
let prevConfigDir: string | undefined

beforeAll(async () => {
  db = await createTestDB()
  cwd = mkdtempSync(join(tmpdir(), 'c0de-loop-deps-'))
  // 隔离全局配置：防止用户 ~/.c0de 的 providers/plugins/mcp 泄漏进 CLI 组装。
  prevConfigDir = process.env.C0DE_CONFIG_DIR
  process.env.C0DE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'c0de-loop-deps-cfg-'))
})
afterAll(async () => {
  await db.close()
  if (prevConfigDir === undefined) delete process.env.C0DE_CONFIG_DIR
  else process.env.C0DE_CONFIG_DIR = prevConfigDir
  rmSync(cwd, { recursive: true, force: true })
})
afterEach(async () => {
  await resetTestDB(db)
})

/** 通道差异（有意为之，不是漂移）：Web 宿主独占的桥接/注册表能力。 */
const WEB_HOST_ONLY = ['agentRegistry', 'registerChildRun', 'steerAgent']

describe('buildLoopDeps — 通道能力对齐', () => {
  it('与 CLI buildAgentDeps 的能力字段集一致（差异仅限 Web 宿主专属项）', async () => {
    const ctx = createServerContext({ db, llmRegistry: createRegistry(), cwd })
    const serverDeps = await buildLoopDeps(ctx, {
      cwd,
      llmRegistry: ctx.llmRegistry,
      config: DEFAULT_CONFIG,
      permission: autoAllowChecker,
    })
    const cliDeps = await buildAgentDeps(DEFAULT_CONFIG, { db, cwd })

    const serverKeys = new Set(Object.keys(serverDeps))
    const cliKeys = new Set(Object.keys(cliDeps))
    const serverOnly = [...serverKeys].filter((k) => !cliKeys.has(k)).sort()
    const cliOnly = [...cliKeys].filter((k) => !serverKeys.has(k)).sort()

    // 新增能力时两个组装点必须同步：任一侧漏接都会在这里暴露（漏接 = 该通道
    // 静默 no-op）。CLI 专属差异（预算动作 budgetAbort）只在启用预算时出现。
    expect(serverOnly).toEqual(WEB_HOST_ONLY)
    expect(cliOnly).toEqual([])
  })

  it('公共能力字段齐全（防止两侧同时漏掉某个字段）', async () => {
    const ctx = createServerContext({ db, llmRegistry: createRegistry(), cwd })
    const deps = await buildLoopDeps(ctx, {
      cwd,
      llmRegistry: ctx.llmRegistry,
      config: DEFAULT_CONFIG,
      permission: autoAllowChecker,
    })
    for (const key of [
      'db',
      'llmRegistry',
      'toolRegistry',
      'urlRegistry',
      'hookRunner',
      'permission',
      'config',
      'cwd',
      'skills',
      'debugSpawn',
    ]) {
      expect(deps).toHaveProperty(key)
    }
  })

  it('启用全部条件输入后仍对齐：条件字段两侧齐备，差异仅 Web 宿主专属项 + 预算变体', async () => {
    const enabledCwd = mkdtempSync(join(tmpdir(), 'c0de-loop-deps-on-'))
    try {
      // 项目流规则：需「项目当前可信」才参与发现（与提示词覆写/插件同 fail-closed 口径）。
      const rulesDir = join(enabledCwd, '.c0de', 'rules')
      mkdirSync(rulesDir, { recursive: true })
      writeFileSync(join(rulesDir, 'no-todo.md'), '---\ncondition: "TODO"\n---\n不要留 TODO')
      const project = await fromDirectory(db, enabledCwd)
      await trustProject(db, project.id)

      const config: Config = {
        ...DEFAULT_CONFIG,
        usage: { ...DEFAULT_CONFIG.usage, budgetAction: 'pause' },
        memory: {
          backend: 'sharpshooter',
          sharpshooter: {
            intervalMinutes: 5,
            minPromptLength: 16,
            injectionTokenLimit: 15000,
            maxFileLines: 120,
          },
        },
      }
      const chatStream = vi.fn() as unknown as LoopDeps['chatStream']
      const ctx = createServerContext({ db, llmRegistry: createRegistry(), cwd: enabledCwd })
      // 记忆后端：生产路径由 buildServerContext 注入，测试工厂无参可传。
      ctx.memoryBackend = { loadContext: async () => null } as unknown as SharpshooterBackend

      const serverDeps = await buildLoopDeps(ctx, {
        cwd: enabledCwd,
        llmRegistry: ctx.llmRegistry,
        config,
        permission: autoAllowChecker,
        chatStream,
      })
      const cliDeps = await buildAgentDeps(config, { db, cwd: enabledCwd, chatStream })

      const serverKeys = new Set(Object.keys(serverDeps))
      const cliKeys = new Set(Object.keys(cliDeps))
      const serverOnly = [...serverKeys].filter((k) => !cliKeys.has(k)).sort()
      const cliOnly = [...cliKeys].filter((k) => !serverKeys.has(k)).sort()

      // 预算门禁两侧同口径、动作变体不同：server = budgetPause（可恢复），CLI = budgetAbort。
      expect(serverOnly).toEqual([...WEB_HOST_ONLY, 'budgetPause'].sort())
      expect(cliOnly).toEqual(['budgetAbort'])

      // 条件字段在无输入时两侧都不出现（旧用例只覆盖该状态），启用后必须两侧齐备
      // ——任一侧漏注入（如删掉 streamRuleChecker/loadMemoryContext 的 spread）在这里暴露。
      for (const key of ['streamRuleChecker', 'chatStream', 'loadMemoryContext'] as const) {
        expect(serverDeps).toHaveProperty(key)
        expect(cliDeps).toHaveProperty(key)
      }
      expect(serverDeps.chatStream).toBe(chatStream)
      expect(cliDeps.chatStream).toBe(chatStream)
      expect(typeof serverDeps.streamRuleChecker?.checkTextDelta).toBe('function')
      expect(typeof cliDeps.streamRuleChecker?.checkTextDelta).toBe('function')
      // 预算变体互斥：CLI 无 budgetPause，server 无 budgetAbort。
      expect(cliDeps.budgetPause).toBeUndefined()
      expect(serverDeps.budgetAbort).toBeUndefined()
    } finally {
      rmSync(enabledCwd, { recursive: true, force: true })
    }
  })
})
