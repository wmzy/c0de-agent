import { ThinkingIndicator } from 'haze-ui'

export function StreamingIndicator() {
  return (
    <span data-testid="streaming" role="status" aria-label="正在输入">
      <ThinkingIndicator text="正在输入" />
    </span>
  )
}
