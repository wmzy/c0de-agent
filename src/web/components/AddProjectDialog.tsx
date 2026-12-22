import { DirectoryProjectDialog } from '@/components/DirectoryProjectDialog.js'
import { currentProjectKey, projectAPI, projectsKey } from '@/services/project.js'
import type { Project } from '@/types/index.js'

type AddProjectDialogProps = {
  onClose: () => void
  onCreated?: (project: Project) => void
}

export function AddProjectDialog({ onClose, onCreated }: AddProjectDialogProps) {
  return (
    <DirectoryProjectDialog
      title="添加项目"
      hint="输入目录名可递归搜索深层目录，或在文件树中浏览选择。"
      placeholder="/path/to/your/project"
      testId="add-project"
      pendingLabel="创建中…"
      confirmLabel="添加"
      mutationFn={(dir) => projectAPI.fromDirectory(dir)}
      invalidations={[projectsKey(), currentProjectKey()]}
      onSuccess={(project) => onCreated?.(project)}
      onClose={onClose}
    />
  )
}

export type { AddProjectDialogProps }
