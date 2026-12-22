import type { AskQuestion } from '@shared/types/ask.js'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskFormModal } from '@/components/session/AskFormModal.js'
import { renderWithClient } from '@/test-utils.js'

afterEach(cleanup)

const questions: AskQuestion[] = [
  { id: 'color', label: '选颜色', type: 'radio', options: ['red', 'blue'], required: true },
  { id: 'langs', label: '语言', type: 'checkbox', options: ['ts', 'rs'] },
  { id: 'note', label: '备注', type: 'text' },
  { id: 'size', label: '尺寸', type: 'select', options: ['S', 'M'] },
]

describe('AskFormModal', () => {
  it('renders all question types and blocks submit until required questions are answered', async () => {
    const onSubmit = vi.fn(async () => true)
    renderWithClient(<AskFormModal askId="a1" questions={questions} onSubmit={onSubmit} />)
    expect(screen.getByText(/选颜色/)).toBeTruthy()
    expect(screen.getByText(/语言/)).toBeTruthy()
    expect(screen.getByText(/备注/)).toBeTruthy()
    expect(screen.getByText(/尺寸/)).toBeTruthy()

    fireEvent.click(screen.getByTestId('ask-submit'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('选颜色'))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits radio, checkbox and text answers', async () => {
    const onSubmit = vi.fn(async () => true)
    renderWithClient(<AskFormModal askId="a1" questions={questions} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('radio', { name: 'blue' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'ts' }))
    fireEvent.change(screen.getByLabelText('备注'), { target: { value: '  hello  ' } })
    fireEvent.click(screen.getByTestId('ask-submit'))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('a1', { color: 'blue', langs: ['ts'], note: 'hello' }),
    )
  })

  it('shows an error and re-enables submit when the answer fails to send', async () => {
    const onSubmit = vi.fn(async () => false)
    renderWithClient(<AskFormModal askId="a1" questions={questions} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('radio', { name: 'red' }))
    fireEvent.click(screen.getByTestId('ask-submit'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('提交失败'))
    expect((screen.getByTestId('ask-submit') as HTMLButtonElement).disabled).toBe(false)
  })
})
