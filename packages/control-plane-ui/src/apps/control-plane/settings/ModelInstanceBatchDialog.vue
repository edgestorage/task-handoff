<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { LoaderCircle, Search } from "@lucide/vue";
import type { InstanceBoardItem, ModelConfig } from "../../../api/types";
import { fetchControlledInstance, updateControlledInstance } from "../../../api/queries";
import { invalidateControlPlaneDomains } from "../../../api/queryInvalidation";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { translateApiError } from "../../../i18n/apiError";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { applyModelBatch, planModelChange, type ModelBatchAction } from "./modelInstanceBatch";

const props = defineProps<{
  action: ModelBatchAction;
  models: ModelConfig[];
  instances: InstanceBoardItem[];
  nodeName: (nodeId: string) => string;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();
const { t } = useI18n();
const client = useQueryClient();
const query = ref("");
const selected = ref(new Set<string>());
const failed = ref(new Map<string, string>());
const busy = ref(false);
const done = ref(0);
const total = ref(0);
const controller = new AbortController();
onBeforeUnmount(() => controller.abort());

const rows = computed(() => props.instances.flatMap((instance) => {
  if (!instance.config.codexConfigEnabled || !instance.modelSelection) return [];
  const { changes } = planModelChange(instance, props.models, props.action);
  return changes.length ? [{ instance, changes, node: props.nodeName(instance.nodeId) }] : [];
}));
const visible = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return rows.value.filter(({ instance, node }) => [instance.name, instance.id, node, instance.nodeId]
    .some((value) => value.toLocaleLowerCase().includes(term)));
});
const targets = computed(() => rows.value.filter(({ instance }) => selected.value.has(instance.id)));
const allVisible = computed(() => {
  const count = visible.value.filter(({ instance }) => selected.value.has(instance.id)).length;
  return count === 0 ? false : count === visible.value.length ? true : "indeterminate";
});
function toggle(id: string, checked: boolean) {
  if (checked) selected.value.add(id);
  else selected.value.delete(id);
}
function toggleVisible(checked: boolean) {
  for (const { instance } of visible.value) toggle(instance.id, checked);
}
async function save() {
  if (busy.value || !targets.value.length) return;
  busy.value = true;
  total.value = targets.value.length;
  done.value = 0;
  failed.value.clear();
  try {
    const failures = await applyModelBatch(targets.value, props.action, {
      read: fetchControlledInstance, update: updateControlledInstance, signal: controller.signal,
      unavailable: t("settings.modelRegistry.batchUnavailable"), progress: (count) => { done.value = count; },
    });
    await invalidateControlPlaneDomains(client, ["instances", "models"]);
    if (controller.signal.aborted) return;
    if (!failures.size) {
      showControlPlaneToast(t("settings.modelRegistry.batchSuccess", { count: total.value }), "success");
      emit("saved");
      return;
    }
    query.value = "";
    selected.value = new Set(failures.keys());
    for (const [id, error] of failures) failed.value.set(id, translateApiError(error, t));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value && !busy) emit('close'); }">
    <DialogContent class="model-instance-batch-dialog w-[calc(100%-24px)] max-w-xl gap-3 overflow-hidden" :aria-busy="busy">
      <DialogHeader>
        <DialogTitle>{{ t(action === 'add' ? 'settings.modelRegistry.addToInstances' : 'settings.modelRegistry.removeFromInstances') }}</DialogTitle>
        <DialogDescription>{{ t(action === 'add' ? 'settings.modelRegistry.batchAddHint' : 'settings.modelRegistry.batchRemoveHint', { count: models.length }) }}</DialogDescription>
      </DialogHeader>
      <div class="batch-tools">
        <div class="batch-search">
          <Search :size="15" aria-hidden="true" />
          <ControlPlaneInput v-model="query" :disabled="busy" :placeholder="t('settings.modelRegistry.batchSearch')" :aria-label="t('settings.modelRegistry.batchSearch')" />
        </div>
        <label class="batch-select"><Checkbox :model-value="allVisible" :disabled="busy || !visible.length" @update:model-value="toggleVisible($event === true)" />{{ t('settings.modelRegistry.selectVisible') }}</label>
      </div>
      <ScrollArea class="batch-scroll" :horizontal="false">
        <p v-if="!visible.length" class="batch-empty" role="status">{{ t(rows.length ? 'settings.modelRegistry.batchNoMatches' : 'settings.modelRegistry.batchEmpty') }}</p>
        <label v-for="{ instance, node, changes } in visible" :key="instance.id" class="batch-row">
          <Checkbox :model-value="selected.has(instance.id)" :disabled="busy" @update:model-value="toggle(instance.id, $event === true)" />
          <span class="batch-copy">
            <span><strong>{{ instance.name }}</strong> · {{ node }}</span>
            <span>{{ changes.map(model => model.name).join(', ') }}</span>
            <span v-if="failed.has(instance.id)" class="batch-error">{{ failed.get(instance.id) }}</span>
          </span>
        </label>
      </ScrollArea>
      <DialogFooter class="batch-footer">
        <span v-if="failed.size" role="alert" class="batch-error">{{ t('settings.modelRegistry.batchFailed', { failed: failed.size, total }) }}</span>
        <Button variant="outline" size="sm" :disabled="busy" @click="emit('close')">{{ t('common.actions.cancel') }}</Button>
        <Button size="sm" :variant="action === 'remove' ? 'destructive' : 'default'" :disabled="busy || !targets.length" @click="save">
          <LoaderCircle v-if="busy" class="animate-spin" aria-hidden="true" />
          {{ busy ? `${done} / ${total}` : t(action === 'add' ? 'settings.modelRegistry.batchAdd' : 'settings.modelRegistry.batchRemove', { count: targets.length }) }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global(.model-instance-batch-dialog) { grid-template-rows: auto auto minmax(0, 1fr) auto; height: 540px; }
.batch-tools, .batch-select, .batch-row { display: flex; align-items: center; gap: 10px; font-size: 13px; }
.batch-search { position: relative; flex: 1; min-width: 0; }
.batch-search > svg { position: absolute; top: 50%; transform: translateY(-50%); left: 10px; color: var(--text-muted); pointer-events: none; }
.batch-search :deep(input) { padding-left: 32px; }
.batch-scroll { min-height: 0; border: 1px solid var(--line); border-radius: 8px; }
.batch-scroll :deep([data-task-handoff-scroll-viewport] > div) { width: 100%; table-layout: fixed; }
.batch-row { min-width: 0; padding: 9px 14px; }
.batch-row + .batch-row { border-top: 1px solid var(--line); }
.batch-row:hover { background: var(--surface-hover); }
.batch-copy { display: grid; gap: 3px; min-width: 0; overflow-wrap: anywhere; color: var(--text-muted); font-size: 12px; }
.batch-copy strong { font-weight: 500; color: var(--text-strong); font-size: 13px; }
.batch-empty { padding: 24px 12px; text-align: center; color: var(--text-muted); font-size: 13px; }
.batch-footer { align-items: center; flex-wrap: wrap; gap: 8px; }
.batch-error { margin-right: auto; font-size: 12px; color: var(--status-danger); }
@media (max-width: 639px) {
  .batch-footer { flex-direction: row; justify-content: flex-end; }
  .batch-footer .batch-error { flex-basis: 100%; }
}
</style>
