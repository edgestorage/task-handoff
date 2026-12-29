# TH Apps (TH应用)

用户要在会话里操作图表、表单、看板或已有TH应用时，用当前实例的 `th_mini_app_*` MCP 工具。只需文字或表格时直接回答。启动终端、浏览器等受管应用请看 [apps.md](./apps.md)。

以当前会话实际暴露的工具和参数为准。缺少创建或展示工具时，可以按需交付项目文件，说明还没创建或展示；不要编造 CLI 命令或绕过权限。创建TH应用不要求绑定 Story。

## 先判断用户想做什么

| 用户意图 | 操作 |
| --- | --- |
| 找到已有TH应用 | `th_mini_app_list`，按 `pagination.nextPage` 翻页。核对 `appId`、`revision`、`surfaces` 和 Story 归属；同名时先确认。 |
| 只展示，不操作 | `th_mini_app_present({appId})`，检查 `presented` 和 `reason`。仅支持 `widget`，会替换本会话当前挂件。只有 `tab` 时请用户从TH应用列表打开。 |
| 读数据或执行操作 | `th_mini_app_describe({appId})` 查当前 `tools`，再按准确名称和 `inputSchema` 调用 `th_mini_app_call`。`arguments` 是对象。检查 `isError` 后再使用 `structuredContent`。支持挂件时，即使只读调用也会展示。 |
| 收起挂件 | `th_mini_app_close({})`，不传 `appId`。不删除应用，不影响其他会话。 |
| 新做一个 | 在目标实例内准备完整目录，调用 `th_mini_app_create`，需要展示时再 `present`。不要为每次修改重新创建。 |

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

1. `th_mini_app_create({"projectPath":"counter"})`，记下返回的 `appId` 和 `revision`。路径相对会话工作目录，也可用目标实例内的绝对路径。
2. `th_mini_app_present({"appId":"<返回的 appId>"})`。用户在挂件中点两次“加一”。
3. `th_mini_app_describe({"appId":"<同一 appId>"})`，确认有 `counter.read`，再调用 `th_mini_app_call({"appId":"<同一 appId>","name":"counter.read","arguments":{}})`。同一挂件未重载时，预期读到 `count: 2`。

示例只保存页面内状态，重载会归零。保存TH应用不等于保存当前 DOM。需要跨次打开保留数据时，使用声明了 `storage` 能力的后端方法读写 `context.storage`。

## 项目与宿主 API

- `frontend.entry` 相对 `frontend/`，可选的顶层 `icon` 相对项目根，例如 `frontend/assets/icon.png`。将依赖和资源打包到项目内，使用相对路径，不依赖开发服务器、外部 CDN 或宿主页面 DOM。
- 默认只开 `tab`。会话挂件要显式声明 `widget`。高度是内容区像素，不含宿主标题栏，按实际内容设置 `minHeight ≤ defaultHeight ≤ maxHeight`；页面需适应窄屏和用户调整高度。
- `window.thapp.app` 是只读的 `{ id, name, revision }`。前端工具必须在清单顶层 `tools` 声明并支持 `widget`；在 `window.thapp.tools.register(name, handler)` 中返回符合 `outputSchema` 的数据。每个名称只注册一次，组件卸载时调用注册返回的清理函数。
- 页面调用后端用 `window.thapp.backend.invoke(method, input)`。先在 `backend.runtime` 声明引擎、ABI、相对 `backend/` 的入口和 Node 版本范围，在 `backend.methods` 声明方法 `id`、输入输出 schema、`effect` 和最小 `capabilities`。不需要后端时不要放空的 `backend/`。
- 让 AI 调用后端时，在顶层 `tools` 增加 `{"name":"items.list","implementation":"backend","description":"列出条目"}`，对应同名 `backend.methods`。入口导出 `registerTools(tools)` 并调用 `tools.register('items.list', handler)`，或复用 `methods` 中的同名实现，不要重复注册。后端工具不要求挂件。
- 只有需要访问启动会话时才在 `host.permissions` 声明权限。`session.read` 允许 `window.thapp.session.getState()` 和 `onStateChange(listener)` 读取摘要，不提供消息历史或草稿。`session.send` 允许 `sendMessage({text, mode: 'auto'})`，每次由宿主确认；`steer` 还需 `session.steer`。不填输入框，不自行指定会话 ID。独立打开可能返回 `no_session_context`；拒绝、取消或未授权时停止发送。

## 保存、定制与更新

- 默认 `temporary`，进入可清理的历史。明确要保留时，创建传 `retention: "saved"`；已有临时应用调用 `th_mini_app_save({appId, expectedRevision})`，保留项目文件，不改变应用 ID 和内容修订号。
- 定制从TH应用商店安装的应用或另存独立副本，先 `th_mini_app_fork({appId, expectedRevision})`。使用返回的新 ID 和修订号；副本不继承私有数据和商店归属。
- 修改托管项目时用 `th_mini_app_checkout({appId, expectedRevision})`，在返回的 `projectPath` 编辑。`th_mini_app_update({appId, expectedRevision, projectPath})` 接收完整项目，不能只传改动文件。省略 `storyId` 保留绑定，只有明确解绑才传 `null`。
- `expectedRevision` 取当前 `revision`。冲突时重新读取并核对差异，不要只换版本号覆盖。更新后重新 `describe`，核对修订号和工具声明。创建或写入超时先核对结果，避免重复执行。
- 需要 Electron 调试时，`th_mini_app_debug_access` 首次传 `appId` 和 `expectedRevision`，等待批准时后续只传 `requestRef`。仅连接该版本的 Electron WebView；不要把调试令牌或带凭据的地址写入文档、日志或回复。
