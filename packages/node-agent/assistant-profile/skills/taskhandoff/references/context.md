# 当前上下文定位

TaskHandoff 托管的实例和 Codex 会话会提供环境变量。先读取这些变量，再按 ID 精确查询，可以避免遍历全部 Story、实例和 AI 会话。变量只是入口线索，服务端 `show`/`list` 的返回才是权威状态；显示名永远不能当作 ID。

## 环境变量

| 变量 | 含义 | 使用方式 |
| --- | --- | --- |
| `TASK_HANDOFF_INSTANCE_ID` | 当前实例 ID | `instance show`、`ai-session list --instance` |
| `TASK_HANDOFF_INSTANCE_NAME` | 当前实例显示名 | 只用于展示，不用于定位或拼 ID |
| `TASK_HANDOFF_NODE_ID` | 当前节点 ID | `story show --node`、`instance list --node` |
| `CODEX_THREAD_ID` | 当前 Codex thread ID | 优先匹配 AI 会话的 `providerSessionId` |
| `CODEX_SESSION_ID` | 当前 Codex session ID | `providerSessionId` 的备用匹配值 |

这些变量只在 TaskHandoff 托管的运行环境或对应 Agent 中注入；其他 Agent 或手工终端可能没有。不要假设它们存在，也不要把完整环境输出到日志或对话中。只检查是否设置：

```sh
printf 'instance=%s node=%s thread=%s session=%s\n' \
  "${TASK_HANDOFF_INSTANCE_ID:+set}" \
  "${TASK_HANDOFF_NODE_ID:+set}" \
  "${CODEX_THREAD_ID:+set}" \
  "${CODEX_SESSION_ID:+set}"
```

需要展示实例时读取 `TASK_HANDOFF_INSTANCE_NAME` 即可，不要额外打印敏感 `TASK_HANDOFF_*` 变量。

## 当前实例

```sh
thctl instance show "$TASK_HANDOFF_INSTANCE_ID" --json |
jq '{id, name, nodeId, status, health, connectionStatus, ready, shell: .capabilities.instanceShell}'
```

确认返回的 `nodeId` 与 `TASK_HANDOFF_NODE_ID` 一致后，后续查询优先带 `--node` 或 `--instance`。如果实例不可用或能力缺失，先按 [instances.md](./instances.md) 和 [shell.md](./shell.md) 报告状态，不要继续执行远程命令。

## 当前会话与 Story（两次业务查询）

第一次查询从当前实例的 AI 会话中按 provider session ID 精确匹配：

```sh
SID="${CODEX_THREAD_ID:-${CODEX_SESSION_ID:-}}"
thctl ai-session list --instance "$TASK_HANDOFF_INSTANCE_ID" --json |
jq --arg sid "$SID" '
  [.instances[].aiSessions.sessions[]
   | select(.providerSessionId == $sid)
   | {id, title, storyId, cwd, agent, status}]
'
```

如果 `CODEX_THREAD_ID` 和 `CODEX_SESSION_ID` 都存在且可能不同，可分别传入 `$thread`、`$session` 并用 `select(.providerSessionId == $thread or .providerSessionId == $session)` 匹配；结果多于一条时不要猜测，向用户确认。结果为空时先确认环境变量是否缺失，再查看当前实例的精简会话列表。

从唯一结果取得 `storyId` 后，第二次查询 Story 详情：

```sh
thctl story show "$STORY_ID" --node "$TASK_HANDOFF_NODE_ID" --json |
jq '{
  id, title, ownerNodeId, updatedAt, archivedAt,
  documents: [.documents[]? | {title, storyPath, revision}],
  actions: [.actions[]? | {id, title, targetInstanceId}]
}'
```

`STORY_ID` 应来自上一步的唯一 `storyId`；没有 `storyId` 表示当前会话尚未关联 Story，不要为了找关联而遍历全部 Story。`story show` 默认可能包含较大的 `actions[].promptTemplate`；上面的投影已排除正文和提示词，只在需要处理具体内容时再读取对应字段。

## 没有当前会话线索时

如果环境变量缺失或会话没有关联 Story：

- 已知当前实例时，只查看该实例的少量最近会话，不要输出原始 `ai-session list`：

  ```sh
  thctl ai-session list --instance "$TASK_HANDOFF_INSTANCE_ID" --json |
  jq '[.instances[].aiSessions.sessions[]
       | {id, title, agent, status, storyId, cwd, updatedAt}]
       | sort_by(.updatedAt) | reverse | .[:10]'
  ```

- 已知当前节点时，只在 `story list` 中保留该节点的 Story，并只取摘要字段：

  ```sh
  thctl story list --json |
jq --arg node "${TASK_HANDOFF_NODE_ID:-}" '{
    unavailableNodeIds,
    stories: [.stories[]
      | select($node == "" or .ownerNodeId == $node)
      | {id, title, ownerNodeId, updatedAt, archivedAt,
         documentCount: (.documents | length),
         actionCount: (.actions | length)}]
  }'
  ```

- 结果不唯一或缺少上下文时，向用户确认目标，不要按名称猜测 ID。更多查询规则见 [sessions.md](./sessions.md) 和 [stories.md](./stories.md)。
