import { isManagedWorkspace } from "@task-handoff/protocol/control-plane";
import type { InstanceBoardItem, NodeLocalFolder } from "../../../api/types";
import { isSameOrChildNodePath, nodeLocalFolderDisplayName, relativeNodePathSegments } from "../nodePath.ts";

export function selectableInstanceCwdFolders(instance: InstanceBoardItem, folders: NodeLocalFolder[]) {
  if (isManagedWorkspace(instance)) return [];
  const uniqueFolders = [...new Map(folders.map((folder) => [folder.id, folder])).values()];
  const localRuntime = instance.runtime?.type === "local" || instance.runtime?.kind === "local";
  if (localRuntime) return uniqueFolders;
  const source = instance.source;
  if (source.type !== "local-folder") return [];
  return uniqueFolders.filter((folder) => isSameOrChildNodePath(folder.path, source.path));
}

export function partitionInstanceCwdFolders<T extends { id: string; origin?: "user" | "builtin" }>(
  folders: T[],
  pinnedIds: readonly string[] = [],
) {
  const pinnedById = new Map<string, T | undefined>(pinnedIds.map((id) => [id, undefined]));
  const builtin: T[] = [];
  const user: T[] = [];
  for (const folder of folders) {
    if (pinnedById.has(folder.id)) pinnedById.set(folder.id, folder);
    else (folder.origin === "builtin" ? builtin : user).push(folder);
  }
  return { pinned: [...pinnedById.values()].filter((folder) => folder !== undefined), builtin, user };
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
