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

function describeNonTextPart(part: { type: string; [key: string]: unknown }): string {
  if (part.type === 'image') {
    const mime = typeof part.mimeType === 'string' ? part.mimeType : 'image'
    const data = typeof part.data === 'string' ? part.data : ''
    return `[image: ${mime}, ${data.length} base64 chars]`
  }
  if (part.type === 'resource') {
    const resource = part.resource as { uri?: unknown; mimeType?: unknown } | undefined
    const uri = typeof resource?.uri === 'string' ? resource.uri : ''
    const mime = typeof resource?.mimeType === 'string' ? ` (${resource.mimeType})` : ''
    return `[resource: ${uri}${mime}]`
  }
  if (part.type === 'resource_link') {
    const uri = typeof part.uri === 'string' ? part.uri : ''
    return `[resource_link: ${uri}]`
  }
  return `[${part.type || 'non-text'} content]`
}

function mcpResultToToolResult(result: unknown): ToolResult {
  const r = result as MCPCallResult | undefined
  const parts = Array.isArray(r?.content) ? r.content : []
  const lines: string[] = []
  for (const c of parts) {
    if (c === null || typeof c !== 'object') continue
    if (c.type === 'text') {
      lines.push(typeof c.text === 'string' ? c.text : JSON.stringify(c.text))
    } else {
      lines.push(describeNonTextPart(c))
    }
  }
  const text = lines.join('\n')
  if (r?.isError) {
    return { _tag: 'error', error: text || 'MCP tool reported an error' }
  }
  if (text.length === 0) {
    return { _tag: 'success', output: '(empty result)' }
  }
  return { _tag: 'success', output: text }
}

async function callTool(session: MCPSession, name: string, args: unknown): Promise<ToolResult> {
  const configured = session.config.timeoutMs
  const timeoutMs = configured !== undefined && configured > 0 ? configured : TOOL_CALL_TIMEOUT_MS
  try {
    const result = await session.request('tools/call', { name, arguments: args ?? {} }, timeoutMs)
    return mcpResultToToolResult(result)
  } catch (error) {
    return { _tag: 'error', error: errorMessage(error) }
  }
}

function adaptMCPTool(session: MCPSession, tool: MCPTool): ToolDef {
  const readOnly = tool.annotations?.readOnlyHint === true
  return {
    name: toolName(session.name, tool.name),
    description:
      tool.description?.trim() || `MCP tool \`${tool.name}\` from server \`${session.name}\`.`,
    parameters: tool.inputSchema,
    permission: readOnly ? 'auto' : 'ask',
    execute: async (input: unknown): Promise<ToolResult> => callTool(session, tool.name, input),
  }
}

export type { MCPSession, MCPTool }
export {
  adaptMCPTool,
  callTool,
  describeNonTextPart,
  mcpResultToToolResult,
  TOOL_CALL_TIMEOUT_MS,
  toolName,
}
