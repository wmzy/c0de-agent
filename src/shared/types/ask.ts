type AskQuestionType = 'radio' | 'checkbox' | 'select' | 'text'

type AskQuestion = {
  id: string
  label: string
  type: AskQuestionType
  options?: string[]
  required?: boolean
}

type AskAnswerValue = string | string[]

type AskAnswers = Record<string, AskAnswerValue>

type AskResult =
  | { _tag: 'answered'; answers: AskAnswers }
  | { _tag: 'cancelled'; reason: 'timeout' | 'aborted' | 'disposed' }

export type { AskAnswers, AskAnswerValue, AskQuestion, AskQuestionType, AskResult }
