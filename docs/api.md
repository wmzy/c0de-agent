# REST 与 SSE API

后端入口在 `src/server/app.ts`，所有 `/api/*` 路由默认由认证中间件保护。错误响应统一为 `{ "error": { "code": string, "message": string, "details"?: object } }`；`/api/*` 响应带 `x-request-id`。

## 认证与访问控制

- 公开路由：`GET /api/health`、`POST /api/auth/register`、`POST /api/auth/pairing/request`。
- Web/设备访问：URL `?token=` 注册首设备后使用设备 token（Bearer 或 query token）；已有设备时新设备走配对审批流程。
- CLI 客户端模式凭据：数据目录 `cli-token` 文件，仅限 `Authorization: Bearer` 访问 `/api/sessions`、`/api/chat`、`/api/tools`、`/api/projects/from-directory`、`/api/projects/:id/trust`；不接受 query token、终端 WS、handoff 或配置写入。
- CORS 只放行本机回环与 `security.allowedOrigins`；认证关闭时非本机/未配置 Origin 的写请求仍返回 403。

## REST 路由

### 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务健康检查：`{ status, version, timestamp }` |
| GET | `/api/debug/bundle` | 诊断包：版本/平台/Node/数据目录/schema 表、脱敏配置、最近 200 行脱敏日志 |
| GET | `/api/config` | 读取配置（按作用域合并/脱敏） |
| PATCH | `/api/config` | 更新配置（支持作用域与项目参数） |
| GET | `/api/commands` | 列出启用的斜杠命令（含插件命令） |
| GET | `/api/tools` | 列出可用工具 |
| POST | `/api/tools/confirm` | 回答工具权限确认 `{ toolCallId, approved }` |
| GET | `/api/usage/summary` | 用量/成本聚合（项目口径） |
| GET | `/api/update` | 检查更新状态 |
| POST | `/api/update/apply` | 应用更新（install/handoff 两阶段） |

### 认证与设备

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/register` | 用 bootstrap token 注册首台设备 |
| POST | `/api/auth/pairing/request` | 新设备发起配对请求（返回 6 位配对码） |
| GET | `/api/auth/pairing/status` | 查询配对状态 |
| GET | `/api/auth/pairing` | 列出待审批配对 |
| POST | `/api/auth/pairing/approve` | 输入配对码批准新设备 |
| POST | `/api/auth/pairing/deny` | 拒绝配对请求 |
| GET | `/api/auth/devices` | 列出已授权设备 |
| DELETE | `/api/auth/devices/:id` | 撤销设备 |

### 会话、项目与 Chat

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/chat` | 发送消息/执行斜杠命令（SSE）；运行中带 `queue: true` 返回 202 `{ queued, position }`；`continue: true` 续接中断 run |
| POST | `/api/chat/abort` | 中止活跃 run |
| POST | `/api/chat/pause` | 暂停活跃 run |
| POST | `/api/chat/resume` | 恢复暂停的 run |
| POST | `/api/chat/steer` | 向活跃 run 注入 steering 指令 |
| GET | `/api/sessions` | 会话列表（`?all=1` 含 CLI/print/workflow）；`?projectId=` 过滤 |
| POST | `/api/sessions` | 创建会话（支持 `source: 'cli'`、`agentType`、`worktreePath`） |
| POST | `/api/sessions/import` | 导入导出的会话 |
| GET | `/api/sessions/tree` | 会话树 |
| GET | `/api/sessions/search` | 搜索会话 |
| GET | `/api/sessions/deleted` | 回收站列表（60 天保留） |
| GET | `/api/sessions/deleted/orphans/count` | 孤儿会话计数 |
| POST | `/api/sessions/deleted/orphans/seen` | 标记孤儿会话已查看 |
| DELETE | `/api/sessions/deleted` | 清空回收站 |
| GET | `/api/sessions/:id` | 会话详情 |
| PATCH | `/api/sessions/:id` | 更新标题/元数据等 |
| POST | `/api/sessions/:id/fork` | 分叉会话 |
| POST | `/api/sessions/:id/restore` | 从回收站恢复（支持 `restoreMode`/`projectId`） |
| POST | `/api/sessions/:id/rebind` | 重新绑定项目 |
| POST | `/api/sessions/:id/compact` | 压缩上下文；运行中忙时 202 `{ queued: true, compacted: false, position }` |
| POST | `/api/sessions/:id/predict-prompt` | 输入预测（静默失败） |
| GET | `/api/sessions/:id/recap` | 离场回顾（按 `lastRecap` 幂等缓存） |
| POST | `/api/sessions/:id/shake/preview` | 预览 shake 压缩 |
| POST | `/api/sessions/:id/shake/apply` | 应用 shake 压缩 |
| POST | `/api/sessions/:id/open` | 标记会话已打开 |
| DELETE | `/api/sessions/:id` | 移入回收站 |
| DELETE | `/api/sessions/:id/forever` | 永久删除 |
| DELETE | `/api/sessions/:id/empty` | 删除空会话（CLI 清理用） |
| GET | `/api/sessions/:id/archives` | 压缩归档列表（`?query=` 搜索） |
| GET | `/api/sessions/:id/export` | 导出会话 |
| GET | `/api/sessions/:id/messages` | 会话消息 |
| GET | `/api/sessions/:id/llm-details` | LLM 段与请求明细 |
| GET | `/api/sessions/:id/status` | 会话运行状态（attach 轮询） |
| GET | `/api/sessions/:id/branches` | 分叉树 |
| POST | `/api/projects/from-directory` | 按目录获取/创建项目 |
| GET | `/api/projects` | 项目列表 |
| GET | `/api/projects/current` | 当前项目 |
| GET | `/api/projects/:id` | 项目详情 |
| PATCH | `/api/projects/:id` | 更新项目名称等 |
| POST | `/api/projects/:id/trust` | 信任项目（刷新指纹） |
| POST | `/api/projects/:id/relocate` | 迁移项目目录 |
| DELETE | `/api/projects/:id` | 删除项目记录 |
| GET | `/api/agents` | 运行中的 agent 列表 |
| GET | `/api/agents/active` | 活跃子 agent（`?parentSessionId=`），含 model/startedAt/jobId |
| GET | `/api/ask/:sessionId/pending` | 挂起的交互提问 |
| POST | `/api/ask/:askId/answer` | 提交提问答案 |

### 配置、Provider 与权限

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/providers` | Provider 列表 |
| GET | `/api/providers/capabilities` | Provider 能力探测 |
| POST | `/api/providers/test` | 测试 Provider 连接 |
| GET | `/api/catalog/providers` | 价目/模型目录 Provider |
| GET | `/api/catalog/providers/:id/models` | 目录模型 |
| GET | `/api/catalog/search` | 目录搜索 |
| POST | `/api/catalog/refresh` | 刷新模型目录 |
| GET | `/api/permissions` | 全局默认权限模式 |
| PUT | `/api/permissions` | 更新全局默认权限模式（返回 403 的 CLI 受限场景见认证） |
| GET | `/api/permissions/:sessionId` | 会话权限模式与 SessionMode |
| PUT | `/api/permissions/:sessionId` | 更新会话权限模式 / `sessionMode: 'normal' \| 'plan'` |
| GET | `/api/permissions/:sessionId/pending` | 重挂挂起的权限弹窗 |
| POST | `/api/permissions/:sessionId/always-allow` | 添加会话 always-allow 工具 |
| DELETE | `/api/permissions/:sessionId/always-allow/:tool` | 移除会话 always-allow 工具 |

### 文件、终端与编辑器

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/files` | 文件树（`?projectId=` 等） |
| GET | `/api/files/search` | 文件内容/名称搜索 |
| GET | `/api/files/git-status` | Git 状态 |
| GET | `/api/files/git-branch` | 当前分支 |
| GET | `/api/files/git-last-commit` | 最近提交 |
| GET | `/api/files/git-branches` | 分支列表 |
| POST | `/api/files/git-commit` | 提交 |
| POST | `/api/files/git-checkout` | 切换分支 |
| POST | `/api/files/git-branch-create` | 创建分支 |
| GET | `/api/files/*` | 读取文件 |
| PUT | `/api/files/*` | 写入文件 |
| DELETE | `/api/files/*` | 删除文件 |
| GET | `/api/filesystem/browse` | 目录浏览 |
| GET | `/api/filesystem/search` | 文件系统搜索 |
| GET | `/api/filesystem/home` | 用户主目录 |
| GET | `/api/terminal` | 终端列表 |
| POST | `/api/terminal` | 创建终端 |
| GET | `/api/terminal/:id` | 终端信息 |
| PUT | `/api/terminal/:id` | 调整/写入终端 |
| DELETE | `/api/terminal/:id` | 关闭终端 |
| WS | `/api/terminal/:id/ws` | 终端 WebSocket（独立 Origin 校验） |

### 任务、看板、工作流与扩展

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/todo/:sessionId` | 会话 todo 列表 |
| POST | `/api/todo/:sessionId` | 更新会话 todo |
| GET | `/api/kanban/:projectId` | 看板视图 |
| PATCH | `/api/kanban/:projectId` | 更新看板（列等） |
| GET | `/api/kanban/:projectId/export` | 导出看板 |
| POST | `/api/kanban/:projectId/import` | 导入看板 |
| POST | `/api/kanban/:projectId/cards` | 新建卡片 |
| PATCH | `/api/kanban/:projectId/cards/:cardId` | 更新/移动卡片 |
| DELETE | `/api/kanban/:projectId/cards/:cardId` | 删除卡片 |
| GET | `/api/kanban/deleted` | 回收站看板 |
| POST | `/api/kanban/deleted/:boardId/restore` | 恢复看板 |
| DELETE | `/api/kanban/deleted/:boardId` | 永久删除看板 |
| GET | `/api/workflows` | 工作流列表（项目未信任时 409 `TRUST_REQUIRED`） |
| POST | `/api/workflows` | 保存工作流（校验元信息并刷新信任指纹） |
| GET | `/api/workflows/:name` | 工作流详情/源码 |
| POST | `/api/workflows/:name/run` | 运行工作流（SSE `progress`/`result` 等） |
| DELETE | `/api/workflows/:name` | 删除工作流文件并清理注册表 |
| GET | `/api/memory/:projectId` | sharpshooter 记忆文件、token 估算、上次整合时间、队列深度 |
| POST | `/api/memory/:projectId/consolidate` | 立即整合（后端未启用返回 400 `MEMORY_DISABLED`） |
| DELETE | `/api/memory/:projectId` | 清空项目记忆目录 |
| GET | `/api/plugins` | 插件列表（名/版本/状态/注册项） |
| POST | `/api/plugins/reload` | 热重载插件（deactivate + cache-busting import + 重载 builtins） |
| GET | `/api/discovery` | 发现项（技能来源、`.mcp.json` 服务器与信任状态；`?projectId=`） |

## SSE 格式与事件

`POST /api/chat` 返回 `text/event-stream`，每个事件为：

```
event: <tag>
data: <JSON>

```

`/api/chat` 的 `data` 是 `AgentEvent`（`src/shared/types/agent.ts`）本体；`/api/workflows/:name/run` 另有 `progress`/`result` 事件。心跳事件为 `heartbeat`（空 data，30s 间隔）。

| 事件 | 数据 | 说明 |
|---|---|---|
| `status_change` | `{ _tag, status }` | run 状态变化（idle/running/paused/stopped 等） |
| `text_delta` | `{ _tag, text }` | 增量文本（也用于斜杠命令文本回包） |
| `thinking` | `{ _tag, text }` | 推理/思考增量 |
| `tool_call_start` | `{ _tag, id, tool, input }` | 工具开始 |
| `tool_call_progress` | `{ _tag, id, progress }` | 工具进度 |
| `tool_call_end` | `{ _tag, id, result }` | 工具结果（success/error/deny 等） |
| `usage` | `{ _tag, input, output, cacheRead?, provider?, model? }` | token 用量（带实际路由） |
| `permission_required` | `{ _tag, toolCallId, tool, input }` | 需要权限确认 |
| `permission_timeout` | `{ _tag, toolCallId, tool, input, timeoutAction }` | 权限首层超时（仍可继续确认） |
| `permission_expired` | `{ _tag, toolCallId, tool, input, timeoutAction }` | 宽限期满自动拒绝/暂停 |
| `error` | `{ _tag, error }` 或 `{ _tag: 'error', message }` | 运行错误（平铺形态用于工作流通道） |
| `stream_discarded` | `{ _tag, ruleName, reason }` | TTSR 流规则命中，丢弃并重试 |
| `llm_detail` | `{ _tag }` | 请求/响应详情标记 |
| `progress` | `{ _tag, message, detail? }` | 进度信息（工作流/一般进度） |
| `subagent_start` | `{ _tag, childId, agentType, description, background, model?, startedAt? }` | 子 agent 启动 |
| `subagent_progress` | `{ _tag, childId, toolName?, status }` | 子 agent 工具/状态进度 |
| `subagent_end` | `{ _tag, childId, agentType, success, output? }` | 子 agent 完成 |
| `compaction_done` | `{ _tag, summary, archiveId?, compactedCount, keptCount }` | 压缩完成 |
| `todo_update` | `{ _tag, phases }` | todo 列表更新 |
| `ask_required` | `{ _tag, askId, questions }` | 交互提问弹出 |
| `ask_resolved` | `{ _tag, askId }` | 交互提问已回答/取消 |
| `heartbeat` | 空 | 保活 |
| `done` | `{ _tag: 'done' }` | 流结束 |
| `result` | 工作流 `{ output?, data? }` | 仅工作流运行通道 |
| `event` | ACP 兼容事件（`c0de acp` 旧 `chat` 别名） | ACP stdio 通道 |

`status_change.status._tag` 取值：`idle` / `running` / `paused` / `stopped`；`error.error._tag` 取值：`aborted` / `max_turns` / `unexpected`；会话 `lastRun.status` 除运行态外还记录 `aborted` / `error` / `interrupted`（服务重启清扫未完成 run 时标 `interrupted`）。

ACP（`c0de acp`）使用 stdio JSON-RPC 2.0：支持 `initialize`、`session/new`、`session/prompt`（以 `session/update` 通知推送 output） 、`session/request_permission`（agent→client 请求）、`session/cancel`，并保留 `session/create`、`session/list`、`chat`、`abort` 兼容别名。

## 共享客户端与包导出

Web 与 CLI 客户端模式共用 `src/shared/api-client.ts` 的同构 fetch 客户端（`createApiClient`、`ApiError`、`apiErrorFromResponse`、`appendQuery`、`withProjectId`）。构建产物通过 `package.json` `exports` 暴露：

```ts
import { createApiClient } from 'c0de-agent/shared/api-client.js'
import type { Config } from 'c0de-agent/shared/types/config.js'
```

可用的子路径：`c0de-agent/shared/types`、`c0de-agent/shared/*`（对应 `dist/shared/**`）。
