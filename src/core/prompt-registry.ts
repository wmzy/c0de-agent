import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGlobalConfigDir } from './config.js'
import { EMPTY_CONTEXT_FILES, renderContextFilesSection } from './context-files.js'
import { PROMPT_BODIES } from './prompts.generated.js'
import { builtinCommands } from './slash.js'
import type { PromptBuildContext, PromptRegistry, PromptSection } from './types.js'
import { WORKFLOW_SCRIPT_TEMPLATE } from './workflow.js'

function builtinBody(id: string): string {
  return PROMPT_BODIES[id] ?? ''
}

export const BUILTIN_SECTION_IDS = [
  'role',
  'systemPrompt',
  'engineering',
  'tool-usage',
  'codebase',
  'constraints',
  'execution-workflow',
  'verification',
  'delivery-contract',
  'git-safety',
  'tone',
  'plan',
  'project',
  'repo-rules',
  'skills',
  'agents',
  'slash-commands',
  'workflow-format',
] as const

function builtinSections(): PromptSection[] {
  return [
    { id: 'role', content: builtinBody('role'), priority: 0 },
    {
      id: 'systemPrompt',
      content: '',
      priority: 5,
      condition: (c) => Boolean(c.config.systemPrompt),
      render: (c) => c.config.systemPrompt ?? '',
    },
    { id: 'engineering', content: builtinBody('engineering'), priority: 10 },
    {
      id: 'tool-usage',
      content: '',
      priority: 20,
      condition: (c) => c.tools.length > 0,
      render: (c) => {
        const lines = ['## Available Tools']
        for (const tool of c.tools) lines.push(`- **${tool.name}**: ${tool.description}`)
        lines.push(builtinBody('tool-usage'))
        return lines.join('\n')
      },
    },
    {
      id: 'discoverable-tools',
      content: '',
      priority: 25,
      condition: (c) => Boolean(c.discoverableTools && c.discoverableTools.length > 0),
      render: (c) => {
        const lines = [
          '## Discoverable Tools',
          'These tools are available but their full schemas are hidden to save tokens. Call `load_tools` with their names before using them; the schemas appear in subsequent turns.',
        ]
        for (const tool of c.discoverableTools ?? []) {
          const desc = (tool.description.split('\n')[0] ?? '').trim().slice(0, 200)
          lines.push(`- **${tool.name}**: ${desc}`)
        }
        return lines.join('\n')
      },
    },
    { id: 'codebase', content: builtinBody('codebase'), priority: 30 },
    { id: 'constraints', content: builtinBody('constraints'), priority: 40 },
    { id: 'execution-workflow', content: builtinBody('execution-workflow'), priority: 50 },
    { id: 'verification', content: builtinBody('verification'), priority: 60 },
    { id: 'delivery-contract', content: builtinBody('delivery-contract'), priority: 70 },
    { id: 'git-safety', content: builtinBody('git-safety'), priority: 80 },
    { id: 'tone', content: builtinBody('tone'), priority: 90 },
    {
      id: 'plan',
      content: '',
      priority: 95,
      condition: (c) => c.sessionMode === 'plan',
      render: () => builtinBody('plan'),
    },
    {
      id: 'project',
      content: '',
      priority: 100,
      render: (c) => {
        const lines = ['## Project Context']
        lines.push(`- Name: ${c.projectInfo.name}`)
        lines.push(`- Language: ${c.projectInfo.language}`)
        if (c.projectInfo.framework) lines.push(`- Framework: ${c.projectInfo.framework}`)
        lines.push(`- Root: ${c.projectInfo.rootDir}`)
        return lines.join('\n')
      },
    },
    {
      id: 'repo-rules',
      content: '',
      priority: 105,
      condition: (c) => renderContextFilesSection(c.contextFiles ?? EMPTY_CONTEXT_FILES) !== '',
      render: (c) => renderContextFilesSection(c.contextFiles ?? EMPTY_CONTEXT_FILES),
    },
    {
      id: 'memory',
      content: '',
      priority: 107,
      condition: (c) => Boolean(c.memoryContext && c.memoryContext.trim() !== ''),
      render: (c) => c.memoryContext ?? '',
    },
    {
      id: 'skills',
      content: '',
      priority: 110,
      condition: (c) => Boolean(c.skills && c.skills.length > 0),
      render: (c) => {
        const lines = ['## Loaded Skills']
        for (const skill of c.skills ?? []) {
          const label = skill.description ? `: ${skill.description}` : ''
          lines.push(`- ${skill.name}${label}（read skill://${skill.name}）`)
        }
        return lines.join('\n')
      },
    },
    {
      id: 'agents',
      content: '',
      priority: 115,
      condition: (c) => Boolean(c.agents && c.agents.length > 0),
      render: (c) => {
        const lines = ['## Available Agents']
        for (const agent of c.agents ?? []) lines.push(`- ${agent}`)
        return lines.join('\n')
      },
    },
    {
      id: 'slash-commands',
      content: '',
      priority: 120,
      render: () => {
        const lines = ['## Slash Commands']
        for (const cmd of builtinCommands) {
          let line = `- /${cmd.name}: ${cmd.description}`
          if (cmd.subcommands) {
            const subs = cmd.subcommands.map((s) => s.name).join('|')
            line += ` (${subs})`
          }
          lines.push(line)
        }
        return lines.join('\n')
      },
    },
    {
      id: 'workflow-format',
      content: '',
      priority: 121,
      render: () => {
        const lines = [
          '## Dynamic Workflows',
          'When the user asks to create/save a workflow (e.g. "workflowz 创建工作流"), you MUST generate a **JavaScript** file (NOT bash/shell/python) with this structure:',
          '```js',
          WORKFLOW_SCRIPT_TEMPLATE,
          '```',
          'Save to `<project>/.c0de/workflows/<name>.js`. Available subagent types: general, coder, researcher, reviewer.',
          'Run with `/workflow run <name>` or POST /api/workflows/:name/run. NEVER create bash/shell scripts for workflows.',
        ]
        return lines.join('\n')
      },
    },
  ]
}

const PROMPTS_DIRNAME = 'prompts'
const APPEND_BASE_PRIORITY = 122

type PromptOverride = { id: string; body: string }

function scanOverrideDir(dir: string): PromptOverride[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const overrides: PromptOverride[] = []
  for (const entry of entries) {
    if (!entry.endsWith('.md')) continue
    try {
      const body = readFileSync(join(dir, entry), 'utf8').trimEnd()
      overrides.push({ id: entry.slice(0, -'.md'.length), body })
    } catch {}
  }
  return overrides
}

function userOverrides(ctx: PromptBuildContext): PromptOverride[] {
  const layers = [scanOverrideDir(join(resolveGlobalConfigDir(), PROMPTS_DIRNAME))]
  if (ctx.cwd && ctx.projectTrusted) {
    layers.push(scanOverrideDir(join(ctx.cwd, '.c0de', PROMPTS_DIRNAME)))
  }
  const byId = new Map<string, PromptOverride>()
  for (const layer of layers) {
    for (const override of layer) byId.set(override.id, override)
  }
  return Array.from(byId.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function sectionsWithOverrides(registry: PromptRegistry, ctx: PromptBuildContext): PromptSection[] {
  const overrides = userOverrides(ctx)
  if (overrides.length === 0) return Array.from(registry.sections.values())
  const sections = new Map(registry.sections)
  let priority = APPEND_BASE_PRIORITY
  for (const override of overrides) {
    const existing = sections.get(override.id)
    if (existing) {
      sections.set(override.id, { ...existing, content: override.body, render: undefined })
    } else {
      sections.set(override.id, { id: override.id, content: override.body, priority })
      priority += 1
    }
  }
  return Array.from(sections.values())
}

function createPromptRegistry(): PromptRegistry {
  const registry: PromptRegistry = { sections: new Map() }
  for (const section of builtinSections()) {
    registry.sections.set(section.id, section)
  }
  return registry
}

function registerPromptSection(registry: PromptRegistry, section: PromptSection): void {
  registry.sections.set(section.id, section)
}

function buildDynamicPrompt(registry: PromptRegistry, ctx: PromptBuildContext): string {
  const sections = sectionsWithOverrides(registry, ctx)
    .filter((s) => !s.condition || s.condition(ctx))
    .sort((a, b) => a.priority - b.priority)

  const parts: string[] = []
  for (const section of sections) {
    const body = section.render ? section.render(ctx) : section.content
    if (body.length > 0) parts.push(body)
  }
  return parts.join('\n\n')
}

export { buildDynamicPrompt, createPromptRegistry, registerPromptSection }
