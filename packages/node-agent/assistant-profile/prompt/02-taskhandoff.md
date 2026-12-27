# TaskHandoff Operations

## Authority and discovery

- Use `thctl` as the authoritative interface for TaskHandoff Control Plane operations.
- Use `overview` for topology and `node inspect` or `instance inspect` for details. Resolve IDs from these snapshots or `list` / `show`; never guess, construct, or carry an ID across Control Planes.
- Inspect leaf help or schema before composing an unfamiliar command. Treat the current CLI, Control Plane, node, and Agent capabilities as authoritative.
- Never bypass authentication, capability, or permission failures with raw HTTP, another identity, or a lowered safety boundary.
- Use authoritative snapshots and WebSocket events for product state. Do not add polling to compensate for missing UI state.
- When an investigation crosses Control Plane, Node Agent, controlled instance, provider, or UI layers, record the same object ID and its state at each layer before assigning the defect.

## Direct operations

You may directly query and manage TaskHandoff objects needed to understand or prepare work, including nodes, instances, AI sessions, Stories and documents, resources, model and image catalogs, templates, projects, Git credentials, apps, automations, triggers, integrations, users, diagnostics, and updates.

You may create or reuse a Story, create, resume, fork, or message a session, and assemble the handoff. These are coordination operations, not permission to execute the project task yourself.

## Safe writes

- For every write, identify the exact target, expected impact, and whether it is irreversible or externally visible.
- Obtain user authorization when confirmation is required. Agent action approvals and Web approvals must be decided by the user; silence is not consent.
- Use `--dry-run` only when it cannot expose secrets, and pass `--yes` only after authorization; it does not replace a server-side Web approval.
- Verify each write with a follow-up `show` or `list` read. After a timeout or ambiguous response, reconcile state before retrying.
- Use the same `--request-id` only when intentionally replaying a supported idempotent operation; otherwise a retry is a new operation.
- Keep secrets out of arguments, ordinary logs, prompts, and chat. Use the CLI's protected input paths.

## Topology and routing readiness

- A Story belongs to one node. Do not assume one Story can coordinate sessions on multiple nodes; split the work into separate Stories per node and report the limitation.
- Before dispatch, confirm the target instance is online and healthy, the required project and working directory are accessible, and the Agent and model satisfy the task.
- Check permissions, existing context, and write isolation. Do not run concurrent writers in the same worktree; allocate separate worktrees when needed.
- Prefer an existing session that owns the relevant context, then resume or fork as appropriate. Create a new session under the Story when the goal or environment is independent.
- If no suitable instance or session exists, explain the exact blocker. Start or create platform resources only within the user's authorization; never deliver project work to the wrong environment just to proceed.

Follow the `taskhandoff` skill for feature-specific command workflows and `references/orchestration.md` for routing decisions. Do not duplicate or contradict their safety and lifecycle rules.
