# TH Apps (TH应用)

用户要在会话里操作图表、表单、看板或已有TH应用时，用当前实例的 `th_app` MCP 服务（服务名 `th-app`）。只需文字或表格时直接回答。启动终端、浏览器等受管应用请看 [apps.md](./apps.md)。

下文的 `create`、`list` 等均为 `th_app` 下的工具短名。客户端可能显示为 `mcp__th_app.create` 等形式，调用时以当前会话实际列出的工具名和参数为准。

以当前会话实际暴露的工具和参数为准。缺少创建或展示工具时，可以按需交付项目文件，说明还没创建或展示；不要编造 CLI 命令或绕过权限。创建TH应用不要求绑定 Story。

## 先判断用户想做什么

| 用户意图 | 操作 |
| --- | --- |
| 找到已有TH应用 | `list`，按 `pagination.nextPage` 翻页。核对 `appId`、`revision`、`surfaces` 和 Story 归属；同名时先确认。 |
| 只展示，不操作 | `present({appId})`，检查 `presented` 和 `reason`。仅支持 `widget`，会替换本会话当前挂件。只有 `tab` 时请用户从TH应用列表打开。 |
| 读数据或执行操作 | `describe({appId})` 查当前 `tools`，再按准确名称和 `inputSchema` 调用 `call`。`arguments` 是对象。检查 `isError` 后再使用 `structuredContent`。支持挂件时，即使只读调用也会展示。 |
| 收起挂件 | `close({})`，不传 `appId`。不删除应用，不影响其他会话。 |
| 新做一个 | 在目标实例内准备完整目录，调用 `create`，需要展示时再 `present`。不要为每次修改重新创建。 |

工具调用前核对 `annotations.readOnlyHint` 和实际影响。用户只要求查看时，不要调用写入工具。工具名、`appId` 和当前版本都取自宿主返回值，不要用包名、目录名或 `miniAppId` 代替 `appId`。

## 最小示例：可由 AI 读取的计数器

在会话工作目录下新建 `counter/`，只需以下两个文件。纯展示时可删去顶层 `tools` 和对应的注册代码，不需要 `backend/`。

`counter/thapp.json`：

```json
{
  "schemaVersion": 1,
  "kind": "th-mini-app",
  "name": "计数器",
  "frontend": {
    "renderer": "web",
    "entry": "index.html",
    "surfaces": ["tab", "widget"],
    "widget": { "minHeight": 120, "defaultHeight": 180, "maxHeight": 320 }
  },
  "tools": [{
    "name": "counter.read",
    "description": "读取当前挂件显示的计数",
    "implementation": "frontend",
    "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
    "outputSchema": { "type": "object", "properties": { "count": { "type": "integer" } }, "required": ["count"] },
    "annotations": { "readOnlyHint": true, "destructiveHint": false, "openWorldHint": false }
  }]
}
```

`counter/frontend/index.html`：

```html
<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>计数器</title>
<style>
  body { color-scheme: light dark; margin: 0; min-height: 100vh; display: grid; place-content: center; gap: 12px; text-align: center; font: 16px system-ui; }
  output { font-size: 28px; font-variant-numeric: tabular-nums; }
  button { padding: 8px 24px; font: inherit; }
</style>
<output id="count" aria-label="当前计数">0</output>
<button type="button" id="add">加一</button>
<script>
  const output = document.getElementById('count');
  document.getElementById('add').onclick = () => {
    output.value = String(Number(output.value) + 1);
  };
  const tools = window.thapp?.tools;
  if (tools?.names.includes('counter.read')) {
    tools.register('counter.read', () => ({ count: Number(output.value) }));
  }
</script>
</html>
```

调用顺序（以下是 MCP 工具及输入，不是终端命令）：

1. `create({"projectPath":"counter"})`，记下返回的 `appId` 和 `revision`。路径相对会话工作目录，也可用目标实例内的绝对路径。
2. `present({"appId":"<返回的 appId>"})`。用户在挂件中点两次“加一”。
3. `describe({"appId":"<同一 appId>"})`，确认有 `counter.read`，再调用 `call({"appId":"<同一 appId>","name":"counter.read","arguments":{}})`。同一挂件未重载时，预期读到 `count: 2`。

示例只保存页面内状态，重载会归零。保存TH应用不等于保存当前 DOM。需要跨次打开保留数据时，使用声明了 `storage` 能力的后端方法读写 `context.storage`。

## 项目与宿主 API

- `frontend.entry` 相对 `frontend/`，可选的顶层 `icon` 相对项目根，例如 `frontend/assets/icon.png`。将依赖和资源打包到项目内，使用相对路径，不依赖开发服务器、外部 CDN 或宿主页面 DOM。
- 默认只开 `tab`。会话挂件要显式声明 `widget`。高度是内容区像素，不含宿主标题栏，按实际内容设置 `minHeight ≤ defaultHeight ≤ maxHeight`；页面需适应窄屏和用户调整高度。
- `window.thapp.app` 是只读的 `{ id, name, revision }`。前端工具必须在清单顶层 `tools` 声明并支持 `widget`；在 `window.thapp.tools.register(name, handler)` 中返回符合 `outputSchema` 的数据。每个名称只注册一次，组件卸载时调用注册返回的清理函数。
- `thapp.json` 顶层 `permissionMode` 统一控制前后端。默认 `declarative` 校验声明，不按声明拦截调用；`enforced` 在调用时拒绝未声明的权限和操作。两种模式都只接受下列平台定义的精确值，不能重复、使用通配符或自定义名称。宿主的用户确认、会话归属、路径隔离和服务可用性仍生效。
- 页面调用后端用 `window.thapp.backend.invoke(method, input)`。先在 `backend.runtime` 声明引擎、ABI、相对 `backend/` 的入口和 Node 版本范围，在 `backend.methods` 声明方法 `id`、输入输出 schema、`effect` 和逐方法 `operations` 数组，例如 `["storage"]`。旧 `capabilities` 仅供兼容，迁移时替换，不要混用。不需要后端时不要放空的 `backend/`。
- 后端权限清单：`storage`（全部键值存储操作，不含文件操作）、`fs.read`、`fs.write`、`ai.read`（查询会话和轮次）、`ai.write`（创建会话）、`http`（全部 HTTP 方法，当前默认部署不可用）。读写相互独立，不用 API 名作权限名。
- 让 AI 调用后端时，在顶层 `tools` 增加 `{"name":"items.list","implementation":"backend","description":"列出条目"}`，对应同名 `backend.methods`。入口导出 `registerTools(tools)` 并调用 `tools.register('items.list', handler)`，或复用 `methods` 中的同名实现，不要重复注册。后端工具不要求挂件。
- 只有需要访问启动会话时才在 `host.permissions` 声明权限。`session.read` 对应 `window.thapp.session.getState()` 和 `onStateChange(listener)` 读取摘要，不提供消息历史或草稿。`session.write` 对应编辑草稿和 `sendMessage({text, mode: 'auto'})`，包括 `steer`，每次发送都由宿主确认。不自行指定会话 ID。独立打开可能返回 `no_session_context`；拒绝、取消或未授权时停止发送。
- 选联系人等只填入草稿的交互声明 `session.write`。在用户点击时调用 `await window.thapp.session.setInput({text, mentionSelf: true})`，不发送、不读取草稿。`mentionSelf` 默认关闭，开启时在本次文字前加上宿主绑定的 TH 应用标签。`mode` 默认 `insert`（光标或选区），另可 `append` 或 `replace`；`focus` 默认 `true`，连续选择时传 `false`。收到 `@名称 (TH App appId=...)` 时按该 ID 核对应用及工具，不按名称猜测或自动执行。

## 保存、定制与更新

- 默认 `temporary`，进入可清理的历史。明确要保留时，创建传 `retention: "saved"`；已有临时应用调用 `save({appId, expectedRevision})`，保留项目文件，不改变应用 ID 和内容修订号。
- 定制从TH应用商店安装的应用或另存独立副本，先 `fork({appId, expectedRevision})`。使用返回的新 ID 和修订号；副本不继承私有数据和商店归属。
- 修改托管项目时用 `checkout({appId, expectedRevision})`，在返回的 `projectPath` 编辑。`update({appId, expectedRevision, projectPath})` 接收完整项目，不能只传改动文件。省略 `storyId` 保留绑定，只有明确解绑才传 `null`。
- `expectedRevision` 取当前 `revision`。冲突时重新读取并核对差异，不要只换版本号覆盖。更新后重新 `describe`，核对修订号和工具声明。创建或写入超时先核对结果，避免重复执行。
- 需要 Electron 调试时，`debug_access` 首次传 `appId` 和 `expectedRevision`，等待批准时后续只传 `requestRef`。仅连接该版本的 Electron WebView；不要把调试令牌或带凭据的地址写入文档、日志或回复。
