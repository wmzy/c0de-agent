import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommitButton } from '@/components/CommitButton.js'
import { fileAPI } from '@/services/file.js'
import { renderWithClient } from '@/test-utils.js'

vi.mock('@/services/file.js', () => ({
  fileAPI: {
    gitStatus: vi.fn(),
    gitCommit: vi.fn(),
  },
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('CommitButton', () => {
  it('有未提交变更时可点提交', async () => {
    vi.mocked(fileAPI.gitStatus).mockResolvedValue({ 'src/a.ts': 'modified' } as never)
    const commit = vi.mocked(fileAPI.gitCommit).mockResolvedValue({ message: 'ok' } as never)
    renderWithClient(<CommitButton projectId="p1" />)

    await waitFor(() =>
      expect((screen.getByTestId('git-commit-btn') as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByTestId('git-commit-btn'))
    await waitFor(() => expect(commit).toHaveBeenCalledWith('p1', undefined))
  })

  it('审查弹窗开着时提交失败，原因回到弹窗内且弹窗不消失', async () => {
    vi.mocked(fileAPI.gitStatus).mockResolvedValue({ 'dist/bundle.js': 'untracked' } as never)
    vi.mocked(fileAPI.gitCommit)
      .mockResolvedValueOnce({
        needsReview: true,
        message: 'feat: x',
        suggestions: ['dist/'],
      } as never)
      .mockRejectedValueOnce(new Error('pre-commit hook 拒绝了这次提交'))
    renderWithClient(<CommitButton projectId="p1" />)

    await waitFor(() =>
      expect((screen.getByTestId('git-commit-btn') as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByTestId('git-commit-btn'))

    await waitFor(() => expect(screen.getByTestId('commit-review-dialog')).toBeTruthy())
    fireEvent.click(screen.getByTestId('commit-review-force'))

    await waitFor(() =>
      expect(screen.getByTestId('commit-review-error').textContent).toContain(
        'pre-commit hook 拒绝了这次提交',
      ),
    )
    expect(screen.getByTestId('commit-review-dialog')).toBeTruthy()
    expect((screen.getByTestId('commit-review-force') as HTMLButtonElement).disabled).toBe(false)
  })

  it('提交在飞时取消键不再关闭弹窗', async () => {
    let reject!: (e: unknown) => void
    vi.mocked(fileAPI.gitStatus).mockResolvedValue({ 'dist/bundle.js': 'untracked' } as never)
    vi.mocked(fileAPI.gitCommit)
      .mockResolvedValueOnce({
        needsReview: true,
        message: 'feat: x',
        suggestions: ['dist/'],
      } as never)
      .mockReturnValueOnce(
        new Promise((_res, rej) => {
          reject = rej
        }) as never,
      )
    renderWithClient(<CommitButton projectId="p1" />)

    await waitFor(() =>
      expect((screen.getByTestId('git-commit-btn') as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByTestId('git-commit-btn'))
    await waitFor(() => expect(screen.getByTestId('commit-review-dialog')).toBeTruthy())

    fireEvent.click(screen.getByTestId('commit-review-force'))
    await waitFor(() =>
      expect((screen.getByTestId('commit-review-force') as HTMLButtonElement).disabled).toBe(true),
    )
    fireEvent.click(screen.getByTestId('commit-review-cancel'))
    expect(screen.getByTestId('commit-review-dialog')).toBeTruthy()

    reject(new Error('远端拒绝了 push'))
    await waitFor(() =>
      expect(screen.getByTestId('commit-review-error').textContent).toContain('远端拒绝了 push'),
    )
  })

  it('直接提交失败的原因常驻渲染在按钮旁，不再只活在 tooltip 里', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.mocked(fileAPI.gitStatus).mockResolvedValue({ 'src/a.ts': 'modified' } as never)
      vi.mocked(fileAPI.gitCommit).mockRejectedValue(
        new Error('pre-commit hook 拒绝了这次提交：ESLint 在 src/a.ts:12 报了 3 个错误'),
      )
      renderWithClient(<CommitButton projectId="p1" />)

      await waitFor(() =>
        expect((screen.getByTestId('git-commit-btn') as HTMLButtonElement).disabled).toBe(false),
      )
      fireEvent.click(screen.getByTestId('git-commit-btn'))

      const err = await waitFor(() => screen.getByTestId('commit-error'))
      expect(err.getAttribute('role')).toBe('alert')
      expect(err.textContent).toContain('pre-commit hook 拒绝了这次提交')

      await vi.advanceTimersByTimeAsync(6000)
      expect(screen.getByTestId('commit-error').textContent).toContain('pre-commit hook')
    } finally {
      vi.useRealTimers()
    }
  })
})
