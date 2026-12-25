export function isWindowsNodePath(value: string) {
  return /^[a-z]:[\\/]/i.test(value) || /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(value);
}

type ComparableNodePath = {
  root: string;
  segments: string[];
  comparisonSegments: string[];
};

function comparableNodePath(value: string, windows: boolean): ComparableNodePath | undefined {
  const windowsSlashes = windows ? value.replace(/\\/g, "/") : "";
  const normalized = windows
    ? windowsSlashes.startsWith("//")
      ? `//${windowsSlashes.slice(2).replace(/\/+/g, "/")}`
      : windowsSlashes.replace(/\/+/g, "/")
    : value.replace(/\/+/g, "/");
  let root = "/";
  let remainder = normalized;

  if (windows) {
    const drive = normalized.match(/^([a-z]):\/(.*)$/i);
    const unc = normalized.match(/^\/\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
    if (drive) {
      root = `${drive[1].toLowerCase()}:/`;
      remainder = drive[2];
    } else if (unc) {
      root = `//${unc[1].toLowerCase()}/${unc[2].toLowerCase()}`;
      remainder = unc[3] || "";
    } else {
      return undefined;
    }
  } else if (normalized.startsWith("/")) {
    remainder = normalized.slice(1);
  } else {
    return undefined;
  }

  const segments: string[] = [];
  for (const rawSegment of remainder.split("/")) {
    const segment = rawSegment;
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return {
    root,
    segments,
    comparisonSegments: windows ? segments.map((segment) => segment.toLowerCase()) : segments,
  };
}

export function isSameOrChildNodePath(candidate: string, root: string) {
  return relativeNodePathSegments(root, candidate) !== undefined;
}

export function relativeNodePathSegments(root: string, candidate: string) {
  const rootIsWindows = isWindowsNodePath(root);
  if (rootIsWindows !== isWindowsNodePath(candidate)) {
    return undefined;
  }
  const normalizedRoot = comparableNodePath(root, rootIsWindows);
  const normalizedCandidate = comparableNodePath(candidate, rootIsWindows);
  if (!normalizedRoot || !normalizedCandidate || normalizedCandidate.root !== normalizedRoot.root) {
    return undefined;
  }
  if (!normalizedRoot.comparisonSegments.every((segment, index) => normalizedCandidate.comparisonSegments[index] === segment)) {
    return undefined;
  }
  return normalizedCandidate.segments.slice(normalizedRoot.segments.length);
}

export function selectableLocalFolders<T extends { id: string; path: string }>(
  folders: readonly T[],
  localRuntime: boolean,
  sourcePath?: string,
) {
  const uniqueFolders = [...new Map(folders.map((folder) => [folder.id, folder])).values()];
  if (localRuntime) return uniqueFolders;
  return sourcePath ? uniqueFolders.filter((folder) => isSameOrChildNodePath(folder.path, sourcePath)) : [];
}

export function partitionInstanceCwdFolders<T extends { id: string; origin?: "user" | "builtin" }>(
  folders: readonly T[],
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
