import { createRoutes, MemoryRouter } from '@native-router/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfigProvider } from '@/contexts/ConfigContext.js'
import { FileSelectionContext } from '@/contexts/FileSelectionContext.js'
import { pendingFirstMessage } from '@/hooks/pendingFirstMessage.js'
import { sessionAPI } from '@/services/session.js'
import { ChatView } from '@/views/ChatView.js'

function TestView() {
  return null
}
const draftRoutes = createRoutes({
  children: [
    { path: '/projects/:projectId', component: () => TestView },
    { path: '/projects/:projectId/sessions/:sessionId', component: () => TestView },
  ],
})

vi.mock('@/services/commands.js', () => ({
  commandsAPI: { list: vi.fn().mockResolvedValue({ commands: [] }) },
  commandsRootKey: () => ['commands'],
}))
vi.mock('@/services/workflows.js', () => {
  const workflowsAPI = { list: vi.fn().mockResolvedValue({ workflows: [] }) }
  return {
    workflowsAPI,
    workflowsQueryOptions: (projectId?: string) => ({
      queryKey: ['workflows', projectId],
      queryFn: () => workflowsAPI.list(projectId),
    }),
  }
})
vi.mock('@/services/permission.js', () => ({
  permissionAPI: {
    getMode: vi.fn().mockResolvedValue({ mode: 'default' }),
    setMode: vi.fn().mockResolvedValue({ mode: 'auto' }),
    removeAlwaysAllow: vi.fn().mockResolvedValue({ alwaysAllow: [] }),
  },
  broadcastModeChange: vi.fn(),
  subscribeModeChange: vi.fn(() => () => {}),
}))
vi.mock('@/services/agent.js', () => {
  const agentAPI = {
    listAgents: vi.fn().mockResolvedValue({ agents: [] }),
    activeSubagents: vi.fn().mockResolvedValue({ active: [] }),
  }
  return {
    agentAPI,
    agentsQueryOptions: () => ({
      queryKey: ['agents'],
      queryFn: () => agentAPI.listAgents(),
    }),
    agentsKey: () => ['agents'],
  }
})
vi.mock('@/hooks/useComposerDefaults.js', () => ({
  useComposerDefaults: () => ({
    selection: { provider: '', model: '' },
    setSelection: vi.fn(),
    enabledTools: null,
    setEnabledTools: vi.fn(),
    agentName: 'default',
    setAgentName: vi.fn(),
  }),
}))
vi.mock('@/hooks/useSupportsVision.js', () => ({ useSupportsVision: () => true }))

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

function renderDraft(hasUnsavedEdits: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (): ReactNode => (
    <MemoryRouter routes={draftRoutes} initialEntries={['/projects/p1']}>
      <QueryClientProvider client={qc}>
        <ConfigProvider>
          <FileSelectionContext.Provider
            value={{
              selectedFile: 'src/app.ts',
              openFile: () => {},
              closeFile: () => {},
              hasUnsavedEdits: () => hasUnsavedEdits,
            }}
          >
            <ChatView projectId="p1" sessionId={null} />
          </FileSelectionContext.Provider>
        </ConfigProvider>
      </QueryClientProvider>
    </MemoryRouter>
  )
  const view = render(ui())
  return act(async () => {}).then(() => view)
}

async function typeAndSend(text: string) {
  const editor = screen.getByTestId('composer-editor')
  editor.textContent = text
  fireEvent.input(editor)
  fireEvent.click(screen.getByTestId('send'))
}

describe('草稿页首条消息 · 预览面板有未保存修改', () => {
  it('不建会话、不导航，说清原因并把输入还回输入框', async () => {
    const create = vi
      .spyOn(sessionAPI, 'create')
      .mockResolvedValue({ id: 's-new' } as unknown as Awaited<
        ReturnType<typeof sessionAPI.create>
      >)
    await renderDraft(true)
    await screen.findByTestId('composer-editor')
    await typeAndSend('帮我看下这个 bug')

    await waitFor(() => expect(screen.getByTestId('send-error')).toBeInTheDocument())
    expect(screen.getByTestId('send-error').textContent).toContain('未保存的文件修改')
    expect(create).not.toHaveBeenCalled()
    expect(screen.getByTestId('send').textContent).toBe('发送')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByTestId('composer-editor').textContent).toBe('帮我看下这个 bug')
    expect(pendingFirstMessage.get('s-new')).toBeUndefined()
  })

  it('没有未保存修改时照常建会话并进入发送流程', async () => {
    const create = vi
      .spyOn(sessionAPI, 'create')
      .mockResolvedValue({ id: 's-ok' } as unknown as Awaited<ReturnType<typeof sessionAPI.create>>)
    await renderDraft(false)
    await screen.findByTestId('composer-editor')
    await typeAndSend('没有未保存修改')

    await waitFor(() => expect(create).toHaveBeenCalled())
    await waitFor(() => expect(pendingFirstMessage.get('s-ok')?.text).toBe('没有未保存修改'))
    create.mockRestore()
  })
})
