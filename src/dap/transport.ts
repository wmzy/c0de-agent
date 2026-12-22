import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { wrapChildProcess } from '../shared/utils/child-process.js'
import type { DAPTransport } from './protocol.js'

function createProcessTransport(
  command: string,
  args: string[] = [],
): {
  transport: DAPTransport
  child: ChildProcessWithoutNullStreams
} {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const io = wrapChildProcess(child, {
    childErrorLabel: '[dap] 调试适配器进程错误：',
    stdinErrorLabel: '[dap] 调试适配器 stdin 写入失败（进程可能已退出）：',
    stderrLabel: '[dap] ',
  })

  const transport: DAPTransport = {
    write: io.write,
    onData: io.onData,
    onClose: io.onClose,
    close: io.close,
  }

  return { transport, child }
}

export { createProcessTransport }
