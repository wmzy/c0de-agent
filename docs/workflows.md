# 工作流（Workflows）

工作流是可由模型/用户触发的编排脚本：在隔离的子会话中批量派发子 agent、运行工具并汇总结构化结果，适用于代码审查、安全检查、迁移检查等需要多阶段协作的任务。

## 来源与优先级

工作流按名称注册，后注册覆盖先注册（优先级从低到高）：

1. **内置**（`src/core/workflows/builtins.ts`）：`security-audit`、`code-review`、`review`、`migration-check`；
2. **用户级**：`<全局配置目录>/workflows/*.js`（默认 `~/.c0de/workflows`）；
3. **项目级**：`<项目>/.c0de/workflows/*.js`（需项目信任）。

文件名即默认工作流名，名称必须匹配 `[a-z0-9-]+`。发现流程会动态 `import` `.js` 模块（顶层代码在「列出/加载」时即执行），因此项目级文件属于仓库自带可执行面：其文件内容 hash 与存在性进入信任指纹和 `workflows-enabled` 风险项；未信任项目调用相关 REST/slash 通道返回 `409 TRUST_REQUIRED`。

## 模块格式

```js
export const meta = {
  name: 'my-workflow',        // 缺省取文件名
  description: '简短说明',
  argsHint: '[目标路径]',      // 可选
  phases: ['collect', 'report'], // 可选
  timeout: 300,               // 可选，秒；超时会 abort 父 agent 并中断子任务
}

export default async function (ctx) {
  ctx.progress('开始分析', { step: 1 })
  const results = await ctx.runSubagents('explorer', [
    { assignment: '检查 src/ 模块边界', description: 'boundaries', role: 'reviewer' },
  ], '共享上下文')
  const items = ctx.utils.parseJsonArray(results, 'items')
  return { output: `找到 ${items.length} 项`, data: { items } }
}
```

- `meta.name` / `meta.description` 必填（名称可缺省为文件名）；`meta.timeout` 为秒（`clampTimerDelay` 限制到安全上限）。
- 默认导出为执行函数，接收 `WorkflowContext`，返回 `{ output?, data? }`。

### WorkflowContext

| 字段 | 说明 |
|---|---|
| `project` | `{ rootDir, name, gitBranch? }` |
| `args` | 调用时传入的原始参数字符串 |
| `runSubagent(type, { assignment, description?, model? })` | 运行单个子 agent，返回 `{ ok, output, data? }` 或 `{ ok: false, error }` |
| `runSubagents(type, tasks, context?)` | 并行/批量运行子 agent；`tasks` 项含 `assignment`、`description?`、`role?`；返回结果数组 |
| `progress(message, detail?)` | 上报进度（REST 通道转换为 SSE `progress` 事件；slash 通道转发为 `progress` 事件） |
| `utils.glob(pattern)` | 相对项目根 glob 文件 |
| `utils.grep(pattern, path?)` | 搜索文本，返回 `{ path, line, text }[]` |
| `utils.read(filePath, range?)` | 读取文件（可带 `{ start, end }` 行范围） |
| `utils.splitByDirectory(rootDir, opts?)` | 按目录分组文件 |
| `utils.parseJsonArray(results, key)` | 从子 agent 结果中提取 JSON 数组字段 |
| `utils.parseJsonObjects(results)` | 从子 agent 结果中提取 JSON 对象数组 |

## 执行通道

- **REST**：`GET /api/workflows`（列表）、`GET /api/workflows/:name`（详情/源码）、`POST /api/workflows`（保存，校验 meta/default 并刷新信任指纹）、`POST /api/workflows/:name/run`（SSE 运行）、`DELETE /api/workflows/:name`（删除并清理注册表）。运行会话标题为 `workflow:<name> <MM-DD HH:mm>`，持久化在会话树；同一会话存在 RUN_ACTIVE 并发保护。
- **斜杠命令**：`/workflow run <name> [args]`（专用通道，与 REST 同口径组装预算护栏、URL registry、hooks、并发守卫）、`/review [args]`（等价 `/workflow run review <args>`）。Workflow 会话同样支持 `/workflow create` 等模型创作流程（模板见系统提示 workflow-format 分片）。
- **Web UI**：设置页「工作流」面板可查看/新建/编辑/删除项目/用户级工作流，并展示来源标签（project/user/builtin）。
- 超时或 abort 会显式中止父 agent（子 agent 级联中止）；客户端客户端断线不中止后台运行（run 生命周期与 SSE 解耦）。

## 与权限/信任的关系

- 读取项目工作流列表/运行前会校验项目信任与指纹；`DELETE` 只删文件但会校验 `filePath` 一致性避免误删用户级注册表条目。
- 通过 REST/slash 新建或保存工作流后会先刷新信任指纹再 reload 注册表，避免「自己刚写的文件触发漂移」的死循环。
- 运行工作流产生的会话和其他会话一样可在 Web/CLI 中查看、续接与回收。
