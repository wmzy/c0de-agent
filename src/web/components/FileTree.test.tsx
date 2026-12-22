import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TreeNode } from '@/components/FileTree.js'
import { FileTree } from '@/components/FileTree.js'

afterEach(cleanup)

function gitStatusOf(text: string): string | null {
  return (
    screen.getByText(text).closest('[data-git-status]')?.getAttribute('data-git-status') ?? null
  )
}

const tree: TreeNode = {
  name: 'root',
  path: '/root',
  children: [
    { name: 'a', path: '/root/a', children: [{ name: 'a1', path: '/root/a/a1' }] },
    { name: 'b', path: '/root/b' },
  ],
}

const flatTree: TreeNode = {
  name: 'root',
  path: '.',
  type: 'directory',
  children: [
    { name: 'a.ts', path: 'a.ts', type: 'file' },
    { name: 'b.ts', path: 'b.ts', type: 'file' },
    { name: 'c.ts', path: 'c.ts', type: 'file' },
  ],
}

function renderFlatTree() {
  return render(
    <FileTree
      root={flatTree}
      expanded={new Set(['.'])}
      selected={null}
      loadingPaths={new Set()}
      onToggle={vi.fn()}
      onSelect={vi.fn()}
      directoryClickMode="toggle"
      hideRoot
    />,
  )
}

describe('FileTree', () => {
  it('渲染根节点', () => {
    render(
      <FileTree
        root={tree}
        expanded={new Set()}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(screen.getByText('root')).toBeTruthy()
    expect(screen.queryByText('a')).toBeNull()
  })

  it('展开节点渲染子节点', () => {
    render(
      <FileTree
        root={tree}
        expanded={new Set(['/root'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(screen.getByText('a')).toBeTruthy()
    expect(screen.getByText('b')).toBeTruthy()
  })

  it('点击 toggle 触发 onToggle', () => {
    const onToggle = vi.fn()
    render(
      <FileTree
        root={tree}
        expanded={new Set()}
        selected={null}
        loadingPaths={new Set()}
        onToggle={onToggle}
        onSelect={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('toggle-/root'))
    expect(onToggle).toHaveBeenCalledWith('/root')
  })

  it('点击节点名触发 onSelect', () => {
    const onSelect = vi.fn()
    render(
      <FileTree
        root={tree}
        expanded={new Set(['/root'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={onSelect}
      />,
    )
    fireEvent.click(screen.getByTestId('node-/root/a'))
    expect(onSelect).toHaveBeenCalledWith('/root/a')
  })

  it('递归渲染深层节点', () => {
    render(
      <FileTree
        root={tree}
        expanded={new Set(['/root', '/root/a'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(screen.getByText('a1')).toBeTruthy()
  })

  it('加载中显示提示', () => {
    render(
      <FileTree
        root={{ name: 'root', path: '/root', children: [] }}
        expanded={new Set(['/root'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(screen.getByText('（空）')).toBeTruthy()
  })

  it('root 为 null 不渲染', () => {
    const { container } = render(
      <FileTree
        root={null}
        expanded={new Set()}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('传入 onMention 时文件和目录节点都渲染 @ 按钮，点击调用', () => {
    const onMention = vi.fn()
    const fileTree: TreeNode = {
      name: 'root',
      path: '/root',
      children: [
        { name: 'a.ts', path: '/root/a.ts', type: 'file' },
        { name: 'dir', path: '/root/dir', type: 'directory', children: [] },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['/root'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        onMention={onMention}
      />,
    )
    expect(screen.getByTestId('mention-/root/a.ts')).toBeTruthy()
    expect(screen.getByTestId('mention-/root/dir')).toBeTruthy()
    fireEvent.click(screen.getByTestId('mention-/root/a.ts'))
    expect(onMention).toHaveBeenCalledWith('/root/a.ts')
    fireEvent.click(screen.getByTestId('mention-/root/dir'))
    expect(onMention).toHaveBeenCalledWith('/root/dir')
  })

  it('未传入 onMention 时不渲染 @ 按钮', () => {
    render(
      <FileTree
        root={{
          name: 'root',
          path: '/root',
          children: [{ name: 'a.ts', path: '/root/a.ts', type: 'file' }],
        }}
        expanded={new Set(['/root'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('mention-/root/a.ts')).toBeNull()
  })

  it('传入 gitStatusMap 时文件节点按状态高亮', () => {
    const onMention = vi.fn()
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      children: [
        { name: 'modified.ts', path: 'modified.ts', type: 'file' },
        { name: 'staged.ts', path: 'staged.ts', type: 'file' },
        { name: 'untracked.ts', path: 'untracked.ts', type: 'file' },
        { name: 'clean.ts', path: 'clean.ts', type: 'file' },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        onMention={onMention}
        gitStatusMap={{
          'modified.ts': 'modified',
          'staged.ts': 'staged',
          'untracked.ts': 'untracked',
        }}
      />,
    )
    expect(gitStatusOf('modified.ts')).toBe('modified')
    expect(gitStatusOf('staged.ts')).toBe('staged')
    expect(gitStatusOf('untracked.ts')).toBe('untracked')
    expect(gitStatusOf('clean.ts')).toBeNull()
  })

  it('目录节点按后代最高优先级状态聚合高亮', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      children: [
        {
          name: 'src',
          path: 'src',
          type: 'directory',
          children: [{ name: 'a.ts', path: 'src/a.ts', type: 'file' }],
        },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.', 'src'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        gitStatusMap={{ 'src/a.ts': 'modified' }}
      />,
    )
    expect(gitStatusOf('src')).toBe('modified')
    expect(gitStatusOf('a.ts')).toBe('modified')
  })

  it('节点 ignored 属性驱动灰显（data-ignored）', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      children: [
        { name: 'ignored.txt', path: 'ignored.txt', type: 'file', ignored: true },
        { name: 'normal.txt', path: 'normal.txt', type: 'file' },
        {
          name: 'build',
          path: 'build',
          type: 'directory',
          ignored: true,
          children: [{ name: 'out.js', path: 'build/out.js', type: 'file' }],
        },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.', 'build'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
      />,
    )
    expect(screen.getByText('ignored.txt').closest('[data-ignored]')).toBeTruthy()
    expect(screen.getByText('normal.txt').closest('[data-ignored]')).toBeNull()
    expect(screen.getByText('build').closest('[data-ignored]')).toBeTruthy()
  })

  it('hideRoot 时不渲染根节点本身，直接渲染子项', () => {
    const fileTree: TreeNode = {
      name: 'my-project',
      path: '.',
      type: 'directory',
      children: [
        { name: 'a.ts', path: 'a.ts', type: 'file' },
        {
          name: 'src',
          path: 'src',
          type: 'directory',
          children: [{ name: 'b.ts', path: 'src/b.ts', type: 'file' }],
        },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        hideRoot
      />,
    )
    expect(screen.queryByText('my-project')).toBeNull()
    expect(screen.getByText('a.ts')).toBeInTheDocument()
    expect(screen.getByText('src')).toBeInTheDocument()
  })

  it('暴露 tree/treeitem aria 语义（label/level/selected）', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      type: 'directory',
      children: [
        { name: 'a.ts', path: 'a.ts', type: 'file' },
        {
          name: 'src',
          path: 'src',
          type: 'directory',
          children: [{ name: 'b.ts', path: 'src/b.ts', type: 'file' }],
        },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.', 'src'])}
        selected="src/b.ts"
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        label="项目文件树"
        hideRoot
      />,
    )
    expect(screen.getByRole('tree', { name: '项目文件树' })).toBeInTheDocument()
    const topNode = screen.getByTestId('node-a.ts').closest('[role="treeitem"]')
    expect(topNode?.getAttribute('aria-level')).toBe('1')
    const srcNode = screen.getByTestId('node-src').closest('[role="treeitem"]')
    expect(srcNode?.getAttribute('aria-level')).toBe('1')
    const bNode = screen.getByTestId('node-src/b.ts').closest('[role="treeitem"]')
    expect(bNode?.getAttribute('aria-level')).toBe('2')
    expect(bNode?.getAttribute('aria-selected')).toBe('true')
    expect(topNode?.getAttribute('aria-selected')).toBe('false')
  })

  it('嵌套 treeitem 归属于 role=group 容器', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      type: 'directory',
      children: [
        {
          name: 'src',
          path: 'src',
          type: 'directory',
          children: [{ name: 'b.ts', path: 'src/b.ts', type: 'file' }],
        },
      ],
    }
    render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.', 'src'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        hideRoot
      />,
    )
    const child = screen.getByTestId('node-src/b.ts').closest('[role="treeitem"]')
    expect(child?.closest('[role="group"]')).toBeTruthy()
  })

  it('漫游 tabindex：整棵树只有一个可 Tab 进入的节点，方向键在节点间移动', () => {
    renderFlatTree()
    const treeitems = screen.getAllByRole('treeitem')
    const paths = treeitems.map((el) => (el as HTMLElement).dataset.path)

    expect(treeitems.filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1)
    expect(treeitems.filter((el) => el.getAttribute('tabindex') === '0')[0]).toHaveAttribute(
      'data-path',
      'a.ts',
    )

    const current = () =>
      screen
        .getAllByRole('treeitem')
        .find((el) => el.getAttribute('tabindex') === '0')
        ?.getAttribute('data-path')

    const first = treeitems[0]
    first?.focus()
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowDown' })
    expect(current()).toBe(paths[1])
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowDown' })
    expect(current()).toBe(paths[2])
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowDown' })
    expect(current()).toBe(paths[2])
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowUp' })
    expect(current()).toBe(paths[1])
    fireEvent.keyDown(first as HTMLElement, { key: 'Home' })
    expect(current()).toBe(paths[0])
    fireEvent.keyDown(first as HTMLElement, { key: 'End' })
    expect(current()).toBe(paths[2])
  })

  it('点击（或程序化聚焦）某个节点后，方向键从该节点继续而不是回到旧位置', () => {
    renderFlatTree()
    const current = () =>
      screen
        .getAllByRole('treeitem')
        .find((el) => el.getAttribute('tabindex') === '0')
        ?.getAttribute('data-path')

    expect(current()).toBe('a.ts')
    const middle = screen.getByTestId('node-b.ts').closest('[role="treeitem"]') as HTMLElement
    fireEvent.focus(middle)
    expect(current()).toBe('b.ts')

    fireEvent.keyDown(middle, { key: 'ArrowDown' })
    expect(current()).toBe('c.ts')
    fireEvent.keyDown(middle, { key: 'ArrowUp' })
    expect(current()).toBe('b.ts')
  })

  it('折叠目录后被折叠的子节点不再占用方向键停留位', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      type: 'directory',
      children: [
        { name: 'a.ts', path: 'a.ts', type: 'file' },
        {
          name: 'src',
          type: 'directory',
          path: 'src',
          children: [{ name: 'b.ts', path: 'src/b.ts', type: 'file' }],
        },
      ],
    }
    const { rerender } = render(
      <FileTree
        root={fileTree}
        expanded={new Set(['.'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        hideRoot
      />,
    )
    const count = () => screen.getAllByRole('treeitem').length
    expect(count()).toBe(2)

    rerender(
      <FileTree
        root={fileTree}
        expanded={new Set(['.', 'src'])}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        directoryClickMode="toggle"
        hideRoot
      />,
    )
    expect(count()).toBe(3)
  })

  it('未传 label 时 tree 使用默认 aria-label「文件树」', () => {
    render(
      <FileTree
        root={tree}
        expanded={new Set()}
        selected={null}
        loadingPaths={new Set()}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
      />,
    )
    expect(screen.getByRole('tree', { name: '文件树' })).toBeInTheDocument()
  })

  it('树数据到达时不把焦点从树外的输入框抢进树', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      type: 'directory',
      children: [
        { name: 'a.ts', path: 'a.ts', type: 'file' },
        { name: 'b.ts', path: 'b.ts', type: 'file' },
      ],
    }
    function Harness({ loaded }: { loaded: boolean }) {
      return (
        <>
          <input data-testid="outside" />
          <FileTree
            root={loaded ? fileTree : null}
            expanded={new Set(['.'])}
            selected={null}
            loadingPaths={new Set()}
            onToggle={vi.fn()}
            onSelect={vi.fn()}
            directoryClickMode="toggle"
            hideRoot
          />
        </>
      )
    }
    const { rerender } = render(<Harness loaded={false} />)
    const outside = screen.getByTestId('outside')
    outside.focus()

    rerender(<Harness loaded />)

    expect(screen.getAllByRole('treeitem').length).toBe(2)
    expect(document.activeElement).toBe(outside)
  })

  describe('Enter/空格激活漫游焦点所在的节点', () => {
    const fileTree: TreeNode = {
      name: 'root',
      path: '.',
      type: 'directory',
      children: [
        { name: 'a.ts', path: 'a.ts', type: 'file' },
        { name: 'd', path: 'd', type: 'directory', children: [] },
        { name: 'z.ts', path: 'z.ts', type: 'file' },
      ],
    }

    function renderTree() {
      const onSelect = vi.fn()
      const onToggle = vi.fn()
      render(
        <FileTree
          root={fileTree}
          expanded={new Set(['.', 'd'])}
          selected={null}
          loadingPaths={new Set()}
          onToggle={onToggle}
          onSelect={onSelect}
          directoryClickMode="toggle"
          hideRoot
        />,
      )
      return { onSelect, onToggle }
    }

    function item(path: string): HTMLElement {
      return screen
        .getAllByRole('treeitem')
        .find((el) => (el as HTMLElement).dataset.path === path) as HTMLElement
    }

    it('文件：Enter 与空格都等价于点击行名（打开文件）', () => {
      const { onSelect } = renderTree()
      const file = item('z.ts')
      fireEvent.focus(file)
      fireEvent.keyDown(file, { key: 'Enter' })
      expect(onSelect).toHaveBeenCalledWith('z.ts')
      fireEvent.keyDown(file, { key: ' ' })
      expect(onSelect).toHaveBeenCalledTimes(2)
    })

    it('目录：按 directoryClickMode=toggle 走展开/折叠', () => {
      const { onSelect, onToggle } = renderTree()
      const dir = item('d')
      fireEvent.focus(dir)
      fireEvent.keyDown(dir, { key: 'Enter' })
      expect(onToggle).toHaveBeenCalledWith('d')
      expect(onSelect).not.toHaveBeenCalled()
    })

    it('行内按钮上的 Enter 不再被容器激活一次（避免重复触发）', () => {
      const { onSelect, onToggle } = renderTree()
      fireEvent.keyDown(screen.getByTestId('node-a.ts'), { key: 'Enter' })
      fireEvent.keyDown(screen.getByTestId('toggle-d'), { key: ' ' })
      expect(onSelect).not.toHaveBeenCalled()
      expect(onToggle).not.toHaveBeenCalled()
    })
  })
})
