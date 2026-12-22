import type { TreeNode } from '@/components/FileTree.js'

export function findNode(node: TreeNode | null, path: string): TreeNode | null {
  if (!node) return null
  if (node.path === path) return node
  for (const c of node.children ?? []) {
    const found = findNode(c, path)
    if (found) return found
  }
  return null
}

export function setChildren(node: TreeNode, path: string, children: TreeNode[]): TreeNode {
  if (node.path === path) return { ...node, children }
  if (!node.children) return node
  return { ...node, children: node.children.map((c) => setChildren(c, path, children)) }
}
