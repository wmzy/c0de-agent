import { buildDynamicPrompt, createPromptRegistry } from './prompt-registry.js'
import type { PromptContext } from './types.js'

function buildSystemPrompt(ctx: PromptContext): string {
  return buildDynamicPrompt(createPromptRegistry(), ctx)
}

export { buildSystemPrompt }
