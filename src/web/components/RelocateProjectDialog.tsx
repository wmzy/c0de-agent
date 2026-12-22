import { useQueryClient } from '@tanstack/react-query'
import { DirectoryProjectDialog } from '@/components/DirectoryProjectDialog.js'
import { invalidateSessionLists } from '@/hooks/useSession.js'
import { currentProjectKey, projectAPI, projectsKey } from '@/services/project.js'
import type { Project } from '@/types/index.js'

type RelocateProjectDialogProps = {
  project: Project
  onClose: () => void
  onRelocated?: (project: Project) => void
}

export function RelocateProjectDialog({
  project,
  onClose,
  onRelocated,
}: RelocateProjectDialogProps) {
  const qc = useQueryClient()
  return (
    <DirectoryProjectDialog
      title="重新定位项目"
      hint="项目目录已失效（被移动或重命名）。输入新目录路径后，会话与看板将整体迁移到新位置——无需删除项目，看板不会丢失。"
      placeholder="/new/path/to/project"
      testId="relocate-project"
      pendingLabel="迁移中…"
      confirmLabel="重新定位"
      mutationFn={(dir) => projectAPI.relocate(project.id, dir)}
      invalidations={[projectsKey(), currentProjectKey()]}
      onSuccess={(res) => {
        void invalidateSessionLists(qc)
        onRelocated?.(res.project)
      }}
      onClose={onClose}
    />
  )
}
