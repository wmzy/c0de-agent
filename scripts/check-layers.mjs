#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'

const SRC = resolve(process.cwd(), 'src')
const LAYERS = readdirSync(SRC).filter((d) => statSync(join(SRC, d)).isDirectory())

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
  'mcp->core',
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

const CLOSED_LAYERS = {
  shared: new Set(['shared']),
  db: new Set(['db', 'shared']),
  llm: new Set(['llm', 'shared']),
  web: new Set(['web', 'shared']),
}

const NODE_BUILTINS = new Set(builtinModules)

function isNodeBuiltin(spec) {
  if (spec.startsWith('node:')) return true
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(spec.split('/')[0])
}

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
const SIDE_EFFECT_IMPORT_RE = /^\s*import\s+['"]([^'"]+)['"]/gm

function resolveFile(target) {
  const base = target.replace(/\.(js|mjs)$/, '')
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.d.ts`]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand
  }
  return null
}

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
    if (typeOnly) continue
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
