import type { ChatTool } from '../shared/types/llm.js'
import type { ToolDef } from '../shared/types/tool.js'
import type { ToolFactory, ToolFactoryContext, ToolRegistry } from './types.js'

export function createToolRegistry(): ToolRegistry {
  return { tools: new Map(), factories: new Map() }
}

export function registerTool(registry: ToolRegistry, tool: ToolDef): void {
  registry.tools.set(tool.name, tool)
}

export function registerToolFactory(
  registry: ToolRegistry,
  name: string,
  factory: ToolFactory,
): void {
  registry.factories.set(name, factory)
}

export function getTool(
  registry: ToolRegistry,
  name: string,
  ctx?: ToolFactoryContext,
): ToolDef | undefined {
  const eager = registry.tools.get(name)
  if (eager) return eager

  const factory = registry.factories.get(name)
  if (factory && ctx) {
    const tool = factory(ctx)
    if (tool) {
      registry.tools.set(name, tool)
      registry.factories.delete(name)
      return tool
    }
    registry.factories.delete(name)
  }

  return undefined
}

export function listTools(registry: ToolRegistry, ctx?: ToolFactoryContext): ToolDef[] {
  if (ctx) {
    for (const [name, factory] of registry.factories) {
      const tool = factory(ctx)
      if (tool) {
        registry.tools.set(name, tool)
      }
      registry.factories.delete(name)
    }
  }
  return Array.from(registry.tools.values())
}

export function getToolSchemas(registry: ToolRegistry, ctx?: ToolFactoryContext): ChatTool[] {
  return listTools(registry, ctx).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }))
}
