import type { RepositoryChangeEntry as Entry, RepositoryMutationResult } from "@task-handoff/protocol/repository";
import type { RepositoryFileTreeNode } from "./RepositoryFileTree.vue";

export type ReviewGroup = "working" | "conflict" | "staged";
export const groups: ReviewGroup[] = ["conflict", "working", "staged"];
export const groupOf = (entry: Entry): ReviewGroup => entry.scope === "unstaged" || entry.scope === "untracked" ? "working" : entry.scope;
export const changeId = (entry: Entry) => `${entry.scope}:${entry.path}`;
export const versionKey = (entry: Entry) => `${changeId(entry)}\0${entry.version}`;
export function reviewFileHref(root: string, path: string, line?: number) {
  const absolute = `${root.replaceAll("\\", "/").replace(/\/+$/, "")}/${path}`;
  return absolute.split("/").map(part => encodeURIComponent(part)).join("/") + (line ? `#L${line}` : "");
}

type MutationInput = { paths: { path: string; expectedVersion: string }[]; expectedSnapshotId: string };
export async function runReviewBatch(entries: Entry[], snapshot: string, send: (input: MutationInput) => Promise<RepositoryMutationResult>, accept: (result: RepositoryMutationResult) => boolean) {
  if (!entries.length) throw new Error("Missing change paths");
  let result: RepositoryMutationResult;
  for (let start = 0; start < entries.length; start += 1000) {
    const paths = entries.slice(start, start + 1000).map(entry => ({ path: entry.path, expectedVersion: entry.version }));
    result = await send({ paths, expectedSnapshotId: snapshot });
    if (!accept(result)) return result;
    snapshot = result.snapshotId;
  }
  return result!;
}
const collator = new Intl.Collator(undefined, { numeric: true });
export function compareEntries(left: Entry, right: Entry) {
  return groups.indexOf(groupOf(left)) - groups.indexOf(groupOf(right)) || collator.compare(left.path, right.path);
}

type ReviewNode = RepositoryFileTreeNode & { entries: Entry[]; children: Map<string, ReviewNode> };
export function reviewTree(entries: Entry[], flat: boolean, collapsed: ReadonlySet<string>, activeId: () => string) {
  const roots = new Map<string, ReviewNode>();
  for (const entry of entries) {
    let branch = roots;
    const parts = entry.path.split("/");
    let path = "";
    for (let depth = 0; depth < parts.length; depth++) {
      const name = parts[depth];
      const file = depth === parts.length - 1;
      const parent = path;
      path = path ? `${path}/${name}` : name;
      if (flat && !file) continue;
      const id = file ? changeId(entry) : `dir:${groupOf(entry)}:${path}`;
      let node = branch.get(id);
      if (!node) {
        node = { id, path, name, depth: flat ? 0 : depth, kind: file ? "file" : "directory", selectable: file,
          expandable: !file, expanded: !file && !collapsed.has(id), get active() { return file && id === activeId(); },
          description: flat && parent ? parent : undefined, entries: [], children: new Map() };
        branch.set(id, node);
      }
      node.entries.push(entry);
      branch = node.children;
    }
  }
  const nodes: ReviewNode[] = [];
  const directories: string[] = [];
  function visit(branch: Map<string, ReviewNode>, visible: boolean, depth: number) {
    for (const first of [...branch.values()].sort((left, right) => Number(right.expandable) - Number(left.expandable) || collator.compare(left.name, right.name))) {
      let node = first;
      while (node.children.size === 1) {
        const child = node.children.values().next().value;
        if (!child?.expandable) break;
        node = child;
      }
      if (node !== first) node.name = node.path.slice(first.path.length - first.name.length);
      node.depth = depth;
      if (visible) nodes.push(node);
      if (node.expandable) {
        directories.push(node.id);
        visit(node.children, visible && !!node.expanded, depth + 1);
      }
    }
  }
  visit(roots, true, 0);
  return { nodes, directories };
}

export function lineSummary(entries: Entry[]) {
  let additions = 0;
  let deletions = 0;
  let known = 0;
  for (const entry of entries) {
    if (!entry.lineStats) continue;
    additions += entry.lineStats.additions;
    deletions += entry.lineStats.deletions;
    known++;
  }
  return { additions, deletions, known, partial: known < entries.length };
}
