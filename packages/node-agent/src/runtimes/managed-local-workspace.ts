import path from "node:path";
import type { NodeAgentStorePaths } from "../persistence/paths.ts";

export function managedLocalWorkspacePath(paths: NodeAgentStorePaths, instanceId: string) {
  return path.resolve(paths.dataDir, "workspaces", Buffer.from(instanceId).toString("hex"));
}
