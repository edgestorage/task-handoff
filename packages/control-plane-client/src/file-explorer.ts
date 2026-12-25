import type { RuntimeFileDirectoryEntry } from "@task-handoff/protocol/runtime-files";
import type { RepositoryChangeEntry } from "@task-handoff/protocol/repository";

export type ExplorerView = {
  sort: "name" | "type" | "size";
  foldersFirst: boolean;
  showHidden: boolean;
  showSize: boolean;
  showGit: boolean;
  compact: boolean;
};

export function defaultExplorerView(): ExplorerView {
  return { sort: "name", foldersFirst: true, showHidden: true, showSize: true, showGit: true, compact: true };
}

export const statusLetters = { added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C", "type-changed": "T", unmerged: "!", untracked: "U" };
export type ExplorerChange = Pick<RepositoryChangeEntry, "status" | "scope"> & { symbol: string };

export function explorerChanges(root: string, entries: RepositoryChangeEntry[]) {
  const index = new Map<string, ExplorerChange[]>();
  const prefix = root.replaceAll("\\", "/").replace(/\/+$/, "");
  function markAncestors(relative: string, change: ExplorerChange) {
    let parent = relative.lastIndexOf("/");
    while (parent > 0) {
      const key = `${prefix}/${relative.slice(0, parent)}`;
      const previous = index.get(key)?.[0];
      if (previous && (previous.scope === "conflict" || change.scope !== "conflict")) break;
      index.set(key, [{ ...change, symbol: "●" }]);
      parent = relative.lastIndexOf("/", parent - 1);
    }
  }
  for (const { path, oldPath, scope, status } of entries) {
    const change = { scope, status, symbol: scope === "conflict" ? "!" : statusLetters[status] };
    const key = `${prefix}/${path}`;
    const previous = index.get(key) || [];
    if (scope === "staged" || scope === "conflict") previous.unshift(change);
    else previous.push(change);
    index.set(key, previous);
    markAncestors(path, change);
    if (oldPath && status === "renamed") markAncestors(oldPath, change);
  }
  return index;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function fileType(entry: RuntimeFileDirectoryEntry) {
  if (entry.kind !== "file") return entry.kind;
  const dot = entry.name.lastIndexOf(".");
  return dot > 0 ? entry.name.slice(dot + 1) : "";
}

export function visibleEntries(entries: RuntimeFileDirectoryEntry[], view: ExplorerView) {
  return entries.filter((entry) => view.showHidden || !entry.name.startsWith(".")).sort((left, right) => {
    const group = view.foldersFirst ? Number(right.kind === "directory") - Number(left.kind === "directory") : 0;
    const hidden = Number(left.name.startsWith(".")) - Number(right.name.startsWith("."));
    if (group || hidden) return group || hidden;
    if (view.sort === "size" && left.size !== right.size) return (right.size ?? -1) - (left.size ?? -1);
    const type = view.sort === "type" ? names.compare(fileType(left), fileType(right)) : 0;
    return type || names.compare(left.name, right.name) || left.name.localeCompare(right.name);
  });
}

export function relativeExplorerPath(root: string, path: string) {
  const prefix = `${root.replaceAll("\\", "/").replace(/\/+$/, "")}/`;
  const normalized = path.replaceAll("\\", "/");
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : undefined;
}
