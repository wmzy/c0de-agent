import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import { isURLPath, writeURL } from '../resolver.js'
import type { WriteInput } from '../types.js'
import { resolveToolPath } from './paths.js'

export const writeTool: ToolDef = {
  name: 'write',
  description: 'Create or overwrite a file with the given content. Creates parent directories.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (relative to cwd or absolute).' },
      content: { type: 'string', description: 'Content to write.' },
    },
    required: ['path', 'content'],
  },
  permission: 'ask',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { path, content } = input as WriteInput

    if (isURLPath(path)) {
      if (!ctx.urlRegistry) {
        return {
          _tag: 'error',
          error: `Cannot write URL "${path}": no resolver registry available`,
        }
      }
      const res = await writeURL(ctx.urlRegistry, path, content, {
        cwd: ctx.cwd,
        session: ctx.session,
      })
      if (res._tag === 'error') return { _tag: 'error', error: res.error }
      return { _tag: 'success', output: res.content }
    }

    const fullPath = resolveToolPath(ctx, path)
    if (typeof fullPath !== 'string') return fullPath

    try {
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content, 'utf-8')
      return {
        _tag: 'success',
        output: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${path}`,
      }
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Failed to write "${path}": ${message}` }
    }
  },
}
