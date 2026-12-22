import { css } from '@linaria/core'
import type { ToolResult } from '@shared/types/tool.js'
import { str } from '@/components/session/tools/toolShape.js'

const err = css`
  font-size: 13px;
  color: var(--haze-color-danger);
  background: var(--haze-color-danger-subtle);
  padding: 6px 8px;
  border-radius: 4px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  /* 必须限高：失败恰恰是最长的那批文本。executor 只对 _tag:'success' 做
     truncateOutput，error 原样透传；bash 又把整段 stdout+stderr（每路 256KB）
     塞进 error 字符串——一次失败的构建/测试就是几十万字符的红色块。此前这里
     没有上限，而同一条消息的成功输出是 400px + 滚动（见 BashToolView 的 out）：
     实测同一份 300000 字符 payload，成功块渲染 400px，失败块渲染 48002px，
     在 768px 视口里把整条时间线顶出去且无处可滚。 */
  max-height: 400px;
  overflow: auto;
`

const NO_DETAIL = '工具执行失败，但没有返回错误信息。'

export function toolErrorText(output: ToolResult | undefined, status?: string): string | null {
  if (output?._tag === 'error') {
    const text = str(output.error)?.trim()
    return text || NO_DETAIL
  }
  return status === 'error' ? NO_DETAIL : null
}

export function ToolError({ output, status }: { output?: ToolResult; status?: string }) {
  const text = toolErrorText(output, status)
  if (text === null) return null
  return (
    <div className={err} data-testid="tool-error">
      {text}
    </div>
  )
}

const INLINE_ERROR_LINE = /^Errors?:\s*/

export const INLINE_ERROR_TOOLS: ReadonlySet<string> = new Set(['todo', 'kanban'])

export function toolInlineErrorText(output: ToolResult | undefined, tool?: string): string | null {
  if (tool !== undefined && !INLINE_ERROR_TOOLS.has(tool)) return null
  if (output?._tag !== 'success' || typeof output.output !== 'string') return null
  const text = output.output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => INLINE_ERROR_LINE.test(line))
    .map((line) => line.replace(INLINE_ERROR_LINE, '').trim())
    .filter(Boolean)
    .join('\n')
  return text || null
}

export function ToolInlineError({ output, tool }: { output?: ToolResult; tool: string }) {
  const text = toolInlineErrorText(output, tool)
  if (text === null) return null
  return (
    <div className={err} data-testid="tool-inline-error">
      {text}
    </div>
  )
}
