import type { NodeFolderPage, NodeFolderPageQuery } from "@task-handoff/protocol/control-plane";
import { computed, ref } from "vue";
import { nodePathBreadcrumbs, nodePathParent } from "../nodePath.ts";

export type FolderPageLoader = (nodeId: string, input: NodeFolderPageQuery, signal?: AbortSignal) => Promise<NodeFolderPage>;
type Folder = { name: string; path: string };
type Branch = { entries: Folder[]; version?: string; nextOffset?: number; limited: boolean };
type Row = Folder & { depth: number; expanded: boolean; loading: boolean };

export function useNodeFolderPages(load: FolderPageLoader, errorText: (cause: unknown) => string) {
  const currentPath = ref("");
  const selectedPath = ref("");
  const search = ref("");
  const loading = ref(false);
  const error = ref("");
  const back = ref<string[]>([]);
  const forward = ref<string[]>([]);
  const branches = ref(new Map<string, Branch>());
  const pending = ref(new Set<string>());
  const breadcrumbs = computed(() => nodePathBreadcrumbs(currentPath.value).map(({ label, path }) => ({ label, title: path, directoryPath: path })));
  const parent = computed(() => nodePathParent(currentPath.value));
  const rows = computed(() => {
    const result: Row[] = [];
    function visit(path: string, depth: number) {
      for (const entry of branches.value.get(path)?.entries ?? []) {
        const expanded = branches.value.has(entry.path);
        result.push({ ...entry, depth, expanded, loading: pending.value.has(entry.path) });
        if (expanded) visit(entry.path, depth + 1);
      }
    }
    visit(currentPath.value, 0);
    return result;
  });
  let nodeId = "";
  let controller = new AbortController();
  function navigationSignal() { return controller.signal; }
  let timer: ReturnType<typeof setTimeout> | undefined;

  function invalidate() {
    clearTimeout(timer);
    controller.abort();
    controller = new AbortController();
    pending.value.clear();
    branches.value.clear();
    selectedPath.value = "";
    error.value = "";
  }

  function reset(id = "") {
    invalidate();
    nodeId = id;
    currentPath.value = "";
    search.value = "";
    back.value = [];
    forward.value = [];
    loading.value = false;
  }

  function branch(page: NodeFolderPage): Branch {
    return "limited" in page ? page : { ...page, limited: false };
  }

  async function navigateTo(path: string, direction: "back" | "forward" | "open" | "refresh" = "open") {
    if (!nodeId || !path) return;
    invalidate();
    const { signal } = controller;
    if (direction !== "refresh") search.value = "";
    loading.value = true;
    try {
      const page = await load(nodeId, { path, search: search.value.trim() || undefined }, signal);
      if (signal.aborted) return;
      const previous = currentPath.value;
      if (previous && page.path !== previous) {
        if (direction === "back") {
          back.value.pop();
          forward.value.push(previous);
        } else {
          if (direction === "forward") forward.value.pop();
          else forward.value = [];
          back.value.push(previous);
        }
      }
      currentPath.value = page.path;
      selectedPath.value = page.path;
      branches.value.set(page.path, branch(page));
    } catch (cause) {
      if (!signal.aborted) error.value = errorText(cause);
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }

  function refresh() {
    return navigateTo(currentPath.value, "refresh");
  }

  function setSearch(value: string) {
    if (!currentPath.value) return;
    invalidate();
    search.value = value;
    loading.value = true;
    timer = setTimeout(refresh, 180);
  }

  function selectFolder(folder?: { path: string }) {
    if (loading.value || error.value || !branches.value.has(currentPath.value)) return;
    if (folder && !rows.value.some((row) => row.path === folder.path)) return;
    selectedPath.value = folder?.path || currentPath.value;
  }

  async function readBranch(path: string) {
    if (pending.value.has(path)) return;
    const previous = branches.value.get(path);
    if (previous && !previous.nextOffset) return;
    const { signal } = controller;
    pending.value.add(path);
    try {
      const page = branch(await load(nodeId, {
        path, offset: previous?.nextOffset, search: path === currentPath.value ? search.value.trim() || undefined : undefined,
      }, signal));
      if (signal.aborted) return;
      if (previous && (previous.version !== page.version || !page.version)) return refresh();
      if (previous) page.entries = previous.entries.concat(page.entries);
      branches.value.set(path, page);
    } catch (cause) {
      if (!signal.aborted) error.value = errorText(cause);
    } finally {
      if (!signal.aborted) pending.value.delete(path);
    }
  }

  function toggle(folder: { path: string }) {
    if (!branches.value.has(folder.path)) return readBranch(folder.path);
    branches.value.delete(folder.path);
    if (!rows.value.some((row) => row.path === selectedPath.value)) selectFolder();
  }

  return {
    currentPath, selectedPath, search, loading, error, breadcrumbs, parent, back, forward, rows, branches, pending,
    reset, navigationSignal, navigateTo, refresh, setSearch, selectFolder, toggle, readBranch,
    goUp: () => parent.value && navigateTo(parent.value),
    travel: (direction: "back" | "forward") => {
      const path = (direction === "back" ? back : forward).value.at(-1);
      if (path) return navigateTo(path, direction);
    },
  };
}
