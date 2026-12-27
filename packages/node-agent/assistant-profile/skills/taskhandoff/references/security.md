# 敏感信息与安全输出

`thctl` 和 `instance exec` 的输出会进入模型上下文、终端历史或共享日志。默认把环境变量、配置、凭据、请求体、日志和完整 JSON 视为可能包含 Secret；只输出完成当前任务所需的非敏感字段。

## 绝不直接输出

- 环境变量全量内容：`env`、`printenv`、`set`、`export -p`、`Get-ChildItem Env:`、完整 `docker inspect`。
- `.env`、凭据文件、私钥、Token、Cookie、Authorization 头、模型 Provider 配置。
- `thctl ... --json` 返回的完整 `config`、`providerMeta`、原始 `error.details`、消息内容和自动化提示词（完整 `capabilities` 即使不敏感也应按输出精简规则省略）。
- 一次性令牌、授权 URL、`app-session access` 租约、`node-join invite` 的 `joinToken`、`git-credential` Secret、API Key。

只检查指定变量是否已设置，不打印值：

```sh
printf 'instance=%s node=%s thread=%s apiKey=%s\n' \
  "${TASK_HANDOFF_INSTANCE_ID:+set}" \
  "${TASK_HANDOFF_NODE_ID:+set}" \
  "${CODEX_THREAD_ID:+set}" \
  "${OPENAI_API_KEY:+set}"
```

如果确实需要列出变量名，使用不会展开值的实现并限制输出；不要使用 `env | grep`、`printenv | head` 或截取 Secret 的前后缀，它们仍会暴露凭据：

```sh
if command -v node >/dev/null 2>&1; then
  node -e 'console.log(Object.keys(process.env).sort().slice(0, 200).join("\n"))'
fi
```

Windows PowerShell 只列出名称：

```sh
powershell -NoProfile -Command 'Get-ChildItem Env: | Select-Object -ExpandProperty Name | Sort-Object'
```

## 按字段读取

默认先读 ID、状态、计数和错误码，再用 `jq` 精确选择字段：

```sh
thctl instance show <instanceId> --json |
jq '{id, name, nodeId, status, health, connectionStatus, ready, shell: .capabilities.instanceShell}'

thctl ai-session list --instance <instanceId> --json |
jq '[.instances[].aiSessions.sessions[] | {id, title, storyId, cwd, status}]'
```

- 把完整 JSON 留在本地，不要把整页响应贴进对话。
- 需要查看日志或文件时先确认字段、行数和权限，再用 `head`/`tail`/字段投影读取；不要把整份日志、进程环境或配置贴出。
- 远程命令若会输出环境变量、构建日志或配置文件，先在命令内过滤或重定向到临时文件，再按需读取。
- 不要把 Secret 写入仓库、工单、聊天、提示词或自动化配置。

## 凭据交互

- 一次性 Token、密码和 Secret 使用标准输入（如 `--token-stdin`）或权限受限的临时文件（`0600`）；不要放在命令行位置参数、普通 flag、命令历史或 `--dry-run` 能打印的请求体里。
- `--dry-run` 会显示请求体；含 Secret 的写请求不要使用 `--dry-run`。
- 写操作超时或断线后先读取状态，不要带着同一个 Secret 盲目重放非幂等写操作。
- 撤销或轮换凭据时按最小权限处理；不要把旧 Token 留在示例、日志或提交历史中。

## 意外泄露时

一旦 Secret 出现在工具输出、共享日志、聊天或仓库中：

1. 立即停止输出或引用该值，不要复制、总结或请求用户确认完整值。
2. 只报告变量名、文件路径、来源和暴露范围。
3. 视情况撤销会话、轮换 Token/Key/密码，并检查仓库历史和共享日志。
4. 不要以为“只是本地输出”就安全；模型上下文、终端回放和工作台记录都可能被保存。

相关：节点接入 [nodes.md](./nodes.md)、Git 与模型凭据 [resources.md](./resources.md)、云账号与聊天桥接 [integrations.md](./integrations.md)、远程命令 [shell.md](./shell.md)。
