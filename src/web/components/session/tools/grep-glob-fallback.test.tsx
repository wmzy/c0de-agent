import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FallbackToolView } from '@/components/session/tools/FallbackToolView.js'
import { PatternToolView } from '@/components/session/tools/PatternToolView.js'

describe('PatternToolView（grep：noun=匹配）', () => {
  afterEach(cleanup)

  it('渲染输出', () => {
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'foo' }}
        output={{ _tag: 'success', output: 'a.ts:1:foo' }}
        status="completed"
      />,
    )
    expect(screen.getByTestId('tool-output')).toHaveTextContent('a.ts:1:foo')
  })

  it('命中数被截断时必须说明，而不是把上限当全部', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `f.ts:${i + 1}: foo`).join('\n')
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'foo' }}
        output={{ _tag: 'success', output: lines, metadata: { count: 200, truncated: true } }}
        status="completed"
      />,
    )
    const note = screen.getByTestId('tool-match-truncated')
    expect(note).toHaveTextContent('已截断')
    expect(note).toHaveTextContent('200')
  })

  it('一个都没匹配到时说明「没有匹配」，而不是渲染成空白', () => {
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'nope' }}
        output={{ _tag: 'success', output: '', metadata: { count: 0, truncated: false } }}
        status="completed"
      />,
    )
    expect(screen.getByTestId('tool-match-empty')).toHaveTextContent('没有匹配')
    expect(screen.queryByTestId('tool-output')).toBeNull()
  })

  it('未截断且有命中时不加旁白', () => {
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'foo' }}
        output={{ _tag: 'success', output: 'a.ts:1:foo', metadata: { count: 1, truncated: false } }}
        status="completed"
      />,
    )
    expect(screen.queryByTestId('tool-match-truncated')).toBeNull()
    expect(screen.queryByTestId('tool-match-empty')).toBeNull()
  })

  it('截断但 count 缺失时不渲染双空格残句', () => {
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'foo' }}
        output={{ _tag: 'success', output: 'a.ts:1:foo', metadata: { truncated: true } }}
        status="completed"
      />,
    )
    const note = screen.getByTestId('tool-match-truncated')
    expect(note).toHaveTextContent('已截断')
    expect(note.textContent).not.toContain('仅显示前')
    expect(note.textContent).not.toMatch(/ {2}/)
  })
})

describe('PatternToolView（glob：noun=文件）', () => {
  afterEach(cleanup)

  it('渲染文件列表', () => {
    render(
      <PatternToolView
        noun="文件"
        input={{ pattern: '*.ts' }}
        output={{ _tag: 'success', output: 'a.ts\nb.ts' }}
        status="completed"
      />,
    )
    expect(screen.getByTestId('tool-output')).toHaveTextContent('a.ts')
  })

  it('0 个文件匹配时说明「没有匹配」，而不是渲染成空白', () => {
    render(
      <PatternToolView
        noun="文件"
        input={{ pattern: '*.rs' }}
        output={{ _tag: 'success', output: '', metadata: { count: 0 } }}
        status="completed"
      />,
    )
    expect(screen.getByTestId('tool-match-empty')).toHaveTextContent('没有匹配')
    expect(screen.queryByTestId('tool-output')).toBeNull()
  })

  it('截断但 count 非数字时不渲染双空格残句', () => {
    render(
      <PatternToolView
        noun="文件"
        input={{ pattern: '*.ts' }}
        output={{
          _tag: 'success',
          output: 'a.ts\nb.ts',
          metadata: { truncated: true, count: '200' },
        }}
        status="completed"
      />,
    )
    const note = screen.getByTestId('tool-match-truncated')
    expect(note).toHaveTextContent('已截断')
    expect(note.textContent).not.toContain('仅显示前')
    expect(note.textContent).not.toMatch(/ {2}/)
  })
})

describe('FallbackToolView', () => {
  afterEach(cleanup)

  it('拍平展示参数', () => {
    render(<FallbackToolView input={{ a: { b: { c: 1 } }, d: 2 }} tool="custom" />)
    expect(screen.getByTestId('fallback-args').textContent).toContain('a.b.c')
    expect(screen.getByTestId('fallback-args').textContent).toContain('1')
  })

  it('跳过 _parseError/_raw 容错标记（防御旧数据/边角）', () => {
    render(<FallbackToolView input={{ _parseError: 'x', _raw: '{', real: 1 }} tool="custom" />)
    const args = screen.getByTestId('fallback-args')
    expect(args.textContent).toContain('real')
    expect(args.textContent).not.toContain('_parseError')
    expect(args.textContent).not.toContain('_raw')
  })

  it('空入参不渲染参数区', () => {
    render(<FallbackToolView input={{}} tool="custom" />)
    expect(screen.queryByTestId('fallback-args')).toBeNull()
  })
})
