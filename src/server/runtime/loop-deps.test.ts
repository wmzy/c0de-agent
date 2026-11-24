import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildAgentDeps } from '../../cli/deps.js'
import { DEFAULT_CONFIG } from '../../core/config.js'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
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
})
