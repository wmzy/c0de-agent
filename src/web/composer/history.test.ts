import { describe, expect, it } from 'vitest'
import {
  canNavigateHistoryAtCursor,
  navigatePromptHistory,
  prependHistoryEntry,
} from '@/composer/history.js'

describe('canNavigateHistoryAtCursor', () => {
  it('↑ 仅在光标处于第一行时触发', () => {
    expect(canNavigateHistoryAtCursor('up', 'abc', 0)).toBe(true)
    expect(canNavigateHistoryAtCursor('up', 'abc', 3)).toBe(true)
    expect(canNavigateHistoryAtCursor('up', 'a\nb\nc', 4)).toBe(false)
    expect(canNavigateHistoryAtCursor('up', 'a\nb', 1)).toBe(true)
  })

  it('↓ 仅在历史回溯中且光标处于最后一行时触发', () => {
    expect(canNavigateHistoryAtCursor('down', 'a\nb', 3, true)).toBe(true)
    expect(canNavigateHistoryAtCursor('down', 'a\nb\nc', 2, true)).toBe(false)
    expect(canNavigateHistoryAtCursor('down', 'abc', 3, false)).toBe(false)
    expect(canNavigateHistoryAtCursor('down', 'a\nb', 3)).toBe(false)
  })
})

describe('prependHistoryEntry', () => {
  it('新条目插到最前', () => {
    const result = prependHistoryEntry(['old'], 'new')
    expect(result[0]).toBe('new')
    expect(result).toHaveLength(2)
  })

  it('与最新条目重复时不重复插入', () => {
    const result = prependHistoryEntry(['same'], 'same')
    expect(result).toEqual(['same'])
  })

  it('超过上限截断', () => {
    const entries = Array.from({ length: 100 }, (_, i) => `old${i}`)
    const result = prependHistoryEntry(entries, 'new', 100)
    expect(result).toHaveLength(100)
    expect(result[0]).toBe('new')
    expect(result[100]).toBeUndefined()
  })

  it('空文本不加入历史', () => {
    expect(prependHistoryEntry(['a'], '  ')).toEqual(['a'])
  })
})

describe('navigatePromptHistory', () => {
  const entries = ['third', 'second', 'first']

  it('↑ 从空闲态进入历史，返回最近提交的条目', () => {
    const r = navigatePromptHistory({ entries, currentIndex: -1, direction: 'up', draft: '' })
    expect(r).toMatchObject({ entry: 'third', index: 0 })
  })

  it('↑ 持续向上遍历到更旧条目', () => {
    const r1 = navigatePromptHistory({ entries, currentIndex: -1, direction: 'up', draft: '' })
    expect(r1).toMatchObject({ entry: 'third', index: 0 })
    const prevIndex = r1 && 'entry' in r1 ? r1.index : -1
    const prevEntry = r1 && 'entry' in r1 ? r1.entry : ''
    const r = navigatePromptHistory({
      entries,
      currentIndex: prevIndex,
      direction: 'up',
      draft: prevEntry,
    })
    expect(r).toMatchObject({ entry: 'second', index: 1 })
  })

  it('↑ 到最旧不再上移', () => {
    const r = navigatePromptHistory({ entries, currentIndex: 2, direction: 'up', draft: 'first' })
    expect(r).toMatchObject({ entry: 'first', index: 2 })
  })

  it('↓ 向更新方向回退', () => {
    const r = navigatePromptHistory({
      entries,
      currentIndex: 2,
      direction: 'down',
      draft: 'first',
    })
    expect(r).toMatchObject({ entry: 'second', index: 1 })
  })

  it('↓ 到最新再按退出历史回到草稿', () => {
    const r = navigatePromptHistory({
      entries,
      currentIndex: 0,
      direction: 'down',
      draft: 'mydraft',
    })
    expect(r).toMatchObject({ reset: true })
  })

  it('↓ 空闲态不动作', () => {
    expect(
      navigatePromptHistory({ entries, currentIndex: -1, direction: 'down', draft: '' }),
    ).toBeNull()
  })
})
