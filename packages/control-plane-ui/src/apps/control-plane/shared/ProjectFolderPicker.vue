<template>
  <NodeStorageFolderPickerDialog :picker="picker" :choose-only="chooseOnly" @confirm="confirm" @cancel="setOpen(false)" />
</template>

<script setup lang="ts">
import { watch } from "vue";
import { useI18n } from "vue-i18n";
import { createNodeLocalFolder, listNodeFolderPage, listNodeFolderPlaces, listNodeFolderTree, listNodeLocalFolders } from "../../../api/queries";
import type { NodeLocalFolder } from "../../../api/types";
import NodeStorageFolderPickerDialog from "../settings/NodeStorageFolderPickerDialog.vue";
import { useNodeStorageFolderPicker } from "../settings/useNodeStorageFolderPicker";
import { translateApiError } from "../../../i18n/apiError";
import { createOrReuseNodeLocalFolder } from "./nodeLocalFolderConflict";

const props = defineProps<{
  folders?: NodeLocalFolder[];
  chooseOnly?: boolean;
  nodeId: string;
  nodeName: string;
  open: boolean;
}>();

const emit = defineEmits<{
  created: [folder: NodeLocalFolder];
  selected: [path: string];
  "update:open": [open: boolean];
}>();
const { t } = useI18n();

const picker = useNodeStorageFolderPicker({
  createFolder: async (nodeId, input) => {
    if (props.chooseOnly) {
      emit("selected", input.path);
      return;
    }
    const folder = await createOrReuseNodeLocalFolder({
      createFolder: () => createNodeLocalFolder(nodeId, input),
      knownFolders: props.folders || [],
      loadFolders: listNodeLocalFolders,
      nodeId,
      path: input.path,
    });
    if (props.open && nodeId === props.nodeId) emit("created", folder);
    return folder;
  },
  errorText: (error) => translateApiError(error, t),
  loadFolders: listNodeFolderTree,
  loadPage: listNodeFolderPage,
  loadPlaces: listNodeFolderPlaces,
  refresh: async () => undefined,
});

watch(
  () => [props.open, props.nodeId, props.nodeName] as const,
  ([open, nodeId, nodeName]) => {
    if (open) {
      void picker.openForNode({ id: nodeId, name: nodeName });
      return;
    }
    picker.setOpen(false);
  },
  { immediate: true },
);

function setOpen(open: boolean) {
  if (!open) picker.setOpen(false);
  emit("update:open", open);
}

async function confirm() {
  if (await picker.confirm()) {
    emit("update:open", false);
  }
}
</script>
