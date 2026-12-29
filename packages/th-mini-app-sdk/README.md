# TH Apps (TH应用)

宿主注入 `window.thapp`。`app` 是只读的 `{ id, name, revision }`，`backend` 用于调用后端方法。`tools` 处理 MCP 工具，`session` 与启动应用的 AI 会话交互。

## 声明和注册工具

在 `thapp.json` 顶层声明 `tools`。每个名称只能声明一次。以下是已有 Node 后端项目的清单片段，`backend.methods` 中还需有同名的 `items.list` 方法，定义输入输出 schema、权限和执行限制。

```json
{
  "tools": [
    { "name": "items.list", "implementation": "backend", "description": "List saved items" },
    {
      "name": "items.select", "implementation": "frontend", "description": "Select an item in the widget",
      "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] },
      "outputSchema": { "type": "object" }
    }
  ],
  "host": { "permissions": ["session.read", "session.send"] }
}
```

后端入口模块导出 `registerTools`。每次调用都由独立执行器加载，注册不会修改 MCP 目录。已有 `export const methods` 中的同名实现可以直接使用，不可重复注册。只提供后端工具时无需 Widget。

```js
export function registerTools(tools) {
  tools.register("items.list", async (input, context) => ({
    items: (await context.storage.get("items")) ?? [],
  }));
}
```

上例需给 `items.list` 方法声明 `storage` 权限。前端工具要求 `frontend.surfaces` 包含 `widget`。两个运行环境的 `tools.names` 只列出本端可注册的名称。前端 `onInvoked` 可监听宿主送达的工具调用通知。

```js
const { tools } = window.thapp;
const unregister = tools.register("items.select", ({ id }) => {
  document.querySelector("#selection").textContent = id;
  return { id };
});
const stop = tools.onInvoked(({ tool, isError }) => console.log(tool, isError));
```

## 会话

Widget、从 Widget 打开的标签页和会话快捷入口绑定启动会话。独立打开或调试时调用返回 `no_session_context`，不能传入其他会话 ID。缺少对应权限返回 `capability_denied`。`session.read` 只提供摘要和变更通知，不含消息、草稿或审批内容。

```js
const { session } = window.thapp;
const stop = session.onStateChange(state => console.log(state.status, state.queueCount));
const initial = await session.getState();
const receipt = await session.sendMessage({ text: "Review the selected items", mode: "auto" });
stop();
```

`sendMessage` 需要 `session.send`，每次由宿主展示消息和目标，确认后直接发送，不修改输入框。`auto` 忙时排队，`queue` 入队，`immediate` 立即发送，`steer` 插入当前轮次且另需 `session.steer`。成功只返回 `action` 和可用的 `messageId`、`queueId`；拒绝返回 `cancelled`。
