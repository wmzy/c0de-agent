import { createRoutes, MemoryRouter, View } from '@native-router/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantTextBlock } from '@/components/session/AssistantTextBlock.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const testRoutes = createRoutes({
  children: [
    { path: '/projects/:projectId', component: () => TestView },
    { path: '/projects/:projectId/sessions/:sessionId', component: () => TestView },
  ],
})

function TestView() {
  return <AssistantTextBlock text="@[src/a.ts:1-2]" />
}

async function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter routes={testRoutes} initialEntries={[path]}>
        <View />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await act(async () => {})
}

function okBody(content: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ path: 'src/a.ts', content }),
    text: async () => JSON.stringify({ path: 'src/a.ts', content }),
  }
}

describe('CodeReference', () => {
  it('展开引用时按路由项目读文件', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(String(url))
        return okBody('line1\nline2')
      }),
    )
    await renderAt('/projects/p1/sessions/s1')
    fireEvent.click(screen.getByTestId('code-ref-toggle'))
    await waitFor(() => {
      expect(screen.getByTestId('code-ref-body').textContent).toContain('line1')
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('/api/files/src/a.ts')
    expect(calls[0]).toContain('projectId=p1')
  })

  it('读取失败时显示服务端原因并可重试', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({ error: { code: 'NOT_FOUND', message: '文件不存在：src/a.ts' } }),
      text: async () =>
        JSON.stringify({ error: { code: 'NOT_FOUND', message: '文件不存在：src/a.ts' } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    await renderAt('/projects/p1')
    fireEvent.click(screen.getByTestId('code-ref-toggle'))
    const errorBox = await screen.findByTestId('code-ref-error')
    expect(errorBox.textContent).toContain('文件不存在：src/a.ts')
    expect(errorBox.getAttribute('role')).toBe('alert')

    const before = fetchMock.mock.calls.length
    fireEvent.click(within(errorBox).getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
    })
  })
})
