# OMP 对标改进计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地 2026-12-22 对标 omp 的审查结论：先修现有功能缺陷（P0），再补齐模型接入、上下文与工程缺口（P1），随后建设新功能与工程化（P2），战略项只做铺路（P3）。

**Baseline:** c0de-agent `029fb99`；对标参考 omp `02ff784`。来源：2026-12-22《c0de-agent 对标 omp 审查报告》。本计划另含准备阶段核验出的 2 项新发现：A12（`scripts/gen-models.mjs` 硬编码本机 omp 路径）、A13（`.c0de/prompts` / `.c0de/skills` 在信任指纹与门禁上的缺口）。

**Tech Stack:** TypeScript（Node ≥ 22，ESM 导入一律带 `.js` 后缀）、Hono + SSE、React + linaria + `@tanstack/react-query`、PGLite + drizzle、Vitest、biome。

**用户决策（2026-12-22 确认）：**

- 范围：全量纳入；P0/P1 写到文件级步骤与验收，P2/P3 写到目标/改动面/验收/估算。
- A2 hashline：补全 `read` / `grep` 输出 `[path#hash]` + 行号锚点，保留 hashline 为一等编辑模式。
- D1 多协议：P3 只抽协议注册接口 + 能力元数据/推理档位数据化；`anthropic-messages` 适配器单列后续计划。
- 优先建设：`ask` 工具（B17）、bash 后台作业（B8）、Plan 模式（B10），排 P2 前半。

**通用约束（AGENTS.md）：**

- 改 schema 只改 `src/db/schema.ts` 后 `pnpm db:generate`；本计划不改 schema（新持久数据都进 `sessions.metadata` JSONB 或文件）。
- 生成文件禁手改：`model-catalog.generated.ts` 走 `pnpm gen:models`，`prompts.generated.ts` 走 `pnpm gen:prompts`。
- 新增配置键同步：`src/shared/types/config.ts`（类型）→ `src/core/config.ts`（`DEFAULT_CONFIG` + `KNOWN_CONFIG_KEYS`）→ `src/core/test-utils.ts` / `src/web/test-utils.tsx`（夹具）；服务端全局键再加进 `stripProjectServerKeys`。
- 新增「仓库自带内容」进入系统提示/执行面的机制，同步进 `src/project/trust.ts` 的指纹与风险摘要（AGENTS.md §9）。
- 测试归入已有测试文件的 describe 块；`src/` 不写叙述性注释；数据 + 函数，类型用 `type` 不用 `interface`。
- 每任务验收命令：`pnpm test -- <相关测试文件>`；提交前 `pnpm typecheck && pnpm typecheck:web && pnpm lint && pnpm check:layers`。全量 `pnpm test` 只在阶段收尾或 CI 跑。

---

## 总览

| ID  | 项                                                                   | 期      | 量  | 依赖                  |
| --- | -------------------------------------------------------------------- | ------- | --- | --------------------- |
| A13 | 信任指纹补 `.c0de/prompts` 与 `.c0de/skills`（新增发现）             | P0      | S   | —                     |
| A1  | 顾问审查最终回答 + 严重度路由                                        | P0      | S   | 严重度续跑依赖 A3     |
| A2  | hashline 锚点补全（`read`/`grep` 输出 `[path#hash]` + 行号）         | P0      | S–M | —                     |
| A4  | 文件快照注入移到尾部 + `prompt_cache_key`                            | P0      | S   | —                     |
| A5  | 模型能力位从目录生成（vision/thinking/tools/maxOutput/cache 价）     | P0      | S   | A12（重生成时）       |
| A6  | 成本计算扣减 cacheRead                                               | P0      | S   | A5（缓存读单价）      |
| A7  | 500 日志 + 请求日志中间件 + 500 不回显内部错误                       | P0      | S   | —                     |
| A11 | 死配置 `reserveTokens`、死代码 `squashRecent`、硬编码版本号          | P0      | S   | —                     |
| A12 | `gen-models.mjs` 去掉本机 omp 路径（新增发现）                       | P0      | S   | —                     |
| A3  | 中断/出错 run 终态 + 启动清扫 + continue 续跑                        | P0      | M   | —                     |
| B1  | 推理档位（`reasoning_effort`）+ `chillax` 关键词                     | P1      | S–M | A5                    |
| B2  | 回退/重试加固（402 回退、显式链、抖动、流看门狗、并发上限）          | P1      | S–M | —                     |
| B3  | 模型角色接线（smol/slow/plan/commit）                                | P1      | S   | —                     |
| B4  | Skills 注入 description + 缓存 TTL                                   | P1      | S   | A13                   |
| B9  | 压缩策略（mid-turn 默认开、keepRecent、本地 shake、保留用户原话）    | P1      | S–M | —                     |
| B11 | 工具调用死循环守卫                                                   | P1      | S   | —                     |
| B16 | `apiKey` 支持环境变量引用                                            | P1      | S   | —                     |
| C1  | 发布门禁 + 包级 smoke（`npm pack` → 安装 → `serve` → `/api/health`） | P1      | S   | C3（`--version`）     |
| C3  | CLI `--version` / `--help` / `completions`                           | P1      | S   | —                     |
| C4  | CI 加 Node 22 与 macOS                                               | P1      | S–M | —                     |
| C2a | 文档：配置参考 + 环境变量参考                                        | P1      | S–M | A12                   |
| B17 | `ask` 结构化提问工具                                                 | P2 优先 | M   | —                     |
| B8  | bash 后台作业 + `proc://` + 头尾环形缓冲                             | P2 优先 | M   | —                     |
| B10 | Plan 模式（只读 → 提交计划 → 批准后执行）                            | P2 优先 | M   | B17（可复用挂起通道） |
| A8  | MCP 配置面（env/headers/timeout/enabled）+ 协议面                    | P2      | S–M | A13（指纹扩展）       |
| A9  | 子 agent 实时面板 + 完成通知                                         | P2      | M   | A3（可选自动续跑）    |
| A10 | `yield` 按 `outputSchema` 暴露参数 + 校验失败可重试                  | P2      | S   | —                     |
| B5  | 追加指令/排队（空闲 steer、忙时 follow-up 队列）                     | P2      | S–M | A3                    |
| B6  | 会话内 `recall` 工具 + 记忆面板                                      | P2      | M   | —                     |
| B7  | `read` 改进（默认上限、多段、JSON 查询、图片）                       | P2      | S–M | —                     |
| B12 | 上 provider 前密钥内容脱敏                                           | P2      | S–M | —                     |
| B13 | 工具 schema 发现层（低频工具按需加载）                               | P2      | S–M | —                     |
| B14 | 插件 API 扩展（registerCommand / 提示分片 / 清单 / reload）          | P2      | S–M | —                     |
| B15 | 外部配置发现（`.claude`/`.codex`/`.agents` skills、`.mcp.json`）     | P2      | M   | A13                   |
| C2b | 文档：工具 / API / 插件 / 工作流参考                                 | P2      | M   | C7                    |
| C5  | Docker 镜像                                                          | P2      | S–M | —                     |
| C6  | `GET /api/debug/bundle` 诊断包                                       | P2      | S   | A7（日志格式）        |
| C7  | 类型化 REST 客户端导出（`package.json` `exports`）                   | P2      | M   | —                     |
| C8  | ACP 规范核对与补齐                                                   | P2      | M   | —                     |
| C9  | `release.yml` 触发路径与 concurrency                                 | P2      | S   | C1                    |
| D1  | 协议注册接口抽离（多协议铺路）                                       | P3      | M   | A5、B1                |
| D2  | 模型策略数据化（compat 开关、通配覆盖）                              | P3      | M   | D1                    |
| D3  | eval 持久 Node 内核 + 工具回调                                       | P3      | M–L | —                     |
| D5  | OAuth `/login`（订阅计划）                                           | P3      | L   | D1                    |

---

# P0 缺陷修复

## Task A13 — 信任指纹补 `.c0de/prompts` 与 `.c0de/skills`（新增发现，S）

**问题：** `src/project/trust.ts` 的 `fingerprintLines` 只含风险摘要 + MCP + LSP + 权限规则 + `.c0de/plugins` / `.c0de/workflows` / `.c0de/rules` 目录哈希。`.c0de/prompts/*.md` 在 `src/core/prompt-registry.ts:170-185` 受 `ctx.projectTrusted` 门禁，但内容不进指纹；`.c0de/skills`（`src/core/skills.ts:39`）连门禁都没有。信任一次后 `git pull` 改提示词文件或加技能不会触发复检，与 AGENTS.md §9「仓库自带内容入指纹」同口径缺口。

**Files:**

- Modify: `src/project/trust.ts`
- Modify: `src/core/skills.ts`
- Modify: `src/server/runtime/loop-deps.ts`、`src/cli/deps.ts`（把 `projectTrusted` 传给 `discoverSkills`）
- Test: `src/project/trust.test.ts`、`src/core/skills.test.ts`
- Docs: `AGENTS.md` §9

**Steps:**

- [x] 1. 在 `src/project/trust.test.ts` 的指纹 describe 块加失败测试：临时项目写入 `.c0de/prompts/execution-workflow.md` 或 `.c0de/skills/demo/SKILL.md` 后，`computeProjectRiskFingerprint({}, { projectDir })` 非空且改文件内容后指纹变化；`projectTrustCurrent` 对旧指纹返回 `false`。
- [x] 2. `trust.ts`：仿 `workflowDirHashes` 增加 `promptDirHashes`（`.c0de/prompts` 全部 `.md`）与 `skillDirHashes`（`.c0de/skills` 递归全部文件），并入 `fingerprintLines`；`summarizeProjectRisk` 增加 `prompts-override`、`skills-present` 风险项（detail 写明「会改写/注入系统提示词」）。
- [x] 3. `skills.ts`：`discoverSkills(cwd, opts?: { projectTrusted?: boolean })`，未信任（默认 false）时只扫全局目录，不扫项目 `.c0de/skills`；`loop-deps.ts` / `cli/deps.ts` 调用点传入各自已有的信任判定（没有则从 opts 透传）。
- [x] 4. `AGENTS.md` §9 指纹口径一句补充 `.c0de/prompts`、`.c0de/skills`。

**验收：** `pnpm test -- src/project/trust.test.ts src/core/skills.test.ts` 通过；已信任项目改动 `.c0de/prompts/*.md` 后 Web 聊天重新要求信任。

## Task A1 — 顾问审查最终回答 + 严重度路由（S）

**问题：** `src/core/loop.ts:419-425` 在无工具调用时直接 `stopped/completed` + `done` return，位于 `:446-452` 的 `onTurnEnd` 之前，且该调用硬编码 `willContinue: true`；`src/advisor/runtime.ts:128-134` 为 `willContinue: false` 写的「full review applies」分支永不执行。`src/server/routes/chat.ts:594-599` 把 note 一律 `injectSteering` 进当前 run 的状态，run 结束后该状态销毁，终答后的 note 丢失，`blocker` 不能即时生效。

**Files:**

- Modify: `src/core/loop.ts`
- Modify: `src/advisor/runtime.ts`、`src/advisor/settings.ts`
- Modify: `src/core/types.ts`（`AdvisorRuntime` 回调签名）
- Modify: `src/server/routes/chat.ts`
- Modify: `src/shared/types/config.ts`、`src/core/config.ts`、`src/core/test-utils.ts`、`src/web/test-utils.tsx`（`advisor.continueSeverity`）
- Test: `src/advisor/runtime.test.ts`、`src/core/loop.test.ts`、`src/server/routes/chat.test.ts`

**Steps:**

- [x] 1. 失败测试（`src/core/loop.test.ts`）：一轮无工具调用的回答结束时，`deps.advisorRuntime.onTurnEnd` 以 `willContinue: false` 被调用一次（用 spy runtime）。
- [x] 2. `loop.ts`：把 `getMessages` 读取提前到无工具分支之前；无工具分支在 `yield done` 前调用 `deps.advisorRuntime?.onTurnEnd({ sessionId, cwd: deps.cwd, messages: latestMessages, willContinue: false })`；有工具分支维持 `willContinue: true`。
- [x] 3. `advisor/settings.ts` + 配置：`AdvisorSettings` 加 `continueSeverity: 'off' | 'blocker' | 'concern'`（`advisor.continueSeverity`，默认 `'blocker'`），四文件同步。
- [x] 4. 严重度路由：`chat.ts` 的 `onNote` 里 `nit` 维持 `injectSteering`；`concern`/`blocker` 且 run 已结束（`!ctx.agentManager.get(sessionId)`）时走 A3 的续跑通道（依赖 A3：以 advisory 作为 steering 起一个不带新用户消息的 run，每个用户消息最多续跑 1 次，记录在 `session.metadata.advisorContinue`）。A3 未落地前先只做步骤 1–3，并把该步注释为依赖项。
- [x] 5. 测试：`runtime.test.ts` 断言 `willContinue` 透传给 `reviewOnce` 的 prompt；`chat.test.ts` 断言终答 note 的分级行为。

**验收：** `pnpm test -- src/advisor/runtime.test.ts src/core/loop.test.ts src/server/routes/chat.test.ts`

## Task A2 — hashline 编辑模式可用化（S–M）

**问题：** `src/tools/hashline/patch.ts:26-28` 的 hash 是全文 sha256 前 4 位，`computeHash` 已从 `src/tools/hashline/index.ts` 导出，但 `read`/`grep` 都不输出它；`src/tools/builtin/edit.ts:24` 却让模型「Generate the hash from the CURRENT file content」。模型只能先提交错 hash，从报错 `expected X, actual Y` 重试。`src/core/loop.ts:244-257` 的 toolMetrics 还可能把模型引向该模式。`edit.ts` 解析多 block 时忽略每块 header 的路径。

**Files:**

- Modify: `src/tools/builtin/read.ts`、`src/tools/builtin/grep.ts`、`src/tools/builtin/edit.ts`
- Test: `src/tools/builtin/read.test.ts`、`grep.test.ts`、`edit.test.ts`

**Steps:**

- [x] 1. 失败测试（`read.test.ts`）：读 `test.txt` 的输出首行为 `[test.txt#<computeHash(content)>]`，随后每行 `N:内容`（`offset` 时 N 为原始行号）；`read.test.ts:115` 的 `toBe('absolute')` 改为新格式断言。
- [x] 2. `read.ts`：本地文件分支在 `applyRange` 后输出 header（`computeHash(完整 content)`）+ 行号前缀；URL 解析与目录列表不变；conflict footer 保持追加在末尾；更新工具描述（说明 hash 可直接用于 `edit` 的 `patch`）。
- [x] 3. `grep.ts`：按文件分组输出前加 `[<file>#<computeHash(fileContent)>]`，匹配行保持 `file:line: text`（每个文件只读一次、只算一次 hash）；更新描述。
- [x] 4. `edit.ts`：`patch` 分支校验每个 block 的 header 路径与 `path` 参数解析后一致（不一致返回明确错误），更新 `patch` 参数描述为「use the `[path#hash]` tag from read/grep output」，删除「自行生成 hash」措辞。
- [x] 5. 端到端测试（`edit.test.ts`）：从 `readTool.execute` 的输出提取 header 与行号，构造 `SWAP` patch 成功；错误 hash 的错误信息包含实际 hash。

**验收：** `pnpm test -- src/tools/builtin/read.test.ts src/tools/builtin/grep.test.ts src/tools/builtin/edit.test.ts src/tools/hashline/patch.test.ts`

## Task A4 — 文件快照注入移到尾部 + `prompt_cache_key`（S）

**问题：** `src/session/context.ts:165-171` 把 `[Active File Snapshots]` 系统消息插在 `messages[1]`；`refreshStaleSnapshots`（`:209-221`）在热点文件 mtime 变化时从磁盘重写快照，导致前缀缓存的整段历史失效。请求体不发任何 cache key（只读 `prompt_tokens_details.cached_tokens`，`openai-compat.ts:206`）。

**Files:**

- Modify: `src/session/context.ts`
- Modify: `src/llm/protocols/openai-compat.ts`、`src/llm/schema/options.ts`、`src/shared/types/llm.ts`
- Modify: `src/core/loop.ts`（请求组装）、`src/shared/types/llm.ts`（`ProviderConfig.promptCacheKey?`）
- Test: `src/session/context.test.ts`、`src/llm/protocols/openai-compat.test.ts`

**Steps:**

- [x] 1. 失败测试（`context.test.ts`）：`injectSnapshots(messages, snapshots)` 后快照块位于消息尾部（放在最后一条 user 消息内容前，`<system-reminder>` 风格块），不再是 `messages[1]`；无 snapshots 时消息数组不变。
- [x] 2. `context.ts` 实现上述注入方式（不新增 system 角色消息，避免严格 provider 拒绝非首位 system）；`refreshStaleSnapshots` 逻辑保持。
- [x] 3. `prompt_cache_key`：`GenerationOptions` 加 `promptCacheKey?: string` → `bodyFrom` 有值时写 `body.prompt_cache_key`；`ProviderConfig` 加 `promptCacheKey?: boolean`（默认 false）；`loop.ts` 在 `provider.promptCacheKey === true` 时传 `sessionId`。同步配置四文件。
- [x] 4. 测试：`openai-compat.test.ts` 断言 `prompt_cache_key` 只有在传入时才出现；`context.test.ts` 断言快照内容变化不影响前序消息数组。

**验收：** `pnpm test -- src/session/context.test.ts src/llm/protocols/openai-compat.test.ts`

## Task A5 — 模型能力位从目录生成（S）

**问题：** `scripts/gen-models.mjs` 的 `toEntry` 只保留 `contextWindow`/`inputPricePerMTok`/`outputPricePerMTok`，丢掉 models.dev 的 `limit.output`、`attachment`/`modalities.input`、`reasoning`、`tool_call`、`cost.cache_read`/`cache_write`；`src/llm/registry.ts:54-62,103-114` 对目录内模型只填 `contextWindow`，其余落 `DEFAULT_MODEL_CAPABILITIES`（`supportsVision:false`、`supportsThinking:false`、`maxOutput:8192`）→ 未显式写 `models` 覆盖的视觉模型会被附件入口拒绝。

**Files:**

- Modify: `scripts/gen-models.mjs`
- Regenerate: `src/llm/model-catalog.generated.ts`（禁手改）
- Modify: `src/llm/model-catalog.ts`、`src/llm/registry.ts`
- Test: `src/llm/model-catalog.test.ts`、`src/llm/registry.test.ts`

**Steps:**

- [x] 1. 失败测试（`model-catalog.test.ts`）：给定含 `limit.output`/`attachment`/`reasoning`/`tool_call`/`cost.cache_read` 的目录条目，`resolveModelCatalogEntry` 返回对应字段；`registry.test.ts`：目录内视觉模型未配 `models` 覆盖时 `resolveRoute(...).capabilities.supportsVision === true`、`maxOutput` 取目录值。
- [x] 2. `gen-models.mjs`：`toEntry` 映射 `maxOutput`（`limit.output`，omp fallback 用 `maxTokens`）、`supportsVision`（`attachment === true` 或 `modalities.input`/`input` 含 `image`）、`supportsThinking`（`reasoning === true`）、`supportsTools`（`tool_call`，缺省不写）、`cacheReadPricePerMTok`/`cacheWritePricePerMTok`（`cost.cache_read`/`cost.cache_write`）；`renderEntry`/`renderModelLine`/类型声明同步。
- [x] 3. 运行 `node scripts/gen-models.mjs --date=2026-12-22` 重生成（A12 修好后不再依赖本机路径；需网络，失败则设 `C0DE_MODELS_URL` 或 `C0DE_OMP_CATALOG_PATH`）。
- [x] 4. `model-catalog.ts` 类型导出 + `registry.ts` `catalogCapabilities` 把目录字段并入 `ModelCapabilities`（缺省仍回退 `DEFAULT_MODEL_CAPABILITIES`）；`ModelOverride` 补 `cacheReadCostPer1kInput?`/`cacheWriteCostPer1kInput?` 供 A6 用。

**验收：** `pnpm test -- src/llm/model-catalog.test.ts src/llm/registry.test.ts`；`git diff src/llm/model-catalog.generated.ts` 仅由生成器产生。

## Task A6 — 成本计算扣减 cacheRead（S）

**问题：** `src/llm/model-catalog.ts:129` 的 `costUsdForCall` 按 `inputTokens × 单价` 计价，未区分缓存命中；OpenAI `prompt_tokens` 含 cached tokens，导致成本虚高、预算护栏提前触发。调用点 `src/core/loop.ts:335`、`src/core/side-usage.ts:28`。

**Files:**

- Modify: `src/llm/model-catalog.ts`
- Modify: `src/core/loop.ts`、`src/core/side-usage.ts`
- Test: `src/llm/model-catalog.test.ts`

**Steps:**

- [x] 1. 失败测试（`model-catalog.test.ts`）：`inputTokens=1000, cacheReadTokens=800, outputTokens=100`，目录 `inputPricePerMTok=2, cacheReadPricePerMTok=0.5, outputPricePerMTok=10` → 成本 = `(200×2 + 800×0.5 + 100×10)/1e6`；无 cacheRead 单价时按 input 单价计（保持旧行为不低报）。
- [x] 2. `costUsdForCall` 的 `tokens` 增 `cacheReadTokens?: number`；优先级：配置 `cacheReadCostPer1kInput` > 目录 `cacheReadPricePerMTok` > input 单价。
- [x] 3. 两个调用点传 `cacheReadTokens: usage.cacheRead ?? 0`。

**验收：** `pnpm test -- src/llm/model-catalog.test.ts src/core/side-usage.test.ts`

## Task A7 — 500 日志 + 请求日志 + 不回显内部错误（S）

**问题：** `src/server/middleware/error.ts:15-19` 返回 `{ code:'INTERNAL', message: err.message }`，不落任何日志，且把内部错误文案回给客户端；`src/server/app.ts:44-46` 只有 CORS 与 auth 中间件，无请求日志。`src/core/logger.ts` 的 `getLogger(ns).info/debug/warn/error(message: string)` 是唯一日志出口。

**Files:**

- Modify: `src/server/middleware/error.ts`
- Create: `src/server/middleware/request-log.ts`
- Modify: `src/server/app.ts`
- Test: `src/server/app.test.ts`

**Steps:**

- [x] 1. 失败测试（`app.test.ts`）：路由抛错时响应体 `message` 为 `'Internal server error'`（不泄露内部文案），响应头含 `x-request-id`；正常请求也带 `x-request-id` 响应头。
- [x] 2. `error.ts`：`getLogger('server.http').error(...)` 记录 method/path/status/name/message/stack（单行 JSON 字符串）；500 响应体用通用文案，其它状态码的 `apiError` 调用不受影响。
- [x] 3. 新建 `request-log.ts`：中间件生成/透传 `x-request-id`（写入 `c.set` 与响应头），请求完成时 `logger.info(JSON.stringify({ requestId, method, path, status, durationMs }))`；`app.ts` 在 `/api/*` 上 auth 之后、路由之前挂载。
- [x] 4. 核对 `src/server/routes/*.test.ts` 中断言错误 `message` 的用例（若有，改为断言 code/status）。

**验收：** `pnpm test -- src/server/app.test.ts`；`pnpm test -- --changed` 中 server 相关测试通过。

## Task A11 — 死配置、死代码、硬编码版本（S）

**问题：** `compaction.reserveTokens` 在配置、设置页（`CompactionPanel.tsx:58-61`）可编辑，但 `src/core/context.ts` 只按固定 20% 比例算 `reserved`，无读取方；`src/session/squash.ts` 的 `squashRecent` 无产品调用方（仅 `src/session/index.ts:46` 导出 + 测试）；`src/server/routes/health.ts:9` 与 `src/server/app.ts:101` 硬编码 `'0.1.0'`，`getCurrentVersion()`（`src/update/version.ts`）已存在。

**Files:**

- Modify: `src/core/loop.ts`、`src/core/agent.ts`（传 `reserved`）
- Delete: `src/session/squash.ts`、`src/session/squash.test.ts`
- Modify: `src/session/index.ts`（删导出）
- Modify: `src/server/routes/health.ts`、`src/server/app.ts`
- Test: `src/core/context.test.ts`、`src/server/routes/health.test.ts`

**Steps:**

- [x] 1. `reserveTokens` 接线：`src/core/loop.ts:356` 的 `createTokenBudget(effectiveWindow, ...)` 与 `src/core/agent.ts:31` 传入 `reserved: compaction.reserveTokens > 0 ? compaction.reserveTokens : undefined`（0 回退 20% 比例）；`context.test.ts` 加断言。
- [x] 2. 核对 `rg "squashRecent|squash.js" src` 无产品引用后，删除 `src/session/squash.ts` 与其测试及 `src/session/index.ts` 导出（metadata `squashCount` 与 archiveType `'squash'` 是既有数据形状，保留）。
- [x] 3. `health.ts`、`app.ts` 改用 `getCurrentVersion()`。

**验收：** `pnpm test -- src/core/context.test.ts src/server/routes/health.test.ts`；`pnpm typecheck`。

## Task A12 — `gen-models.mjs` 去掉本机 omp 路径（新增发现，S）

**问题：** `scripts/gen-models.mjs:8` 硬编码 `OMP_CATALOG_PATH = '/home/zlt/projects/oh-my-pi/packages/catalog/src/models.json'`，作为 models.dev fetch 失败的 fallback；换机器必炸，且路径指向本机另一个仓库。

**Files:**

- Modify: `scripts/gen-models.mjs`
- Docs: `DEVELOPMENT.md`（「更新模型价目目录」段）

**Steps:**

- [x] 1. `const OMP_CATALOG_PATH = process.env.C0DE_OMP_CATALOG_PATH`；`main()` 仅在环境变量存在时尝试 fallback，否则打印清晰提示（设置 `C0DE_MODELS_URL` 或 `C0DE_OMP_CATALOG_PATH`）并 `exit(1)`，不写半成品。
- [x] 2. `DEVELOPMENT.md` 模型目录段落补这两个环境变量。
- [x] 3. 验收：`rg '/home/zlt' scripts src` 为空；`node scripts/gen-models.mjs --date=2026-12-22`（有网）正常；`C0DE_MODELS_URL=http://127.0.0.1:1 node scripts/gen-models.mjs` 退出码 1 且提示清晰。

**验收：** 上述命令；不修改 `model-catalog.generated.ts` 的产物来源标识（仍由生成器写入）。

## Task A3 — 中断/出错 run 终态 + 启动清扫 + continue 续跑（M）

**问题：** `src/server/routes/chat.ts:674-686` 的 `finally` 在 `runStartedAt` 存在时无条件写 `status: 'completed'`（中止、报错也一样）；崩溃残留 `running`；下次聊天开始时 `markUnfinishedTurn`（`src/server/routes/chat.ts:567` → `src/session/session.ts:287-320`）把未完成区间永久排除出上下文并伪造「interrupted by server restart」工具结果；客户端「恢复对话」（`src/web/hooks/useRetryResume.ts`）是从浏览器重发用户消息，可能重放副作用。`LastRun.status` 目前只有 `'running' | 'completed' | 'paused'`（`src/shared/types/message.ts:22-29`）。

**Files:**

- Modify: `src/shared/types/message.ts`
- Modify: `src/server/routes/chat.ts`
- Modify: `src/session/session.ts`
- Modify: `src/server/server.ts`（启动清扫）
- Modify: `src/web/hooks/useRetryResume.ts`
- Test: `src/server/routes/chat.test.ts`、`src/server/routes/chat-finally.test.ts`、`src/session/session.test.ts`、`src/web/hooks/useRetryResume.test.tsx`

**Steps:**

- [x] 1. 失败测试（`chat.test.ts`）：流在 `done` 前 abort → `lastRun.status !== 'completed'`；provider 报错 → `status` 为错误态；正常 `done` → `'completed'`。`session.test.ts`：`markUnfinishedTurn` 对 `status: 'interrupted'` 的会话不重复改写。
- [x] 2. `LastRun.status` 扩为 `'running' | 'completed' | 'paused' | 'aborted' | 'error' | 'interrupted'`；`chat.ts` 在 `streamAgentRun` 内按事件记 `outcome`（收到 `done` → completed；`error` 事件 → error；abortSignal 触发 → aborted；其余异常 → error），`finally` 写对应状态。`markUnfinishedTurn` 的 `status` 判断（`session.ts:295`）同步。
- [x] 3. 启动清扫：`src/server/server.ts` 启动完成、开始监听前调用新 helper（`session.ts`：`markStaleRuns`），把 `lastRun.status === 'running'` 的会话标 `interrupted`（只改 metadata，不动消息）。
- [x] 4. continue 续跑：`POST /api/chat` 接受 `continue: true`（无 `message`）：
  - 仅当无活跃 run（`tryAcquire`）且 `lastRun.status` 为 `interrupted`/`aborted`/`error` 时允许，否则 400/409；
  - 构造：把未完成轮次里「已发出调用但没有结果」的 tool_call 补一条 `error: 'outcome unknown after interruption'` 的 tool_result（保证配对合法），然后 `runAgent(state, [], deps)` 不追加新用户消息；
  - 返回常规 SSE 流（`done`/`error` 事件同现有协议）。
- [x] 5. Web：`useRetryResume.ts` 的 `handleResume` 改为 `POST /api/chat { sessionId, continue: true, provider, model, agent }` 并走与 `handleRetryLast` 相同的流式附着逻辑；`handleRetryLast`（显式重试）维持重发原消息。`useRetryResume.test.tsx` 更新断言（`continue: true` 而非重发）。
- [x] 6. `src/server/routes/chat-finally.test.ts` 的 unregister 断言保持；确认 `agent-manager.test.ts`、web `useChat.test.ts` 不回归。

**验收：** `pnpm test -- src/server/routes/chat.test.ts src/server/routes/chat-finally.test.ts src/session/session.test.ts src/web/hooks/useRetryResume.test.tsx`

---

# P1 高价值补齐

## Task B1 — 推理档位 + `chillax` 关键词（S–M）

**问题：** 请求体只有 `max_tokens/temperature/top_p`（`src/llm/protocols/openai-compat.ts:141` 附近）；`reasoning_content`/`reasoning` 只解析展示。`magic-keywords.ts` 只有 `ultrathink`/`orchestrate`/`workflowz` 三个纯文本提示，无法真正控制思考档位。

**Files:**

- Modify: `src/llm/schema/options.ts`、`src/llm/protocols/openai-compat.ts`
- Modify: `src/shared/types/llm.ts`（`ProviderConfig.reasoningParam?`）
- Modify: `src/core/magic-keywords.ts`
- Modify: `src/core/loop.ts`（按 turn 传档位）
- Modify: `src/shared/types/config.ts`、`src/core/config.ts`、`src/core/test-utils.ts`、`src/web/test-utils.tsx`（`magicKeywords.chillax`）
- Test: `src/llm/protocols/openai-compat.test.ts`、`src/core/magic-keywords.test.ts`、`src/core/loop.test.ts`

**Steps:**

- [x] 1. 失败测试：`openai-compat.test.ts` 中 `GenerationOptions.reasoningEffort='low'` → body 含 `reasoning_effort: 'low'`；`magic-keywords.test.ts` 中 `chillax` 独立词命中、代码块/标识符内不命中。
- [x] 2. `GenerationOptions` 加 `reasoningEffort?: 'low' | 'medium' | 'high'`；`bodyFrom` 按 `ProviderConfig.reasoningParam`（`'reasoning_effort' | 'enable_thinking' | 'none'`，缺省：模型能力 `supportsThinking` 或目录 `supportsThinking` 为真时 `'reasoning_effort'`，否则 `'none'`）写对应字段（`enable_thinking` 为布尔 true/false）。
- [x] 3. `magic-keywords.ts`：`MagicKeyword.id` 联合加 `'chillax'`，新增条目（notice 提示本轮简短作答、减少工具调用）并导出 `resolveMagicReasoningEffort(text, config): 'low' | undefined`；`ultrathink` 命中时由 `loop.ts` 传 `'high'`。
- [x] 4. `loop.ts` 组装 `ChatRequest` 处透传 `reasoningEffort`（用户显式配置 > 关键词 > 不传）。
- [x] 5. 配置四文件加 `magicKeywords.chillax: true`；`print.ts:143` / `routes/chat.ts:635` 两个调用点不受返回值形状影响（用独立函数而不是改 `buildMagicKeywordNotices` 返回类型）。

**验收：** `pnpm test -- src/llm/protocols/openai-compat.test.ts src/core/magic-keywords.test.ts src/core/loop.test.ts`

## Task B2 — 回退与重试加固（S–M）

**问题：** `src/llm/routing.ts` 的 `shouldFallOver` 只认 `ProviderInternal`/`RateLimit`/`Authentication`，`QuotaExceeded`（`src/llm/schema/errors.ts:31`）不回退；`buildFallbackChain` 只能回退到「声明了同一 model id 的其他 provider」；`src/llm/retry.ts:5-8` 退避无抖动；`src/llm/transport.ts:26-49` 的 `httpPost` 与流读取无首事件/空闲超时；无 per-provider 并发上限。

**Files:**

- Modify: `src/llm/routing.ts`、`src/llm/retry.ts`、`src/llm/transport.ts`、`src/llm/provider.ts`
- Modify: `src/shared/types/config.ts`、`src/core/config.ts`、`src/core/test-utils.ts`、`src/web/test-utils.tsx`（`fallback.chains`、`providers[].maxConcurrent?`）
- Test: `src/llm/routing.test.ts`、`src/llm/retry.test.ts`、`src/llm/provider.test.ts`、`src/llm/transport.test.ts`

**Steps:**

- [x] 1. 失败测试：`routing.test.ts` 中 `QuotaExceeded` 触发回退；配置 `fallback.chains['p/m']` 指向不同 model 的 provider 时按链回退；`retry.test.ts` 抖动在 `[0.75, 1.0]` 区间且 `Retry-After` 头不抖动。
- [x] 2. `routing.ts`：`shouldFallOver` 加 `QuotaExceeded`；`buildFallbackChain` 先取显式链 `config.fallback.chains['<provider>/<model>']`（逐项校验 `resolveRoute` 可解析），再合并现有同 model 扫描结果；配置四文件加 `fallback.chains?: Record<string, { provider: string; model: string }[]>`。
- [x] 3. `retry.ts`：`delay()` 的指数退避乘 `0.75 + random()*0.25`；`RetryOptions` 加可注入 `random?: () => number` 供测试。
- [x] 4. 流看门狗：`provider.ts` 的流消费循环用 `AbortSignal.any([callerSignal, timeoutController.signal])` + 首事件超时（60s）/块间空闲超时（120s）常量（从 `transport.ts` 导出），超时归类为 `Transport`（`kind:'timeout'`）可重试；`transport.test.ts` 用可控流验证 abort。
- [x] 5. 并发上限：`provider.ts` 模块级 per-provider 信号量，`ProviderConfig.maxConcurrent`（默认 4），`chatStream` 进入时 acquire/结束时 release；`provider.test.ts` 验证排队顺序与释放。

**验收：** `pnpm test -- src/llm/routing.test.ts src/llm/retry.test.ts src/llm/provider.test.ts src/llm/transport.test.ts`

## Task B3 — 模型角色接线（S）

**问题：** `ModelRole`（default/smol/slow/plan/commit，`src/shared/types/llm.ts:32-37`）与 `resolveModelByRole`（`src/llm/registry.ts:115-148`）存在，但只有 `src/core/title.ts:74-82` 消费 `roleRouting.smol`；压缩（`src/core/loop/compaction.ts` 的 `state.compactionModel ?? state.config`）、记忆（`src/memory/llm-call.ts`）、顾问（`src/advisor/settings.ts:26-29`）、assist 各自用默认模型。

**Files:**

- Modify: `src/core/title.ts`（改用统一 helper）、`src/core/loop/compaction.ts`、`src/memory/llm-call.ts`、`src/advisor/settings.ts`、`src/core/assist.ts`（若有用到默认模型处）
- Create/Modify: `src/core/model-roles.ts`（或放进 `src/llm/registry.ts`）：`resolveRoleModel(config, role)` → `config.roleRouting[role]` 存在则用，否则回退 `{provider: defaultProvider, model: defaultModel}`
- Test: `src/core/title.test.ts`、`src/core/compact.test.ts`、`src/memory/llm-call.test.ts`、`src/advisor/runtime.test.ts`

**Steps:**

- [x] 1. 失败测试：配置 `roleRouting.smol` 后，记忆调用/assist/压缩默认走该模型；配置 `roleRouting.slow` 后顾问默认走该模型；未配置时全部回退默认模型（现有行为不变）。
- [x] 2. 实现 `resolveRoleModel(config, role)` 并按映射接线：title / memory / assist / compaction → `smol`；advisor → `slow`；commit message → `commit`；plan 子 agent（`src/core/agents/builtin.ts:34`）未显式 `model` 时 → `plan`。显式字段（`compaction.compactionModel`、`advisor.model` 等）优先级保持最高。
- [x] 3. 更新设置页 `SettingsChrome.tsx` 的 `roleRouting.smol` 提示文案为「轻量辅助任务（标题/记忆/压缩/assist）」；`roleRouting` 其余角色暂不加 UI 输入，仅接受配置文件。

**验收：** `pnpm test -- src/core/title.test.ts src/core/compact.test.ts src/memory/llm-call.test.ts src/advisor/runtime.test.ts`

## Task B4 — Skills 注入 description + 缓存 TTL（S，依赖 A13）

**问题：** `src/core/skills.ts:7-13` 只解析 frontmatter `name:`；`src/core/prompt-registry.ts:95-103` 只输出 `- <name>` 列表（模型不知道技能用途，只能逐个 `read skill://`）；缓存 `Map<cwd, string[]>` 无 TTL，会话中新增技能不可见。

**Files:**

- Modify: `src/core/skills.ts`、`src/core/prompt-registry.ts`
- Test: `src/core/skills.test.ts`、`src/core/prompt-registry.test.ts`

**Steps:**

- [x] 1. 失败测试：`skills.test.ts`：带 `description:` 的 SKILL.md 返回 `{name, description}`；`disable-model-invocation: true` 不出现在列表；同一 cwd 新增技能在 TTL（5s，注入时钟）后可见；未信任项目不扫 `.c0de/skills`。`prompt-registry.test.ts`：`## Loaded Skills` 行形如 `- name: description（read skill://name）`，无 description 时 `- name（read skill://name）`。
- [x] 2. `skills.ts`：`ModelSkill = { name, description? }`；frontmatter 解析 `description` / `disable-model-invocation`；缓存条目带时间戳，TTL 5s（与 `context-files.ts:28-30` 同口径）；`discoverSkills(cwd, { projectTrusted })`（A13 已加参数）。
- [x] 3. `prompt-registry.ts` `skills` section 渲染新格式；`PromptBuildContext.skills` 类型同步（调用点 `loop-deps.ts:49`、`cli/deps.ts:148`）。

**验收：** `pnpm test -- src/core/skills.test.ts src/core/prompt-registry.test.ts`

## Task B9 — 压缩策略（S–M）

**问题：** `compaction.midTurnEnabled` 默认 `false`（`src/core/config.ts:41`）；`keepRecentTokens` 默认 4000（omp 为 20000）；溢出恢复（`src/core/loop/stream-collect.ts:168-172` → `recoverFromOverflow` → `compactContext`）直接走 LLM 摘要，没有本地剪枝；摘要丢弃用户消息原文。

**Files:**

- Modify: `src/core/config.ts`（默认值）、`src/core/loop/compaction.ts`、`src/session/compaction.ts`
- 复用: `src/session/shake.ts`（`collectShakeRegions` / `applyShakeRegions` 已导出）
- Test: `src/session/compaction.test.ts`、`src/core/loop.test.ts`、`src/core/config.test.ts`

**Steps:**

- [x] 1. 失败测试：`config.test.ts` 断言默认 `midTurnEnabled === true`、`keepRecentTokens === 20000`；`compaction.test.ts` 断言摘要正文保留被压缩区间内的用户消息原文（每条截断上限 500 字符、总量上限 4000 字符）。
- [x] 2. 改默认值（`config.ts` 与 `CompactionPanel` 文案）；`test-utils.ts` 保持关闭压缩的基线与 `keepRecentTokens: 4000`。
- [x] 3. 溢出恢复先本地 shake：`recoverFromOverflow` 先对最旧的中段消息 `collectShakeRegions` + `applyShakeRegions` 并重试一次请求；仍溢出再走 `compactContext`（LLM 摘要）。
- [x] 4. `session/compaction.ts` 的 `buildCompactionPrompt`/`rewriteWithSummary`：把被压缩区间的用户消息原文作为独立段附在摘要后（当前 summary 注入位置由 `entriesToChatMessages` 拼装）。
- [x] 5. `/compact` 运行中 409（`src/server/routes/session.ts:532`）：B5 完成前保留 409，完成后改为入队（在 B5 任务里收尾）。

**验收：** `pnpm test -- src/session/compaction.test.ts src/core/loop.test.ts src/core/config.test.ts`

## Task B11 — 工具调用死循环守卫（S）

**问题：** 只有压缩后监控（`src/core/loop.ts:383-397`）与 `maxTurns`，agent 对同一失败调用反复重试时不干预。

**Files:**

- Create: `src/core/loop/loop-guard.ts`
- Modify: `src/core/loop.ts`
- Test: `src/core/loop/loop-guard.test.ts`（新建）或并入 `src/core/loop.test.ts`（按 AGENTS.md §11 优先已有文件：新模块 = 新文件可接受）

**Steps:**

- [x] 1. 失败测试（`loop.test.ts`）：连续 5 轮同一 `name + 规范 JSON(args)` 且结果都是 error → 注入 steering 提示换方法；再 2 轮仍重复 → 以 error 终止；换参数或成功结果后计数清零。
- [x] 2. 新建 `loop-guard.ts`：`createLoopGuard({ threshold: 5 })` 记录 `(tool, args)` 指纹与最近结果错误位；`observe(toolCalls, results)` 返回 `{ action: 'none' | 'steer' | 'stop', message }`；参数用递归键排序序列化。
- [x] 3. `loop.ts` 在 `persistAssistantAndTools` 之后调用 `observe`：steer → `injectSteering`；stop → 现有 error 路径（`state.status = { _tag: 'stopped', reason: 'error', error }`）。

**验收：** `pnpm test -- src/core/loop.test.ts`

## Task B16 — `apiKey` 支持环境变量引用（S）

**问题：** `apiKey` 只能是字面量或 `enc:` 密文（`src/core/config.ts:195-215,300-310` 保存时自动加密），无环境变量解析。

**Files:**

- Modify: `src/core/config.ts`（校验与保存加密逻辑）
- Modify: `src/core/provider-registry.ts:26-32`
- Test: `src/core/config.test.ts`、`src/core/provider-registry.test.ts`

**Steps:**

- [x] 1. 失败测试：`config.test.ts`：`apiKey: '$OPENAI_API_KEY'` 保存配置后不被加密、文件保持 `$OPENAI_API_KEY`；`provider-registry.test.ts`：`process.env.OPENAI_API_KEY='sk-x'` 时注册后 route apiKey 为 `sk-x`，未设置时跳过该 provider 并 `logger.warn`。
- [x] 2. 约定 `^\$[A-Z_][A-Z0-9_]*$` 为 env 引用（`config.ts` 新增 `isEnvRef` helper）；保存时跳过加密（`config.ts:302-304`）；校验接受字符串引用。
- [x] 3. `provider-registry.ts` 注册时解析（在 `decryptSecretSafe` 之前）：`const raw = p.apiKey`; 若 `isEnvRef(raw)` → `process.env[name]`；缺失则 warn + skip（不注册半残 provider）。

**验收：** `pnpm test -- src/core/config.test.ts src/core/provider-registry.test.ts`

## Task C1 — 发布门禁 + 包级 smoke（S，依赖 C3）

**问题：** `.github/workflows/release.yml` 与 `ci.yml` 独立，发布不经过测试；只 `test -f dist-web/index.html`（`:31-38`）。没有任何测试能发现「打包漏文件 / `c0de serve` 装不上」。

**Files:**

- Create: `.github/workflows/_ci.yml`（`workflow_call`：`check` + `test` 两个 job，内容自 `ci.yml` 抽出）
- Modify: `.github/workflows/ci.yml`（调用 `_ci.yml`）
- Modify: `.github/workflows/release.yml`（`release` job `needs: ci`；`ci` 用 `uses: ./.github/workflows/_ci.yml`）
- Create: `scripts/smoke-pack.mjs`
- Modify: `package.json`（`"test:smoke": "node scripts/smoke-pack.mjs"`）

**Steps:**

- [x] 1. 写 `scripts/smoke-pack.mjs`：`pnpm build && pnpm build:web` → `npm pack` 到临时目录 → 临时项目 `npm install <tgz>` → `node_modules/.bin/c0de serve --port <随机空闲端口>`（`C0DE_DB_DIR`/`C0DE_CONFIG_DIR` 指向临时目录）→ 轮询 `GET /api/health` 断言 `status` 与 `version === package.json.version` → `GET /` 断言返回 HTML → `kill` 子进程；任一步失败非零退出并打印日志尾。
- [x] 2. 抽出 `_ci.yml`（check + test），`ci.yml` 改为 `jobs.ci.uses: ./.github/workflows/_ci.yml`；`release.yml` 加 `jobs.ci.uses` + `release.needs: [ci]`。
- [x] 3. 本地验证 `pnpm build && pnpm build:web && pnpm test:smoke` 通过（Node ≥ 22）。

**验收：** 本地 `pnpm test:smoke` 通过；workflow 语法经 GitHub Actions 校验。

## Task C3 — CLI `--version` / `--help` / `completions`（S）

**问题：** `src/cli/index.ts` 的 `COMMANDS: CommandSpec[]` 已有，但无顶层 `--version`/`--help`，无 shell 补全（`rg -i "completions" src/cli` 为空）。

**Files:**

- Modify: `src/cli/index.ts`
- Test: `src/cli/index.test.ts`、`src/cli/parser.test.ts`

**Steps:**

- [x] 1. 失败测试：`c0de --version` 输出 `getCurrentVersion()`；`c0de --help` 列出所有 `COMMANDS` 名称与描述、退出码 0；未知命令报错非 0；`c0de completions bash|zsh|fish` 输出可解析脚本（含各子命令与主要 flag）。
- [x] 2. `index.ts` 在命令分发前处理 `--version`/`-v`、`--help`/`-h`；把 `COMMANDS` 作为唯一来源生成 help 与补全脚本文本；新增隐藏/公开子命令 `completions`（不接受 serve 默认行为）。
- [x] 3. 同步 `DEVELOPMENT.md` 的 serve/命令段一句。

**验收：** `pnpm test -- src/cli/index.test.ts src/cli/parser.test.ts`

## Task C4 — CI 加 Node 22 与 macOS（S–M）

**问题：** `.github/workflows/ci.yml:13,47` 只跑 ubuntu + Node 24；`package.json` 声明 `engines.node >= 22`；`node-pty` 原生模块在 macOS 上未验证。

**Files:**

- Modify: `.github/workflows/_ci.yml`（C1 抽出后）或 `.github/workflows/ci.yml`

**Steps:**

- [x] 1. `check` 与 `test` job 加 `strategy.matrix`：`node-version: [22, 24]`（ubuntu）+ `include: [{ os: macos-latest, node-version: 24 }]`；`runs-on: ${{ matrix.os }}`、`setup-node` 用 `matrix.node-version`。
- [x] 2. 确认 macOS leg 上 `pnpm install`（node-pty 原生构建）与 `pnpm test -- --changed` 通过；若个别测试依赖 Linux 专有行为（如 `/proc`、`src/server/terminal/pty-manager.ts:123-126`）则在该用例显式 `it.skipIf(process.platform !== 'linux')`。

**验收：** CI 三个 leg 全绿；PR 墙钟时间增量可接受（matrix 并行）。

## Task C2a — 文档：配置参考 + 环境变量参考（S–M）

**问题：** 配置键默认值与作用域只在 `DEFAULT_CONFIG` / `KNOWN_CONFIG_KEYS` / `stripProjectServerKeys` 里可读；环境变量散落在 `logger.ts`、`config.ts`、`scripts/gen-models.mjs` 与 AGENTS.md。

**Files:**

- Create: `docs/config-reference.md`、`docs/environment-variables.md`
- Modify: `README.md`、`DEVELOPMENT.md`（链接）

**Steps:**

- [x] 1. `docs/config-reference.md`：按顶层键分组表格（路径、类型、默认值、作用域 全局/项目、说明；服务端全局键标注「项目作用域被剥离」），覆盖 `KNOWN_CONFIG_KEYS` 全部键；附指向 `src/core/config.ts` 的说明。
- [x] 2. `docs/environment-variables.md`：`C0DE_AUTH_TOKEN`、`C0DE_CONFIG_DIR`、`C0DE_DB_DIR`、`C0DE_LOG_LEVEL`、`C0DE_MODELS_URL`、`C0DE_OMP_CATALOG_PATH`（A12）等，逐条默认值与生效位置。
- [x] 3. 可选漂移测试：`src/core/config.test.ts` 断言 `KNOWN_CONFIG_KEYS` 每个键都在 `docs/config-reference.md` 出现（读取文档文本的漂移检查，仿 `prompt-registry.test.ts:66`）。

**验收：** 文档审阅；如加漂移测试：`pnpm test -- src/core/config.test.ts`

---

# P2 功能与工程（写到目标 / 改动面 / 验收 / 估算）

## 优先（用户选定）

### Task B17 — `ask` 结构化提问工具（M）

**目标：** agent 在一个 turn 中途向用户提表单问题（单选/多选/下拉/文本），Web 端弹窗作答，答案作为工具结果继续本 turn；对应 omp `docs/tools/ask.md`。

**改动面：**

- Create `src/tools/builtin/ask.ts`：参数 `questions: [{ id, label, type: 'radio'|'checkbox'|'select'|'text', options?, required? }]`，`permission: 'auto'`；execute 挂起等待答案（参考 `src/server/permission/interactive.ts` + `permission/stream-checker.ts` 的挂起/超时/断线重挂模式）。
- Create `src/server/ask-manager.ts`：内存 Map `askId → { sessionId, questions, resolve, timer }`，归属用户可见会话（与权限挂起同教训：子 agent 的 ask 报告到宿主会话）；超时（默认 5 分钟）按取消返回。
- `src/shared/types/agent.ts`：`AgentEvent` 加 `{ _tag: 'ask_required'; askId: string; questions: AskQuestion[] }` 与 `{ _tag: 'ask_resolved'; askId: string }`。
- 路由：`POST /api/ask/:askId/answer`（body `{ answers: Record<string, string | string[]> }`）、`GET /api/ask/:sessionId/pending`（刷新重挂）；`server/app.ts` 挂载。
- Skill/plugin 工具列表无改动；`tools/index.ts` 注册。
- Web：`src/web/components/session/AskFormModal.tsx`（haze 控件：radio/checkbox/select/input），挂载 `ChatSession.tsx`；`useChat.ts` 处理 `ask_required`/`ask_resolved` 与 pending 重挂（仿权限弹窗）；`README.md` 工具段补一句。

**验收：** 单测 `src/tools/builtin/ask.test.ts` + 路由测试 + web 组件测试；手动：agent 发问 → 弹窗 → 答案回到工具结果继续对话；刷新页面后挂起弹窗可恢复。

- [x] 已完成（工具 `ask` + `AskManager` + `/api/ask` 路由 + Web `AskFormModal` + pending 重挂）。

**量：** M。

### Task B8 — bash 后台作业 + `proc://` + 头尾环形缓冲（M）

**目标：** 长命令不阻塞、不丢尾部输出；终止与读取可控。对应 omp 的 background jobs / `proc://` / tail-preserving output。

**改动面：**

- Create `src/server/jobs/bash-jobs.ts`：会话作用域 job registry（`jobId`、`command`、`cwd`、`status: running|exited`、`exitCode`、`startedAt`）；输出用 head+tail 环形缓冲（前 8KB 保留 + 尾部 32KB 滚动），整段落盘 `<dataDir>/jobs/<jobId>.log`；`spawn(..., { detached: true })`，kill 用 `process.kill(-pid)`；服务启动不恢复旧 job（标记 exited/unknown）。
- Modify `src/tools/builtin/bash.ts`：`timeout: 0` 表示不超时；新增 `background?: boolean`（立即返回 `jobId`）；前台运行超过自动转后台窗口（默认 60s，可配置）时转入 job 并返回 jobId；输出改为头尾保留；`env` 增加敏感变量策略说明（保留现状合并但记录到计划外，不新增白名单以免破坏现有用户依赖）。
- Create `src/tools/builtin/bash-job.ts`（工具名 `bash_job`）：`op: 'list' | 'read' | 'wait' | 'kill'`，`permission: 'auto'`（kill 仍 `ask`? 按现有 bash 同为 `ask` 更稳）。
- Modify `src/tools/builtin/resolvers.ts`：注册 `proc://<jobId>` 只读 resolver（返回状态 + 尾部输出），`read` 工具零改动；`createDefaultRegistry` 注册 `bash_job`。
- 测试：`bash.test.ts`（timeout 0 / background）、新 `bash-job.test.ts`、`resolvers.test.ts`（`proc://`）。

**验收：** agent 启动 `pnpm dev` 类长命令后拿到 jobId，继续做别的；`bash_job read/wait/kill` 生效；`read proc://<id>` 返回尾部日志；进程退出码可见。

- [x] 已完成（`bashJobs` 管理器 + head/tail 环形缓冲 + `bash` background/timeout 0/自动转后台 + `bash_job` + `proc://` resolver；env 保持现状合并，列入计划外记录）。

**量：** M。

### Task B10 — Plan 模式（M，可复用 B17 挂起通道）

**目标：** 会话级只读规划模式：只允许只读工具；agent 用 `propose_plan` 提交计划，用户批准后自动退出 plan 模式并按计划执行。

**改动面：**

- `src/shared/types/message.ts`：`SessionMetadata.sessionMode?: 'normal' | 'plan'`（与 `permissionMode` 正交，不动现有 auto/default 语义）。
- `src/server/route/permissions.ts`（或 session 路由）：`POST /api/sessions/:id/mode` 或复用 `POST /api/permissions/:id/mode` 增加 `sessionMode` 切换与读取。
- `src/tools/permission.ts` + `src/server/permission/interactive.ts`：plan 模式下 `write`/`edit`/`bash`/`task`/`kanban` 直接返回拒绝（文案说明处于 Plan 模式）；`read`/`grep`/`glob`/`lsp`/`websearch`/`todo` 放行。
- Create `src/tools/builtin/plan.ts`：`propose_plan({ plan: string })`，`permission: 'ask'`（复用 B17/permission 的挂起确认）；批准回调：写入 `metadata.plan`、`sessionMode='normal'`、把计划文本注入下一轮上下文（steering 或系统提示分片）；拒绝则保持 plan。
- `src/core/prompts/` 新增 plan 模式提示分片（改 md 后 `pnpm gen:prompts`）。
- Web：`Composer` 模式切换（类似权限模式选择器）+ 计划审批卡片；`ChatSession.tsx` 展示计划。

**验收：** 单测：plan 模式下 mutation 工具被拒、`propose_plan` 批准后模式切换且计划入上下文；web 组件测试；手动走一遍「调研 → 提交计划 → 批准 → 执行」。

- [x] 已完成（`sessionMode` metadata + permissions 路由读写 + 双 checker 只读门禁 + `propose_plan` + plan 提示分片 + Chat 开关/审批卡片/已批准计划面板）。

**量：** M。

## 其它

### Task A8 — MCP 配置面与协议面（S–M）

**目标：** MCP 服务器支持常用配置并正确处理变更/内容类型。

**改动面：** `src/shared/types/config.ts` `MCPServerConfig` 加 `env?`、`headers?`、`timeoutMs?`、`enabled?`；`src/project/trust.ts` 的 `mcpCanonicalLines` 并入新字段（改 headers 必须触发复检）+ `summarizeProjectRisk` 描述；`src/mcp/transport.ts` 发送 headers、超时；`src/mcp/index.ts` 并行连接（`Promise.allSettled`）并尊重 `enabled: false`；`src/mcp/client.ts` 处理 `notifications/tools/list_changed`（标脏，下次聊天重建工具表）；`src/mcp/tool-adapter.ts` 按 `annotations.readOnlyHint === true` 映射 `permission: 'auto'`，其余保持 `'ask'`；非文本内容返回到 text（图片走 B7 的 image 扩展，或先输出说明文本）。Web `MCPPanel.tsx` 编辑新字段。测试：`mcp/index.test.ts`、`transport.test.ts`、`trust.test.ts`、`config.test.ts`。

**验收：** 带 `env`/`headers` 的服务器可配置；改 `headers` 后信任复检触发；只读工具不再逐次确认。

- [x] 已完成（MCPServerConfig 新字段 + transport env/headers/timeout + 并行连接/disabled/refreshDirtyMCPSessions + readOnlyHint 自动放行 + 非文本占位 + MCPPanel 编辑 + trust 指纹覆盖）。

**量：** S–M。

### Task A9 — 子 agent 实时面板 + 完成通知（M）

**目标：** 运行中的子 agent 在 Web 上可见；后台完成结果不丢。

**改动面：** `src/web/components/session/SubagentPanel.tsx`（读 `chatState.subagents`：名称、状态、模型、耗时/用量）挂载到 `ChatSession.tsx`；`src/server/agent-manager.ts` 已有 `listActive`（`:167`），必要时在 `GET /api/agents` 或 SSE 状态事件补子 agent 字段；后台完成通知：子 agent 完成时若父会话无活跃 run，写 `sessions.metadata.pendingSubagentNotices`，下一次 `POST /api/chat` 开始时作为 steering 注入；可选：复用 A3 continue 自动起一轮（默认关，配置 `agents.autoContinueOnSubagentDone`）。测试：`chatState` 单测、`SubagentPanel` 组件测试、`routes/agent.test.ts`。

**验收：** 并行 task 时面板实时显示状态；空闲会话的子 agent 完成后下一条消息能看到结果摘要。

- [x] 已完成（SubagentPanel + 事件模型/当前工具/耗时 + `/api/agents/active` 轮询合并 + 空闲父会话待发通知 metadata 并在下轮 chat steering 注入）。

**量：** M。

### Task A10 — `yield` 按 `outputSchema` 暴露参数（S）

**目标：** 子 agent 在工具定义里直接看到 `yield` 需要的字段，校验失败可重试而不是直接抛错。

**改动面：** `src/tools/builtin/yield.ts` 改为 `createYieldTool(outputSchema?: JSONSchema): ToolDef`（无 schema 时保持通用 object）；`src/core/loop/subagent.ts` 在构建子 agent 工具表时用 `def.outputSchema` 替换 yield 工具参数（并把校验从「收集后抛错」改为「yield 工具内部校验，失败返回 tool error，最多重试 3 次」）；`src/core/agents/builtin.ts` / `task.ts` 传 schema。测试：`yield.test.ts`、`task.test.ts`。

**验收：** 带 `outputSchema` 的子 agent 的 yield 工具 schema 即该对象；错误输出能触发重试。

- [x] 已完成（`createYieldTool(outputSchema)` + 子 agent 工具表替换 yield + 内部校验/重试上限 3；多 agent 集成测试与 yield/task 单测覆盖）。

**量：** S。

### Task B5 — 追加指令/排队（S–M）

**目标：** 空闲时 steer 直接发新消息；运行中可排队 follow-up，run 结束后自动投递。

**改动面：** `src/server/agent-manager.ts` 加 `followUps: Map<sessionId, { content: MessageContent[]; provider?: string; model?: string }[]>`；`src/server/routes/chat.ts`：`body.queue === true` 且 busy 时入队（默认仍 409 `RUN_ACTIVE` 兼容）；run 结束且队列非空时自动起下一 run（复用 A3 的 continue 启动路径）；空闲 steer 走普通发送；`src/web/hooks/useChat.ts:476-492` 空闲 steer 改为发送、运行中入队；`Composer.tsx` 显示排队计数。`src/server/routes/session.ts:532` `/compact` 忙时：B5 落地后改为入队一次压缩。测试：`routes/chat.test.ts`、`session.test.ts`、`useChat.test.ts`。

**验收：** 两个消息在 run 中提交，第二个在第一个完成后自动开始；`/compact` 在 run 中排队执行。

- [x] 已完成（AgentManager followUps 队列 + `queue:true` 202 + run 结束自动 drain 下一 run/压缩 + slash `/compact` 排队 + REST `/compact` 202 + Web 运行中追加走排队、空闲直接发送、Composer 排队计数；B9 step 5 已收尾）。

**量：** S–M。

### Task B6 — 会话内 `recall` 工具 + 记忆面板（M）

**目标：** agent 可主动检索本项目历史归档与记忆文件；用户可见/可管理 sharpshooter 记忆。

**改动面：** Create `src/tools/builtin/recall.ts`（参数 `query`、`scope?: 'session' | 'project' | 'memory'`）：`session` 走 `searchArchives`（`src/session/archive.ts:86`）；`project` 跨同项目会话查 `compaction_archives.searchableText`（现有 GIN 索引 `schema.ts:88`）；`memory` 查 sharpshooter 记忆目录（`src/memory/storage.ts` 的存储布局）；注册进 `tools/index.ts`。路由：`GET /api/memory/:projectId`（只读文件列表+内容）、`POST /api/memory/:projectId/consolidate`（立即整合）。Web：设置页「记忆」面板（展示各记忆文件、注入 token、上次整合时间、清除/立即整合）。测试：`recall.test.ts`、路由测试、`memory/storage.test.ts`。

**验收：** agent 调 `recall` 能拿到上周会话里的结论；设置页可查看并清空项目记忆。

- [x] 已完成（`recall` 工具支持 session/project/memory 三范围 + loop 接线；`GET/DELETE /api/memory/:projectId` 与 `POST /api/memory/:projectId/consolidate`；设置页 MemoryPanel 展示文件/token/上次整合并可立即整合/清空；recall/route/loop/storage/面板测试）。

**量：** M。

### Task B7 — `read` 工具改进（S–M）

**目标：** 大文件不再整读；支持多段、图片与 JSON 检索。

**改动面：** `src/tools/builtin/read.ts`：默认 `limit`（如 2000 行）并在末尾给续读提示 `[line X-Y of N; use offset=...]`，`limit: 0` 表示全文；`offset` 支持逗号多段（`"1,50-60"`，兼容单数字）；`query?: string` 对 `.json` 做简单路径查询（`a.b[0].c`）；二进制检测（NUL 字节）返回提示；图片文件返回 image content（需扩展 `ToolResult` 与 `shared/types/message.ts` 的 `tool_result` 内容为可含 image part，并同步 `openai-compat.ts` 消息转换）。测试：`read.test.ts`。

**验收：** 同 A2 的 read 格式（A2 先落地），新能力各有单测；`read` 默认对大文件输出受控。

- [x] 已完成（默认 2000 行+续读提示、limit 0 全文、逗号多段 offset、JSON query、NUL 二进制提示、图片 ToolResult.images + 工具消息与 openai-compat image part 转换）。

**量：** S–M。

### Task B12 — 上 provider 前密钥脱敏（S–M）

**目标：** 工具输出/转录里夹带的密钥在发给 provider 前被替换，避免泄露给第三方端点。

**改动面：** `src/core/redact.ts` 加 `scrubSecrets(text): { text: string; found: string[] }`（锚定模式：`AKIA[0-9A-Z]{16}`、`gh[pousr]_[A-Za-z0-9]{36,}`、`sk-[A-Za-z0-9_-]{20,}`、`xox[baprs]-[0-9A-Za-z-]{10,}`、`AIza[0-9A-Za-z_-]{35}`、PEM `-----BEGIN .* PRIVATE KEY-----` 块、`Bearer <token>`）；在 `src/core/loop.ts:209` 附近（组装 `ChatRequest` 前）对 messages 做单向替换 `[REDACTED:<kind>]`；记录命中计数到日志（不记原文）。可还原占位符留给后续（tool args 恢复），本期只做不可还原。测试：`redact.test.ts` + `loop.test.ts`。

**验收：** 单测覆盖各模式与边界（不误伤普通 URL/哈希）；loop 测试确认请求体里无原文。

- [x] 已完成（`scrubSecrets` 锚定 7 类密钥 + `[REDACTED:<kind>]`；loop 发 provider 前单向脱敏 messages/system/toolCalls，日志仅计数与类别；redact/loop 单测覆盖边界与请求体无原文）。

**量：** S–M。

### Task B13 — 工具 schema 发现层（S–M）

**目标：** 低频工具的完整 schema 不再每个请求都发；改为一行目录 + 按需加载。

**改动面：** `src/shared/types/tool.ts` `ToolDef` 加 `discoverable?: boolean`；`src/tools/resolver.ts` 按需解析；`src/core/loop.ts:271-275` 只把「常驻工具 + 本会话已加载工具」序列化，并在系统提示/工具目录里列出 discoverable 工具的一行说明；新增元工具 `load_tools({ names: string[] })`（或 `tool_schema`）把 schema 加入 `state.loadedTools`（随会话 metadata 持久化可选）；把 `websearch`、`lsp_rename`、`dap_*`、`kanban`、`todo` 标为 discoverable（`read`/`write`/`edit`/`glob`/`grep`/`bash`/`task` 常驻）。测试：`loop.test.ts`、`tools/resolver.test.ts`。

**验收：** 默认请求工具 schema 体积明显下降；模型调用 `load_tools` 后可使用对应工具。

- [x] 已完成（ToolDef.discoverable + splitToolSchemas + 请求只发常驻/已加载工具，系统提示 Discoverable Tools 一行目录；`load_tools` 元工具更新 state.loadedTools 并持久化 metadata.loadedTools；websearch/lsp_rename/dap_*/kanban/todo 标记 discoverable）。

**量：** S–M。

### Task B14 — 插件 API 扩展（S–M）

**目标：** 插件可注册斜杠命令与提示分片；有清单端点与 reload。

**改动面：** `src/plugins/types.ts` `PluginContext` 加 `registerCommand(cmd: SlashCommand)`、`registerPromptSection(section: PromptSection)`；`src/plugins/lifecycle.ts` 持有共享 `SlashRegistry`（当前 `routes/chat.ts:304`、`src/cli/commands/chat.ts:47` 每次 `createSlashRegistry()` 重建）；路由 `GET /api/plugins`（名/版本/状态/注册项）、`POST /api/plugins/reload`（`deactivateAll` + 动态 import 带 cache-busting query）；`src/plugins/loader.ts` 透传注册函数。测试：`plugins/lifecycle.test.ts`、`plugins/index.test.ts`、路由测试。

**验收：** 用户级插件注册的 `/mycommand` 可用；reload 后新命令生效而不重启。

- [x] 已完成（PluginContext.registerCommand/registerPromptSection + 共享 SlashRegistry/PromptRegistry 挂在 PluginRegistry；插件命令经生命周期标记 plugin 并在 slashCommands.enabled 非空时可用（空数组仍全禁用）；GET /api/plugins 与 POST /api/plugins/reload（deactivateAll + hookRunner.dispose + cache-busting 动态 import + 重载 builtins）；/api/commands、/help、server chat、CLI 本地 slash 均走共享 registry；loop 克隆共享 promptRegistry 每轮渲染插件分片；测试覆盖注册/卸载/热重载/路由/chat 执行/loop 提示）。

**量：** S–M。

### Task B15 — 外部配置发现（M）

**目标：** 读取项目内既有的其他工具配置（skills 目录、`.mcp.json`），走现有信任门禁。

**改动面：** Create `src/core/discovery/`：`skills.ts` 扫描 `.claude/skills/*/SKILL.md`、`.codex/skills/**/SKILL.md`、`.agents/skills/**/SKILL.md`（具体路径对照 omp `packages/coding-agent/src/discovery/claude.ts`、`codex.ts`、`agents.ts` 核对）；`mcp.ts` 解析 `<project>/.mcp.json`（`{ "mcpServers": {...} }`）；合并进 `discoverSkills` 与 `collectScopedMCPServers`（来源标 `_source`）；信任：发现项按 project scope 处理——未信任不加载，内容与路径并入 `src/project/trust.ts` 指纹与风险摘要。Web 设置页 MCP/技能列表显示来源标签。测试：新 discovery 测试 + `trust.test.ts`。

**验收：** 在含 `.mcp.json` 的已信任项目里 MCP 工具出现；未信任时被拦；改 `.mcp.json` 触发复检。

- [x] 已完成（`src/core/discovery/skills.ts` 扫描 .claude/.codex/.agents 技能并带来源合并进 discoverSkills；`mcp.ts` 解析 `.mcp.json` 映射 MCPServerConfig 含 `_source` 并合并进 collectScopedMCPServers（仅信任项目）；trust 增 external-skills/external-mcp 风险项且 .mcp.json 与外部技能目录内容入指纹；`GET /api/discovery` + 设置页 DiscoveryPanel + MCPPanel 来源标签；测试覆盖发现/路由/信任漂移/面板/MCP 合并；check-layers 增 mcp->core 依赖边）。

**量：** M。

### Task C2b — 文档树补全（M，依赖 C7 定稿 API 描述）

**目标：** `docs/tools.md`（每工具：用途/参数/权限等级/内部 URL）、`docs/api.md`（REST 路由表 + SSE 事件表，来源 `src/server/app.ts` 与 `src/shared/types/agent.ts`）、`docs/plugins.md`（12 个 hooks + 注册 API + 信任边界）、`docs/workflows.md`（三级来源、元信息、信任门禁）；README 与 DEVELOPMENT 链接。

**验收：** 路由/事件与代码逐一核对；新端点落地时同步更新（PR 检查项）。

- [x] 已完成（`docs/tools.md` 全工具/内部 URL/Plan 模式，`docs/api.md` 全部 REST 路由 + SSE/ACP 事件表 + 共享客户端导出，`docs/plugins.md` 12 hooks/注册 API/生命周期/信任边界，`docs/workflows.md` 三级来源/meta/ctx/通道/信任；README 与 DEVELOPMENT 链接；DEVELOPMENT 常见改动落点补文档同步，AGENTS §15 确立 PR 检查项；脚本核对所有路由字面量 0 缺失）。

**量：** M。

### Task C5 — Docker 镜像（S–M）

**目标：** 自托管一键运行。

**改动面：** `Dockerfile`（multi-stage：builder 阶段安装 native 构建依赖构建 `dist/`+`dist-web/`；runtime 阶段 `node:22-bookworm-slim` + 保留 `node_modules` 中 node-pty 等 native 产物，非 root 用户，`EXPOSE 7310`，`VOLUME` 数据目录）；`.dockerignore`；`.github/workflows/docker.yml` 构建并推 `ghcr.io/<owner>/c0de-agent`（main + 版本 tag）；README 安装段加 `docker run` 示例（提示 `--host 0.0.0.0` 与认证）。

**验收：** 本地 `docker build` + `docker run -p 7310:7310` 后可打开 Web、`/api/health` 正常。

- [x] 已完成（multi-stage Dockerfile：builder 装 native 构建依赖 + pnpm install + build/build:web；runtime 复制 dist/dist-web/drizzle/node_modules/package.json，非 root c0de 用户，C0DE_DB_DIR=/data/pglite、C0DE_CONFIG_DIR=/data/config，EXPOSE 7310、VOLUME /data；.dockerignore；docker.yml 构建并推 ghcr.io/<owner>/c0de-agent（main/latest + v* semver + sha）；README Docker 运行示例；本地 docker build/run 验证 Web 与 /api/health）。

**量：** S–M。

### Task C6 — `GET /api/debug/bundle`（S）

**目标：** 用户报障时一键导出不含密钥的诊断信息。

**改动面：** Create `src/server/routes/debug.ts`（auth 保护）：`{ version, platform, node, config: 脱敏后的 Config（复用 src/core/redact.ts 的按键名脱敏）, logs: 最近 200 行（<dataDir>/logs）, schema/数据目录信息 }`；挂载 `app.route('/api/debug', ...)`；Web 设置页「导出诊断信息」按钮（可选）。

**验收：** 返回 JSON 无密钥字段；`AGENTS.md` 写明的用户面输出不改。

- [x] 已完成（`GET /api/debug/bundle`：version/platform/node/dataDir/logDir/schema tables/redactSecrets 后的 config/最近 200 行经 scrubSecrets 的日志；logger 导出 resolveDataDir/resolveLogDir；路由测试覆盖脱敏、截断与缺日志目录）。

**量：** S。

### Task C7 — 类型化 REST 客户端导出（M）

**目标：** Web 与 CLI 客户端模式共享一份类型化 REST 契约；外部可 `import` 类型。

**改动面：** `src/shared/api-client.ts`（同构 `fetch` 封装：baseURL、Bearer、JSON、错误映射；仅依赖 `shared/types`）；`src/web/services/api.ts` 与 `src/cli/client/serve-client.ts` 迁移到共享契约类型；`package.json` 加 `exports`（`./shared/types` 等；`tsconfig.build.json` 同步 include，确保 `dist` 含对应产物）；`check:layers` 保持 `shared` 只依赖自身。测试：`shared/api-client.test.ts`（mock fetch）。

**验收：** `pnpm build` 后 `node -e "import('c0de-agent/shared/types/config.js')"` 可解析；web/CLI 现有测试不回归。

- [x] 已完成（`src/shared/types/api.ts` 契约类型（APIError/HTTPMethod/请求选项）+ `src/shared/api-client.ts` 同构 fetch 客户端（baseURL/Bearer/JSON/超时/错误映射/GET 5xx 重试/raw fetch）；web services/api 与 chat 流式请求、CLI serve-client remoteRequest/streamRemoteChat 迁移；package.json exports `./shared/*` 与 `./shared/types`；测试覆盖客户端行为、web api/chat、CLI serve-client；`pnpm build` + import('c0de-agent/shared/types/config.js') 验证通过，build:web 通过）。

**量：** M。

### Task C8 — ACP 规范核对与补齐（M）

**目标：** `c0de acp` 能被 Zed 等编辑器按 ACP 规范驱动。

**改动面：** 对照 ACP 规范（`initialize`、`session/new`、`session/prompt`、`session/update` 通知、`session/request_permission`、`session/cancel`）改 `src/cli/modes/acp.ts` / `src/cli/commands/acp.ts`：补 `initialize`（协议版本 + 能力协商）、把现有 `session/create|list|chat|abort` 保留为兼容别名或迁移、工具 I/O 走客户端能力（可选：fs/read_text_file、fs/write_text_file、terminal/*）、`SIGTERM/SIGHUP` 记 interrupted（A3 的状态可复用）。测试：现有 ACP 测试文件。

**验收：** 与规范样例会话互通；现有 CLI 测试通过。

- [x] 已完成（`initialize` 协议版本/能力/agentInfo；`session/new`、`session/prompt`（prompt text blocks、`session/update` 的 agent_message_chunk/agent_thought_chunk/tool_call/tool_call_update 映射、stopReason）、`session/cancel`；双向 JSON-RPC 支持 agent→client `session/request_permission` 请求并在 ask 权限时桥接；保留 `session/create|list|chat|abort` 兼容别名；`SIGTERM/SIGHUP` 关闭 reader、中止在途 prompt 并写 `lastRun.status='interrupted'`；客户端 fs/terminal 能力按计划可选未接线；测试覆盖 initialize/new/prompt/cancel/permission/信号中断/请求响应路由）。

**量：** M。

### Task C9 — `release.yml` 触发路径与 concurrency（S，与 C1 同批）

**目标：** 影响产物的文件改动都触发发布检查，多次触发不并发。

**改动面：** `.github/workflows/release.yml`：`on.push.paths` 补 `drizzle/**`、`vite.config.ts`、`tsconfig*.json`、`scripts/**`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`；加 `concurrency: { group: release-${{ github.ref }}, cancel-in-progress: false }`；`.releaserc.json` 是否加 changelog 插件按 README 宣传口径核对（当前 notes 只到 GitHub Releases）。

**验收：** workflow 校验；一次 main 推送只跑一个 release。

- [x] 已完成（release.yml paths 补 drizzle/vite/tsconfig/scripts/lock/workspace，加 concurrency release-${{ github.ref }} cancel-in-progress false；README 发布说明口径与现有 semantic-release 插件（notes→GitHub Releases）对齐）。

**量：** S。

---

# P3 战略（铺路 / 另立项）

## Task D1 — 协议注册接口抽离（M，依赖 A5、B1）

**目标：** 多协议可插拔，但不实现新协议（按用户决策）。

**改动面：** Create `src/llm/protocols/types.ts`（`ProtocolModule`：`buildBody`、`parseChunk/step`、`route` 工厂、`protocol` 标识）；`src/llm/protocols/registry.ts`（`registerProtocol` / `protocolFor(name)`，默认 `openai-compat`）；把 `openai-compat.ts` 的导出重组为该接口的实现并注册为 `'openai-compat'`；`src/core/provider-registry.ts:21-41` 读取 `p.protocol`（缺省 `'openai-compat'`，未知协议给出配置告警 + 跳过）；`src/llm/registry.ts` 的 `RouteEntry` 携带 `protocol`；`src/llm/provider.ts` 从 route 取模块。`anthropic-messages` 适配器**不在本计划**（另立计划）。

**验收：** 现有 `openai-compat.test.ts` 与 `provider.test.ts` 全绿；新增 `protocol-registry.test.ts` 证明注册/查找/未知协议行为。

- [x] 已完成（`src/llm/protocols/types.ts` ProtocolModule/ProtocolRoute；`protocols/registry.ts` registerProtocol/protocolFor/hasProtocol/listProtocols，默认 openai-compat 并保留 openai 别名；openai-compat 实现该接口；registry registerProvider 按 protocol 工厂建路由、RouteEntry 携带 protocol；provider.ts 从 route 取协议模块；provider-registry 缺省 openai-compat、未知协议告警跳过；protocol-registry.test 覆盖默认/注册/查找/未知/自定义协议流式驱动，provider-registry.test 覆盖未知协议跳过）。

**量：** M。

## Task D2 — 模型策略数据化（M，依赖 D1）

**目标：** provider/模型级行为差异用配置而非代码分支表达。

**改动面：** `ProviderConfig`/`ModelOverride` 增加 `compat?: { maxTokensField?: 'max_tokens' | 'max_completion_tokens'; reasoningParam?: 'reasoning_effort' | 'enable_thinking' | 'none'; supportsDeveloperRole?: boolean; extraBody?: Record<string, unknown> }`；`openai-compat.ts` 按 compat 生效；模型覆盖支持通配（如 `'gpt-5*'`）；设置页高级字段折叠展示。测试：`openai-compat.test.ts`、`registry.test.ts`、`config.test.ts`。

**验收：** 不写代码即可为某 provider 改 `max_tokens` 字段名、附加 body、关掉 reasoning 字段。

- [x] 已完成（`OpenAICompatConfig` 挂到 `ProviderConfig.compat` 与 `ModelOverride.compat`；openai-compat 支持 `maxTokensField`/`reasoningParam`/`supportsDeveloperRole`/`extraBody`；registry 支持模型覆盖通配键并按 provider→通配（按具体度）→精确合并 capabilities/compat，provider.ts 把解析出的 compat 传入协议 buildBody；loop 读取 compat.reasoningParam；config 校验 compat 与 models[].compat；设置页 provider/模型高级 compat 字段折叠展示；测试覆盖 openai-compat 请求体、registry 通配/优先级、provider 端到端、config 校验、ProviderPanel 折叠编辑；docs/config-reference 更新）。

**量：** M。

## Task D3 — eval 持久 Node 内核 + 工具回调（M–L）

**目标：** agent 有可保持状态的 JS 执行单元，可调回 `read`/`grep`/`glob` 等工具。

**改动面：** Create `src/tools/builtin/eval.ts`（参数 `code`、`reset?`）+ `src/core/eval/worker.ts`（`node:worker_threads` 持久 worker，按会话保留上下文；prelude 注入 `tools.read(...)` 等经 `MessagePort` 回主线程 executor；超时/取消与输出上限）；`tools/index.ts` 注册（discoverable）；测试沙箱边界（无 `require`/`import`、`process` 受限）。测试：`eval.test.ts`。

**验收：** 两次 `eval` 调用共享变量；`tools.read` 可用；超时终止 worker。

- [x] 已完成（`src/core/eval/worker.ts`：node:worker_threads 每会话持久 worker + vm 上下文；prelude 注入 `tools.read/grep/glob` 经 postMessage 回主线程执行、console 捕获、默认 30s 超时/AbortSignal 终止 worker、64KB 输出上限、reset/dispose；`src/tools/builtin/eval.ts` 参数 `code`/`reset?`，permission ask + discoverable，`C0DE_EVAL_TIMEOUT_MS`；tools/index 注册；测试覆盖跨调用变量共享、console/最终值、tools.read/glob 桥接与错误拒绝、reset、require/import/Function 禁用与受限 process、输出截断、超时/中止终止 worker 及重建、主线程工具回调；docs/tools.md 与 docs/environment-variables.md 更新）。

**量：** M–L。

## Task D5 — OAuth `/login`（L，另立项）

**目标：** 订阅型 provider（device-code / PKCE loopback）登录与 token 刷新，凭据加密存储。

**改动面：** `src/cli/commands/auth.ts` 或新增 `login` 子命令、slash `/login`；`src/core/secret.ts` 加密持久化 + 刷新；provider 预设表；`/logout`；Web 设置页登录按钮。**本计划只登记方向，启动前先定 providers 清单与安全评审。**

**量：** L。

- [ ] 未启动（按计划只登记方向；需先确定 providers 清单并完成安全评审后再另立项）。

---

### P3 状态（2026-12-23）

- [x] D1 协议注册接口抽离已完成（见上）。
- [x] D2 模型策略数据化已完成（见上）。
- [x] D3 eval 持久 Node 内核 + 工具回调已完成（见上）。
- [ ] D5 OAuth `/login` 仅登记方向，待 providers 清单与安全评审后另立项。
- [x] P3 收尾验证（2026-12-23）：`pnpm typecheck` / `pnpm typecheck:web` / `pnpm lint` / `pnpm check:layers` 全部 exit 0；`pnpm test -- --maxWorkers=4` 325 文件 / 4593 用例全部通过；`pnpm test:smoke` 通过。

---

# 不做（明确排除）

- Rust 原生/内嵌 bash（omp 约 100 万行 Rust）、TUI、Bun 专有 API、snapcompact 位图压缩：架构不匹配。
- collab relay：设备配对 + 断线不中止已覆盖多设备。
- tiny model、STT/TTS、computer-use、generate_image、video_read：范围蔓延。
- marketplace：供应链风险。
- OpenTelemetry SDK：先有 A7 的请求日志再评估。
- 单文件二进制：node-pty 原生模块与 PGLite WASM 不适合。
- 会话存储迁移（PGLite → JSONL）：SQL 换来看板/用量/回收站/归档全文检索，维持现状。

# 保持（防回归）

- 参数级权限规则（shell 元字符、env、realpath 双视角）、项目信任指纹（A13 补全后更完整）。
- apiKey 落盘加密、设备配对认证、CLI token 受限端点。
- 上下文文件导入安全（环检测/展开预算/深层 AGENTS.md 只给指针）。
- 压缩切点严格落在用户轮；压缩后热点文件快照回灌（A4 仅改注入位置）。
- 回收站 + 归档全文检索面板；sharpshooter 的逐字证据、脱敏与注入中和。
- 侧信道记账（`usageRecord`）与预算护栏；看板；`check:layers` CI；pnpm `minimumReleaseAge`/`allowBuilds`；`testConfig()` 基线。

---

# 阶段收尾与验证

- [x] P0 收尾：`pnpm typecheck && pnpm typecheck:web && pnpm lint && pnpm check:layers` + `pnpm test -- --changed`；重点看 `chat.test.ts`、`loop.test.ts`、`context.test.ts`、`read.test.ts`、`trust.test.ts`、`model-catalog.test.ts`、`app.test.ts`、`health.test.ts`（P0 10 项全部验收；最终静态检查与全量测试覆盖）。
- [x] P1 收尾：同上 + `openai-compat.test.ts`、`routing.test.ts`、`retry.test.ts`、`provider.test.ts`、`compaction.test.ts`、`skills.test.ts`、`config.test.ts`、`cli/index.test.ts`；A5/A12 后确认 `model-catalog.generated.ts` 仅由生成器改动（P1 11 项全部验收）。
- [x] P2/P3 每项按自身验收；每批结束跑一次全量 `pnpm test -- --maxWorkers=4`（提交前/CI 口径）（P2 19 项全部验收；P3 D1–D5 按范围不执行）。
- [x] 提交遵循 conventional commits（`fix:`/`feat:`/`docs:`/`chore:`），便于 semantic-release 归入 changelog。
- [x] 最终验证（2026-12-23）：`pnpm typecheck`/`pnpm typecheck:web`/`pnpm lint`/`pnpm check:layers` 全部 exit 0；`pnpm test -- --maxWorkers=4` 323 文件 / 4568 用例全部通过；`pnpm test:smoke` 通过；C5 本地 `docker build` + `docker run` 后 `/api/health` 与 Web 首页正常；C7 `pnpm build` 后 `import('c0de-agent/shared/types/config.js')` 通过。
