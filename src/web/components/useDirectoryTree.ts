import { type Dispatch, type SetStateAction, useCallback, useState } from 'react'
import type { TreeNode } from '@/components/FileTree.js'
import { setChildren } from '@/components/tree-utils.js'
import { type ScopeGuard, useScopeGuard } from '@/hooks/useScopeGuard.js'
import { messageOfOr } from '@/utils/errors.js'

export type DirectoryTree = {
  treeRoot: TreeNode | null
  setTreeRoot: Dispatch<SetStateAction<TreeNode | null>>
  expanded: Set<string>
  setExpanded: Dispatch<SetStateAction<Set<string>>>
  loadingPaths: Set<string>
  loadErrors: Map<string, string>
  loadChildren: (dirPath: string) => Promise<void>
  invalidate: () => void
  guard: ScopeGuard
}

export function useDirectoryTree(
  fetchChildren: (dirPath: string) => Promise<TreeNode[]>,
): DirectoryTree {
  const [treeRoot, setTreeRoot] = useState<TreeNode | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set())
  const [loadErrors, setLoadErrors] = useState<Map<string, string>>(new Map())
  const guard = useScopeGuard()

  const loadChildren = useCallback(
    async (dirPath: string) => {
      const gen = guard.token()
      setLoadingPaths((prev) => new Set(prev).add(dirPath))
      setLoadErrors((prev) => {
        if (!prev.has(dirPath)) return prev
        const next = new Map(prev)
        next.delete(dirPath)
        return next
      })
      try {
        const children = await fetchChildren(dirPath)
        if (guard.stale(gen)) return
        setTreeRoot((prev) => (prev ? setChildren(prev, dirPath, children) : prev))
      } catch (err) {
        if (guard.stale(gen)) return
        setLoadErrors((prev) => new Map(prev).set(dirPath, messageOfOr(err, '无法读取该目录')))
      } finally {
        setLoadingPaths((prev) => {
          const next = new Set(prev)
          next.delete(dirPath)
          return next
        })
      }
    },
    [fetchChildren, guard],
  )

  const invalidate = useCallback(() => {
    guard.invalidate()
    setTreeRoot(null)
    setExpanded(new Set())
    setLoadingPaths(new Set())
    setLoadErrors(new Map())
  }, [guard])

  return {
    treeRoot,
    setTreeRoot,
    expanded,
    setExpanded,
    loadingPaths,
    loadErrors,
    loadChildren,
    invalidate,
    guard,
  }
}
