import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import { formatSummary, type TodoPhase } from '../../tools/builtin/todo.js'
import { injectSteering } from '../steering.js'
import { applyTodoTags } from '../todo-tags.js'

export async function* processTodoTags(
  state: AgentState,
  text: string,
): AsyncGenerator<AgentEvent> {
  if (text.length === 0) return
  const result = applyTodoTags(state.todoPhases as TodoPhase[], text)

  if (result.errors.length > 0) {
    injectSteering(state, `<todo-tag-errors>\n${result.errors.join('\n')}\n</todo-tag-errors>`)
  }
  if (result.hasView) {
    const summary = formatSummary(result.phases, [], true)
    injectSteering(state, `<todo-state>\n${summary}\n</todo-state>`)
  }

  const tagsFound = result.errors.length > 0 || result.hasView || result.phases !== state.todoPhases
  if (tagsFound) {
    state.todoPhases = result.phases
    yield { _tag: 'todo_update', phases: result.phases }
  }
}
