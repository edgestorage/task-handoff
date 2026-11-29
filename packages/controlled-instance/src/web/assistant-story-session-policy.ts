import path from "node:path";
import type { AssistantStoryExecutionPolicy } from "@task-handoff/protocol/assistant-stories";

type AssistantStorySessionBody = {
  storyId?: string;
  cwd: { path: string };
  cwdFolderId?: string;
  gitSelection?: unknown;
  workspaceSelection?: unknown;
};

type AssistantStorySessionAssociation = {
  cwd?: string;
  cwdFolderId?: string;
};

export function applyAssistantStorySessionBinding<T extends AssistantStorySessionBody>(
  body: T,
  policy: AssistantStoryExecutionPolicy,
): T {
  if (!policy.assistant) return body;
  if (body.gitSelection || body.workspaceSelection) {
    throw assistantStorySessionError(
      "ASSISTANT_STORY_WORKTREE_UNSUPPORTED",
      "Assistant AI Sessions cannot select a worktree workspace.",
      409,
    );
  }
  if (body.cwdFolderId && body.cwdFolderId !== policy.cwdFolderId) {
    throw assistantStorySessionError(
      "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT",
      "AI Session working folder does not match the assistant binding.",
      409,
    );
  }
  if (path.resolve(body.cwd.path) !== path.resolve(policy.runtimeCwd)) {
    throw assistantStorySessionError(
      "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT",
      "AI Session working directory does not match the assistant binding.",
      409,
    );
  }
  return {
    ...body,
    cwd: { ...body.cwd, path: policy.runtimeCwd },
    cwdFolderId: policy.cwdFolderId,
    gitSelection: undefined,
    workspaceSelection: undefined,
  };
}

export function assertAssistantStorySessionAssociation(
  session: AssistantStorySessionAssociation,
  policy: AssistantStoryExecutionPolicy,
) {
  if (!policy.assistant) return;
  if (session.cwdFolderId !== policy.cwdFolderId) {
    throw assistantStorySessionError(
      "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT",
      "AI Session working folder does not match the assistant binding.",
      409,
    );
  }
  if (!session.cwd || path.resolve(session.cwd) !== path.resolve(policy.runtimeCwd)) {
    throw assistantStorySessionError(
      "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT",
      "AI Session working directory does not match the assistant binding.",
      409,
    );
  }
}

export function assistantStoryPolicyUnavailableError(cause: unknown) {
  return Object.assign(new Error("Assistant workspace policy could not be resolved."), {
    code: "ASSISTANT_STORY_POLICY_UNAVAILABLE",
    statusCode: 503,
    cause,
  });
}

function assistantStorySessionError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}
