# TH Apps (TH应用)

宿主注入 `window.thapp`。`app` 是只读的 `{ id, name, revision }`，`backend` 用于调用后端方法。`tools` 处理 MCP 工具，`session` 与启动应用的 AI 会话交互。

## 权限模式和声明清单

`thapp.json` 顶层的 `permissionMode` 同时作用于前端和后端。省略时（包括旧包）使用 `declarative`。两种模式都只接受平台清单里的精确名称，未知、重复、通配符和跨类别的声明都会导致清单校验失败。

- `declarative`（声明式）：记录应用会做什么。漏声明不拦截调用，声明了不可用的服务也不会隐藏整个方法。
- `enforced`（强制）：调用时检查声明。未声明的会话权限或方法操作返回 `capability_denied`。后端按当前方法检查，不与其他方法合并。

权限模式不改变用户确认、启动会话和 Story 范围、文件隔离、宿主服务可用性。`effect` 描述方法读写性质，不代替操作声明。平台清单可从 `@task-handoff/th-mini-app-protocol` 的 `TH_MINI_APP_PERMISSION_CATALOG` 读取。

| 声明位置 | 可用值 |
| --- | --- |
| `host.permissions` 启动会话 | `session.read`（读取和订阅摘要）、`session.write`（编辑草稿、发送、插话） |
| `backend.methods[].operations` 键值存储 | `storage`（包含 `get`、`set`、`delete`、`keys`，不包含文件操作） |
| 同上，虚拟文件系统 | `fs.read`（读取、列目录、查询属性）、`fs.write`（写入、删除、建目录、重命名） |
| 同上，AI 会话 | `ai.read`（列表、会话、轮次）、`ai.write`（创建会话） |
| 同上，网络 | `http`（所有 HTTP 方法共用，当前默认部署不提供网络服务） |

读、写相互独立，需要两者时分别声明。`storage` 和 `http` 不区分读写。API 名不是权限名，例如调用 `context.http.fetch` 声明 `http`。

例如，联系人选择器从应用存储读取联系人，点击后只填入草稿。清单片段如下，实际项目还需 `frontend`、`backend.runtime` 等字段：

```json
{
  "permissionMode": "declarative",
  "host": { "permissions": ["session.write"] },
  "backend": {
    "methods": [{
      "id": "contacts.list", "effect": "read", "operations": ["storage"],
      "inputSchema": { "type": "object" }, "outputSchema": { "type": "array", "items": { "type": "string" } }
    }]
  }
}
```

旧版清单仍可读取。迁移时把旧会话发送和插话声明合并为 `session.write`，将方法的 `capabilities` 替换为 `operations` 权限列表，不要混用。旧版实例不认识新字段，先升级实例再发布新格式。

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
  "host": { "permissions": ["session.read", "session.write"] }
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

上例给 `items.list` 方法声明 `"operations": ["storage"]`。前端工具要求 `frontend.surfaces` 包含 `widget`。两个运行环境的 `tools.names` 只列出本端可注册的名称。前端 `onInvoked` 可监听宿主送达的工具调用通知。

```js
const { tools } = window.thapp;
const unregister = tools.register("items.select", ({ id }) => {
  document.querySelector("#selection").textContent = id;
  return { id };
});
const stop = tools.onInvoked(({ tool, isError }) => console.log(tool, isError));
```

## 会话

Widget、从 Widget 打开的标签页和会话快捷入口绑定启动会话。独立打开或调试时调用返回 `no_session_context`，不能传入其他会话 ID。`session.read` 只提供摘要和变更通知，不含消息、草稿或审批内容。

```js
const { session } = window.thapp;
const stop = session.onStateChange(state => console.log(state.status, state.queueCount));
const initial = await session.getState();
const receipt = await session.sendMessage({ text: "Review the selected items", mode: "auto" });
stop();
```

`sendMessage` 对应 `session.write`，每次由宿主展示消息和目标，确认后直接发送，不修改输入框。`auto` 忙时排队，`queue` 入队，`immediate` 立即发送，`steer` 插入当前轮次。成功只返回 `action` 和可用的 `messageId`、`queueId`；拒绝返回 `cancelled`。

### 将联系人填入输入框

在 `thapp.json` 中声明 `"host": { "permissions": ["session.write"] }`。在用户点击联系人时调用，不需要 `session.read`。只修改启动会话在本机的草稿，返回 `Promise<void>`，不会发送、排队或返回草稿内容。

```js
async function selectContact(contact) {
  await window.thapp.session.setInput({
    text: `${contact.name} (${contact.id}) `,
    mentionSelf: true,
  });
}
```

- `text` 必填，保留空格、换行。`mode` 默认 `insert`，在光标处插入或替换选区；无活动编辑器的 Web 会话标签页插到草稿末尾。`append` 始终追加，`replace` 替换全部正文（空字符串可清空），不改附件。
- `mentionSelf` 默认 `false`。为 `true` 时，在本次填入的文字前加上当前 TH 应用标签，与用户手动在 `@` 菜单选择该应用相同。名称和 `appId` 取自宿主，发送时以带 `appId` 的文本交给模型，不触发工具调用。
- `focus` 默认 `true`，填入后回到会话继续输入。连续选择时传 `false` 保持在应用中。
- 在用户操作时直接调用。非前台、强制模式下未声明写权限或无法安全编辑时返回 `capability_denied`。没有启动会话时返回 `no_session_context`。旧宿主可能没有 `setInput`，可先检查 `typeof window.thapp.session?.setInput === "function"`；不要降级为直接发送。
