import { relativeNodePathSegments, selectableLocalFolders } from "@task-handoff/control-plane-client";
import { isManagedWorkspace } from "@task-handoff/protocol/control-plane";
import type { InstanceBoardItem, NodeLocalFolder } from "../../../api/types";
import { nodeLocalFolderDisplayName } from "../nodePath.ts";

export { partitionInstanceCwdFolders } from "@task-handoff/control-plane-client";

export function selectableInstanceCwdFolders(instance: InstanceBoardItem, folders: NodeLocalFolder[]) {
  if (isManagedWorkspace(instance)) return [];
  const localRuntime = instance.runtime?.type === "local" || instance.runtime?.kind === "local";
  const source = instance.source;
  return selectableLocalFolders(folders, localRuntime, source.type === "local-folder" ? source.path : undefined);
}

export function filterInstanceCwdFolders<T extends { name?: string; path: string; localizedNames?: Record<string, string> }>(
  folders: T[],
  query: string,
  locale?: string,
) {
  const normalizedQuery = query.trim().toLowerCase();
  return folders.filter((folder) => !normalizedQuery
    || `${nodeLocalFolderDisplayName(folder, locale)} ${folder.name || ""} ${Object.values(folder.localizedNames || {}).join(" ")} ${folder.path}`
      .toLowerCase()
      .includes(normalizedQuery));
}

export function findInstanceCwdFolderByPath<T extends { path: string }>(folders: T[], path: string) {
  const selectedPath = path.trim();
  if (!selectedPath) return undefined;
  return folders.find((folder) => relativeNodePathSegments(folder.path.trim(), selectedPath)?.length === 0);
}
