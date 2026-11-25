// src/server/types.ts

import type { AgentRegistry } from '../core/agents/types.js'
import type { Config } from '../core/config.js'
import type { DB } from '../db/client.js'
import type { chatStream as chatStreamFn } from '../llm/provider.js'
import type { Registry } from '../llm/registry.js'
import type { SharpshooterBackend } from '../memory/backend.js'
import type { HookRunner, PluginRegistry } from '../plugins/types.js'
import type { Config as SharedConfig } from '../shared/types/config.js'
import type { URLRegistry } from '../shared/types/tool.js'
import type { ToolRegistry } from '../tools/types.js'
import type { HandoffServer, UpdateScheduler } from '../update/index.js'
import type { AgentManager } from './agent-manager.js'
import type { AuthManager } from './auth-manager.js'
import type { PermissionStore } from './permission/store.js'
import type { PTYManager } from './terminal/pty-manager.js'

/** 持有所有服务依赖的不可变上下文（config 字段可变用于 PATCH 更新）。 */
type ServerContext = {
  db: DB
  config: Config
  toolRegistry: ToolRegistry
  llmRegistry: Registry
  /** 内置 URL 解析器注册表（file://, skill://）；注入 agent loop 的 ToolContext。 */
  urlRegistry: URLRegistry
  /** 跨会话项目决策记忆后端（memory.backend='sharpshooter' 时存在）：
   *  server 生命周期单例——chat/print 经 deps.loadMemoryContext 消费注入，
   *  提取/整合调度器在 server.ts 启动时挂载。off 时为 undefined（零开销）。 */
  memoryBackend?: SharpshooterBackend
  /** 插件 hook runner；接入 agent loop 的 tool/provider/message hook。 */
  hookRunner: HookRunner
  /** 插件注册表（builtin + 已加载外部插件）；dispose 级联里 deactivateAll
   *  兑现插件 dispose 契约（onDispose handler + plugin.dispose()）。 */
  pluginRegistry: PluginRegistry
  agentManager: AgentManager
  /** 全局权限确认 store（单例），独立于 agent run 生命周期。 */
  permissionStore: PermissionStore
  /** 默认授权模式（config.permission.defaultMode）。 */
  permissionMode: 'default' | 'auto'
  /** 会话级授权模式覆盖：Map<sessionId, mode>。会话未覆盖时回退 permissionMode。
   *  P1-5：auto 是高风险状态，按会话隔离避免一个标签页切换影响全部会话。 */
  sessionPermissionModes: Map<string, 'default' | 'auto'>
  /** 会话级「始终允许」工具白名单：Map<sessionId, string[]>。持久化于
   *  session.metadata.alwaysAllow；checker 经 getter 实时读取（run 中可追加）。 */
  sessionAlwaysAllow: Map<string, string[]>
  /**
   * API Bearer token（认证未显式关闭时必存在）。
   * 用户配置 security.token 优先；否则自动生成并持久化到数据目录 auth-token 文件
   * （跨重启/热更新稳定，浏览器首访经 ?token= URL 获取后本地保存）。
   * P2-16：bootstrap token 仅用于首设备注册；注册后轮换，API 请求认设备 token。
   */
  authToken?: string
  /** 认证管理器（token 轮换 + 设备配对审批，P2-16）。authEnabled=false 或测试上下文为 undefined。 */
  authManager?: AuthManager
  /** 本机 CLI 凭据（认证开启时随 serve 进程生成，写入 <数据目录>/cli-token）。
   *  仅接受 Authorization 头且限 CLI 端点路径；不参与 query token/WS/handoff。 */
  cliToken?: string
  /** 主 HTTP 服务实际绑定端口（startServer 绑定后回填；热更新 spawn 新实例复用）。 */
  port?: number
  /** 主 HTTP 服务绑定地址（startServer 回填；热更新 spawn 新实例须复用同一地址）。 */
  host?: string
  /** P1-1：项目级 LLM 注册表缓存 Map<projectId, Registry>——按项目合并配置
   *  （global + 项目 .c0de/config.json 的 providers）构建，会话聊天按所属项目
   *  解析路由。项目配置 PATCH 后失效重建。 */
  projectRegistries?: Map<string, Registry>
  /** Agent 类型注册表（spec: multi-agent-design）。注入 agent loop 的 runSubAgent。 */
  agentRegistry: AgentRegistry
  /** 工作流注册表（spec: dynamic-workflow-design）。注入 /workflow slash 命令和 workflowz steering。 */
  workflowRegistry?: import('../core/workflows/registry.js').WorkflowRegistry
  /** 工作流运行占用：发起会话 id → 工作流会话 id（/workflow run 通道）。
   *  发起会话在其工作流运行期间视为占用——主 run 与再次 /workflow run 均 409；
   *  abort/pause/resume 控制端点据此路由到实际的工作流 run。 */
  workflowBusyBySession: Map<string, string>
  /** 工作流运行占用：执行作用域键 → 工作流会话 id（或 'starting:<工作流名>'
   *  同步占位——createSession 落库前的窗口，DELETE /:name 守卫同样据此判 busy，
   *  防占位期文件被删而 run 照常执行）。键为 `project:<projectId>` 或
   *  `dir:<cwd>`（REST 无 projectId 时）。同一项目/目录不允许并发工作流执行。 */
  workflowBusyByScope: Map<string, string>
  /** 后台版本检查调度器（spec §18.1）；/api/update 读取其缓存结果。 */
  updateScheduler: UpdateScheduler
  /** Handoff HTTP 端点（spec §18.3）；热更新时新实例 POST /handoff 触发优雅退出。 undefined 表示未启用。 */
  handoff?: { port: number; server: HandoffServer }
  cwd: string
  /** 终端 PTY 管理器（Web 终端面板用）。 */
  ptyManager: PTYManager
  /** 已连接的 MCP 会话（spec §6）；dispose 时统一断开。 */
  mcpSessions?: import('../mcp/types.js').MCPSession[]
  /** 测试注入：覆盖 LLM chat stream。生产环境为 undefined。 */
  chatStream?: typeof chatStreamFn
}

/** POST /api/chat 请求体。 */
type ChatRequest = {
  sessionId: string
  message: string
  provider?: string
  model?: string
  tools?: string[]
}

/** Agent 控制请求（abort/pause/resume）。 */
type ControlRequest = {
  sessionId: string
}

/** POST /api/chat/steer 请求体。 */
type SteerRequest = {
  sessionId: string
  message: string
}

/** POST /api/tools/confirm 请求体。 */
type ConfirmRequest = {
  toolCallId: string
  approved: boolean
}

/** 统一错误响应体。 */
type APIErrorBody = {
  error: { code: string; message: string; details?: Record<string, unknown> }
}

export type {
  APIErrorBody,
  ChatRequest,
  Config,
  ConfirmRequest,
  ControlRequest,
  HandoffServer,
  ServerContext,
  SharedConfig,
  SteerRequest,
}
