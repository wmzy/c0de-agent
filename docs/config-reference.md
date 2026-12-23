# 配置参考

配置来源与默认值以 `src/core/config.ts` 为准（`DEFAULT_CONFIG`、`KNOWN_CONFIG_KEYS`、`stripProjectServerKeys`），类型定义在 `src/shared/types/config.ts`。本文档覆盖全部已知顶层键。

- 全局配置：`~/.c0de/config.json`（可用 `C0DE_CONFIG_DIR` 重定向根目录）
- 项目配置：`<project>/.c0de/config.json`
- 合并顺序：`DEFAULT_CONFIG` ← 全局 ← 项目（对象类型深合并，未知顶层键会告警并忽略）
- 交互读写：`c0de config get <path>` / `c0de config set <path> <value> [--global]`
- 服务端全局键：`security` 整键以及 `usage.globalMonthlyBudgetUsd` / `usage.globalMonthlyTokenBudget` 在项目作用域会被 `stripProjectServerKeys` 剥离，且通过设置页/CLI 写入项目作用域会被拒绝
- 项目信任门禁：项目作用域中的风险配置（`permission.defaultMode=auto`、`permission.timeoutAction=deny`、`permission.rules` 的 allow 规则、`plugins.enabled`、`mcpServers`、`lsp.servers`、自定义 `providers[].baseURL` 以及 `.c0de/plugins`、`.c0de/workflows`、`.c0de/rules`、`.c0de/prompts`、`.c0de/skills` 的文件内容）会进入信任指纹，未信任或指纹漂移时在聊天入口拦截（详见 `AGENTS.md` §9、`src/project/trust.ts`）

## 顶层键总表

| 路径              | 类型                                                          | 默认值                                                                                                                         | 作用域                              | 说明                                                                                                         |
| ----------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `providers`       | `ProviderConfig[]`                                            | `[]`                                                                                                                           | 全局 / 项目                         | LLM 服务端点列表，见下文                                                                                     |
| `defaultProvider` | `string`                                                      | `'openai'`                                                                                                                     | 全局 / 项目                         | 默认 provider 名称                                                                                           |
| `defaultModel`    | `string`                                                      | `'gpt-4o'`                                                                                                                     | 全局 / 项目                         | 默认模型名                                                                                                   |
| `roleRouting`     | `Record<string, { provider: string; model: string }>`         | `{}`                                                                                                                           | 全局 / 项目                         | 按角色覆盖模型：`smol`（标题/记忆/压缩/assist）、`slow`（顾问）、`plan`（plan agent）、`commit`（提交信息）  |
| `fallback`        | `object`                                                      | `{ enabled: false, maxRetries: 3, retryDelay: 2000, chains: {} }`                                                              | 全局 / 项目                         | 回退与重试，见下文                                                                                           |
| `compaction`      | `CompactionConfig`                                            | `{ enabled: true, threshold: 0.8, reserveTokens: 8000, keepRecentTokens: 20000, midTurnEnabled: true }`                        | 全局 / 项目                         | 上下文压缩，见下文                                                                                           |
| `commitModel`     | `{ provider: string; model: string }`                         | 未设置                                                                                                                         | 全局 / 项目                         | 提交信息生成模型；高于 `roleRouting.commit`                                                                  |
| `tools`           | `{ enabled: string[]; disabled: string[] }`                   | `{ enabled: ['*'], disabled: [] }`                                                                                             | 全局 / 项目                         | 工具启用；fail-closed：`['*']`=全部，显式名单=仅名单内，`[]`=全部禁用                                        |
| `plugins`         | `{ enabled: string[] }`                                       | `{ enabled: [] }`                                                                                                              | 全局 / 项目                         | 启用的项目插件名（`.c0de/plugins`）                                                                          |
| `mcpServers`      | `MCPServerConfig[]`                                           | `[]`                                                                                                                           | 全局 / 项目                         | MCP 服务器，见下文                                                                                           |
| `slashCommands`   | `{ enabled: string[] }`                                       | `{ enabled: ['/compact', '/model', '/clear', '/help', '/fork', '/config', '/workflow', '/review'] }`                           | 全局 / 项目                         | 斜杠命令启用；语义同 `tools.enabled`（`['*']`=全部，`[]`=全部禁用）                                          |
| `contextFiles`    | `{ enabled: boolean; extra: string[] }`                       | `{ enabled: true, extra: [] }`                                                                                                 | 全局 / 项目                         | 上下文文件（AGENTS.md 等）发现开关与额外路径                                                                 |
| `magicKeywords`   | `object`                                                      | `{ enabled: true, ultrathink: true, orchestrate: true, workflow: true, chillax: true }`                                        | 全局 / 项目                         | 消息中的魔法关键词：`ultrathink`（高推理档位）、`chillax`（低推理档位+简短作答）、`orchestrate`、`workflowz` |
| `debug`           | `{ enabled: boolean }`                                        | `{ enabled: false }`                                                                                                           | 全局 / 项目                         | 开启 DAP 调试工具（`debug_*`，默认不注册）                                                                   |
| `lsp`             | `{ servers: Record<string, LspServerUserConfig> }`            | `{ servers: {} }`                                                                                                              | 全局 / 项目                         | 内置/自定义 LSP 服务器覆盖，见下文                                                                           |
| `memory`          | `MemoryConfig`                                                | `{ backend: 'off', sharpshooter: { intervalMinutes: 5, minPromptLength: 16, injectionTokenLimit: 15000, maxFileLines: 120 } }` | 全局 / 项目                         | 记忆后端（sharpshooter），见下文                                                                             |
| `advisor`         | `AdvisorConfig`                                               | `{ enabled: false, maxNotesPerUpdate: 4, immuneTurns: 3, continueSeverity: 'blocker' }`                                        | 全局 / 项目                         | 影子顾问，见下文                                                                                             |
| `assist`          | `AssistConfig`                                                | `{ predictionEnabled: false, recapEnabled: false, recapIdleSeconds: 240 }`                                                     | 全局 / 项目                         | 输入预测与空闲回顾                                                                                           |
| `toolMetrics`     | `{ enabled: boolean; threshold: number; minSamples: number }` | `{ enabled: true, threshold: 0.8, minSamples: 5 }`                                                                             | 全局 / 项目                         | 工具模式成功率统计（编辑模式提示）                                                                           |
| `security`        | `SecurityConfig`                                              | `{ authEnabled: true, allowedOrigins: [] }`                                                                                    | **全局（项目作用域被剥离）**        | 认证与 CORS，见下文                                                                                          |
| `websearch`       | `WebSearchConfig`                                             | `{ provider: 'auto' }`                                                                                                         | 全局 / 项目                         | 网页搜索后端与密钥，见下文                                                                                   |
| `agents`          | `{ subagentConcurrency: number }`                             | `{ subagentConcurrency: 3 }`                                                                                                   | 全局 / 项目                         | 并行子 agent 上限                                                                                            |
| `permission`      | `PermissionConfig`                                            | `{ defaultMode: 'default', timeoutAction: 'pause', rules: [] }`                                                                | 全局 / 项目                         | 权限模式与参数级规则，见下文                                                                                 |
| `usage`           | `UsageConfig`                                                 | `{ monthlyBudgetUsd: 0, globalMonthlyBudgetUsd: 0, monthlyTokenBudget: 0, globalMonthlyTokenBudget: 0, budgetAction: 'warn' }` | 全局 / 项目（`global*` 两项仅全局） | 预算护栏，见下文                                                                                             |
| `update`          | `UpdateConfig`                                                | `{ enabled: true, intervalMs: 3600000, initialDelayMs: 10000 }`                                                                | 全局 / 项目                         | 更新检查与热更新，见下文                                                                                     |
| `theme`           | `'light' \| 'dark' \| 'system'`                               | `'system'`                                                                                                                     | 全局 / 项目                         | Web 主题                                                                                                     |

## 详细字段

### `providers[]`

| 字段             | 类型                                                     | 说明                                                                                                                                                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | `string`                                                 | 唯一名称（也用作路由 provider 名）                                                                                                                                                                                                                                                                      |
| `protocol`       | `'openai' \| 'openai-compat' \| 'anthropic' \| 'google'` | 协议模块名；缺省 `openai-compat`（`openai` 为其别名）。未注册协议（当前仅 `openai-compat` / `openai`）告警并跳过该 provider                                                                                                                                                                             |
| `apiKey`         | `string`                                                 | 明文、`enc:` 密文（保存时自动加密），或 `$ENV_NAME` 环境变量引用（不加密落盘，注册时读取 `process.env`，缺失则跳过该 provider 并告警）                                                                                                                                                                  |
| `baseURL`        | `string?`                                                | 端点地址                                                                                                                                                                                                                                                                                                |
| `promptCacheKey` | `boolean?`                                               | 为 `true` 时请求体附带 `prompt_cache_key=sessionId`                                                                                                                                                                                                                                                     |
| `reasoningParam` | `'reasoning_effort' \| 'enable_thinking' \| 'none'?`     | 推理档位下发字段；缺省按模型 `supportsThinking` 选 `reasoning_effort` 或 `none`；`compat.reasoningParam` 优先级更高                                                                                                                                                                                     |
| `compat`         | `OpenAICompatConfig?`                                    | openai-compat 行为覆盖（见下表）                                                                                                                                                                                                                                                                        |
| `maxConcurrent`  | `number?`                                                | 该 provider 并发流上限（默认 4）                                                                                                                                                                                                                                                                        |
| `models`         | `Record<string, ModelOverride>?`                         | 模型覆盖：`enabled`、`contextWindow`、`maxOutput`、`supportsTools`、`supportsVision`、`supportsThinking`、`costPer1kInput`、`costPer1kOutput`、`cacheReadCostPer1kInput`、`cacheWriteCostPer1kInput`、`compat`；键支持通配（`*`/`?`，如 `gpt-5*`），按「provider `<` 通配（越具体越后）`<` 精确键」合并 |

`compat`（provider 级与 `models[]` 模型级均可设置，模型级覆盖 provider 级）：

| 字段                    | 类型                                                | 说明                                               |
| ----------------------- | --------------------------------------------------- | -------------------------------------------------- |
| `maxTokensField`        | `'max_tokens' \| 'max_completion_tokens'`           | 输出上限字段名，默认 `max_tokens`                  |
| `reasoningParam`        | `'reasoning_effort' \| 'enable_thinking' \| 'none'` | 覆盖请求的推理下发字段；`none` 关闭推理字段        |
| `supportsDeveloperRole` | `boolean`                                           | 为 `true` 时 system 消息改用 `developer` 角色      |
| `extraBody`             | `Record<string, unknown>`                           | 附加到请求体的字段（最后合并，可覆盖同名生成字段） |

### `fallback`

| 字段         | 类型                                                    | 默认    | 说明                                                                                            |
| ------------ | ------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `enabled`    | `boolean`                                               | `false` | 是否启用回退链                                                                                  |
| `maxRetries` | `number`                                                | `3`     | 每个目标的最大重试次数                                                                          |
| `retryDelay` | `number`                                                | `2000`  | 首次退避毫秒（指数退避带 [0.75, 1.0] 抖动；`Retry-After` 头不抖动）                             |
| `chains`     | `Record<string, { provider: string; model: string }[]>` | `{}`    | 键为 `<provider>/<model>`，显式目标排在「同 model 的其他 provider」扫描结果之前，逐项校验可解析 |

### `compaction`

| 字段               | 类型                                   | 默认    | 说明                                      |
| ------------------ | -------------------------------------- | ------- | ----------------------------------------- |
| `enabled`          | `boolean`                              | `true`  | 自动压缩总开关                            |
| `threshold`        | `number`                               | `0.8`   | 已用/可用上下文比例阈值                   |
| `reserveTokens`    | `number`                               | `8000`  | 预留 token 数（0 回退 20% 比例）          |
| `keepRecentTokens` | `number`                               | `20000` | 压缩时保留的最近 token 窗口               |
| `midTurnEnabled`   | `boolean?`                             | `true`  | 工具执行后、下次 LLM 请求前按阈值静默压缩 |
| `compactionModel`  | `{ provider: string; model: string }?` | 未设置  | 压缩专用模型；高于 `roleRouting.smol`     |

### `mcpServers[]`

| 字段               | 类型                         | 说明                                                                    |
| ------------------ | ---------------------------- | ----------------------------------------------------------------------- |
| `name`             | `string`                     | 服务器名称（工具名 `mcp__<name>__<tool>`）                              |
| `transport`        | `'stdio' \| 'sse' \| 'http'` | 传输方式                                                                |
| `command` / `args` | `string` / `string[]`        | stdio 命令与参数（本地执行，触发信任风险项）                            |
| `url`              | `string`                     | sse/http 端点                                                           |
| `env`              | `Record<string, string>`     | stdio 子进程追加环境变量（与 `process.env` 合并）                       |
| `headers`          | `Record<string, string>`     | sse/http 请求头（如 `Authorization`）                                   |
| `timeoutMs`        | `number`                     | 单次请求/工具调用超时（缺省连接 30s、工具调用 120s）                    |
| `enabled`          | `boolean`                    | `false` 时跳过连接（项目作用域默认仍计入打印/风险，切换会触发信任复检） |

全部字段（含 `env`/`headers`/`timeoutMs`/`enabled`）进入项目信任指纹；声明 `annotations.readOnlyHint: true` 的远端工具自动放行，其余保持 `ask`。

### `lsp.servers.<name>`

字段：`command?`、`args?`、`fileTypes?`、`rootMarkers?`、`initOptions?`、`settings?`、`disabled?`。模型调用 `lsp` 工具时按此 spawn，`initOptions`/`settings` 原样发送，完整定义进入信任指纹。

### `memory`

| 字段                               | 默认    | 说明                      |
| ---------------------------------- | ------- | ------------------------- |
| `backend`                          | `'off'` | `'off' \| 'sharpshooter'` |
| `sharpshooter.intervalMinutes`     | `5`     | 提取间隔                  |
| `sharpshooter.minPromptLength`     | `16`    | 触发提取的最小提示长度    |
| `sharpshooter.injectionTokenLimit` | `15000` | 注入记忆的 token 上限     |
| `sharpshooter.maxFileLines`        | `120`   | 单个记忆文件行数上限      |
| `sharpshooter.model`               | 未设置  | 覆盖 `roleRouting.smol`   |

### `advisor`

| 字段                | 默认        | 说明                                                        |
| ------------------- | ----------- | ----------------------------------------------------------- |
| `enabled`           | `false`     | 影子顾问开关（默认关闭）                                    |
| `model`             | 未设置      | 覆盖 `roleRouting.slow`                                     |
| `maxNotesPerUpdate` | `4`         | 每次评审非 blocker 建议上限                                 |
| `immuneTurns`       | `3`         | 同一主题免打扰轮数                                          |
| `continueSeverity`  | `'blocker'` | 终答后触发自动续跑的严重度阈值：`off \| blocker \| concern` |

### `security`（仅全局）

| 字段               | 类型       | 默认   | 说明                                                            |
| ------------------ | ---------- | ------ | --------------------------------------------------------------- |
| `authEnabled`      | `boolean`  | `true` | 启用 token/设备配对认证                                         |
| `token`            | `string?`  | 未设置 | 固定认证 token；优先级高于 `C0DE_AUTH_TOKEN` 与 auth-token 文件 |
| `allowedOrigins`   | `string[]` | `[]`   | CORS 白名单                                                     |
| `firstDeviceTtlMs` | `number?`  | 未设置 | 首个设备注册有效窗口                                            |

### `websearch`

| 字段                           | 类型                                            | 默认     | 说明                                                              |
| ------------------------------ | ----------------------------------------------- | -------- | ----------------------------------------------------------------- |
| `provider`                     | `'auto' \| 'duckduckgo' \| 'tavily' \| 'brave'` | `'auto'` | 搜索后端                                                          |
| `tavilyApiKey` / `braveApiKey` | `string?`                                       | 未设置   | 密钥（保存加密；`TAVILY_API_KEY` / `BRAVE_API_KEY` 环境变量优先） |

### `permission`

| 字段            | 类型                  | 默认        | 说明                                                                                                          |
| --------------- | --------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `defaultMode`   | `'default' \| 'auto'` | `'default'` | `auto` 自动放行（项目作用域属信任风险）                                                                       |
| `timeoutAction` | `'pause' \| 'deny'?`  | `'pause'`   | 确认超时动作                                                                                                  |
| `timeoutMs`     | `number?`             | 未设置      | 确认等待毫秒                                                                                                  |
| `expireGraceMs` | `number?`             | 未设置      | 过期宽限毫秒                                                                                                  |
| `rules`         | `PermissionRule[]?`   | `[]`        | 参数级规则：`tool`、`action`（`allow \| deny`，deny 优先）、`commandPrefix?`、`pathGlob?`；全部条目入信任指纹 |

### `usage`

| 字段                       | 类型                            | 默认     | 说明                                    |
| -------------------------- | ------------------------------- | -------- | --------------------------------------- |
| `monthlyBudgetUsd`         | `number`                        | `0`      | 月度预算（0 关闭）                      |
| `monthlyTokenBudget`       | `number`                        | `0`      | 月度 token 预算（0 关闭）               |
| `globalMonthlyBudgetUsd`   | `number?`                       | `0`      | **仅全局（项目作用域被剥离）**          |
| `globalMonthlyTokenBudget` | `number?`                       | `0`      | **仅全局（项目作用域被剥离）**          |
| `budgetAction`             | `'warn' \| 'pause' \| 'abort'`  | `'warn'` | 超预算动作（CLI 下 `pause` 等效 abort） |
| `tokenBudgetAction`        | `'warn' \| 'pause' \| 'abort'?` | 未设置   | token 预算动作；缺省沿用 `budgetAction` |

### `update`

| 字段                                     | 类型      | 默认      | 说明                 |
| ---------------------------------------- | --------- | --------- | -------------------- |
| `enabled`                                | `boolean` | `true`    | 自动检查更新与热更新 |
| `intervalMs`                             | `number`  | `3600000` | 检查间隔             |
| `initialDelayMs`                         | `number`  | `10000`   | 启动后首次检查延迟   |
| `pauseTimeoutMs` / `manualWaitTimeoutMs` | `number?` | 未设置    | 热更新交接等待时间   |
