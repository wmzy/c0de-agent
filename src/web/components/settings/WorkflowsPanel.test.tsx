import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkflowsPanel } from '@/components/settings/WorkflowsPanel.js'
import { workflowsAPI } from '@/services/workflows.js'

vi.mock('@/services/workflows.js', () => {
  const workflowsAPI = {
    list: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
  }
  return {
    workflowsAPI,
    workflowsKey: (projectId?: string) => ['workflows', projectId],
    workflowsQueryOptions: (projectId?: string) => ({
      queryKey: ['workflows', projectId],
      queryFn: () => workflowsAPI.list(projectId),
    }),
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderPanel(projectId?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <WorkflowsPanel projectId={projectId} />
    </QueryClientProvider>,
  )
}

describe('WorkflowsPanel 列表读取失败', () => {
  it('读失败时给出原因与重试，而不是断言「暂无工作流」', async () => {
    vi.mocked(workflowsAPI.list).mockRejectedValue(new Error('工作流服务 500'))

    renderPanel('p1')

    await waitFor(() => expect(screen.getByTestId('workflow-list-error')).toBeTruthy())
    expect(screen.getByTestId('workflow-list-error').textContent).toContain('工作流服务 500')
    expect(screen.queryByText(/暂无工作流/)).toBeNull()
    expect(screen.getByTestId('workflow-add')).toBeTruthy()
  })

  it('点重试后重新请求，成功即恢复真实列表', async () => {
    vi.mocked(workflowsAPI.list)
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({
        workflows: [{ name: 'deploy', description: '发布流程', source: 'project' }],
      })

    renderPanel('p1')
    await waitFor(() => expect(screen.getByTestId('workflow-list-error')).toBeTruthy())

    fireEvent.click(screen.getByTestId('workflow-list-retry'))

    await waitFor(() => expect(screen.queryByTestId('workflow-list-error')).toBeNull())
    expect(screen.getByTestId('workflow-row').textContent).toContain('deploy')
  })

  it('确实没有工作流时仍然渲染「暂无工作流」', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: [] })

    renderPanel('p1')

    await waitFor(() => expect(screen.getByText(/暂无工作流/)).toBeTruthy())
    expect(screen.queryByTestId('workflow-list-error')).toBeNull()
  })
})

describe('WorkflowsPanel 工作流编辑器不静默丢脚本', () => {
  async function openCreateAndType(source: string) {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: [] })
    renderPanel('p1')
    await waitFor(() => expect(screen.getByTestId('workflow-add')).toBeTruthy())
    fireEvent.click(screen.getByTestId('workflow-add'))
    await waitFor(() => expect(screen.getByTestId('workflow-source-editor')).toBeTruthy())
    fireEvent.change(screen.getByTestId('workflow-source-editor'), { target: { value: source } })
    return screen.getByTestId('workflow-source-editor')
  }

  it('有未保存修改时点「取消」先确认，脚本不会被静默丢弃', async () => {
    await openCreateAndType('export default async () => { /* 手写脚本 */ }')

    fireEvent.click(screen.getByText('取消'))

    expect(screen.getByTestId('workflow-source-editor')).toBeTruthy()
    expect(screen.getByText(/放弃未保存的工作流/)).toBeTruthy()
    expect(screen.getByTestId('workflow-unsaved-hint')).toBeTruthy()

    fireEvent.click(screen.getByText('继续编辑'))
    await waitFor(() => expect(screen.queryByText(/放弃未保存的工作流/)).toBeNull())
    expect((screen.getByTestId('workflow-source-editor') as HTMLTextAreaElement).value).toContain(
      '手写脚本',
    )

    fireEvent.click(screen.getByText('取消'))
    fireEvent.click(screen.getByText('放弃修改'))
    await waitFor(() => expect(screen.queryByTestId('workflow-source-editor')).toBeNull())
  })

  it('没有改动时「取消」直接关闭（不弹确认）', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: [] })
    renderPanel('p1')
    await waitFor(() => expect(screen.getByTestId('workflow-add')).toBeTruthy())
    fireEvent.click(screen.getByTestId('workflow-add'))
    await waitFor(() => expect(screen.getByTestId('workflow-source-editor')).toBeTruthy())

    fireEvent.click(screen.getByText('取消'))

    await waitFor(() => expect(screen.queryByTestId('workflow-source-editor')).toBeNull())
    expect(screen.queryByText(/放弃未保存的工作流/)).toBeNull()
  })

  it('保存中关闭被拦下：弹窗与草稿都留着（失败原因不能随弹窗一起消失）', async () => {
    vi.mocked(workflowsAPI.save).mockImplementation(() => new Promise(() => {}))
    await openCreateAndType('export default async () => {}')
    fireEvent.change(screen.getByTestId('workflow-name-input'), { target: { value: 'slow-flow' } })

    fireEvent.click(screen.getByTestId('workflow-save'))
    await waitFor(() => expect(screen.getByText('保存中…')).toBeTruthy())

    fireEvent.click(screen.getByText('取消'))

    expect(screen.getByTestId('workflow-source-editor')).toBeTruthy()
    expect(screen.queryByText(/放弃未保存的工作流/)).toBeNull()
    expect((screen.getByTestId('workflow-source-editor') as HTMLTextAreaElement).value).toContain(
      'export default',
    )
  })

  it('脏稿时刷新被 beforeunload 拦截，放弃草稿后解除', async () => {
    vi.mocked(workflowsAPI.list).mockResolvedValue({ workflows: [] })
    renderPanel('p1')

    await waitFor(() => expect(screen.getByTestId('workflow-add')).toBeTruthy())
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    fireEvent.click(screen.getByTestId('workflow-add'))
    await waitFor(() => expect(screen.getByTestId('workflow-source-editor')).toBeTruthy())
    fireEvent.change(screen.getByTestId('workflow-source-editor'), {
      target: { value: 'export default async () => { /* 脏稿 */ }' },
    })
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByText('取消'))
    fireEvent.click(screen.getByText('放弃修改'))
    await waitFor(() => expect(screen.queryByTestId('workflow-source-editor')).toBeNull())
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })
})
