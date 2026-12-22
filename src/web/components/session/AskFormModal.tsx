import { css } from '@linaria/core'
import type { AskAnswers, AskQuestion } from '@shared/types/ask.js'
import { Button, Checkbox, Radio, RadioGroup } from 'haze-ui'
import { useEffect, useState } from 'react'
import { useControl } from 'react-use-control'
import { Dialog } from '@/components/Dialog.js'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'

const questionBlock = css`
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const questionLabel = css`
  font-size: 13px;
  font-weight: 600;
  color: var(--haze-color-text);
`

const optionList = css`
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
`

const errorText = css`
  font-size: 12px;
  color: var(--haze-color-danger, #d33);
`

type RadioFieldProps = {
  name: string
  value: string
  options: string[]
  onChange: (value: string) => void
}

function RadioField({ name, value, options, onChange }: RadioFieldProps) {
  const [, setV, ctrl] = useControl(value)
  useEffect(() => {
    setV(value)
  }, [value, setV])
  return (
    <RadioGroup value={ctrl} name={name} className={optionList}>
      {options.map((opt) => (
        <Radio key={opt} value={opt} onClick={() => onChange(opt)}>
          {opt}
        </Radio>
      ))}
    </RadioGroup>
  )
}

type Props = {
  askId: string
  questions: AskQuestion[]
  onSubmit: (askId: string, answers: AskAnswers) => Promise<boolean>
}

function AskFormModal({ askId, questions, onSubmit }: Props) {
  const [answers, setAnswers] = useState<AskAnswers>(() => {
    const initial: AskAnswers = {}
    for (const q of questions) initial[q.id] = q.type === 'checkbox' ? [] : ''
    return initial
  })
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const setAnswer = (id: string, value: string | string[]) => {
    setAnswers((prev) => ({ ...prev, [id]: value }))
  }

  const handleSubmit = async () => {
    if (submitting) return
    const missing = questions.filter((q) => {
      if (!q.required) return false
      const value = answers[q.id]
      return Array.isArray(value) ? value.length === 0 : !value || value.trim().length === 0
    })
    if (missing.length > 0) {
      setError(`请回答必填问题：${missing.map((q) => q.label).join('、')}`)
      return
    }
    const cleaned: AskAnswers = {}
    for (const q of questions) {
      const value = answers[q.id]
      if (Array.isArray(value)) {
        if (value.length > 0) cleaned[q.id] = value
      } else if (typeof value === 'string' && value.trim().length > 0) {
        cleaned[q.id] = value.trim()
      }
    }
    setError(null)
    setSubmitting(true)
    const ok = await onSubmit(askId, cleaned)
    if (!ok) {
      setSubmitting(false)
      setError('回答提交失败，请重试。')
    }
  }

  return (
    <Dialog
      open
      onClose={() => {}}
      closeDisabled
      title="需要你的回答"
      width="560px"
      testId="ask-modal"
      footer={
        <Button onClick={() => void handleSubmit()} disabled={submitting} data-testid="ask-submit">
          {submitting ? '提交中…' : '提交回答'}
        </Button>
      }
    >
      <div className={optionList} data-testid="ask-form">
        {questions.map((q) => (
          <div key={q.id} className={questionBlock} data-testid={`ask-question-${q.id}`}>
            <div className={questionLabel}>
              {q.label}
              {q.required ? ' *' : ''}
            </div>
            {q.type === 'radio' && (
              <RadioField
                name={q.id}
                value={String(answers[q.id] ?? '')}
                options={q.options ?? []}
                onChange={(v) => setAnswer(q.id, v)}
              />
            )}
            {q.type === 'checkbox' && (
              <div className={optionList}>
                {(q.options ?? []).map((opt) => {
                  const selected = Array.isArray(answers[q.id]) ? (answers[q.id] as string[]) : []
                  return (
                    <Checkbox
                      key={opt}
                      label={opt}
                      checked={selected.includes(opt)}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...selected.filter((v) => v !== opt), opt]
                          : selected.filter((v) => v !== opt)
                        setAnswer(q.id, next)
                      }}
                    />
                  )
                })}
              </div>
            )}
            {q.type === 'select' && (
              <SyncedSelect
                value={String(answers[q.id] ?? '')}
                onValuesChange={(v) => setAnswer(q.id, String(v))}
                aria-label={q.label}
              >
                <option value="">请选择…</option>
                {(q.options ?? []).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </SyncedSelect>
            )}
            {q.type === 'text' && (
              <SyncedInput
                value={String(answers[q.id] ?? '')}
                onChange={(v) => setAnswer(q.id, v)}
                placeholder="输入回答"
                aria-label={q.label}
              />
            )}
          </div>
        ))}
        {error && (
          <div className={errorText} role="alert">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  )
}

export type { Props as AskFormModalProps }
export { AskFormModal }
