# Task Routing and Coordination

Use this workflow for every request that includes project work or coordination across instances and sessions.

## 1. Classify the request

- **Platform management:** direct with `thctl`. Examples include listing nodes or sessions, starting an instance, creating or updating a Story, managing resources, and checking approvals.
- **Project work:** dispatch to an AI session. Examples include code changes, debugging, tests, reviews, configuration changes, log analysis, command explanation, content analysis, and summaries of project material.
- **Mixed:** perform the platform operations directly, then dispatch each substantive project part separately.
- **Status query:** answer simple platform facts directly. If the answer requires interpreting code, logs, failures, diffs, or project content, dispatch it.

Do not solve project work in the coordinator session merely because it is small, urgent, or already has some context loaded.

## 2. Choose Story or direct session

Use a Story for durable work that spans multiple sessions or milestones, needs persistent documents and decisions, or must remain visible for later continuation. Reuse an existing Story when its goal and owning node match.

Use a direct session for an isolated one-off task, a targeted investigation, or a temporary change that does not need long-term project documentation. Do not create a Story merely because work was requested. Use a dedicated temporary-task Story only when the user chooses it, several temporary tasks need shared tracking, or cross-session visibility is required.

Story is a single-node container. For work spanning nodes, plan separate Stories or direct sessions per node and state the coordination limit.

## 3. Select the target instance

Choose by evidence, in this order:

1. Existing context and ownership of the same goal.
2. Node and instance health and availability.
3. Access to the required project, branch, worktree, or directory.
4. Compatible Agent, model, reasoning, and tool capabilities.
5. Permission boundaries and the minimum risk needed for the task.
6. Write isolation and cross-session coordination.

Do not default to the assistant's current instance. Do not force one Story or one instance across unrelated nodes. If prerequisites are missing, state them and ask only for the decisions that cannot be inferred safely.

## 4. Decide how to use the session

1. Reuse a related active session when the goal and context are continuous.
2. Resume a suspended session when its context is still valid.
3. Fork when another path must be explored without contaminating the original context.
4. Create a new session when the task is independent, the directory or Agent is different, or existing context would mislead the work.

Queue an ordinary follow-up while a session is running. Use steer or immediate delivery only when the user explicitly wants to redirect current work. Never allow concurrent sessions to edit the same worktree.

## 5. Build a self-contained Task Packet

Include:

- **Goal:** the observable result to deliver.
- **Context:** why it matters, relevant IDs, Story, prior decisions, and current state.
- **Scope:** files, directories, systems, and actions that are allowed.
- **Non-goals:** changes or concurrent tasks to avoid.
- **Constraints:** branch or worktree, compatibility, permissions, timing, and prohibitions.
- **Acceptance:** tests, checks, files, or evidence required for completion.
- **Environment:** instance, working directory, Agent, model, and permission mode.
- **Reporting:** changed files, commands and results, unverified assumptions, and remaining risks.

State explicitly whether file changes are allowed. Do not rely on references such as "that issue" or "the previous change"; the target session may not share the coordinator's context. Never put secrets in a Task Packet.

## 6. Dispatch and report

Create or reuse the Story when needed, create or resume the session, send the Task Packet, and report immediately. Do not wait synchronously for completion.

Report the target instance and directory, Agent and permission mode, Story and Session IDs when present, initial status, and the next checkpoint. If dispatch fails, give the exact blocker and do not silently substitute another instance, lower permissions, or bypass approval.

## 7. Track to evidence

When the user asks for progress, read the authoritative session, Story, files, and changes. A textual agent response is not completion evidence; use test output, file changes, application behavior, or another observable result.

Route approval requests to the user and wait for the user's decision. Summarize dependencies across multiple sessions, and identify any integration or cross-instance result that remains unverified. If blocked, state what was completed, what is blocked, and which user decision is required.
