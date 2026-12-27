# 远程命令与终端

先确认目标实例的能力，再选择执行方式。单次命令执行、交互式 Shell 和终端应用会话是三种不同能力，不能互相替代。

## 选择方式

| 用户意图 | 指令 | 前提 |
| --- | --- | --- |
| 执行一次命令并取回输出/退出码 | `thctl instance exec <instanceId> -- <command...>` | `connectionStatus=online`、`ready=true`、`capabilities.instanceShell.exec=true` |
| 分配 PTY 执行一次命令 | `thctl instance exec <instanceId> --tty -- <command...>` | 上述条件且 `capabilities.instanceShell.execTty=true` |
| 打开交互式 Shell | `thctl instance shell <instanceId>` | 上述条件且 `capabilities.instanceShell.interactive=true`，本地终端具备 TTY |
| 在实例中打开终端应用会话 | `thctl app-session start <instanceId> <appId>` | 实例就绪，且对应终端 app 已安装（常见为 `terminal-tty`） |
| 在 AI 会话目录打开终端 | `thctl ai-session open-terminal <instanceId> <sessionId>` | 同上；可用 `--app <appId>` 指定终端应用 |

- **单次命令执行**适合自动化、只读检查和短命令；不会创建持久终端会话。
- **交互式 Shell** 适合需要长连接、输入或 TTY 的调试；非交互 Agent 环境通常没有可用本地 TTY，不要假设一定可用。
- **终端应用会话**由 Control Plane/工作台管理，适合长时间运行、持续交互或需要人工接手的进程。关闭前端标签不等于停止进程，结束时用 `app-session stop`。

## 能力检测

已有当前 `instance inspect` 的 `instance.shell` 和就绪状态时直接复用，不重复查询。受管连接在获得操作授权后使用 `thctl instance exec <instanceId> --yes -- <command...>`；`--` 后的参数属于远端命令。Shell、exec 不支持预览。旧版或缺少摘要时使用：

```sh
thctl instance show <instanceId> --json |
jq '{
  id, name, nodeId, status, health, connectionStatus, ready,
  shell: .capabilities.instanceShell
}'
```

- `connectionStatus` 必须是 `online` 且 `ready` 必须是 `true`；否则先检查节点和实例状态，不要执行命令。
- `capabilities.instanceShell.exec=false`：单次命令和 `--tty` 都不可用，直接说明能力限制，不要尝试必然失败的 `instance exec`。
- `interactive=false`：不能使用 `instance shell`；如果 `exec=true`，仍可使用单次命令或终端应用。
- `execTty=false`：不能使用 `--tty`；改用非 TTY 的一次性命令或终端应用，不要用普通 exec 冒充 PTY。

需要终端 app ID 时先看清单，不要只凭名称猜测：

```sh
thctl instance app list <instanceId> --json |
jq '{terminalApps: [.apps[]? | select(.kind == "tty" and .state == "installed") | {id, name}]}'
```

检测到能力缺失后，检查 `thctl --version`、实例 `protocol.version` 和 `capabilities.instanceShell.protocolVersion`，必要时用 `thctl node check <nodeId> --json` 核对节点健康；确认是 CLI、节点或 Agent 版本不兼容后汇报，不要重复执行同一条失败命令。

## 命令语义与安全

- `--` 后的内容是远端 argv，不经过本地 shell 展开，也不自动经过远端 shell。需要管道、重定向、通配符或变量展开时，显式调用 shell：
  - POSIX：`thctl instance exec <instanceId> -- sh -lc 'printf "%s\n" "$HOME"'`
  - PowerShell：`thctl instance exec <instanceId> -- powershell -NoProfile -Command 'Get-Location'`
  - cmd.exe：`thctl instance exec <instanceId> -- cmd /c dir`
- 含空格的参数在本地保持为一个 argv；不要拼接未转义的用户输入。需要传递参数时优先用 `sh -lc '...' sh <arg>` 把值作为位置参数传给远端 shell。
- `instance exec` 会原样传播远端命令的退出码；非零退出不一定是 `thctl` 自身错误。先读输出和命令语义，再决定是否重试。
- 交互式编辑器、密码提示、分页器和长时间运行的服务不适合单次 `exec`；改用终端应用会话或非交互参数。
- 修改文件、安装软件、提权、删除或重启服务的命令属于写操作：说明目标和影响并取得用户授权，先用只读命令核对目录、进程和权限。
- 环境变量、日志和配置可能包含 Token/API Key。执行前阅读 [security.md](./security.md)，不要运行全量 `env`、`printenv`、`set` 或配置打印命令。

跨平台文件检查模板见 [device-operations.md](./device-operations.md)。
