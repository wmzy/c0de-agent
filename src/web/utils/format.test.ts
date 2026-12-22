import { describe, expect, it } from 'vitest'
import {
  formatCost,
  formatLatency,
  formatTokenCount,
  loadClampedNumber,
  parseBoundedNumber,
  parseCodeReference,
  parseFiniteNumber,
} from '@/utils/format.js'

describe('parseCodeReference', () => {
  it('文件引用单行', () => {
    expect(parseCodeReference('@[src/main.ts:10]')).toEqual({
      _tag: 'file',
      path: 'src/main.ts',
      startLine: 10,
      endLine: 10,
    })
  })
  it('文件引用区间', () => {
    expect(parseCodeReference('@[src/a.ts:5-12]')).toEqual({
      _tag: 'file',
      path: 'src/a.ts',
      startLine: 5,
      endLine: 12,
    })
  })
  it('消息引用（UUID 形态 id）', () => {
    expect(parseCodeReference('@[0cac382d-ab59-478e-835e-d888a6460a0e:2]')).toEqual({
      _tag: 'message',
      messageId: '0cac382d-ab59-478e-835e-d888a6460a0e',
      blockIndex: 2,
    })
  })
  it('无扩展名文件路径的单行引用归类为文件', () => {
    expect(parseCodeReference('@[README:3]')).toEqual({
      _tag: 'file',
      path: 'README',
      startLine: 3,
      endLine: 3,
    })
    expect(parseCodeReference('@[src/Makefile:1]')).toEqual({
      _tag: 'file',
      path: 'src/Makefile',
      startLine: 1,
      endLine: 1,
    })
  })
  it('非法返回 null', () => {
    expect(parseCodeReference('hello')).toBeNull()
  })
})

describe('formatTokenCount', () => {
  it('小于 1000 原值', () => expect(formatTokenCount(500)).toBe('500'))
  it('k 单位', () => expect(formatTokenCount(1500)).toBe('1.5k'))
})

describe('formatLatency', () => {
  it('ms', () => expect(formatLatency(500)).toBe('500ms'))
  it('s', () => expect(formatLatency(1500)).toBe('1.50s'))
})

describe('formatCost', () => {
  it('零花费', () => expect(formatCost(0)).toBe('$0'))
  it('极小额保留 4 位小数', () => expect(formatCost(0.001)).toBe('$0.0010'))
  it('常规保留 2 位小数', () => expect(formatCost(1.234)).toBe('$1.23'))

  it('1.005 舍入为 $1.01 而非 $1.00', () => expect(formatCost(1.005)).toBe('$1.01'))
  it('0.015 舍入为 $0.02 而非 $0.01', () => expect(formatCost(0.015)).toBe('$0.02'))
  it('2.675 舍入为 $2.68 而非 $2.67', () => expect(formatCost(2.675)).toBe('$2.68'))
  it('极小额同样按十进制舍入', () => expect(formatCost(0.0045)).toBe('$0.0045'))
  it('大于阈值的边界不误入极小额分支', () => expect(formatCost(0.01)).toBe('$0.01'))
})

describe('parseFiniteNumber', () => {
  it('常规数字原样解析', () => {
    expect(parseFiniteNumber('0.5', 1)).toBe(0.5)
    expect(parseFiniteNumber('-3', 1)).toBe(-3)
  })

  it('空串按 0 解析', () => expect(parseFiniteNumber('', 7)).toBe(0))

  it('溢出字面量（1e999）回落到当前值而非 Infinity', () => {
    expect(parseFiniteNumber('1e999', 0.8)).toBe(0.8)
    expect(parseFiniteNumber('-1e999', 5)).toBe(5)
  })

  it('非数字文本回落到当前值', () => {
    expect(parseFiniteNumber('abc', 3)).toBe(3)
    expect(parseFiniteNumber('1,000', 3)).toBe(3)
  })

  it('NaN 字面量回落到当前值', () => expect(parseFiniteNumber('NaN', 2)).toBe(2))
})

describe('parseBoundedNumber', () => {
  it('区间内的值原样通过', () => {
    expect(parseBoundedNumber('3', 0, { min: 0, max: 10 })).toBe(3)
    expect(parseBoundedNumber('0', 5, { min: 0 })).toBe(0)
  })

  it('低于 min 时钳到 min 而非回落旧值', () => {
    expect(parseBoundedNumber('-1', 3, { min: 0 })).toBe(0)
    expect(parseBoundedNumber('-999', 3, { min: 0 })).toBe(0)
    expect(parseBoundedNumber('-1', 3, { min: 0 })).not.toBe(3)
  })

  it('高于 max 时钳到 max', () => {
    expect(parseBoundedNumber('5', 0.8, { min: 0, max: 1 })).toBe(1)
  })

  it('min=1 的并发数把 0/负数钳到 1', () => {
    expect(parseBoundedNumber('0', 3, { min: 1 })).toBe(1)
    expect(parseBoundedNumber('-2', 3, { min: 1 })).toBe(1)
  })

  it('边界值本身不被改动（0 与 max 合法）', () => {
    expect(parseBoundedNumber('0', 3, { min: 0, max: 1 })).toBe(0)
    expect(parseBoundedNumber('1', 0, { min: 0, max: 1 })).toBe(1)
  })

  it('越界钳制不能把非有限数/非数字变成合法值（仍走回落）', () => {
    expect(parseBoundedNumber('1e999', 0.8, { min: 0, max: 1 })).toBe(0.8)
    expect(parseBoundedNumber('abc', 3, { min: 0 })).toBe(3)
    expect(parseBoundedNumber('', 7, { min: 0 })).toBe(0)
  })

  it('不传边界时等价于 parseFiniteNumber', () => {
    expect(parseBoundedNumber('2.5', 1)).toBe(2.5)
    expect(parseBoundedNumber('abc', 1)).toBe(1)
  })
})

describe('loadClampedNumber', () => {
  const KEY = 'test:clamped'
  const OPTS = { min: 100, max: 800, fallback: 240 }

  it('缺失键回落 fallback', () => {
    localStorage.removeItem(KEY)
    expect(loadClampedNumber(KEY, OPTS)).toBe(240)
  })

  it('区间内的值原样通过', () => {
    localStorage.setItem(KEY, '320')
    expect(loadClampedNumber(KEY, OPTS)).toBe(320)
  })

  it('越界钳到边界而非回落', () => {
    localStorage.setItem(KEY, '50')
    expect(loadClampedNumber(KEY, OPTS)).toBe(100)
    localStorage.setItem(KEY, '9999')
    expect(loadClampedNumber(KEY, OPTS)).toBe(800)
  })

  it('非数字/非有限文本回落 fallback', () => {
    localStorage.setItem(KEY, 'abc')
    expect(loadClampedNumber(KEY, OPTS)).toBe(240)
    localStorage.setItem(KEY, '1e999')
    expect(loadClampedNumber(KEY, OPTS)).toBe(240)
  })
})
