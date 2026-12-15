import { describe, expect, it } from 'vitest'
import type { Message } from './messages.js'
import { messageAssistant, messageUser } from './messages.js'

describe('schema/messages factories', () => {
  it('messageUser wraps a string in a text part', () => {
    const m: Message = messageUser('hello')
    expect(m.role).toBe('user')
    expect(m.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('messageAssistant builds an assistant message', () => {
    expect(messageAssistant('ok').role).toBe('assistant')
  })
})
