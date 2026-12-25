import { computed, getCurrentScope, onScopeDispose, ref, watch } from "vue";
import type { NodeFolderPlace, NodeFolderTreeEntry } from "../../../api/types";
import { nodePathName } from "../nodePath.ts";
import { useNodeFolderPages, type FolderPageLoader } from "../file-manager/useNodeFolderPages.ts";
import { translateApiError } from "../../../i18n/apiError.ts";
import type { Translate } from "../../../i18n/status.ts";

type NodeFolderTreeLoader = (nodeId: string, input: { path?: string; depth?: number }) => Promise<NodeFolderTreeEntry[]>;
type NodeFolderPlacesLoader = (nodeId: string) => Promise<NodeFolderPlace[]>;
type CreateNodeFolder = (nodeId: string, input: { name: string; path: string }) => Promise<unknown>;

type UseNodeStorageFolderPickerOptions = {
  createFolder: CreateNodeFolder;
  errorText: (error: unknown) => string;
  loadFolders: NodeFolderTreeLoader;
  loadPage: FolderPageLoader;
  loadPlaces: NodeFolderPlacesLoader;
  refresh: () => Promise<void>;
  translate?: Translate;
};

export function useNodeStorageFolderPicker(options: UseNodeStorageFolderPickerOptions) {
  const translateError = (error: unknown) => options.translate
    ? translateApiError(error, options.translate, options.errorText(error))
    : options.errorText(error);
  const dialogOpen = ref(false);
  const targetNode = ref<{ id: string; name: string }>();
  const submitting = ref(false);
  const submitError = ref("");
  const places = ref<NodeFolderPlace[]>([]);
  let dialogGeneration = 0;
  const browser = useNodeFolderPages(options.loadPage, translateError);
  if (getCurrentScope()) onScopeDispose(close);
  watch(browser.selectedPath, () => { submitError.value = ""; });

  const canConfirm = computed(() => Boolean(targetNode.value && browser.selectedPath.value.trim() && !submitting.value
    && !browser.loading.value && !browser.error.value && !browser.pending.value.size));

  async function openForNode(node: { id: string; name: string }) {
    const generation = ++dialogGeneration;
    browser.reset(node.id);
    const opening = browser.navigationSignal();
    places.value = [];
    submitting.value = false;
    targetNode.value = { id: node.id, name: node.name };
    submitError.value = "";
    dialogOpen.value = true;
    browser.loading.value = true;
    try {
      let locations = await options.loadPlaces(node.id).catch(() => []);
      if (generation !== dialogGeneration) return;
      if (!locations.length) {
        const roots = await options.loadFolders(node.id, { depth: 0 });
        locations = roots.map(({ path, name }) => ({ path, name, kind: "root" as const }));
      }
      if (generation !== dialogGeneration) return;
      places.value = locations;
      const initial = locations.find((place) => place.kind === "home") ?? locations[0];
      if (initial && !opening.aborted) await browser.navigateTo(initial.path);
    } catch (cause) {
      if (!opening.aborted) browser.error.value = translateError(cause);
    } finally {
      if (!opening.aborted) browser.loading.value = false;
    }
  }

  function close() {
    dialogGeneration += 1;
    dialogOpen.value = false;
    targetNode.value = undefined;
    submitting.value = false;
    submitError.value = "";
    places.value = [];
    browser.reset();
  }

  function setOpen(open: boolean) {
    if (!open) close();
  }

  async function confirm() {
    const node = targetNode.value;
    const path = browser.selectedPath.value.trim();
    if (!node || !canConfirm.value) return false;

    const generation = dialogGeneration;
    submitting.value = true;
    submitError.value = "";
    try {
      await options.createFolder(node.id, {
        name: nodePathName(path),
        path,
      });
    } catch (error) {
      if (generation === dialogGeneration) {
        submitError.value = translateError(error);
        submitting.value = false;
      }
      return false;
    }
    if (generation !== dialogGeneration) return false;
    close();
    await options.refresh().catch(() => undefined);
    return true;
  }

  return {
    ...browser,
    refresh: () => browser.currentPath.value ? browser.refresh() : targetNode.value && openForNode(targetNode.value),
    canConfirm,
    close,
    confirm,
    dialogOpen,
    openForNode,
    places,
    setOpen,
    submitError,
    submitting,
    targetNode,
  };
}
