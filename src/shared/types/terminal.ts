export interface PTYInfo {
  id: string
  pid: number
  title: string
  cols: number
  rows: number
  cwd: string
  shell: string
  projectId?: string
}
