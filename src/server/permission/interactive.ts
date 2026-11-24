import { randomUUID } from 'node:crypto'
import { matchPermissionRules } from '../../shared/permission-rules.js'
import type { PermissionRule } from '../../shared/types/config.js'
import type { ToolContext, ToolDef } from '../../shared/types/tool.js'
import type { PermissionChecker, PermissionResult } from '../../tools/types.js'
import type { PermissionRequest, PermissionStore } from './store.js'

// PermissionRequest 从 store.ts re-export，保持现有 import 路径兼容。
export type { PermissionRequest }

type PermissionMode = 'default' | 'auto'

type InteractivePermissionCheckerOptions = {
  /** 始终允许的工具名（覆盖 permission 字段）。可为 getter：会话级「始终允许」
   *  白名单在 run 期间可被用户追加，getter 使每次 check 读取最新集合。 */
  alwaysAllow?: string[] | (() => string[])
  /** 始终拒绝的工具名（覆盖 permission 字段）。 */
  alwaysDeny?: string[]
  /** 参数级规则（config.permission.rules）：allow 免确认 / deny 硬拒；deny 优先。 */
  rules?: PermissionRule[]
  /** 读取当前授权模式：'auto' 时跳过 ask 交互确认（YOLO 自动授权）。 */
  getMode?: () => PermissionMode
  /** 遇到 ask 权限时调用（用于通知前端）。 */
  onPermissionRequired?: (request: PermissionRequest) => void | Promise<void>
  /** 首层确认超时（仅提示，pending 保持）时调用（P1-6：SSE 通知前端）。 */
  onPermissionTimeout?: (request: PermissionRequest) => void
  /** 兜底过期（提示后仍无响应，自动拒绝）时调用（P0 双层超时：前端清理弹窗状态）。 */
  onPermissionExpired?: (request: PermissionRequest) => void
  /** 权限请求「报告归属」的会话 id。缺省取 tool context 的会话——子 agent 的 ask
   *  请求会挂在各自子会话上，用户所在的主/工作流会话按 sessionId 重挂 pending
   *  弹窗时找不到。传入发起 run 的用户可见会话 id，使 GET /api/permissions/:id/pending
   *  能从该会话恢复全部子 agent 的挂起请求。 */
  reportSessionId?: string
}

/** 阻塞式权限检查器：ask 权限会阻塞等待用户确认。
 *  pending 存在全局 PermissionStore 中，独立于 agent run 生命周期。 */
type InteractivePermissionChecker = PermissionChecker & {
  confirm(toolCallId: string, approved: boolean): boolean
  hasPending(toolCallId: string): boolean
  pendingCount(): number
}

function createInteractivePermissionChecker(
  store: PermissionStore,
  opts: InteractivePermissionCheckerOptions = {},
): InteractivePermissionChecker {
  const allowSet = opts.alwaysAllow
    ? Array.isArray(opts.alwaysAllow)
      ? new Set(opts.alwaysAllow)
      : null
    : null
  const denySet = new Set(opts.alwaysDeny ?? [])

  return {
    check: async (tool: ToolDef, input: unknown, ctx: ToolContext): Promise<PermissionResult> => {
      if (denySet.has(tool.name)) {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is denied by configuration` }
      }
      if (tool.permission === 'deny') {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is disabled` }
      }
      // 参数级规则先于工具等级：deny 规则压过 auto/白名单/auto 模式；
      // allow 规则让特定命令/路径免确认（不必整工具放行）。
      const ruleDecision = matchPermissionRules(opts.rules, tool.name, input, ctx.cwd)
      if (ruleDecision === 'deny') {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is denied by permission rule` }
      }
      if (ruleDecision === 'allow') {
        return { _tag: 'allow' }
      }
      // 静态集合或动态 getter（会话级白名单可在 run 期间追加）
      const dynamicAllowed =
        allowSet === null && typeof opts.alwaysAllow === 'function'
          ? opts.alwaysAllow().includes(tool.name)
          : allowSet?.has(tool.name)
      if (dynamicAllowed || tool.permission === 'auto') {
        return { _tag: 'allow' }
      }

      // tool.permission === 'ask'
      // YOLO 自动授权：mode==='auto' 时跳过交互确认直接放行。
      // denySet 与 permission==='deny' 已在上游拦截，故此处只剩 ask 工具。
      if (opts.getMode?.() === 'auto') {
        return { _tag: 'allow' }
      }

      // 交互式确认
      const toolCallId = randomUUID()
      const reportedSessionId = opts.reportSessionId ?? ctx.session?.id
      const request: PermissionRequest = {
        toolCallId,
        tool: tool.name,
        input,
        // P1：绑定会话 id——挂起期间用户切换页面后，前端经
        // GET /api/permissions/:sessionId/pending 重挂确认弹窗。
        // 子 agent 请求按 reportSessionId 归属到发起 run 的用户可见会话，
        // 而不是各自的子会话（用户不会停留在子会话页面上等确认）。
        ...(reportedSessionId ? { sessionId: reportedSessionId } : {}),
      }
      const promise = new Promise<PermissionResult>((resolve) => {
        // pending 注册到全局 store，confirm 端点按 toolCallId 直接寻址，
        // 不依赖当前 agent run 是否仍在 agentManager 中注册。
        // store 内置双层超时：首层提示（pending 保持），宽限期后兜底 deny。
        store.register(toolCallId, {
          request,
          resolve,
          ...(opts.onPermissionTimeout ? { onTimeout: opts.onPermissionTimeout } : {}),
          ...(opts.onPermissionExpired ? { onExpired: opts.onPermissionExpired } : {}),
        })
      })
      await opts.onPermissionRequired?.(request)

      // agent abort 联动：abort 时主动 deny 并清理 store 条目，
      // 避免 agent 已中止后 promise 仍悬空等待超时。store.resolve 是幂等终结，
      // 与超时/confirm 互斥——谁先到谁生效。
      // 监听器必须在终结时注销：{ once: true } 只在「真的触发 abort」时自动摘除，
      // 而确认/超时终结的请求（绝大多数）从不触发 abort——同一次 run 里累积到第 11
      // 个监听器即触发 Node 的 MaxListenersExceededWarning，每个闭包还随 run 级
      // signal 活到 run 结束（executor/bash 的同型监听都已在 finally 摘除）。
      const onAbort = (): void => {
        store.resolve(toolCallId, false)
      }
      if (ctx.abort.aborted) {
        store.resolve(toolCallId, false)
      } else {
        ctx.abort.addEventListener('abort', onAbort, { once: true })
      }

      return promise.finally(() => ctx.abort.removeEventListener('abort', onAbort))
    },
    confirm(toolCallId, approved) {
      return store.resolve(toolCallId, approved)
    },
    hasPending(toolCallId) {
      return store.has(toolCallId)
    },
    pendingCount() {
      return store.size()
    },
  }
}

export type { InteractivePermissionChecker, InteractivePermissionCheckerOptions }
export { createInteractivePermissionChecker }
