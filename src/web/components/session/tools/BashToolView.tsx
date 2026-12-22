import { css } from '@linaria/core'
import { CodeBlock } from '@/components/CodeBlock.js'
import { CollapsiblePre } from '@/components/session/tools/CollapsiblePre.js'
import { FallbackToolView } from '@/components/session/tools/FallbackToolView.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import { resultText, strArg, type ToolViewProps } from '@/components/session/tools/toolShape.js'

const outGap = css`
  margin-top: 4px;
`

const exitOk = css`
  font-size: 12px;
  color: var(--haze-color-success);
`
const exitErr = css`
  font-size: 12px;
  color: var(--haze-color-danger);
`

const exitTag = css`
  margin-left: 4px;
`

function ExitTag({ exitCode }: { exitCode: number }) {
  return (
    <span className={`${exitCode === 0 ? exitOk : exitErr} ${exitTag}`} data-testid="bash-exit">
      exit {exitCode}
    </span>
  )
}

type BashInput = { command: string; cwd?: string; timeout?: number }

export function BashToolView({ input, output, status }: ToolViewProps<BashInput>) {
  const command = strArg(input, 'command')
  if (command.broken) {
    return <FallbackToolView tool="bash" input={input} output={output} status={status} />
  }
  const commandText = command.value ?? ''

  const commandBlock = (
    <div data-testid="bash-command">
      <CodeBlock code={commandText} lang="bash" />
    </div>
  )

  if (toolErrorText(output, status) !== null) {
    const m = output?._tag === 'error' ? output.error.match(/exit code:?\s*(\d+)/i) : null
    const exitCode = m ? Number(m[1]) : null
    return (
      <div>
        {commandBlock}
        <ToolError output={output} status={status} />
        {exitCode !== null && status !== 'running' && <ExitTag exitCode={exitCode} />}
      </div>
    )
  }

  const outText = resultText(output)
  const exitCode =
    output?._tag === 'success' && typeof output.metadata?.exitCode === 'number'
      ? output.metadata.exitCode
      : null

  return (
    <div>
      {commandBlock}
      {outText && (
        <CollapsiblePre testId="bash-output" preClassName={outGap}>
          {outText}
        </CollapsiblePre>
      )}
      {exitCode !== null && status !== 'running' && <ExitTag exitCode={exitCode} />}
    </div>
  )
}
