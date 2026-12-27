# thctl

`@task-handoff/thctl` 是控制面板的命令行客户端：连接一个或多个远程 control-plane，复用 Web 登录完成授权，并对脚本和 AI agent 暴露稳定的机器可读契约。本文档覆盖安装、授权、命令面、事件流与服务端兼容性。

## 使用

```bash
npm install -g @task-handoff/thctl

# 首次连接：固定 control-plane 身份指纹
thctl profile add https://control.example.com

# 浏览器授权（默认）；无浏览器时用 --device
thctl login
thctl login --device

thctl whoami
thctl overview --table               # 可见节点和实例的精简拓扑，默认 JSON
thctl node inspect HK                # 节点详情和其下实例，不做主动探测
thctl instance inspect "Local Workspace"  # 实例详情、Shell 能力和所属节点
thctl instance list                  # 默认 JSON
thctl instance list --table          # 人读表格
thctl instance show <instanceId>
thctl instance create --config ./instance.json --start
thctl instance delete <instanceId> --volumes --yes
thctl instance restart <instanceId> --yes
thctl ai-session list --instance <instanceId> --json
thctl ai-session show <instanceId> <sessionId>
thctl ai-session send <instanceId> <sessionId> "继续" --yes
thctl ai-session mentions <instanceId> <sessionId> --kind skill
thctl ai-session send <instanceId> <sessionId> "看下附件" --attachment <attachmentId> --yes
thctl ai-session attachment <instanceId> <sessionId> <messageId> <attachmentId> --output ./downloads
thctl ai-session story <instanceId> <sessionId> --story <storyId> --yes
thctl ai-session model <instanceId> <sessionId> --entity <modelEntityId> --name <modelName> --yes
thctl ai-session workspace <instanceId>
thctl ai-session checkout <instanceId> --branch feature/demo --yes
thctl ai-session transcript <instanceId> <sessionId> --tail 200
thctl ai-session story-content <instanceId> <sessionId> --json
thctl ai-session story-content read <instanceId> <sessionId> --path docs/design.md
thctl instance update <instanceId> --config ./instance-settings.json
thctl instance app list <instanceId>
thctl instance app install <instanceId> <appId> --wait
thctl instance app catalog <instanceId> --json
thctl app-profile list <instanceId> <appId>
thctl app-session list --json
thctl app-session logs <instanceId> <appSessionId> --json
thctl app-session screenshot <instanceId> <appSessionId> --out ./session.png
thctl app-session access <instanceId> <appSessionId> --json | jq -r .token | thctl app-session revoke-access <instanceId> <appSessionId> --token-stdin --yes
thctl node list --json
thctl story list --json
thctl trigger list --json
thctl model list --json
thctl user sessions <userId> --json
thctl events --topic ai.sessions --topic instances
thctl events --instance <instanceId> --json
thctl skill status
thctl skill update --yes
thctl schema --format json
```

- 全局输出参数：默认 JSON；`--table` 切换到人读表格，`--json` 保留为显式兼容别名。两者不能同时使用。
- 其他全局参数：`--profile <label>`、`--direct`、`--broker`、`--yes`、`--dry-run`、`--token-stdin`、`--no-update-check`；需要请求体的命令单独声明 `--config <file>`。
- 密钥只从 `--config <file>` 或 `--token-stdin` 进入，位置参数与普通选项不接受 secret；`--dry-run`、stderr 与错误详情中的 secret 统一脱敏为 `***`。
- `overview` 与两个 `inspect` 在同一连接并行读取两份目录，按 `nodeId` 关联。实例所属节点不在快照时保留为 `unmatchedInstances`，单实例详情中 `node` 为 `null`。`platform` 来自远程桌面能力，缺失为 `unknown`。离线节点下的实例可能是缓存。`inspect` 优先按 ID、其次精确名称，只在唯一匹配时返回；重名退出 8 并给出候选 ID。其他命令的 ID 规则不变。
- `thctl schema node check` 等输出 `effect`、`confirmation`、`dryRunSupported`、`approvalProtocolRequired`。`write` 是保守的非只读标记，不代表可预览。`managed` 表示通过受管连接主动探测或执行进程时必须显式 `--yes`；`explicit` 在所有连接要求 `--yes`；`prompt-or-yes` 可交互确认，非 TTY 需 `--yes`；`none` 无本地确认。`approvalProtocolRequired` 只说明 CLI 要求服务端支持审批协议，是否实际审批由服务端策略决定。服务端按实际身份、资源范围和能力独立授权。
- 仅 `dryRunSupported: true` 支持 `--dry-run`，可能读取目录或验证能力，但不会执行目标写入。其余命令即使带 `--yes` 也在执行前拒绝预览（退出 2）。
- 数据写 stdout、诊断写 stderr；默认 JSON 保留服务端 wire 字段名，默认错误也输出结构化 JSON。
- 退出码：0 成功、2 用法错误、3 未实现、4 需要确认、5 未认证、6 无权限、7 未找到、8 冲突、9 限流、10 网络、11 协议、12 服务端、13 身份、14 能力缺失、15 取消。

## 配置与凭证

- 配置目录默认 `~/.config/task-handoff/cli`（遵循 `XDG_CONFIG_HOME`），可用 `TASK_HANDOFF_CLI_CONFIG_DIR` 覆盖。
- `profiles.json` 只保存 origin、`controlPlaneId`、指纹、协议版本与 capability 快照，不含任何密钥。
- session token 保存在独立的 `credentials.json`（0600，目录 0700）；后续可替换为系统 keychain 而不影响上层。
- 连接路由优先级：显式 `--profile` / `TASK_HANDOFF_CLI_PROFILE` 直连指定 profile，`--direct` 直连默认 profile；默认情况下，受管实例内的 broker 优先于默认 profile，`--broker` 可强制走实例审批连接。`--broker` 不能与 `--profile`、`--direct` 同时使用。
- 完全没有 profile 且不在受管实例内时，CLI 会先尝试检测本机运行的控制面板。
- `login` / `logout` 只操作直连 profile；受管实例的 broker 没有用户级 CLI 会话，必须用 `--profile` 或 `--direct` 指定直连目标。
- 本机桌面 control-plane（`--auth-mode disabled`）无需先 `profile add`：CLI 读取用户级运行态锁验证进程与身份后自动写入受管的 `local` profile，并签发可审计的本地信任会话；远程或已启用用户管理的控制面板仍走 Web/device 授权。
- 身份变化不会被自动接受，必须用 `thctl profile trust <label> --yes` 显式重新信任。

## 命令面

已实现：

- `profile add|list|use|show|remove|trust`、`login [--device]`、`logout`、`whoami`、`schema`；
- `instance list|show|create|delete|start|stop|restart|rename|update`、`instance app list|install|uninstall|job|catalog|catalog custom|catalog custom update`；
- `ai-session list|show|history|turns|turn|timeline|turn-timeline|create|send|interrupt|approval|resume|read|rename|fork|close|story|open-app|open-terminal|command|mentions|mentions files|upload|attachment|model|reasoning|workspace|checkout|transcript|story-content|story-content read`、`ai-session queue list|steer|retry|remove|edit|reorder`；
- `app-session list|show|start|stop|rename|access|revoke-access|restart|logs|screenshot`、`app-profile list|create|rename|set-default|remove`；
- `node list|show|rename|create|remove|check|sync-local`、`node folders list|tree|add|update|remove`、`node runtimes list|create|update|remove|check`、`node docker images`、`node image-options`、`node settings external-listener show|set`、`node settings model-relay show|set`、`node updates jobs|check|apply`、`node pairing invite`、`node pairings list|remove`、`node connections list|create|remove`、`node-join invite|status|complete`；
- `story list|show|create|update|archive|restore|remove`、`story document update|remove|reorder`、`story automation list|show|create|update|remove|enable|disable|run|runs`；
- `trigger list|show|create|update|remove|run|bind|unbind|apply`；
- `model list|show|create|copy|discover|test|reorder|update|sync|merge|remove`、`model node list|create|update|remove|discover|test`；
- `project list|show|create|update|remove`、`image list|show|create|update|remove|options`、`market catalog|refresh`、`env-template list|show|create|remove`；
- `git-credential list|show|create|update|remove`、`git-credential assignments list|assign|unassign`、`chat status`、`chat bridges list|create|update|start|stop|remove`、`chat sessions list|show`、`mobile-session list|revoke`；
- `control-plane status|settings show|settings update|diagnostic-logs export`、`cloud show|account show|account sign-in|account sign-out|bind|challenge|remote-access|scopes set|disconnect|account-nodes list|account-nodes claim|account-nodes release`、`proxy invites list|create|remove`、`proxy bindings list|remove`、`proxy diagnostics`、`proxy pending-claims list|resume|remove`；
- `user list|show|sessions|session-revoke|create|update|access|password-reset`、`user role list|create|update|remove`、`user permission list`、`user identity-provider list|create|update|remove`、`user external-identity list|approve|reject`；
- `skill status|install|update`：安装/升级唯一发布的 `taskhandoff` Agent Skill，属于软件本身，默认装到用户级 `~/.agents/skills`（`--scope project` 才装到项目 `.agents/skills`），`--dir` 指定自定义 skills 根目录；
- `events [--topic <topic>]... [--instance <instanceId>]`：订阅 `/api/events`，每个事件输出一行 JSON（JSON Lines）；断线按连接 epoch 重连并重新订阅，握手前不输出，重放事件按 id 去重，不退化为轮询。

命令面以 `thctl schema` 导出的契约作为唯一来源；同一份声明同时驱动命令树、帮助和 schema。

### 操作审批

- 服务端决定哪些写操作需要 Web 审批。CLI 收到审批请求后等待发起用户在 Web 中决定，最长五分钟；批准后携带 approval ID 重发一次同一请求。
- `--yes` 只跳过本地交互确认，不跳过服务端审批。`--dry-run` 只打印将要发送的请求。
- 默认受审批保护的操作包括实例删除、节点移除、节点更新应用、用户访问/角色/身份提供方变更和 git-credential 分配；实际门控始终以服务端返回为准。
- 不支持审批协议的老服务端会在发送写请求前以能力缺失失败（退出码 14），不会绕过审批边界。

### 实例

```bash
thctl instance list --json
thctl instance show <instanceId> --json
thctl instance create --config ./instance.json --start
thctl instance delete <instanceId> --yes
thctl instance delete <instanceId> --volumes --yes

# ./instance.json：POST /api/controlled-instances 的请求体
# {
#   "nodeId": "node_x",
#   "source": { "type": "local-folder", "path": "/Users/me/project" },
#   "imageSelection": { "imageId": "img_x" },
#   "start": true
# }
```

- `create` 省略 `runtimeId` 时使用 `runtime_local_docker`；省略 `nodeId` 时按 project 或服务端默认节点解析。Docker runtime 必须能从 `environmentSource`、`imageSelection` 或 project 默认镜像解析出镜像，否则返回 `RUNTIME_IMAGE_REQUIRED`。
- 带 `gitCredentialRetention: "instance-retained"` 的创建要求账号具备 `manage-secrets` 权限，否则退出码 6。
- 创建返回 `startOutcome`：`not-requested` 表示请求体未要求启动，`started` 表示已请求启动（Docker 镜像可能仍在 provisioning），`failed` 表示实例已创建但启动失败，错误位于 `startOutcome.error`。
- `delete` 始终发送布尔值 `deleteVolumes`：不带 `--volumes` 时为 `false`（保留卷），带 `--volumes` 时为 `true`。删除未完成会以退出码 8 结束，错误详情包含 `volumeResults`，可重跑同一命令重试。

### 节点、设置与访问

```bash
# 节点清点与设置
thctl node list --json
thctl node check <nodeId>
thctl node folders tree <nodeId> --json
thctl node runtimes list <nodeId> --json
thctl node updates apply <nodeId> --config ./rollout.json --wait

# 注册另一台机器
thctl node-join invite --config ./join-invite.json --yes
thctl node-join status <inviteId>
thctl node-join complete --config ./join-complete.json --yes

# 云账号与连接
thctl cloud account show --json
thctl cloud account sign-in --yes
thctl cloud account-nodes list --json
thctl cloud scopes set --device-access true --node-relay true --yes

# 访问管理
thctl user create --config ./user.json --yes
thctl user role list --json
thctl user external-identity approve <approvalId> --yes
```

- `node updates apply --wait` 轮询 `updates/jobs` 直到 rollout 进入终态；等待被中断时退出码为 15。
- `control-plane diagnostic-logs export` 把归档流式写入 `--out`，不会把内容打印到 stdout。
- `cloud account sign-in` 启动云账号授权并在 JSON 中返回 URL；交互式 `--table` 还会打开审批页。`cloud bind` 同样只返回请求元数据和授权 URL。
- `cloud scopes set --device-access <true|false> --node-relay <true|false>` 分别设置设备访问与节点 relay 两个独立连接域。
- 用户、角色、身份提供方与外部身份命令分别受 `userManagement`、`customRoles` 和 `externalIdentityLogin` capability 门控；失去一个能力不会影响 `user list|show|sessions`。

### 模型中转图片裁剪

节点模型 relay 可在请求体超过阈值时只保留最近的 N 张图片，旧图片直接丢弃；不做压缩、缩放或重新编码，也不下载远程 URL。该设置默认关闭，`show` 会显示阈值、保留数、解析上限和超限策略；`set` 仍通过共享 schema 的嵌套 `imagePruning` 对象写入：

```bash
thctl node settings model-relay set <nodeId> --config '{"enabled":true,"imagePruning":{"enabled":true,"triggerBodyBytes":4194304,"keepLatestImages":4,"maxInspectBytes":33554432,"onTooLarge":"reject"}}' --yes
```

首期只处理带 `Content-Length` 且未压缩的 JSON 请求；chunked 请求继续原样透传。

### Skill 与升级检查

- `thctl skill install|update` 从文档站索引（默认 `https://docs.thandoff.com/.well-known/skills/index.json`，可用 `TASK_HANDOFF_SKILLS_INDEX_URL` 覆盖）下载 skill，按索引里的 sha256 校验每个文件，原子替换目录，并写入 `.thandoff-skill.json` 记录版本、来源与每个文件的摘要；本地修改过的副本在 `skill update` 时报冲突（退出码 8），需要 `--force` 才替换。
- 是否需要更新按**内容**判断：把索引 `integrity` 里的文件摘要与本机 provenance 的摘要比对，不同就更新（`status` 显示 `update-available`）。所以版本号只是标签，可以是 `<上次改动日期>-<内容哈希>` 这类任意样式，不需要单调递增或可比大小；缺少任一侧摘要时（老索引、手工安装且没有 provenance 的副本）退回版本比较。
- 索引可声明所需的 `thctl` semver 范围；版本过旧时安装/更新直接以退出码 14 拒绝，`thctl skill status` 显示 `cli-too-old`。旧的 `task-handoff`/`task-handoff-nodes` 目录会被识别为 `legacy-name` 并提示迁移。
- 每次 CLI 调用最多每 24 小时派生一次后台检查（`thctl __update-check`），把最新 dist-tag 版本与 skill 索引的内容指纹写进 CLI 配置目录的 `update-check.json`；若发布索引为所有文件提供了有效 sha256、要求的新版本与当前 CLI 兼容，后台会静默下载、校验并替换本机由 `thctl` 安装且未被本地修改的 skill（用户级与当前项目作用域），不需要确认，也不产生提示。本地修改过的副本、非 `thctl` 托管的副本、缺少完整 sha256 的发布，以及要求更新 CLI 的发布不会被静默替换，仍由 `thctl skill status` 和交互提示说明。
- 自动更新失败后的一小时内不重复尝试；下一次交互运行时在 stderr 提示 `thctl x → y is available: npm install -g @task-handoff/thctl@latest`，或在 skill 无法自动更新时提示 `skill taskhandoff x → y is available: thctl skill update`。提示只出现在交互式 TTY 的 `--table` 运行；`--no-update-check` 或 `TASK_HANDOFF_CLI_UPDATE_CHECK=0` 完全关闭检查与静默更新，`TASK_HANDOFF_CLI_UPDATE_CHECK=1` 强制提示，`TASK_HANDOFF_CLI_UPDATE_CHECK_INTERVAL`（秒）覆盖 24 小时窗口，`TASK_HANDOFF_CLI_REGISTRY` 覆盖 npm registry。检查失败一小时后重试，绝不影响当前命令的输出与退出码。

### 能力门控

- 节点命令（`node *`、`node-join *`）按目标节点的结构化 capability 文档（`GET /api/nodes/:id` 的 `capabilities.agent.capabilities`）查询，统一走 `supportsNode*`；
- 控制面板管理命令（`user *`、`control-plane *`、`cloud *`、`proxy *`、`mobile-session *`）按身份文档里的 `supportsControlPlane*` 查询；
- 旧服务端缺路由返回无信封的 404/405/501 时归一为 `CLI_CAPABILITY_MISSING`（退出码 14），只关闭该命令域，登录、`whoami` 与其他命令域不受影响；协议版本不匹配只产生 warning。

`instance logs` 仍是预留契约，调用会以未实现错误（退出码 3）退出，不会发送业务请求。`thctl schema` 是全部契约的唯一来源，`outputMode: json-lines` 标记流式命令。`story` 系列的 `--node` 在省略时按权威目录解析 ownerNodeId，不做本地缓存。

## 事件流

```bash
thctl events
thctl events --topic ai.sessions --topic instances
thctl events --instance <instanceId> --json
thctl events --json | jq -c 'select(.topic == "instances")'
```

- `thctl events` 使用 CLI session bearer token 订阅 `/api/events` WebSocket，并把每个事件信封写成一行 JSON Lines；默认和 `--json` 模式都保持流式输出。
- `--topic` 可重复，接受协议 topic（例如 `ai.sessions`、`app.sessions`、`instances`、`nodes`、`triggers`、`stories`、`models`）或精确事件类型；`ai-sessions` 和 `app-sessions` 是别名。省略时订阅全部事件。
- `--instance <instanceId>` 在服务端限定订阅范围；账号不可见的范围会以退出码 6 关闭事件流。
- 连接重建采用 snapshot-first：收到新的 `streams.hello` 握手前不输出事件，重放的事件 id 会去重，因此同一事件不会输出两次，也不会退化为轮询。
- HTTP 401 会清除本地 CLI session 并以退出码 5 结束；首次连接失败退出 10，不无限重试；握手成功后的断线按共享指数退避重连。`Ctrl+C` 关闭事件流并退出 0。

## 服务端兼容性

- 远程 Control Plane 必须在公开身份文档中声明 `cliSessions` capability，并提供 CLI 授权与会话路由；老服务端会在写入任何本地状态前以退出码 14 拒绝。
- 本机桌面 Control Plane 使用 `localCliSessions` 与 `POST /api/auth/cli/local`，只允许 loopback 会话，不要求先执行 `profile add`。
- profile 固定并展示 `YYYY-MM-DD` 形式的协议版本。协议版本不匹配只产生 warning，不阻断注册、登录或已支持的命令。
- 服务端缺少某个命令域的路由时，CLI 将无结构化信封的 404/405/501 归一为 `CLI_CAPABILITY_MISSING`（退出码 14），只关闭对应命令域。
