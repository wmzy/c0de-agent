import type { JSONSchema } from '../shared/types/base.js'
import type { ValidationResult } from './types.js'

export function validateInput(schema: JSONSchema, value: unknown): ValidationResult {
  const error = validateNode(schema, value, '')
  if (error) return { valid: false, error }
  return { valid: true }
}

function validateNode(schema: JSONSchema, value: unknown, path: string): string | null {
  if (Object.keys(schema).length === 0) return null

  if (schema.anyOf) {
    const passed = schema.anyOf.some((s) => validateNode(s, value, path) === null)
    if (!passed) return `${path || 'value'}: does not match anyOf schemas`
  }

  if (schema.oneOf) {
    const count = schema.oneOf.filter((s) => validateNode(s, value, path) === null).length
    if (count !== 1)
      return `${path || 'value'}: must match exactly one oneOf schema (matched ${count})`
  }

  if (schema.enum !== undefined) {
    if (!schema.enum.includes(value)) {
      return `${path || 'value'}: must be one of ${JSON.stringify(schema.enum)}`
    }
  }

  if (schema.type) {
    const typeError = checkType(schema.type, value, path)
    if (typeError) return typeError
  }

  const isObjectValue = typeof value === 'object' && value !== null && !Array.isArray(value)
  const declaresObjectKeywords =
    schema.required !== undefined ||
    schema.properties !== undefined ||
    schema.additionalProperties !== undefined
  if (isObjectValue && declaresObjectKeywords) {
    const obj = value as Record<string, unknown>

    if (schema.required) {
      for (const field of schema.required) {
        if (!Object.hasOwn(obj, field)) {
          return `${path ? `${path}.` : ''}${field}: missing required field`
        }
      }
    }

    if (schema.properties) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (Object.hasOwn(obj, key)) {
          const err = validateNode(propSchema, obj[key], path ? `${path}.${key}` : key)
          if (err) return err
        }
      }
    }

    if (schema.additionalProperties !== undefined) {
      const knownKeys = new Set(Object.keys(schema.properties ?? {}))
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(obj)) {
          if (!knownKeys.has(key)) {
            return `${path ? `${path}.` : ''}${key}: additional property not allowed`
          }
        }
      } else if (
        typeof schema.additionalProperties === 'object' &&
        schema.additionalProperties !== null
      ) {
        for (const [key, value] of Object.entries(obj)) {
          if (knownKeys.has(key)) continue
          const err = validateNode(
            schema.additionalProperties,
            value,
            path ? `${path}.${key}` : key,
          )
          if (err) return err
        }
      }
    }
  }

  if (
    Array.isArray(value) &&
    (schema.items !== undefined || schema.minItems !== undefined || schema.maxItems !== undefined)
  ) {
    if (schema.minItems !== undefined) {
      const minItems = schema.minItems as unknown
      if (typeof minItems === 'number' && value.length < minItems) {
        return `${path || 'array'}: expected at least ${minItems} items, got ${value.length}`
      }
    }
    if (schema.maxItems !== undefined) {
      const maxItems = schema.maxItems as unknown
      if (typeof maxItems === 'number' && value.length > maxItems) {
        return `${path || 'array'}: expected at most ${maxItems} items, got ${value.length}`
      }
    }
    if (schema.items !== undefined) {
      const itemSchema = Array.isArray(schema.items) ? schema.items : [schema.items]
      for (let i = 0; i < value.length; i++) {
        const s = itemSchema[i] ?? itemSchema[0]
        if (s) {
          const err = validateNode(s, value[i], `${path}[${i}]`)
          if (err) return err
        }
      }
    }
  }

  return null
}

function checkType(type: string, value: unknown, path: string): string | null {
  const label = path || 'value'
  switch (type) {
    case 'string':
      if (typeof value !== 'string') return `${label}: expected string, got ${typeof value}`
      break
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `${label}: expected finite number, got ${typeof value}`
      }
      break
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return `${label}: expected integer, got ${typeof value}`
      }
      break
    case 'boolean':
      if (typeof value !== 'boolean') return `${label}: expected boolean, got ${typeof value}`
      break
    case 'object':
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return `${label}: expected object`
      }
      break
    case 'array':
      if (!Array.isArray(value)) return `${label}: expected array, got ${typeof value}`
      break
    case 'null':
      if (value !== null) return `${label}: expected null, got ${typeof value}`
      break
    default:
      break
  }
  return null
}
