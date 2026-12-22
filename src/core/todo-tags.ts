import { stripMarkdownCode } from '../shared/utils/markdown-code.js'
import {
  applyParams,
  clonePhases,
  type TodoInput,
  type TodoItem,
  type TodoPhase,
} from '../tools/builtin/todo.js'

type ParsedTodoTag =
  | { op: 'init'; phases: { name: string; items: string[] }[] }
  | { op: 'start'; seq: string | undefined }
  | { op: 'done'; seq: string | undefined }
  | { op: 'drop'; seq: string | undefined }
  | { op: 'rm'; seq: string | undefined }
  | { op: 'append'; phaseSeq: number; items: string[] }
  | { op: 'view' }

type ApplyTodoTagsResult = {
  phases: TodoPhase[]
  errors: string[]
  hasView: boolean
}

const TAG_RE = /<todo:(\w+)([^>]*?)(?:\/>|>([\s\S]*?)<\/todo:\1>)/g

function parseItems(inner: string): string[] {
  const items: string[] = []
  const itemRe = /<todo:item>([\s\S]*?)<\/todo:item>/g
  for (const m of inner.matchAll(itemRe)) {
    items.push((m[1] ?? '').trim())
  }
  return items
}

function parseInitInner(inner: string): { name: string; items: string[] }[] {
  const phases: { name: string; items: string[] }[] = []
  const phaseRe = /<todo:phase\s+name="([^"]+)">([\s\S]*?)<\/todo:phase>/g
  for (const m of inner.matchAll(phaseRe)) {
    phases.push({ name: (m[1] ?? '').trim(), items: parseItems(m[2] ?? '') })
  }
  if (phases.length === 0) {
    const flat = parseItems(inner)
    if (flat.length > 0) phases.push({ name: 'Tasks', items: flat })
  }
  return phases
}

export function parseTodoTags(text: string): ParsedTodoTag[] {
  const tags: ParsedTodoTag[] = []
  for (const m of stripMarkdownCode(text).matchAll(TAG_RE)) {
    const op = m[1] ?? ''
    const attrs = m[2] ?? ''
    const inner = m[3]

    if (op === 'phase' || op === 'item') continue

    switch (op) {
      case 'init':
        tags.push({ op: 'init', phases: parseInitInner(inner ?? '') })
        break
      case 'append': {
        const phaseMatch = /phase="([^"]+)"/.exec(attrs)
        const phaseSeq = phaseMatch ? parseSeqNumber(phaseMatch[1] ?? '') : Number.NaN
        tags.push({ op: 'append', phaseSeq, items: parseItems(inner ?? '') })
        break
      }
      case 'start':
      case 'done':
      case 'drop':
      case 'rm': {
        const seqMatch = /seq="([^"]+)"/.exec(attrs)
        tags.push({ op, seq: seqMatch?.[1]?.trim() })
        break
      }
      case 'view':
        tags.push({ op: 'view' })
        break
    }
  }
  return tags
}

function parseSeqNumber(s: string): number {
  return /^\d+$/.test(s) ? Number(s) : Number.NaN
}

export function resolveSeq(
  phases: TodoPhase[],
  seq: string | undefined,
): { phase: TodoPhase; task?: TodoItem } | undefined {
  if (!seq) return undefined
  const parts = seq.split('-').map(parseSeqNumber)
  if (parts.some(Number.isNaN) || parts.length > 2) return undefined
  const phaseNum = parts[0]
  if (phaseNum === undefined) return undefined

  const phaseIdx = phaseNum - 1
  if (phaseIdx < 0 || phaseIdx >= phases.length) return undefined
  const phase = phases[phaseIdx]
  if (!phase) return undefined

  if (parts.length === 1) return { phase }

  const taskNum = parts[1]
  if (taskNum === undefined) return undefined
  const taskIdx = taskNum - 1
  if (taskIdx < 0 || taskIdx >= phase.tasks.length) return undefined
  const task = phase.tasks[taskIdx]
  if (!task) return undefined
  return { phase, task }
}

function tagToTodoInput(
  phases: TodoPhase[],
  tag: ParsedTodoTag,
): { input?: TodoInput; error?: string } {
  switch (tag.op) {
    case 'init':
      return {
        input: {
          op: 'init',
          list: tag.phases.map((p) => ({ phase: p.name, items: p.items })),
        },
      }
    case 'append': {
      if (Number.isNaN(tag.phaseSeq) || tag.phaseSeq < 1 || tag.phaseSeq > phases.length) {
        return { error: `Phase ${tag.phaseSeq} not found (have ${phases.length} phases)` }
      }
      const targetPhase = phases[tag.phaseSeq - 1]
      if (!targetPhase) {
        return { error: `Phase ${tag.phaseSeq} not found (have ${phases.length} phases)` }
      }
      return {
        input: {
          op: 'append',
          phase: targetPhase.name,
          items: tag.items,
        },
      }
    }
    case 'view':
      return { input: { op: 'view' } }
    case 'start': {
      const resolved = resolveSeq(phases, tag.seq)
      if (!resolved) return { error: `Invalid seq "${tag.seq}"` }
      if (!resolved.task)
        return { error: 'start requires a task-level seq (e.g. "1-2"), not phase-level' }
      return { input: { op: 'start', task: resolved.task.content } }
    }
    case 'done':
    case 'drop':
    case 'rm': {
      const resolved = resolveSeq(phases, tag.seq)
      if (!resolved) return { error: `Invalid seq "${tag.seq}"` }
      if (!resolved.task) return { input: { op: tag.op, phase: resolved.phase.name } }
      return { input: { op: tag.op, task: resolved.task.content } }
    }
  }
}

export function applyTodoTags(phases: TodoPhase[], text: string): ApplyTodoTagsResult {
  const tags = parseTodoTags(text)
  if (tags.length === 0) return { phases, errors: [], hasView: false }

  const inputs: TodoInput[] = []
  const errors: string[] = []
  let hasView = false

  for (const tag of tags) {
    if (tag.op === 'view') {
      hasView = true
      continue
    }
    const { input, error } = tagToTodoInput(phases, tag)
    if (error) errors.push(error)
    else if (input) inputs.push(input)
  }

  let current = clonePhases(phases)
  for (const input of inputs) {
    const result = applyParams(current, input)
    if (result.errors.length > 0) {
      errors.push(...result.errors)
    } else {
      current = result.phases
    }
  }

  return { phases: current, errors, hasView }
}
