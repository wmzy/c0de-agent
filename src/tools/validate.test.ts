import { describe, expect, it } from 'vitest'
import type { JSONSchema } from '../shared/types/base.js'
import { bashTool } from './builtin/bash.js'
import { todoTool } from './builtin/todo.js'
import { validateInput } from './validate.js'

describe('validateInput', () => {
  it('validates a simple object schema', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: {
        path: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['path'],
    }
    expect(validateInput(schema, { path: 'foo.ts' })).toEqual({ valid: true })
    expect(validateInput(schema, { path: 'foo.ts', limit: 10 })).toEqual({ valid: true })
  })

  it('reports missing required fields', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    }
    const result = validateInput(schema, {})
    expect(result.valid).toBe(false)
    if (!result.valid) {
      expect(result.error).toContain('path')
    }
  })

  it('reports wrong type', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    }
    const result = validateInput(schema, { path: 123 })
    expect(result.valid).toBe(false)
    if (!result.valid) {
      expect(result.error).toContain('path')
      expect(result.error).toContain('string')
    }
  })

  it('validates integer type', () => {
    const schema: JSONSchema = { type: 'integer' }
    expect(validateInput(schema, 42)).toEqual({ valid: true })
    expect(validateInput(schema, 3.14).valid).toBe(false)
    expect(validateInput(schema, '42').valid).toBe(false)
  })

  it('rejects non-finite numbers for number type', () => {
    const schema: JSONSchema = { type: 'number' }
    expect(validateInput(schema, Number.POSITIVE_INFINITY).valid).toBe(false)
    expect(validateInput(schema, Number.NEGATIVE_INFINITY).valid).toBe(false)
    expect(validateInput(schema, Number.NaN).valid).toBe(false)
    expect(validateInput(schema, 42).valid).toBe(true)
  })

  it('validates boolean type', () => {
    const schema: JSONSchema = { type: 'boolean' }
    expect(validateInput(schema, true)).toEqual({ valid: true })
    expect(validateInput(schema, false)).toEqual({ valid: true })
    expect(validateInput(schema, 'true').valid).toBe(false)
  })

  it('validates array type with items', () => {
    const schema: JSONSchema = {
      type: 'array',
      items: { type: 'string' },
    }
    expect(validateInput(schema, ['a', 'b'])).toEqual({ valid: true })
    expect(validateInput(schema, ['a', 1]).valid).toBe(false)
  })

  it('validates enum values', () => {
    const schema: JSONSchema = { type: 'string', enum: ['auto', 'ask', 'deny'] }
    expect(validateInput(schema, 'auto')).toEqual({ valid: true })
    expect(validateInput(schema, 'maybe').valid).toBe(false)
  })

  it('validates anyOf schemas', () => {
    const schema: JSONSchema = {
      anyOf: [{ type: 'string' }, { type: 'number' }],
    }
    expect(validateInput(schema, 'hello')).toEqual({ valid: true })
    expect(validateInput(schema, 42)).toEqual({ valid: true })
    expect(validateInput(schema, true).valid).toBe(false)
  })

  it('anyOf 命中后仍继续校验 type/properties 兄弟关键字', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      anyOf: [{ required: ['prompt'] }, { required: ['context'] }],
    }
    expect(validateInput(schema, { prompt: 'ok' }).valid).toBe(true)
    expect(validateInput(schema, { context: 'ok' }).valid).toBe(true)
    expect(validateInput(schema, { prompt: 123 }).valid).toBe(false)
    expect(validateInput(schema, 'not-an-object').valid).toBe(false)
    expect(validateInput(schema, null).valid).toBe(false)
  })

  it('reports additionalProperties when false', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: { a: { type: 'string' } },
      additionalProperties: false,
    }
    expect(validateInput(schema, { a: 'x' })).toEqual({ valid: true })
    expect(validateInput(schema, { a: 'x', b: 1 }).valid).toBe(false)
  })

  it('accepts null input for nullable schemas', () => {
    const schema: JSONSchema = { type: 'null' }
    expect(validateInput(schema, null)).toEqual({ valid: true })
    expect(validateInput(schema, 'x').valid).toBe(false)
  })

  it('handles nested objects', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: {
        outer: {
          type: 'object',
          properties: { inner: { type: 'string' } },
          required: ['inner'],
        },
      },
      required: ['outer'],
    }
    expect(validateInput(schema, { outer: { inner: 'val' } })).toEqual({ valid: true })
    expect(validateInput(schema, { outer: {} }).valid).toBe(false)
  })

  it('returns valid for empty schema', () => {
    expect(validateInput({}, { anything: true })).toEqual({ valid: true })
    expect(validateInput({}, 'anything')).toEqual({ valid: true })
  })
})

describe('validateInput 结构关键字不依赖同层 type 声明', () => {
  it('anyOf 分支的 required 生效（task 工具二选一守卫）', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        context: { type: 'string' },
        tasks: { type: 'array' },
      },
      anyOf: [{ required: ['prompt'] }, { required: ['context', 'tasks'] }],
    }
    expect(validateInput(schema, {}).valid).toBe(false)
    expect(validateInput(schema, { subagent_type: 'coder' }).valid).toBe(false)
    expect(validateInput(schema, { context: 'shared' }).valid).toBe(false)
    expect(validateInput(schema, { tasks: [] }).valid).toBe(false)
    expect(validateInput(schema, { prompt: 'do it' }).valid).toBe(true)
    expect(validateInput(schema, { context: 'shared', tasks: [] }).valid).toBe(true)
  })

  it('裸 required 对对象实例生效，且不误伤非对象', () => {
    expect(validateInput({ required: ['a'] }, {}).valid).toBe(false)
    expect(validateInput({ required: ['a'] }, { a: 1 }).valid).toBe(true)
    expect(validateInput({ required: ['a'] }, 'str').valid).toBe(true)
    expect(validateInput({ required: ['a'] }, null).valid).toBe(true)
  })

  it('required 只认自有属性（原型链上的同名键不算存在）', () => {
    expect(validateInput({ required: ['toString'] }, {}).valid).toBe(false)
    expect(validateInput({ required: ['constructor'] }, {}).valid).toBe(false)
    expect(validateInput({ required: ['toString'] }, { toString: 'x' }).valid).toBe(true)
  })

  it('裸 properties 校验属性类型', () => {
    const schema: JSONSchema = { properties: { a: { type: 'string' } } }
    expect(validateInput(schema, { a: 'ok' }).valid).toBe(true)
    expect(validateInput(schema, { a: 1 }).valid).toBe(false)
  })

  it('裸 items 校验数组元素，且不误伤非数组', () => {
    const schema: JSONSchema = { items: { type: 'string' } }
    expect(validateInput(schema, ['a', 'b']).valid).toBe(true)
    expect(validateInput(schema, [1]).valid).toBe(false)
    expect(validateInput(schema, 'not-an-array').valid).toBe(true)
  })

  it('additionalProperties:false 无 type 声明时同样生效', () => {
    const schema: JSONSchema = {
      properties: { a: { type: 'string' } },
      additionalProperties: false,
    }
    expect(validateInput(schema, { a: 'x' }).valid).toBe(true)
    expect(validateInput(schema, { a: 'x', b: 1 }).valid).toBe(false)
  })

  it('additionalProperties 模式形式对未声明键生效（声明键不受影响）', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: { fixed: { type: 'string' } },
      additionalProperties: { type: 'string' },
    }
    expect(validateInput(schema, { fixed: 'x' }).valid).toBe(true)
    expect(validateInput(schema, { env: 'ok' }).valid).toBe(true)
    expect(validateInput(schema, { env: 123 }).valid).toBe(false)
    expect(validateInput(schema, { env: { a: 1 } }).valid).toBe(false)
    expect(validateInput(schema, { env: null }).valid).toBe(false)
  })

  it('bash 工具 env 值必须是字符串', () => {
    expect(validateInput(bashTool.parameters, { command: 'ls' }).valid).toBe(true)
    expect(
      validateInput(bashTool.parameters, { command: 'ls', env: { FOO: '1', BAR: 'x' } }).valid,
    ).toBe(true)
    expect(validateInput(bashTool.parameters, { command: 'ls', env: { FOO: 123 } }).valid).toBe(
      false,
    )
    expect(
      validateInput(bashTool.parameters, { command: 'ls', env: { FOO: { a: 1 } } }).valid,
    ).toBe(false)
  })
})

describe('validateInput 数组基数约束（minItems/maxItems）', () => {
  it('minItems 拒绝过短数组', () => {
    const schema: JSONSchema = { type: 'array', items: { type: 'string' }, minItems: 1 }
    expect(validateInput(schema, ['a']).valid).toBe(true)
    expect(validateInput(schema, []).valid).toBe(false)
  })

  it('maxItems 拒绝过长数组', () => {
    const schema: JSONSchema = { type: 'array', maxItems: 2 }
    expect(validateInput(schema, [1, 2]).valid).toBe(true)
    expect(validateInput(schema, [1, 2, 3]).valid).toBe(false)
  })

  it('minItems/maxItems 与 items 一样不要求同层 type 声明', () => {
    const schema: JSONSchema = { items: { type: 'string' }, minItems: 1, maxItems: 2 }
    expect(validateInput(schema, ['a']).valid).toBe(true)
    expect(validateInput(schema, []).valid).toBe(false)
    expect(validateInput(schema, ['a', 'b', 'c']).valid).toBe(false)
    expect(validateInput(schema, 'not-an-array').valid).toBe(true)
  })

  it('todo 工具声明的 minItems 生效：init 的空阶段被拒绝', () => {
    expect(
      validateInput(todoTool.parameters, { op: 'init', list: [{ phase: 'P', items: ['a'] }] })
        .valid,
    ).toBe(true)
    const empty = validateInput(todoTool.parameters, {
      op: 'init',
      list: [{ phase: 'P', items: [] }],
    })
    expect(empty.valid).toBe(false)
  })
})
