# 插件 API

插件是运行在主进程内、可执行任意代码的 ESM/CJS 模块。插件目录：

- 用户级：`<全局配置目录>/plugins/<name>/index.js`（默认 `~/.c0de/plugins`；`C0DE_CONFIG_DIR` 可覆盖），始终加载；
- 项目级：`<项目>/.c0de/plugins/<name>/index.js`，**仅项目被显式信任且指纹未漂移时加载**。

项目插件目录全部文件内容与插件名进入信任指纹（`src/project/trust.ts`），并产生 `plugins-enabled` 风险项；未信任时启动会告警并跳过，信任后重启（或调用 reload）生效。

## 模块形状

```js
export default {
  name: 'my-plugin',
  version: '1.0.0',
  description: 'example',
  setup(ctx) {
    ctx.registerCommand({
      name: 'mycommand',
      description: 'demo command',
      execute: async (args) => ({ _tag: 'text', text: `hello ${args}` }),
    })
    ctx.registerPromptSection({
      id: 'my-section',
      content: '## My Section\nFollow the extra rules.',
      priority: 15,
    })
  },
  dispose() {},
}
```

`name`（非空字符串）、`version`（字符串）、`setup`（函数）为必填；`description`、`dispose` 可选。`setup` 可为 async。

## PluginContext

| 方法 | 说明 |
|---|---|
| `registerTool(tool: ToolDef)` | 注册工具到共享工具表（名称、参数 schema、权限、执行器同内置工具）。 |
| `registerProvider(provider)` | 注册 provider 端点（要求 `baseURL`，否则告警跳过）。 |
| `registerCommand(cmd: SlashCommand)` | 注册斜杠命令到共享 `SlashRegistry`；在 `slashCommands.enabled` 非空时自动可用（空数组仍全部禁用），`/api/commands` 与 `/help` 立即可见。 |
| `registerPromptSection(section: PromptSection)` | 注册系统提示分片（`id` 覆盖、`priority` 排序、可选 `condition`/`render`）；每轮 loop 从共享 `PromptRegistry` 克隆渲染。 |
| `on(event, handler, priority?)` | 注册 hook；同名默认优先级 100，数值小先执行。 |
| `off(event, handler)` | 移除 hook。 |
| `getConfig()` | 读取当前 resolved Config。 |
| `getLogger(name)` | 带命名空间的插件 logger（走 `src/core/logger.ts`）。 |
| `onDispose(handler)` | 注册卸载/重载时的清理回调。 |

### Hooks（12 个）

`HookHandler<T>` 签名为 `(data: T) => T | false | void | Promise<T | false | void>`：返回新对象可改写下游数据，返回 `false` 中止链路（对 `runHooks` 事件生效），返回 `undefined` 表示透传；单 handler 默认 5s 超时，非法/超时会被记录并跳过。

| Hook | 数据 | 说明 |
|---|---|---|
| `agent:start` | `{ config }` | agent run 开始 |
| `agent:end` | `{}` | agent run 结束 |
| `tool:before` | `{ tool, input, ctx }` | 工具执行前 |
| `tool:after` | `{ tool, input, result, ctx }` | 工具执行后 |
| `provider:before` | `{ request }` | 发往 provider 前（可改写请求） |
| `provider:after` | `{ request, chunks }` | provider 返回后 |
| `message:before` | `{ messages }` | 发送消息前 |
| `message:after` | `{ message }` | 消息落库后 |
| `session:create` | `{ session }` | 创建会话后 |
| `session:fork` | `{ source, fork }` | 分叉会话 |
| `session:compact` | `{ before, after }` | 压缩上下文 |
| `config:resolve` | `{ config }` | 启动加载配置后；可返回修改后的配置或 `false` 中止 |

## 生命周期与接口

- 启动：`initPlugins` 注册内置插件（`tool-audit-log`、`write-guard`）→ 加载用户插件 → 项目已信任时加载项目插件 → 运行 `config:resolve`。
- 状态：`loaded` / `active` / `error` / `inactive`；`setup()` 抛错记为 `error` 并记录 `error` 文本，不影响其他插件。
- 注册项跟踪：每个插件记录 `registrations: { tools, providers, commands, promptSections }`；`deactivatePlugin` 清理命令与提示分片注册，并执行 dispose 回调/插件 `dispose`。
- REST：
  - `GET /api/plugins`：返回 `{ plugins: [{ name, version, description?, status, error?, registrations }] }`（按名称排序）。
  - `POST /api/plugins/reload`：`deactivateAll` → 清空 hook runner 与插件记录 → 重新注册内置 hooks → 以 cache-busting query 动态 import 重新加载用户插件与（若项目当前受信任）项目插件，无需重启 serve；项目插件信任状态按当前目录的信任指纹重新判定。

## 信任边界

- 插件代码在主进程运行，等同本地代码执行权限；项目插件只有在项目被显式信任后才会被加载。
- 插件可注册工具/provider/斜杠命令/系统提示分片，并可监听 `config:resolve` 修改配置；项目级配置本身受 `stripProjectServerKeys` 限制，不会接受项目插件之外的 `security.*` 覆盖。
- 修改项目插件目录任一文件都会改变信任指纹，触发重新信任复检；信任通过后需重启或调用 reload 使新代码生效。
