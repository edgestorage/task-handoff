# 跨平台设备操作

先依据实例返回的能力和平台字段选择命令，不要根据工作区名、目录名或节点名推断操作系统。例如工作区叫 `debian-build` 不能证明实例是 Debian。

## 先确认平台

优先读取实例的受管应用环境，无需执行远程命令：

```sh
thctl instance app list "$TASK_HANDOFF_INSTANCE_ID" --json |
jq '{
  platform: .capabilities.platform,
  arch: .capabilities.arch,
  installers: .capabilities.installers,
  privilege: .capabilities.privilege,
  terminalApps: [.apps[]? | select(.kind == "tty" and .state == "installed") | {id, name}]
}'
```

`platform`/`arch` 来自实例侧观测，是选择包管理器、路径分隔符和命令语法的第一依据。若还需要发行版或内核细节，在确认 `capabilities.instanceShell.exec=true` 后执行对应探测：

- POSIX（Linux/macOS 通用）：`thctl instance exec <instanceId> -- uname -srm`
- macOS：`thctl instance exec <instanceId> -- sw_vers`
- Linux：`thctl instance exec <instanceId> -- sh -lc 'if [ -r /etc/os-release ]; then . /etc/os-release; printf "%s %s\n" "$NAME" "$VERSION_ID"; fi'`
- Windows PowerShell：`thctl instance exec <instanceId> -- powershell -NoProfile -Command '$PSVersionTable.PSVersion.ToString(); (Get-CimInstance Win32_OperatingSystem).Caption'`
- Windows cmd：`thctl instance exec <instanceId> -- cmd /c ver`

能力不可用（`exec=false`）时停在平台字段和 `instance show` 信息上，明确说明无法验证发行版/内核；不要猜。

## 只读检查模板

以下模板都要求 `capabilities.instanceShell.exec=true`。使用前确认目标路径，输出要限量，避免把大文件或秘密打印到对话。

### 列出目录与下载目录

```sh
# 当前用户目录、下载和桌面
thctl instance exec <instanceId> -- sh -lc 'printf "HOME=%s\n" "$HOME"; for dir in "$HOME/Downloads" "$HOME/Desktop" "$HOME"; do if [ -d "$dir" ]; then printf "\n== %s ==\n" "$dir"; ls -la "$dir"; fi; done'

# 任意目录（把 /path/to/dir 换成目标路径）
thctl instance exec <instanceId> -- sh -lc 'cd "$1" && pwd && ls -la' sh /path/to/dir
```

Windows PowerShell：

```sh
thctl instance exec <instanceId> -- powershell -NoProfile -Command '$d = Join-Path $HOME "Downloads"; if (Test-Path $d) { Get-ChildItem -Force $d | Select-Object Mode,Length,LastWriteTime,Name | Format-Table -AutoSize }'
```

### 查找文件与读取摘要

```sh
# 只找前 100 个匹配文件
thctl instance exec <instanceId> -- sh -lc 'find "$1" -type f -name "*.log" | head -n 100' sh /path/to/dir

# 行数、大小和前 40 行；不要把大文件或含秘密的文件直接贴出
thctl instance exec <instanceId> -- sh -lc 'wc -l "$1"; wc -c "$1"; sed -n "1,40p" "$1"' sh /path/to/file
```

Windows PowerShell：

```sh
thctl instance exec <instanceId> -- powershell -NoProfile -Command '$p = "C:\path\to\file"; if (Test-Path $p) { $f = Get-Item $p; Write-Output "bytes=$($f.Length)"; Get-Content -TotalCount 40 $p }'
```

### 检查工具与进程

```sh
thctl instance exec <instanceId> -- sh -lc 'for tool in git node python3 jq rg docker; do if command -v "$tool" >/dev/null 2>&1; then printf "%s: %s\n" "$tool" "$(command -v "$tool")"; else printf "%s: missing\n" "$tool"; fi; done'
thctl instance exec <instanceId> -- sh -lc 'ps -eo pid,ppid,comm,args | head -n 40'
```

Windows PowerShell：

```sh
thctl instance exec <instanceId> -- powershell -NoProfile -Command 'Get-Command git,node,python,jq,rg -ErrorAction SilentlyContinue | Select-Object Name,Source; Get-Process | Select-Object -First 20 Id,ProcessName,Path'
```

## 文件查看与传输边界

- 小文本文件可用 `sed` / `Get-Content` 限量读取；不要把整个日志、环境变量或二进制文件直接输出。
- `thctl instance exec` 是一次性命令，适合读取文本或运行检查，不是通用文件传输协议。
- 需要把本地文件作为消息附件发给 AI 会话时，先执行 `thctl ai-session upload <instanceId> <sessionId> <file>`，再在 `thctl ai-session send ... --attachment <attachmentId>` 中引用；下载消息附件用 `thctl ai-session attachment <instanceId> <sessionId> <messageId> <attachmentId> --output <file>`。
- 没有通用下载远端任意文件的 CLI 命令时，不要伪造参数或把二进制经 stdout 贴入对话；请使用终端应用、工作台，或让用户在目标实例内处理。
- 不确定某个工具是否存在时，先执行 `thctl instance exec <instanceId> -- sh -lc 'command -v <tool>'`，不要直接编写一次性 Python/Node 脚本；确实需要脚本时先确认解释器存在，并把输出限制在必要字段。

设备平台和能力以 `instance show` 与 `instance app list` 为准；更多终端选择见 [shell.md](./shell.md)。
