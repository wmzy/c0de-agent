import type { ToolDef, ToolResult } from '../shared/types/tool.js'
import { errorMessage } from '../shared/utils/string.js'
import type { MCPCallResult, MCPSession, MCPTool } from './types.js'

const TOOL_CALL_TIMEOUT_MS = 120_000

const TOOL_NAME_MAX = 64
const TOOL_NAME_SEP = '__'
const TOOL_NAME_PREFIX = 'mcp'

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
}

function toolName(sessionName: string, name: string): string {
  const server = sanitizeSegment(sessionName) || 'server'
  const tool = sanitizeSegment(name) || 'tool'
  const budget = TOOL_NAME_MAX - TOOL_NAME_PREFIX.length - TOOL_NAME_SEP.length * 2
  const keepTool = tool.length < budget ? tool : tool.slice(-(budget - 1))
  const keepServer = server.slice(0, Math.max(1, budget - keepTool.length))
  return `${TOOL_NAME_PREFIX}${TOOL_NAME_SEP}${keepServer}${TOOL_NAME_SEP}${keepTool}`
}

function mcpResultToToolResult(result: unknown): ToolResult {
  const r = result as MCPCallResult | undefined
  const parts = Array.isArray(r?.content) ? r.content : []
  const text = parts
    .filter((c) => c !== null && typeof c === 'object' && c.type === 'text')
    .map((c) => (typeof c.text === 'string' ? c.text : JSON.stringify(c.text)))
    .join('\n')
  if (r?.isError) {
    return { _tag: 'error', error: text || 'MCP tool reported an error' }
  }
  if (text.length === 0) {
    const nonText = parts.length > 0 ? `（${parts.length} 个非文本 content 项，不支持渲染）` : ''
    return { _tag: 'success', output: `(empty result)${nonText}` }
  }
  return { _tag: 'success', output: text }
}

async function callTool(session: MCPSession, name: string, args: unknown): Promise<ToolResult> {
  try {
    const result = await session.request(
      'tools/call',
      { name, arguments: args ?? {} },
      TOOL_CALL_TIMEOUT_MS,
    )
    return mcpResultToToolResult(result)
  } catch (error) {
    return { _tag: 'error', error: errorMessage(error) }
  }
}

function adaptMCPTool(session: MCPSession, tool: MCPTool): ToolDef {
  return {
    name: toolName(session.name, tool.name),
    description:
      tool.description?.trim() || `MCP tool \`${tool.name}\` from server \`${session.name}\`.`,
    parameters: tool.inputSchema,
    permission: 'ask',
    execute: async (input: unknown): Promise<ToolResult> => callTool(session, tool.name, input),
  }
}

export type { MCPSession, MCPTool }
export { adaptMCPTool, callTool, mcpResultToToolResult, TOOL_CALL_TIMEOUT_MS, toolName }
