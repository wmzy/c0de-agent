import type { SSEStreamingApi } from 'hono/streaming'
import type { CommandResult } from '../../core/types.js'
import { readableErrorMessage } from '../../shared/utils/string.js'

/**
 * SSE 心跳间隔。前端有 90s 静默看门狗（web/services/chat.ts），而服务端各
 * 等待语义远长于此：bash 默认超时 120s、权限确认 5 分钟、子 agent 执行数分钟。
 * 这些等待期间没有业务事件帧——若无心跳，前端 90s 看门狗会掐断这条观看连接。
 * 断线不再中止 agent（run 已与连接解耦），但前端会把它误判为「run 中断」并
 * 提示重发（重发撞 409 RUN_ACTIVE），所以心跳仍要保证长等待期间连接存活。
 * 30s 心跳保证看门狗只对「连接真正死亡」（连续 3 个心跳周期无数据）生效。
 */
const SSE_HEARTBEAT_INTERVAL_MS = 30_000

/** 启动心跳定时器；返回停止函数（幂等）。流关闭后写入会被吞掉，安全。 */
function startHeartbeat(stream: SSEStreamingApi): () => void {
  const timer = setInterval(() => {
    stream.writeSSE({ event: 'heartbeat', data: '' }).catch(() => {}) // 流已关闭/客户端断开时写入失败，忽略
  }, SSE_HEARTBEAT_INTERVAL_MS)
  return () => clearInterval(timer)
}

/** SSE error 事件信封（chat.ts 与 workflow-run.ts 此前 8 处同构 writeSSE 块的
 *  单一实现）。文案提取用 shared 的 readableErrorMessage：Error.message 优先；
 *  非 Error 但带 message 属性的对象（agentLoop 抛出的失败对象、CommandResult
 *  的 error 变体）取其 message；其余 String()——chat.ts 各 catch 块此前各持
 *  一份略有差异的提取（instanceof 三元 / 裸 String(e) / 带 message-in 收窄），
 *  统一为最通用版。
 *  - 默认（enveloped）：聊天线协议 { _tag:'error', error:{ _tag:'unexpected',
 *    message } }——前端按 error.message 解析，与 agentLoop 的 error 事件同构。
 *  - flat：REST 工作流通道的原生 error 事件（{ _tag:'error', message }，无
 *    信封），与其无 _tag 包装的 progress/result 事件同为该通道线上协议。
 *  - swallow：吞掉客户端断开导致的 writeSSE reject——finally 善后路径
 *    （unregister/done 补发）不能因一次失败的写入被跳过。 */
export async function emitSseError(
  stream: SSEStreamingApi,
  err: unknown,
  opts: { flat?: boolean; swallow?: boolean } = {},
): Promise<void> {
  const message = readableErrorMessage(err)
  const data = JSON.stringify(
    opts.flat
      ? { _tag: 'error', message }
      : { _tag: 'error', error: { _tag: 'unexpected', message } },
  )
  const write = stream.writeSSE({ event: 'error', data })
  if (opts.swallow) {
    await write.catch(() => {})
    return
  }
  await write
}

/** SSE done 收尾事件（chat/workflow-run 各通道的 `_tag:'done'` 字面量收敛）。
 *  swallow 语义同 emitSseError：finally 善后路径（error 后补发 done）不能因
 *  客户端断开的 writeSSE reject 被跳过。 */
export async function emitSseDone(
  stream: SSEStreamingApi,
  opts: { swallow?: boolean } = {},
): Promise<void> {
  const write = stream.writeSSE({ event: 'done', data: JSON.stringify({ _tag: 'done' }) })
  if (opts.swallow) {
    await write.catch(() => {})
    return
  }
  await write
}

/** 业务事件写入（客户端断开后不抛）。run 生命周期与 HTTP 连接解耦后，任何一次
 *  写入失败都只意味着「本连接看不到后续输出」，run 必须继续。无返回值：所固定的
 *  hono 版本在 StreamingApi.write 内部已吞掉写入异常，断开与否这里都无法区分，
 *  调用方永远不要据此分支或中止 agent。 */
export async function emitSseEvent(
  stream: SSEStreamingApi,
  event: string,
  payload: unknown,
): Promise<void> {
  try {
    await stream.writeSSE({ event, data: JSON.stringify(payload) })
  } catch {
    // 本连接已断；run 归 agentManager，继续消费事件直到结束
  }
}

/** CommandResult 终态的展示文本提取（chat 通用命令腿与 workflow-run 斜杠
 *  emitter 此前各持一份同构三元：success→message、text→text）。error/compact
 *  变体不产出文本（返回空串），由调用方各自分流到 error/compact 处理。 */
export function commandResultText(result: CommandResult): string {
  return result._tag === 'success' ? result.message : result._tag === 'text' ? result.text : ''
}

/** SSE text_delta 事件 + done 收尾（chat/workflow-run 各通道 `text_delta`
 *  字面量块的单一实现）：写 {_tag:'text_delta', text} 后跟 done 事件，
 *  与聊天线协议的「文本消息以 done 收尾」同构。 */
export async function emitSseText(stream: SSEStreamingApi, text: string): Promise<void> {
  await stream.writeSSE({ event: 'text_delta', data: JSON.stringify({ _tag: 'text_delta', text }) })
  await emitSseDone(stream)
}
export { SSE_HEARTBEAT_INTERVAL_MS, startHeartbeat }
