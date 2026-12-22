import { describe, expect, it } from 'vitest'
import { parseTerminalControlMessage } from '@/components/terminal-control.js'

describe('parseTerminalControlMessage', () => {
  it('识别服务端规范控制帧（JSON.stringify 直出形状）', () => {
    expect(parseTerminalControlMessage('{"type":"exit","exitCode":0}')).toEqual({
      type: 'exit',
      exitCode: 0,
    })
    expect(parseTerminalControlMessage('{"type":"exit","exitCode":137}')).toEqual({
      type: 'exit',
      exitCode: 137,
    })
    expect(parseTerminalControlMessage('{"type":"error","message":"Terminal not found"}')).toEqual({
      type: 'error',
      message: 'Terminal not found',
    })
  })

  it('普通终端输出（含 type 字段的 JSON）不再被误判为控制帧', () => {
    const outputs = [
      '{"type":"exit","exitCode":0,"payload":"user data"}',
      '{"type":"exit","exitCode":"0"}',
      '{"type":"exit"}',
      '{ "type":"exit","exitCode":0 }',
      '{"type":"exit","exitCode":0}\n',
      '{"type": "error", "message": "boom"}',
      '{"type":"error","message":"x","stack":"y"}',
      '{"type":"error","message":42}',
      '{"type":"progress","percent":50}',
      '{"type":"exit","exitCode":0}{"more":1}',
      '[{"type":"exit","exitCode":0}]',
      '{"type":"exit","exitCode":null}',
      '{"exitCode":0,"type":"exit"}',
      '{"message":"boom","type":"error"}',
    ]
    for (const data of outputs) {
      expect(parseTerminalControlMessage(data), data).toBeNull()
    }
  })

  it('非 JSON / 非对象 / 空帧一律按输出处理', () => {
    for (const data of [
      '',
      'plain text',
      '{',
      '{"type":"exit"',
      '{"type":"exit","exitCode":0',
      '42',
      'null',
      '"{\\"type\\":\\"exit\\",\\"exitCode\\":0}"',
      '\u001b[33m{"type":"exit","exitCode":0}',
    ]) {
      expect(parseTerminalControlMessage(data), JSON.stringify(data)).toBeNull()
    }
  })
})
