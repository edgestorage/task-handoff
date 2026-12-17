import type { Project } from "@task-handoff/protocol/control-plane";

export function workspacePlan({ source, workspacePolicy }: Pick<Project, "source" | "workspacePolicy">) {
  if (workspacePolicy.mode === "local-bind" && source.type === "local-folder") {
    return { storage: "external-directory", initialization: "existing", directory: source } as const;
  }
  if (workspacePolicy.mode === "git-clone" && source.type !== "local-folder") {
    return { storage: "managed", initialization: "git", git: source } as const;
  }
  if (workspacePolicy.mode === "persistent-volume" && source.type === "local-folder") {
    return { storage: "managed", initialization: "empty" } as const;
  }
  throw Object.assign(new Error("Workspace mode and source do not agree."), { code: "CAPABILITY_UNAVAILABLE", statusCode: 409 });
}
