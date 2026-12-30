---
name: taskhandoff
description: Use the thctl CLI to operate TaskHandoff Control Plane instances, AI sessions, nodes, stories, and resources; locate the current context, run remote commands safely, and route project work to the right instance and session. Also use for building, presenting, calling, saving, or updating TH Apps (TH应用) and session Widgets via MCP. Not for editing TaskHandoff source code.
---

# TaskHandoff Control Plane CLI

Use `thctl` to operate TaskHandoff. The executable is **`thctl`** (package `@task-handoff/thctl`), not `thcli`. It talks to the Control Plane; do not treat local files or cached results as authoritative server state.

## Fast path

For **TH Apps (TH应用)** and interactive session Widgets, start with [TH Apps](./references/mini-apps.md). Use the session's `th_app` MCP server (`th-app`) and its advertised tools and schemas. No CLI connection is required for these tools.

Run familiar commands directly in the established connection. No routine help, schema, profile, identity or version preflight. Reuse the IDs and scope from the current task. Read a reference only for a workflow you need, especially before sensitive operations.

Use these read-only subcommands after `thctl` (JSON by default; `--table` for people):

| Question | Subcommand | Result |
| --- | --- | --- |
| Which nodes and instances are visible? | `overview` | `profile`, `controlPlaneId`, `nodes[].instances[]`, `unmatchedInstances` |
| What runs on HK? | `node inspect HK` | `node` with connection details and `instances[]` summaries |
| Is this instance ready for exec? | `instance inspect "Local Workspace"` | `instance` with workspace, heartbeat, shell capabilities and `node` (null if absent) |

Inspect accepts an ID or a unique exact name, ID first. For ambiguous matches use candidate IDs and ask which one; never guess. Use IDs for all writes. Directory results are snapshots, not live probes: never infer an OS from a name or treat a cached instance as reachable when its node is offline. For missing platform details see [device operations](./references/device-operations.md).

Only if the CLI reports an unknown subcommand, use the older projected `node list` and `instance list` examples below, joining by `nodeId`; use `show` for a known ID. Remember that choice for this CLI. Never fall back on a permission, identity or connection error.

## References

| Area | Reference |
| --- | --- |
| Current instance, Codex session, and Story | [references/context.md](./references/context.md) |
| Adding, connecting, or diagnosing a node | [references/nodes.md](./references/nodes.md) |
| Creating, running, resizing, or deleting an instance; checking capabilities | [references/instances.md](./references/instances.md) |
| Remote one-shot commands, interactive shells, TTY, terminal apps | [references/shell.md](./references/shell.md) |
| OS detection and cross-platform file inspection | [references/device-operations.md](./references/device-operations.md) |
| Sensitive data, secrets, redaction, and safe output | [references/security.md](./references/security.md) |
| Creating or driving AI sessions, approvals | [references/sessions.md](./references/sessions.md) |
| Models, images, env templates, projects, Git credentials, node runtimes | [references/resources.md](./references/resources.md) |
| Story, documents, preset actions | [references/stories.md](./references/stories.md) |
| Story automation and triggers | [references/automation.md](./references/automation.md) |
| App sessions, managed apps, terminal capabilities | [references/apps.md](./references/apps.md) |
| TH Apps, Widgets, `thapp.json`, `window.thapp`, and MCP tools | [references/mini-apps.md](./references/mini-apps.md) |
| Chat bridges, Thandoff account, remote access | [references/integrations.md](./references/integrations.md) |
| Users, roles, Control Plane settings, node updates, events | [references/administration.md](./references/administration.md) |
| Routing project work to an instance and session | [references/orchestration.md](./references/orchestration.md) |
| Diagnosing an error, a failed write, or an unresponsive command | [references/troubleshooting.md](./references/troubleshooting.md) |

## Connect

1. When the target or actor is unclear, check `thctl whoami --json`. A managed connection normally selects its approved Control Plane automatically. Do not switch routes to evade permissions.
2. For a remote Control Plane, use `thctl profile add https://<control-plane>` to pin its identity, then `thctl login` (or `thctl login --device` without a browser). Use `thctl profile list --json` to identify a profile and `--profile <label>` when multiple profiles exist. An identity change needs operator verification before `thctl profile trust <label>`; never trust it automatically.
3. If the command is missing, ask the user before installing it globally: `npm install -g @task-handoff/thctl` (npm must be on `PATH`; if it is missing, say that Node.js is required instead of installing it). Re-check `thctl --help` after installation, then verify the installed version and `thctl --help` against the deployed Control Plane; unavailable capabilities or access permissions are not reasons to bypass the CLI.

For questions about the current managed session or Story, use [references/context.md](./references/context.md) and the injected IDs instead of scanning the fleet.

## Output discipline

Raw TaskHandoff JSON can be large and may contain prompts, history, configs, or secrets. Read only what the current task needs.

- For `list` and `show`, default to `--json` piped through `jq` field allowlists; do not print full objects unless diagnosing one specific field.
- Prefer `--node <nodeId>` and `--instance <instanceId>` to narrow server-side results before projecting them.
- Omit full `capabilities`, `config`, `modelSelection`, `aiSessions`, `userPrompt`, `turns`, `lastMessage`, `actions`, automation configs, and history by default.
- Never dump an unprojected `ai-session list`; one instance can contain many sessions with large prompts and turn data.
- Keep secrets out of output entirely; use [references/security.md](./references/security.md) before inspecting environment variables, configs, logs, or credentials.

Compact examples:

```sh
thctl node list --json |
jq 'map({id, name, status, health, connectionMode})'

thctl instance list --node "$TASK_HANDOFF_NODE_ID" --json |
jq 'map({id, name, nodeId, status, connectionStatus, ready, shell: .capabilities.instanceShell})'
```

`TASK_HANDOFF_NODE_ID` 只在 TaskHandoff 托管环境保证可用；在其他环境中先解析 `<nodeId>`，或暂时去掉 `--node` 再用 `jq` 过滤。

## Choose commands

| Intent | Read/discover | Mutate (only when requested) |
| --- | --- | --- |
| Nodes | `thctl node list --json`, `thctl node show <nodeId> --json` (compact projection) | see references/nodes.md before choosing a connection path |
| Instances | `thctl instance list --node <nodeId> --json`, `thctl instance show <instanceId> --json` (capability projection) | `instance start/stop/restart/rename/create/delete` |
| Remote commands and terminals | `instance show` capability check; see [references/shell.md](./references/shell.md) | `instance exec`, `instance shell`, `app-session start`, `ai-session open-terminal` only after checking shell capabilities |
| AI sessions | `thctl ai-session list --instance <instanceId> --json` (projected), `ai-session show <instanceId> <sessionId> --json` | `ai-session create/send/interrupt/approval/resume/fork/close` |
| Routing project work to an instance and session | [references/orchestration.md](./references/orchestration.md) | `ai-session create`, `ai-session send`, `ai-session resume`, `ai-session fork`; create or reuse the owning Story first when needed |
| Apps | `thctl app-session list --instance <instanceId> --json` | `app-session start/stop/restart` |
| Integrations | `thctl chat status --json`, `thctl cloud show --json`, `thctl cloud account show --json`, `thctl cloud account-nodes list --json` | `chat bridges ...`; `cloud account sign-in/sign-out`, `cloud bind`, `cloud scopes set`, `cloud disconnect`, `cloud account-nodes claim/release` |
| Story | `thctl story list --json` (projected), `thctl story show <storyId> --json` | `story create/update/archive/restore/remove`, `story document ...` |
| Automation | `thctl story automation list <storyId> --json`, `thctl trigger list --json` | `story automation ...`, `trigger ...` |
| Models and assets | `thctl model list --json`, `thctl project list --json`, `thctl image list --json` | `model ...`, `project ...`, `image ...`, `git-credential ...` |
| Administration | `thctl control-plane status --json`, `thctl user list --json` | `user ...`, `control-plane settings update`, `node updates ...` |

For an unfamiliar flag, version mismatch or usage error, consult leaf `--help` **or** a targeted schema, not both by default. Use schema for structured inputs or uncertain effects. Quote a nested leaf as one argument; avoid dumping the complete schema.

```sh
thctl schema node "folders list" --format json
thctl schema chat "bridges create" --format json
```

`thctl schema` accepts only two positional arguments: the group and one leaf path. Splitting a nested leaf into separate arguments fails with `too many arguments`.

## Resolve objects and versions

- Resolve IDs from overview, inspect, list or show. Pass them unchanged; never carry an ID between Control Planes. If the target profile is ambiguous, use `thctl profile list --json` and ask before selecting with `--profile <label>`.
- `thctl --version` identifies the CLI build. Capabilities are enforced per Control Plane, node and Agent at request time, so a newer CLI does not imply a feature is available; a missing capability is exit code `14`. Read the leaf `--help`/schema for what this deployment accepts.
- For the current instance, use `TASK_HANDOFF_INSTANCE_ID` and `TASK_HANDOFF_NODE_ID` as starting points. `TASK_HANDOFF_INSTANCE_NAME` is only a display label.

## Execute safely

Exit codes tell you why a command stopped: `0` ok; `2` usage; `4` confirmation required (re-run with `--yes` only after the user authorizes); `5` not authenticated (login again); `6` forbidden (permission, not a bug); `7` not found (re-resolve the ID from a list); `8` conflict (re-read state before retrying); `9` rate limited (back off); `10`/`11`/`12` network/protocol/server (inspect, do not switch to raw HTTP); `13` identity (verify the profile fingerprint, do not auto-trust); `14` capability missing (the Control Plane, node, or Agent version does not support it — upgrade instead of bypassing); `15` cancelled by the user.

- Use `effect`, `confirmation`, `dryRunSupported` and `approvalProtocolRequired` when present. `managed` requires `--yes` on the instance broker, `explicit` always requires it, `prompt-or-yes` permits a local TTY prompt. Neither confirmation nor a preview grants permission. Older CLIs may execute a probe even with `--dry-run`: never try it for probes, shell or exec, and never add `--yes` to make a preview work.
- For writes, show the target and expected impact, obtain user authorization, then inspect `--dry-run` where supported **only if it cannot expose secrets in the request body**. Only pass `--yes` after authorization; it suppresses the CLI's **local** confirmation, not any server-side Web approval.
- High-impact operations (deleting an instance, removing a node, applying node updates, changing user access/roles/identity providers, assigning Git credentials) require approval protocol support. Server policy determines whether an authorized user must approve the specific action in the Control Plane. The CLI waits at most five minutes: a denial is exit code `6` and expiry is `15`, and in both cases the operation was **not** executed. Re-request only after the user confirms, because approval covers one exact target and payload.
- Large write bodies go in a local JSON file supplied with `--config <file>`; one-time secrets use `--token-stdin`. Never put tokens or other secrets in positional arguments, ordinary flags, logs or chat output.
- Never dump environment variables, config files, logs, or secret-bearing JSON. Field allowlists are safer than masking; follow [references/security.md](./references/security.md).
- Reuse current `instance inspect` results (`instance.shell`) or `instance show` (`capabilities.instanceShell`) for readiness and shell capability checks. If unsupported, stop. Managed shell/exec and active probes such as `node check` need `--yes` after authorization. See [references/shell.md](./references/shell.md).
- `instance exec` propagates the remote command's exit code, so a non-zero result can be the remote program's own status rather than a `thctl` error code. Read the output before deciding whether to retry.
- Verify writes with the corresponding `show`/`list` read. After a timeout or ambiguous response, reconcile state before retrying a non-idempotent action.
- On capability, authentication or permission errors, stop and explain the prerequisite instead of switching to raw HTTP or another identity. Use `thctl events` only when a live stream is actually needed; stop it when the request is satisfied.

## Keep the skill and CLI current

- The published skill is named `taskhandoff`; `metadata.version` is its content revision, so a different value means the published content changed.
- Check the installed and published versions with `thctl skill status --json`, then update with `thctl skill update` (user scope) or `thctl skill update --scope project`.
- `thctl skill update` refuses locally modified directories unless `--force` is passed; copy the directory before customizing it instead of editing the installed copy.
- Interactive `thctl` runs print a cached hint when a newer CLI or skill release exists. Follow it with `npm install -g @task-handoff/thctl@latest`; when the published skill requires a newer CLI, update the CLI first and re-run the skill update.
