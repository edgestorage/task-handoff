import { WORKSPACE_GIT_ENV } from "@task-handoff/protocol/workspace-git";

function serialize(instanceId: unknown, source: Record<string, unknown>, subdirectory: unknown) {
  if (typeof instanceId !== "string" || !instanceId || typeof subdirectory !== "string") throw new Error("Invalid workspace identity.");
  const entries = Object.values(WORKSPACE_GIT_ENV).map((key) => {
    const value = source[key] ?? "";
    if (typeof value !== "string") throw new Error("Invalid workspace source.");
    return [key, value];
  });
  return JSON.stringify({ instanceId, source: Object.fromEntries(entries), subdirectory });
}

export function kubernetesWorkspaceIdentity(env: NodeJS.ProcessEnv) {
  return serialize(env.TASK_HANDOFF_STORAGE_OWNER_ID ?? env.TASK_HANDOFF_INSTANCE_ID, env, env.TASK_HANDOFF_WORKSPACE_SUBDIRECTORY ?? "");
}

/** Read old markers structurally: process environment order is not identity. */
export function matchesKubernetesWorkspaceIdentity(marker: string, expected: string) {
  try {
    const value = JSON.parse(marker);
    if (!value || !value.source || typeof value.source !== "object" || Array.isArray(value.source)) return false;
    return serialize(value.instanceId, value.source, value.subdirectory ?? "") === expected;
  } catch { return false; }
}
