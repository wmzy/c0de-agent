# 工具参考

工具注册在 `src/tools/index.ts`，由 `Config.tools` 的 `enabled` / `disabled` 过滤：`enabled: ['*']` 表示全部启用（缺省）、显式名单仅启用名单内、`enabled: []` 表示全部禁用（fail-closed）。`disabled` 始终从结果中剔除。

权限等级（`ToolDef.permission`）：

- `auto`：`default` / `auto` 权限模式下都自动放行；
- `ask`：需要用户确认（`permission.rules` 的 allow/deny 规则、Plan 模式只读门禁、`alwaysAllow` 会话白名单仍可覆盖或收紧）；
- `deny`：直接拒绝（禁用工具）。

## Discoverable 工具与 `load_tools`

低频工具会标记 `discoverable: true`：默认不把完整 schema 放进每次 provider 请求，只在系统提示的 **Discoverable Tools** 段列出一行说明；模型调用 `load_tools({ names: [...] })` 后，这些工具的 schema 在下一轮暴露，并持久化到 `sessions.metadata.loadedTools`（重启/续接后保持）。

当前 discoverable 工具：`websearch`、`lsp_rename`、`kanban`、`todo`、`debug_*`（后者还需 `debug.enabled: true` 才注册）。

## 内置工具

| 工具 | 权限 | 形态 | 参数（* 必填） | 说明 |
|---|---|---|---|---|
| `read` | auto | 常驻 | `path*`, `offset?`, `limit?`, `query?` | 输出 `[path#hash]` 头与 `N:` 行号；默认 2000 行并给续读提示，`limit: 0` 全文；`offset` 支持 `"1, 50-60"` 多段；`.json` 支持 `query` 路径（`a.b[0].c`）；NUL 字节判为二进制；图片返回图像内容，其余文件走文本。支持内部 URL scheme。 |
| `write` | ask | 常驻 | `path*`, `content*` | 写文件/创建目录；写前检查带外修改；支持 `conflict://`、`file://` 等 URL。 |
| `edit` | ask | 常驻 | `path*`, `oldText?`/`newText?`, `patch?` | 精确替换或带 `path#hash` 头校验的补丁（`@@` 块）；hash 缺失/不匹配即拒绝。 |
| `glob` | auto | 常驻 | `pattern*`, `path?` | 文件模式匹配，结果按路径排序。 |
| `grep` | auto | 常驻 | `pattern*`, `path?`, `caseSensitive?`, `maxResults?` | 正则搜索；输出按 `[file#hash]` 分组，行号 + 内容。 |
| `bash` | ask | 常驻 | `command*`, `cwd?`, `timeout?`, `env?`, `background?` | 合并 stdout/stderr，保留头尾输出（省略中段并标注字节数）；默认超时 120s，`timeout: 0` 不超时；`background: true` 立即返回 jobId；前台运行超过 `C0DE_BASH_BACKGROUND_AFTER_MS`（默认 60000ms）自动转后台。 |
| `bash_job` | auto | 常驻 | `op*` (`list`/`read`/`wait`/`kill`), `jobId?`, `timeout?` | 管理后台 bash 作业；`wait` 默认 30s（0 无限等）；`kill` 发 SIGTERM。 |
| `task` | auto | 常驻 | `subagent_type?`, `description?`, `prompt?`, `model?`, `background?`, `context?`, `tasks?` | 单任务或批量派发子 agent；后台任务可配合 `agent://<id>`、`send` 与 `GET /api/agents/active`。 |
| `yield` | auto | 常驻 | `data*`, `type?`, `status?`, `error?` | 子 agent 结构化产出入口；schema 校验失败会带错误重试（最多 3 次）；`status: "aborted"` 时需 `error`。 |
| `send` | auto | 常驻 | `sessionId*`, `message*` | 向运行中的子/其他 agent 注入 steering 消息（Web 宿主注册表可用时）。 |
| `ask` | auto | 常驻 | `questions*` | 回合中向用户提出结构化问题（单选/多选/下拉/文本），等待作答后继续；5 分钟未答按取消失败；Web 弹出 `AskFormModal`，权限交互由 `askManager` 排队。 |
| `load_tools` | auto | 常驻 | `names*` | 按名加载 discoverable 工具 schema；返回 `{ loaded, alreadyResident, unknown }`；全部不匹配报错。 |
| `propose_plan` | ask | 常驻 | `plan*` | Plan 模式提交计划；用户批准后持久化到 `sessions.metadata.plan`、切回 normal 模式，并把计划注入下一轮。 |
| `recall` | auto | 常驻 | `query*`, `scope?` (`session`/`project`/`memory`) | 检索历史压缩归档与 sharpshooter 记忆文件：`session` 查本会话归档；`project` 查同项目所有会话归档；`memory` 查 `architecture.md`/`product.md`/`style.md`/`learned.md`。 |
| `lsp` | auto | 常驻 | `action*`, `file?`, `line?`, `symbol?`, `timeout?` | 语言服务器查询：`diagnostics`/`hover`/`definition`/`type_definition`/`references`/`document_symbols`/`workspace_symbols`/`status` 等；定位用 `file+line+symbol`（`symbol#N` 选第 N 次出现）。 |
| `lsp_rename` | ask | discoverable | `file*`, `line*`, `symbol*`, `new_name*`, `apply?`, `timeout?` | 跨文件重命名；`apply: false` 仅预览，默认写盘并同步 LSP。 |
| `websearch` | auto | discoverable | `query*`, `numResults?`, `recency?` | 联网搜索：`config.websearch.provider`（`auto`/`duckduckgo`/`tavily`/`brave`）；返回标题、链接、摘要（可用时含综合答案）。 |
| `todo` | auto | discoverable | `op*`, `list?`, `task?`, `phase?`, `items?` | 会话级分阶段任务清单（init/start/done/drop/rm/append/view）；按任务文本定向，完成后自动推进。 |
| `kanban` | auto | discoverable | `op*`, `title?`, `description?`, `id?`, `columnId?`, `priority?`, `labels?`, `position?` | 项目共享看板（仅在会话绑定项目时启用）：view/add/move/update/delete 等；列 id 须先 `view` 查询。 |
| `learn` | ask | 条件（`memory.backend === 'sharpshooter'`） | `memory*`, `context?` | 记录用户显式教授的项目决策/偏好/约束到 `learned.md`（去重，最多 100 条）。 |
| `debug_start` | ask | discoverable（`debug.enabled`） | `adapter*`, `program*`, `args?`, `cwd?`, `stopOnEntry?` | 通过 DAP 启动调试会话。 |
| `debug_breakpoint` | auto | discoverable（`debug.enabled`） | `sessionId*`, `file*`, `line*`, `condition?` | 设置/清除断点。 |
| `debug_continue` | auto | discoverable（`debug.enabled`） | `sessionId*`, `threadId?` | 继续执行。 |
| `debug_step` | auto | discoverable（`debug.enabled`） | `sessionId*`, `threadId?`, `kind*` | 单步（next/stepIn/stepOut 等）。 |
| `debug_stack` | auto | discoverable（`debug.enabled`） | `sessionId*`, `threadId?` | 读取调用栈。 |
| `debug_vars` | auto | discoverable（`debug.enabled`） | `sessionId*`, `frameId?` | 读取变量。 |
| `debug_eval` | auto | discoverable（`debug.enabled`） | `sessionId*`, `frameId?`, `expression*` | 在调试帧求值。 |
| `debug_stop` | auto | discoverable（`debug.enabled`） | `sessionId*` | 结束调试会话。 |

> Plan 模式下只允许 `read`/`grep`/`glob`/`lsp`/`websearch`/`todo`/`ask`/`load_tools`/`propose_plan`/`recall`（以及只读的 `bash_job` `list`/`read`/`wait`）；其余工具直接拒绝，且不能被 auto 模式或 `alwaysAllow` 绕过。

## 内部 URL

`read` 与 `write` 在路径参数支持虚拟 URL scheme（`src/tools/builtin/resolvers.ts`）：

| Scheme | 说明 |
|---|---|
| `file://<path>` | 解析 cwd 相对/绝对路径并读取。 |
| `skill://<name>` | 读取 `.c0de/skills` 与全局 `~/.c0de/skills` 中的 `SKILL.md`/`<name>.md`。 |
| `conflict://<N>[/<scope>]`、`conflict://*` | 读取/解决带冲突标记的文件中的冲突块；`scope` 支持 `ours`/`theirs`/`base`/`both`；`write` 支持批量指令。 |
| `agent://<子会话 id>[/<json-path>]` | 读取子 agent 会话视图或其最近 `yield` 结构化产出（JSON 路径如 `report/items/0`；id 打错给模糊建议）。 |
| `issue://<N>`、`issue://<owner>/<repo>/<N>` | 经 `gh` CLI 读取 GitHub issue。 |
| `pr://<N>`、`pr://<owner>/<repo>/<N>`、`pr://<N>/diff` | 经 `gh` CLI 读取 PR 详情或 diff。 |
| `proc://<jobId>` | 读取后台 bash 作业状态与头尾保留输出。 |
