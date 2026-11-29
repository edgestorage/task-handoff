import fs from "node:fs";
import path from "node:path";
import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";

export function agentToolError(code: string, message: string, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

export function workspaceRoot(session: AiSessionStatus) {
  if (!session.cwd) throw agentToolError("AI_SESSION_WORKSPACE_REQUIRED", "AI Session has no workspace.", 409);
  const root = fs.realpathSync(session.cwd);
  if (!fs.lstatSync(root).isDirectory()) throw agentToolError("AI_SESSION_WORKSPACE_INVALID", "AI Session workspace is not a directory.", 409);
  return root;
}

export function requireWithinWorkspace(session: AiSessionStatus, candidate: string, mustExist = false) {
  const root = workspaceRoot(session);
  const lexicalTarget = path.resolve(candidate);
  let existing = lexicalTarget;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const canonicalBase = fs.realpathSync(existing);
  const target = mustExist ? fs.realpathSync(lexicalTarget) : path.resolve(canonicalBase, path.relative(existing, lexicalTarget));
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw agentToolError("STORY_RUNTIME_PATH_OUTSIDE_WORKSPACE", "Story runtime path is outside the AI Session workspace.", 403);
  }
  if (fs.existsSync(lexicalTarget) && fs.lstatSync(lexicalTarget).isSymbolicLink()) {
    throw agentToolError("STORY_RUNTIME_PATH_SYMLINK", "Story runtime path must not be a symbolic link.", 403);
  }
  return target;
}

export function requireThMiniAppWorkspacePath(session: AiSessionStatus, candidate: string) {
  const resolved = path.isAbsolute(candidate) ? candidate : path.resolve(workspaceRoot(session), candidate);
  return requireWithinWorkspace(session, resolved, true);
}
