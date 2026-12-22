import { useMatched, useRouter } from '@native-router/react'
import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type SidebarTab, SidebarTabs } from '@/components/SidebarTabs.js'
import { TopBar } from '@/components/TopBar.js'
import {
  type DirtyProbe,
  type FileChangeGuard,
  type FileSelection,
  FileSelectionContext,
  type LineRange,
} from '@/contexts/FileSelectionContext.js'
import { FileReferenceProvider } from '@/contexts/ReferenceContext.js'
import { useTerminal } from '@/hooks/useTerminal.js'
import { navigateTo } from '@/navigateTo.js'
import { projectAPI, projectKey } from '@/services/project.js'
import { messageOf } from '@/utils/errors.js'
import { storageGet, storageSet } from '@/utils/storage.js'
import { ChatView } from '@/views/ChatView.js'
import { FileBrowser } from '@/views/FileBrowser.js'
import { FilePreview } from '@/views/FilePreview.js'
import { Layout } from '@/views/Layout.js'
import { NotFound } from '@/views/NotFound.js'
import { SessionList } from '@/views/SessionList.js'

const TerminalPanel = lazy(async () => {
  const mod = await import('@/components/TerminalPanel.js')
  return { default: mod.TerminalPanel }
})

export function ChatPage() {
  const { params } = useMatched()
  const projectId = params.projectId
  const sessionId = params.sessionId
  const router = useRouter()
  const terminal = useTerminal(projectId ?? '')

  const {
    data: project,
    isError: projectFailed,
    error: projectError,
    refetch: refetchProject,
  } = useQuery({
    queryKey: projectKey(projectId ?? ''),
    queryFn: () => {
      if (!projectId) throw new Error('projectId is required')
      return projectAPI.get(projectId)
    },
    enabled: !!projectId,
  })
  const cwdLoadError = useMemo(
    () =>
      projectFailed
        ? { message: messageOf(projectError), retry: () => void refetchProject() }
        : null,
    [projectFailed, projectError, refetchProject],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === '`') {
        e.preventDefault()
        terminal.toggleOpen()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [terminal])
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [revealRange, setRevealRange] = useState<LineRange | null>(null)
  const guardRef = useRef<FileChangeGuard | null>(null)
  const registerGuard = useCallback((fn: FileChangeGuard | null) => {
    guardRef.current = fn
  }, [])
  const dirtyProbeRef = useRef<DirtyProbe | null>(null)
  const registerDirtyProbe = useCallback((fn: DirtyProbe | null) => {
    dirtyProbeRef.current = fn
  }, [])
  const hasUnsavedEdits = useCallback(() => dirtyProbeRef.current?.() === true, [])
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(
    () => (storageGet('c0de-agent:sidebarTab') as SidebarTab) ?? 'sessions',
  )
  const switchTab = (t: SidebarTab) => {
    setSidebarTab(t)
    storageSet('c0de-agent:sidebarTab', t)
  }

  const fileCtx: FileSelection = {
    selectedFile,
    openFile: (path: string, range?: LineRange) => {
      if (guardRef.current?.({ path, range }) === false) return
      setSelectedFile(path)
      setRevealRange(range ?? null)
    },
    closeFile: () => {
      if (guardRef.current?.(null) === false) return
      setSelectedFile(null)
      setRevealRange(null)
    },
    revealRange,
    registerGuard,
    registerDirtyProbe,
    hasUnsavedEdits,
  }

  const firstProjectRef = useRef(projectId)
  useEffect(() => {
    if (firstProjectRef.current === projectId) return
    firstProjectRef.current = projectId
    setSelectedFile(null)
    setRevealRange(null)
  }, [projectId])

  if (!projectId) return <Layout header={<TopBar />} main={<NotFound />} />

  return (
    <FileReferenceProvider>
      <FileSelectionContext.Provider value={fileCtx}>
        <Layout
          header={<TopBar />}
          sidebar={
            <SidebarTabs
              activeTab={sidebarTab}
              onSwitch={switchTab}
              sessions={
                <SessionList
                  projectId={projectId}
                  activeId={sessionId ?? null}
                  onSelect={(id) =>
                    navigateTo(router, '/projects/:projectId/sessions/:sessionId', {
                      params: { projectId, sessionId: id },
                    })
                  }
                  onNewSession={() =>
                    navigateTo(router, '/projects/:projectId', { params: { projectId } })
                  }
                  onDeleted={(id) => {
                    if (id === (sessionId ?? null)) {
                      navigateTo(router, '/projects/:projectId', { params: { projectId } })
                    }
                  }}
                />
              }
              files={
                <FileBrowser
                  projectId={projectId}
                  onPick={(p) => fileCtx.openFile(p)}
                  onDelete={(p) => {
                    if (selectedFile === p || selectedFile?.startsWith(`${p}/`)) {
                      fileCtx.closeFile()
                    }
                  }}
                />
              }
            />
          }
          main={
            <ChatView
              projectId={projectId}
              sessionId={sessionId ?? null}
              terminalToggle={{ open: terminal.open, onToggle: terminal.toggleOpen }}
            />
          }
          panel={selectedFile ? <FilePreview projectId={projectId} path={selectedFile} /> : null}
          terminal={
            <Suspense fallback={null}>
              <TerminalPanel
                terminal={terminal}
                cwd={project?.worktree}
                projectId={projectId}
                cwdLoadError={cwdLoadError}
              />
            </Suspense>
          }
        />
      </FileSelectionContext.Provider>
    </FileReferenceProvider>
  )
}
