import fs from "node:fs";
import path from "node:path";
import { requireBrowsableFolderPath } from "./folders.ts";

export const DEFAULT_ASSISTANT_DIRECTORY_NAME = "th-assistant";
export const ASSISTANT_WORKSPACE_OVERRIDE_ENV = "TASK_HANDOFF_ASSISTANT_WORKSPACE_DIR";

/**
 * The assistant workspace sits beside the Node Agent data directory, not inside
 * the default instance's th-workspace source. With the default data directory it
 * resolves to ~/.config/task-handoff/th-assistant.
 */
export function resolveAssistantWorkspacePath(dataDir: string, override?: string) {
  const configured = override?.trim() || process.env[ASSISTANT_WORKSPACE_OVERRIDE_ENV]?.trim();
  return path.resolve(configured || path.join(path.dirname(path.resolve(dataDir)), DEFAULT_ASSISTANT_DIRECTORY_NAME));
}

export function prepareAssistantWorkspace(workspacePath: string) {
  const resolvedPath = path.resolve(workspacePath);
  if (!fs.existsSync(resolvedPath)) {
    fs.mkdirSync(resolvedPath, { recursive: true, mode: 0o700 });
    fs.chmodSync(resolvedPath, 0o700);
  }
  const browsablePath = requireBrowsableFolderPath(resolvedPath);
  try {
    fs.accessSync(browsablePath, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    throw Object.assign(new Error(`Assistant workspace ${browsablePath} is not writable.`), {
      code: "ASSISTANT_WORKSPACE_UNWRITABLE",
      statusCode: 403,
    });
  }
  return browsablePath;
}
