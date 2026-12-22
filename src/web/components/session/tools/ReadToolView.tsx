import { FallbackToolView } from '@/components/session/tools/FallbackToolView.js'
import { FileCodeBlock } from '@/components/session/tools/FileCodeBlock.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import { resultText, strArg, type ToolViewProps } from '@/components/session/tools/toolShape.js'

type ReadInput = { path: string; offset?: number; limit?: number }

export function ReadToolView({ input, output, status }: ToolViewProps<ReadInput>) {
  if (toolErrorText(output, status) !== null) {
    return <ToolError output={output} status={status} />
  }
  const path = strArg(input, 'path')
  if (path.broken) {
    return <FallbackToolView tool="read" input={input} output={output} status={status} />
  }
  const content = resultText(output)
  return <div>{content && <FileCodeBlock path={path.value ?? ''} content={content} />}</div>
}
