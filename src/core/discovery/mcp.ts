import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { MCPServerConfig } from '../../shared/types/config.js'
import { readJsonFileSafe } from '../../shared/utils/json-file.js'

function isStringRecord(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every((entry) => typeof entry === 'string')
}

function discoverProjectMCPFile(projectDir: string): MCPServerConfig[] {
  const file = join(projectDir, '.mcp.json')
  if (!existsSync(file)) return []
  const parsed = readJsonFileSafe<unknown>(file)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const rawServers = (parsed as { mcpServers?: unknown }).mcpServers
  if (rawServers === null || typeof rawServers !== 'object' || Array.isArray(rawServers)) return []
  const out: MCPServerConfig[] = []
  for (const [rawName, rawEntry] of Object.entries(rawServers as Record<string, unknown>)) {
    const name = rawName.trim()
    if (!name || rawEntry === null || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      continue
    }
    const entry = rawEntry as Record<string, unknown>
    const declared = entry.transport ?? entry.type
    const transport =
      declared === 'stdio' || declared === 'sse' || declared === 'http'
        ? declared
        : typeof entry.url === 'string' && entry.url.length > 0
          ? 'http'
          : typeof entry.command === 'string' && entry.command.length > 0
            ? 'stdio'
            : undefined
    if (!transport) continue
    const server: MCPServerConfig = {
      name,
      transport,
      _source: 'project:.mcp.json',
    }
    if (typeof entry.command === 'string' && entry.command.length > 0) {
      server.command = entry.command
    }
    if (Array.isArray(entry.args) && entry.args.every((a) => typeof a === 'string')) {
      server.args = entry.args as string[]
    }
    if (typeof entry.url === 'string' && entry.url.length > 0) server.url = entry.url
    if (isStringRecord(entry.env)) server.env = entry.env
    if (isStringRecord(entry.headers)) server.headers = entry.headers
    const timeout = typeof entry.timeoutMs === 'number' ? entry.timeoutMs : entry.timeout
    if (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
      server.timeoutMs = timeout
    }
    if (typeof entry.enabled === 'boolean') server.enabled = entry.enabled
    out.push(server)
  }
  return out
}

export { discoverProjectMCPFile }
