import { CollapsiblePre } from '@/components/session/tools/CollapsiblePre.js'
import { MatchSummary } from '@/components/session/tools/matchSummary.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import { resultText, type ToolViewProps } from '@/components/session/tools/toolShape.js'

type PatternToolInput = { pattern: string; path?: string }

export function PatternToolView({
  output,
  status,
  noun,
}: ToolViewProps<PatternToolInput> & { noun: string }) {
  const errorText = toolErrorText(output, status)
  if (errorText !== null) return <ToolError output={output} status={status} />
  const text = resultText(output)
  return (
    <div>
      <MatchSummary output={output} noun={noun} />
      {text && <CollapsiblePre testId="tool-output">{text}</CollapsiblePre>}
    </div>
  )
}
