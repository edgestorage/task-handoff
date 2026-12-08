import fs from "node:fs";
import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import { RuntimePathError, resolveRuntimePath } from "./runtime-path-policy.ts";

export function agentToolError(code: string, message: string, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

export function sessionWorkingDirectory(session: AiSessionStatus) {
  if (!session.cwd) throw agentToolError("AI_SESSION_WORKSPACE_REQUIRED", "AI Session has no workspace.", 409);
  try {
    const root = fs.realpathSync(session.cwd);
    if (!fs.lstatSync(root).isDirectory()) throw new Error("not a directory");
    return root;
  } catch {
    throw agentToolError("AI_SESSION_WORKSPACE_INVALID", "AI Session workspace is not a directory.", 409);
  }
}

export function workspaceRoot(session: AiSessionStatus) {
  return sessionWorkingDirectory(session);
}

/**
 * Resolve a product tool runtime path. Relative paths are anchored at the
 * session cwd; the instance file access scope, when restricted, is enforced by
 * the shared runtime path policy. Workspace containment is intentionally not a
 * product boundary.
 */
export function requireWithinWorkspace(session: AiSessionStatus, candidate: string, mustExist = false) {
  let target: string;
  try {
    target = resolveRuntimePath(candidate, { base: sessionWorkingDirectory(session), mustExist });
  } catch (error) {
    if (error instanceof RuntimePathError) {
      const code = error.code === "RUNTIME_PATH_SCOPE_DENIED" ? "STORY_RUNTIME_PATH_OUTSIDE_SCOPE" : error.code === "RUNTIME_PATH_NOT_FOUND" ? "STORY_RUNTIME_PATH_NOT_FOUND" : error.code;
      throw agentToolError(code, error.message, error.statusCode);
    }
    throw error;
  }
  return target;
}

export function requireThMiniAppWorkspacePath(session: AiSessionStatus, candidate: string) {
  return requireWithinWorkspace(session, candidate, true);
}
