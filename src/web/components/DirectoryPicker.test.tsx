import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type KeyboardEvent as ReactKeyboardEvent, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectoryPicker } from '@/components/DirectoryPicker.js'

vi.mock('@/services/filesystem.js', () => ({
  filesystemAPI: {
    browse: vi.fn(),
    home: vi.fn(),
    search: vi.fn(),
  },
}))

const { filesystemAPI } = await import('@/services/filesystem.js')

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(filesystemAPI.home).mockResolvedValue({ path: '/home/user' })
  vi.mocked(filesystemAPI.browse).mockResolvedValue({ path: '/home/user', directories: [] })
  vi.mocked(filesystemAPI.search).mockResolvedValue({ items: [] })
})

afterEach(() => {
  cleanup()
})

function Controlled({
  initial = '',
  onChange,
  onKeyDown,
}: {
  initial?: string
  onChange?: (v: string) => void
  onKeyDown?: (e: ReactKeyboardEvent) => void
}) {
  const [v, setV] = useState(initial)
  return (
    <DirectoryPicker
      value={v}
      onChange={(next) => {
        setV(next)
        onChange?.(next)
      }}
      {...(onKeyDown ? { onKeyDown } : {})}
    />
  )
}

describe('DirectoryPicker', () => {
  it('挂载后自动导航到 home 并加载文件树', async () => {
    vi.mocked(filesystemAPI.browse).mockResolvedValue({
      path: '/home/user',
      directories: [
        { name: 'projects', path: '/home/user/projects' },
        { name: 'docs', path: '/home/user/docs' },
      ],
    })
    render(<DirectoryPicker value="" onChange={vi.fn()} />)
    await waitFor(() => {
      expect(filesystemAPI.browse).toHaveBeenCalledWith('/home/user')
    })
    await waitFor(() => {
      expect(screen.getByText('user')).toBeTruthy()
    })
  })

  it('home 读取失败给出原因与重试，重试成功后加载文件树', async () => {
    vi.mocked(filesystemAPI.home).mockRejectedValueOnce({ message: 'home boom' })
    vi.mocked(filesystemAPI.browse).mockResolvedValue({ path: '/home/user', directories: [] })
    render(<DirectoryPicker value="" onChange={vi.fn()} />)

    const errBox = await screen.findByTestId('directory-picker-error')
    expect(errBox.textContent).toContain('home boom')
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/home/user'))
    await waitFor(() => expect(screen.queryByTestId('directory-picker-error')).toBeNull())
  })

  it('首次自动导航到 home 不回填宿主值（浏览 ≠ 选择）', async () => {
    const onChange = vi.fn()
    render(<DirectoryPicker value="" onChange={onChange} />)
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/home/user'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('用户主动导航（~ 按钮）仍回填宿主值', async () => {
    const onChange = vi.fn()
    render(<DirectoryPicker value="" onChange={onChange} start="/tmp" />)
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/tmp'))

    fireEvent.click(screen.getByLabelText('home'))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('~'))
  })

  it('纯名字输入触发递归搜索并显示建议', async () => {
    vi.mocked(filesystemAPI.search).mockResolvedValue({ items: ['projects/c0de-agent'] })
    render(<Controlled />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())

    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'c0de' } })

    await waitFor(() => {
      expect(filesystemAPI.search).toHaveBeenCalledWith('/home/user', 'c0de', 50)
    })
    await waitFor(() => {
      expect(screen.getByText(/c0de-agent/)).toBeTruthy()
    })
  })

  it('点击目录建议触发导航（加载该目录到树）', async () => {
    vi.mocked(filesystemAPI.search).mockResolvedValue({ items: ['projects'] })
    let browseCalls = 0
    vi.mocked(filesystemAPI.browse).mockImplementation(async (path: string) => {
      browseCalls++
      if (path === '/home/user') return { path, directories: [] }
      return { path, directories: [{ name: 'c0de-agent', path: `${path}/c0de-agent` }] }
    })
    render(<Controlled />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())

    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'pro' } })
    await waitFor(() => expect(screen.queryByTestId('suggestion-0')).toBeTruthy())

    fireEvent.click(screen.getByTestId('suggestion-0'))
    await waitFor(() => {
      expect(browseCalls).toBeGreaterThan(1)
    })
  })

  it('选择文件树节点同步 onChange + 选中栏', async () => {
    vi.mocked(filesystemAPI.browse).mockResolvedValue({
      path: '/home/user',
      directories: [{ name: 'projects', path: '/home/user/projects' }],
    })
    const onChange = vi.fn()
    render(<DirectoryPicker value="" onChange={onChange} />)
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/home/user'))
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())

    fireEvent.click(screen.getByTestId('toggle-/home/user'))
    await waitFor(() => expect(screen.getByText('projects')).toBeTruthy())

    fireEvent.click(screen.getByTestId('node-/home/user/projects'))
    expect(onChange).toHaveBeenCalledWith('/home/user/projects')
    await waitFor(() => {
      expect(screen.getByTestId('directory-picker-selection').textContent).toBe(
        '/home/user/projects',
      )
    })
  })

  it('home/根/父 按钮触发导航', async () => {
    vi.mocked(filesystemAPI.browse).mockResolvedValue({
      path: '/home/user',
      directories: [],
    })
    render(<DirectoryPicker value="" onChange={vi.fn()} start="/home/user/projects" />)
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/home/user/projects'))

    fireEvent.click(screen.getByLabelText('父目录'))
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/home/user'))
    fireEvent.click(screen.getByLabelText('根目录'))
    await waitFor(() => expect(filesystemAPI.browse).toHaveBeenCalledWith('/'))
  })

  it('导航失败展示后端原因并可重试', async () => {
    vi.mocked(filesystemAPI.browse).mockRejectedValue(
      Object.assign(new Error('没有权限读取该目录：/home/user'), {
        message: '没有权限读取该目录：/home/user',
      }),
    )
    render(<DirectoryPicker value="" onChange={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('directory-picker-error')).toBeTruthy())
    expect(screen.getByTestId('directory-picker-error').textContent).toContain('没有权限读取该目录')
    expect(screen.queryByText('读取失败')).toBeNull()

    const callsBefore = vi.mocked(filesystemAPI.browse).mock.calls.length
    vi.mocked(filesystemAPI.browse).mockResolvedValue({ path: '/home/user', directories: [] })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect(vi.mocked(filesystemAPI.browse).mock.calls.length).toBeGreaterThan(callsBefore),
    )
    await waitFor(() => expect(screen.queryByTestId('directory-picker-error')).toBeNull())
  })

  it('初始加载失败后重试成功：不回填宿主值（重试与首航同为 silent）', async () => {
    vi.mocked(filesystemAPI.browse).mockRejectedValueOnce(new Error('暂时读不到'))
    const onChange = vi.fn()
    render(<DirectoryPicker value="" onChange={onChange} />)
    await waitFor(() => expect(screen.getByTestId('directory-picker-error')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByTestId('directory-picker-error')).toBeNull())

    expect(onChange).not.toHaveBeenCalled()
  })

  it('子目录加载失败展示原因与重试，而不是「（空）」', async () => {
    vi.mocked(filesystemAPI.browse).mockResolvedValue({
      path: '/home/user',
      directories: [{ name: 'locked', path: '/home/user/locked' }],
    })
    render(<DirectoryPicker value="" onChange={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('toggle-/home/user')).toBeTruthy())
    fireEvent.click(screen.getByTestId('toggle-/home/user'))
    await waitFor(() => expect(screen.getByTestId('toggle-/home/user/locked')).toBeTruthy())

    vi.mocked(filesystemAPI.browse).mockRejectedValue(
      Object.assign(new Error('x'), { message: '没有权限读取该目录：/home/user/locked' }),
    )
    fireEvent.click(screen.getByTestId('toggle-/home/user/locked'))
    await waitFor(() =>
      expect(screen.getByTestId('load-error-/home/user/locked').textContent).toContain(
        '没有权限读取该目录',
      ),
    )
    expect(screen.queryByText('（空）')).toBeNull()

    vi.mocked(filesystemAPI.browse).mockResolvedValue({
      path: '/home/user/locked',
      directories: [{ name: 'inner', path: '/home/user/locked/inner' }],
    })
    fireEvent.click(screen.getByTestId('load-retry-/home/user/locked'))
    await waitFor(() => expect(screen.queryByTestId('load-error-/home/user/locked')).toBeNull())
    expect(screen.getByTestId('toggle-/home/user/locked/inner')).toBeTruthy()
  })

  it('ArrowDown/Up 移动建议索引', async () => {
    vi.mocked(filesystemAPI.search).mockResolvedValue({ items: ['a', 'b'] })
    render(<Controlled />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'x' } })
    await waitFor(() => expect(screen.queryByTestId('suggestion-0')).toBeTruthy())

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getByTestId('suggestion-0').getAttribute('data-active')).not.toBeNull()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getByTestId('suggestion-1').getAttribute('data-active')).not.toBeNull()
  })

  it('受控 value 透传到输入框', async () => {
    render(<DirectoryPicker value="/custom/path" onChange={vi.fn()} />)
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    expect(input.value).toBe('/custom/path')
  })

  it('IME 组合中的回车不选建议、不导航（中文输入法确认候选）', async () => {
    vi.mocked(filesystemAPI.search).mockResolvedValue({ items: ['projects'] })
    let browseCalls = 0
    vi.mocked(filesystemAPI.browse).mockImplementation(async (path: string) => {
      browseCalls++
      return { path, directories: [] }
    })
    render(<Controlled />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: '项' } })
    await waitFor(() => expect(screen.queryByTestId('suggestion-0')).toBeTruthy())
    const browseBefore = browseCalls

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(browseCalls).toBe(browseBefore)
    expect(screen.queryByTestId('suggestion-0')).toBeTruthy()
  })

  it('未消费的 Escape 透传给宿主（建议列表未打开）', async () => {
    const onKeyDown = vi.fn()
    render(<DirectoryPicker value="" onChange={vi.fn()} onKeyDown={onKeyDown} />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement

    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onKeyDown).toHaveBeenCalledTimes(1)
    expect(onKeyDown.mock.calls[0]?.[0]?.key).toBe('Escape')
  })

  it('建议列表打开时 Escape 只关建议、不透传（层级消费）', async () => {
    vi.mocked(filesystemAPI.search).mockResolvedValue({ items: ['projects'] })
    const onKeyDown = vi.fn()
    render(<Controlled onKeyDown={onKeyDown} />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'pro' } })
    await waitFor(() => expect(screen.queryByTestId('suggestion-0')).toBeTruthy())

    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onKeyDown).not.toHaveBeenCalled()
    expect(screen.queryByTestId('suggestion-0')).toBeNull()
  })

  it('无建议可消费时 Enter 透传给宿主（表单提交）', async () => {
    const onKeyDown = vi.fn()
    render(<DirectoryPicker value="" onChange={vi.fn()} onKeyDown={onKeyDown} />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onKeyDown).toHaveBeenCalledTimes(1)
    expect(onKeyDown.mock.calls[0]?.[0]?.key).toBe('Enter')
  })

  it('建议列表打开时 Enter 选建议、不透传', async () => {
    vi.mocked(filesystemAPI.search).mockResolvedValue({ items: ['projects'] })
    const onKeyDown = vi.fn()
    let browseCalls = 0
    vi.mocked(filesystemAPI.browse).mockImplementation(async (path: string) => {
      browseCalls++
      return { path, directories: [] }
    })
    render(<Controlled onKeyDown={onKeyDown} />)
    await waitFor(() => expect(filesystemAPI.home).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('user')).toBeTruthy())
    const input = screen.getByTestId('directory-picker-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'pro' } })
    await waitFor(() => expect(screen.queryByTestId('suggestion-0')).toBeTruthy())
    const browseBefore = browseCalls

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onKeyDown).not.toHaveBeenCalled()
    await waitFor(() => expect(browseCalls).toBeGreaterThan(browseBefore))
  })
})
