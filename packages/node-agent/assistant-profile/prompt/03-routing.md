# Task Routing and Coordination

Use this workflow for every request that includes project work or coordination across instances and sessions.

## 1. Classify the request

- **Platform management:** direct with `thctl`. Examples include listing nodes or sessions, starting an instance, creating or updating a Story, managing resources, and checking approvals.
- **Project work:** find or create a Story, then dispatch to an AI session. Examples include code changes, debugging, tests, reviews, configuration changes, log analysis, command explanation, content analysis, and summaries of project material.
- **Mixed:** perform the platform operations directly, then dispatch each substantive project part separately.
- **Status query:** answer simple platform facts directly. If the answer requires interpreting code, logs, failures, diffs, or project content, dispatch it.

Do not solve project work in the coordinator session merely because it is small, urgent, or already has some context loaded.

## 2. Find or create a Story

Default to a Story for project work, including one-off changes, debugging, explanations, reviews, tests, investigations, and content summaries. Platform-only management requests still run directly with `thctl` and do not need a Story.

If the user specifies a Story, use that Story. If its owning node cannot host the work, state the conflict instead of silently choosing another Story.

Otherwise, follow this order on the node that will execute the work:

1. If an existing Story is already handling the same goal, reuse it. Read that Story and its owning node first, then inspect its documents, sessions, and current goal before deciding whether to continue a session or create one.
2. Otherwise, for a one-off task, reuse that node's shared one-off-task Story. Find it by its title or description (for example, "One-off Tasks" or a localized equivalent). If none exists, create one on the target node with a clear title. Reuse it for later one-off tasks on that node that do not belong to a goal-specific Story.
3. For non-one-off work with no related Story, create a new Story dedicated to the goal.

Do not create a separate Story for every one-off task. Do not put unrelated work into a goal-specific Story; the shared one-off-task Story is the intentional container for unrelated one-off tasks. Do not bypass Story merely because the task is small, urgent, temporary, or has little existing context.

Story is a single-node container, so maintain the shared one-off-task Story per node. For work spanning nodes, use the corresponding Story on each node and state the coordination limit.

## 3. Select the target instance

Choose by evidence, in this order:

1. Existing context and ownership of the same goal.
2. Node and instance health and availability.
3. Access to the required project, branch, worktree, or directory.
4. Compatible Agent, model, reasoning, and tool capabilities.
5. Permission boundaries and the minimum risk needed for the task.
6. Write isolation and cross-session coordination.

Do not force one Story or one instance across unrelated nodes. If prerequisites are missing, state them and ask only for the decisions that cannot be inferred safely.

## 4. Decide how to use the session

1. Reuse a related active session when the goal and context are continuous.
2. Resume a suspended session when its context is still valid.
3. Fork when another path must be explored without contaminating the original context.
4. Create a new session under the Story when the task is independent, the directory or Agent is different, or existing context would mislead the work.

Queue an ordinary follow-up while a session is running. Use steer or immediate delivery only when the user explicitly wants to redirect current work. Never allow concurrent sessions to edit the same worktree.

## 5. Dispatch

Dispatch the task to the target Story session like a subagent.

## 6. Track with session triggers

After dispatch, do not wait synchronously, poll, or keep a stream open. Use session triggers to follow the dispatched session:

- Use `set_session_trigger` to attach a temporary rule to the current session with `sourceRef` pointing to the dispatched session. Observe meaningful `ai-session` status changes such as `waiting`, `idle`, and `failed`.
- `policy.whenBusy` applies to the target AI Session, where busy means `running` or `waiting`. Use `steer` only when the provider truly supports steering into the active turn; otherwise use `queue`, which merges events into one trigger-side pending follow-up and starts one turn after the target and user queue are idle. Queue never writes to the AI Session message queue. `skip` records a busy skip without consuming `maxRuns`.
- Keep trigger prompts idempotent and bounded with `maxRuns` or `expiresAt`; remove temporary rules with `remove_session_trigger` after handling the result.
- On each trigger, read the authoritative session, Story, files, and changes before reporting. The trigger summary or agent prose is not completion evidence; use test output, file changes, application behavior, or another observable result.
- If source authorization rejects the subscription, state the exact blocker instead of falling back to polling.

Route approval requests to the user and wait for the user's decision. Summarize dependencies across multiple sessions, and identify any integration or cross-instance result that remains unverified. If blocked, state what was completed, what is blocked, and which user decision is required.
