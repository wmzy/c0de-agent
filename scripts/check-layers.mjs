#!/usr/bin/env node
// src/ 分层依赖检查（DEVELOPMENT.md「目录导览」的机械化版本）。
//
// 现状是「文档写了分层、依赖图里有环」。这个脚本不假装已经重构完，只做两件事：
//  1. 对本来就干净的层执行硬规则：shared 只依赖自己；db/llm 只依赖自己 + shared；
//     web 只依赖自己 + 同构 shared 模块（且不得间接引入 node 内置模块）。
//  2. 其余跨层边冻结为存量债务清单（LEGACY_EDGES）：新增任何一条就失败。
//     重构消掉一条时从清单删除即可（删了没坏事：脚本只校验「不在清单就不许有」）。
//
// 运行：node scripts/check-layers.mjs（CI 的 Lint 之后一步）。
// 仅统计非测试源码；测试文件允许跨层 import。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'

const SRC = resolve(process.cwd(), 'src')
const LAYERS = readdirSync(SRC).filter((d) => statSync(join(SRC, d)).isDirectory())

/** 存量跨层依赖（当前图快照）。禁止新增；重构收敛后从清单删除对应行。 */
const LEGACY_EDGES = new Set([
  'advisor->core',
  'advisor->llm',
  'advisor->memory',
  'advisor->shared',
  'cli->advisor',
  'cli->core',
  'cli->dap',
  'cli->db',
  'cli->memory',
  'cli->plugins',
  'cli->project',
  'cli->server',
  'cli->session',
  'cli->shared',
  'cli->stream-rules',
  'cli->tools',
  'cli->update',
  'core->db',
  'core->kanban',
  'core->llm',
  'core->mcp',
  'core->plugins',
  'core->project',
  'core->session',
  'core->shared',
  'core->tools',
  'dap->shared',
  'kanban->db',
  'kanban->session',
  'kanban->shared',
  'llm->shared',
  'lsp->core',
  'lsp->shared',
  'mcp->shared',
  'mcp->tools',
  'memory->core',
  'memory->llm',
  'memory->shared',
  'plugins->core',
  'plugins->llm',
  'plugins->shared',
  'plugins->tools',
  'project->core',
  'project->db',
  'project->kanban',
  'project->session',
  'project->shared',
  'server->advisor',
  'server->core',
  'server->dap',
  'server->db',
  'server->kanban',
  'server->llm',
  'server->memory',
  'server->mcp',
  'server->plugins',
  'server->project',
  'server->session',
  'server->shared',
  'server->stream-rules',
  'server->tools',
  'server->update',
  'session->db',
  'session->llm',
  'session->plugins',
  'session->project',
  'session->shared',
  'stream-rules->core',
  'tools->core',
  'tools->dap',
  'tools->db',
  'tools->lsp',
  'tools->memory',
  'tools->session',
  'tools->shared',
  'update->core',
  'update->db',
  'update->session',
  'update->shared',
  'web->shared',
])

/** 只允许依赖自己（+ shared）的层。 */
const CLOSED_LAYERS = {
  shared: new Set(['shared']),
  db: new Set(['db', 'shared']),
  llm: new Set(['llm', 'shared']),
  web: new Set(['web', 'shared']),
}

/** node 内置模块判定用运行时的 builtinModules（手工清单会漏 timers/vm/async_hooks
 *  这类无 `node:` 前缀也可写的模块）；子路径（fs/promises、timers/promises）按首段判。 */
const NODE_BUILTINS = new Set(builtinModules)

function isNodeBuiltin(spec) {
  if (spec.startsWith('node:')) return true
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(spec.split('/')[0])
}

/** 收集 src/ 下非测试源码。 */
function collectSourceFiles() {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'fixtures') continue
        walk(full)
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(full)
      }
    }
  }
  walk(SRC)
  return out
}

const STATIC_IMPORT_RE = /(?:import|export)\s+(type\s+)?[^'"]{0,400}?\bfrom\s*['"]([^'"]+)['"]/g
const DYNAMIC_IMPORT_RE = /import\(\s*['"]([^'"]+)['"]\s*\)/g
/** 副作用导入 `import './x.js'` / `import 'pkg'`（无 from 子句）。 */
const SIDE_EFFECT_IMPORT_RE = /^\s*import\s+['"]([^'"]+)['"]/gm

/** 把源码里的相对说明符映射到磁盘文件：`.js`/`.mjs` 后缀按 TS 实现文件解析
 *  （仓库约定 `.tsx` 也以 `.js` 导入，`./Foo.js` → Foo.ts | Foo.tsx），无后缀按
 *  扩展名补全。解析不到返回 null。 */
function resolveFile(target) {
  const base = target.replace(/\.(js|mjs)$/, '')
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.d.ts`]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand
  }
  return null
}

/** 解析一个 import 说明符到 src 内文件；解析不到（外部包/内置模块）返回 null。 */
function resolveInternal(fromFile, spec) {
  if (spec.startsWith('.')) return resolveFile(resolve(dirname(fromFile), spec))
  if (spec.startsWith('@/')) return resolve(SRC, 'web', spec.slice(2))
  if (spec.startsWith('@shared/')) {
    return resolveFile(resolve(SRC, 'shared', spec.slice('@shared/'.length)))
  }
  return null
}

function layerOf(file) {
  const rel = relative(SRC, file)
  if (rel.startsWith('..')) return null
  const top = rel.split(sep)[0]
  return LAYERS.includes(top) ? top : null
}

function collectImports(file) {
  const text = readFileSync(file, 'utf8')
  const imports = []
  for (const m of text.matchAll(STATIC_IMPORT_RE)) {
    imports.push({ spec: m[2], typeOnly: Boolean(m[1]) })
  }
  for (const m of text.matchAll(DYNAMIC_IMPORT_RE)) {
    imports.push({ spec: m[1], typeOnly: false })
  }
  for (const m of text.matchAll(SIDE_EFFECT_IMPORT_RE)) {
    imports.push({ spec: m[1], typeOnly: false })
  }
  return imports
}

const files = collectSourceFiles()
const errors = []
const edges = new Set()
const importsByFile = new Map()
for (const file of files) {
  const imports = collectImports(file)
  importsByFile.set(file, imports)
  const from = layerOf(file)
  if (!from) continue
  for (const { spec } of imports) {
    const target = resolveInternal(file, spec)
    // 相对导入解析不到 = 本脚本的盲区（tsc 会拦静态导入，但动态 import 的
    // 字符串与别名仍可能漏）：显式报错，不让跨层边静默消失。
    if (!target && spec.startsWith('.')) {
      errors.push(`${relative(process.cwd(), file)}: 无法解析的相对导入 "${spec}"`)
      continue
    }
    const to = target ? layerOf(target) : null
    if (!to || to === from) continue
    edges.add(`${from}->${to}`)
    const rule = CLOSED_LAYERS[from]
    if (rule && !rule.has(to)) {
      errors.push(
        `${relative(process.cwd(), file)}: ${from} 层不得依赖 ${to} 层（import "${spec}"）`,
      )
    }
    if (!LEGACY_EDGES.has(`${from}->${to}`) && !rule?.has(to)) {
      errors.push(
        `${relative(process.cwd(), file)}: 新增跨层依赖 ${from}->${to}（import "${spec}"）；` +
          '请改为经 shared 类型或依赖注入，确属必需则加入 scripts/check-layers.mjs 的存量清单并说明理由',
      )
    }
  }
}

// ── shared 同构性：web 的值导入不得间接引入 node 内置模块 ───────────────
/** 直接/间接依赖 node 内置模块的 shared 文件集合（沿 shared 内部 import 传播）。 */
function sharedNodeDependents() {
  const direct = new Set()
  for (const [file, imports] of importsByFile) {
    if (layerOf(file) !== 'shared') continue
    for (const { spec } of imports) {
      if (isNodeBuiltin(spec)) direct.add(file)
    }
  }
  const dependents = new Set(direct)
  let changed = true
  while (changed) {
    changed = false
    for (const [file, imports] of importsByFile) {
      if (layerOf(file) !== 'shared' || dependents.has(file)) continue
      for (const { spec } of imports) {
        const target = resolveInternal(file, spec)
        if (target && dependents.has(target)) {
          dependents.add(file)
          changed = true
          break
        }
      }
    }
  }
  return dependents
}

const nodeDependentShared = sharedNodeDependents()
for (const [file, imports] of importsByFile) {
  if (layerOf(file) !== 'web') continue
  for (const { spec, typeOnly } of imports) {
    if (isNodeBuiltin(spec)) {
      errors.push(`${relative(process.cwd(), file)}: web 层不得使用 node 内置模块 "${spec}"`)
      continue
    }
    if (typeOnly) continue // 类型导入编译期擦除，运行时无 node 依赖
    const target = resolveInternal(file, spec)
    if (!target) continue
    if (layerOf(target) === 'shared' && nodeDependentShared.has(target)) {
      errors.push(
        `${relative(process.cwd(), file)}: web 值导入了依赖 node 内置模块的 shared 模块（"${spec}"）；` +
          '把该模块移出 shared 或改为 import type',
      )
    }
  }
}

if (errors.length > 0) {
  console.error(`check-layers: ${errors.length} 个分层违规\n`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}

console.log(`check-layers: OK（${files.length} 个源文件，${edges.size} 条跨层边，均在允许范围内）`)
