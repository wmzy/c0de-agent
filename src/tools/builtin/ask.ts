import type { AskQuestion } from '../../shared/types/ask.js'
import type { ToolDef } from '../../shared/types/tool.js'

const askTool: ToolDef = {
  name: 'ask',
  description:
    'Ask the user one or more structured questions (radio, checkbox, select, or text) and wait for their answers before continuing. Use when you need a decision, missing detail, or confirmation from the user.',
  permission: 'auto',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['questions'],
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        description: 'Questions to show to the user in one form.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'label', 'type'],
          properties: {
            id: { type: 'string', description: 'Stable identifier used as the answer key.' },
            label: { type: 'string', description: 'Question text shown to the user.' },
            type: { type: 'string', enum: ['radio', 'checkbox', 'select', 'text'] },
            options: {
              type: 'array',
              items: { type: 'string' },
              description: 'Choices for radio/checkbox/select questions.',
            },
            required: {
              type: 'boolean',
              description: 'Whether the user must answer this question.',
            },
          },
        },
      },
    },
  },
  async execute(input, ctx) {
    const questions = (input as { questions: AskQuestion[] }).questions
    const seen = new Set<string>()
    for (const q of questions) {
      if (seen.has(q.id)) {
        return { _tag: 'error', error: `Duplicate question id "${q.id}"` }
      }
      seen.add(q.id)
      if (q.type !== 'text' && (!Array.isArray(q.options) || q.options.length === 0)) {
        return { _tag: 'error', error: `Question "${q.id}" (${q.type}) requires non-empty options` }
      }
    }
    if (!ctx.askUser) {
      return { _tag: 'error', error: 'ask 工具仅在支持交互提问的会话中可用（Web 对话）' }
    }
    const result = await ctx.askUser(questions, ctx.abort)
    if (result._tag === 'cancelled') {
      const reason =
        result.reason === 'timeout'
          ? '提问超时'
          : result.reason === 'aborted'
            ? '对话已中止'
            : '服务正在关闭'
      return { _tag: 'error', error: `用户未回答（${reason}），未获得任何答案` }
    }
    return { _tag: 'success', output: JSON.stringify(result.answers, null, 2) }
  },
}

export { askTool }
