import { FallbackToolView } from '@/components/session/tools/FallbackToolView.js'
import { FileCodeBlock } from '@/components/session/tools/FileCodeBlock.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import { strArg, type ToolViewProps } from '@/components/session/tools/toolShape.js'

type WriteInput = { path: string; content: string }

export function WriteToolView({ input, output, status }: ToolViewProps<WriteInput>) {
  if (toolErrorText(output, status) !== null) {
    return <ToolError output={output} status={status} />
  }
  const path = strArg(input, 'path')
  const content = strArg(input, 'content')
  if (path.broken || content.broken || content.value === undefined) {
    return <FallbackToolView tool="write" input={input} output={output} status={status} />
  }
  return (
    <div>
      <FileCodeBlock path={path.value ?? ''} content={content.value} />
    </div>
  )
}
