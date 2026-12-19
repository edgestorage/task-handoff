<template>
  <section class="instance-selection-empty" :aria-label="t('instances.detail.selectTitle')">
    <div class="instance-selection-panel">
      <div class="instance-selection-heading">
        <h1>{{ heading }}</h1>
        <p>{{ description }}</p>
      </div>

      <ScrollArea v-if="instances.length" class="instance-selection-scroll" :horizontal="false">
        <div class="instance-selection-list">
          <button
            v-for="instance in instances"
            :key="instance.id"
            type="button"
            class="instance-selection-item"
            :aria-label="t('instances.detail.openInstance', { name: instanceDisplayName(instance) })"
            @click="$emit('selectInstance', instance.id)"
          >
            <span class="instance-selection-status" :data-state="instance.connectionStatus" aria-hidden="true" />
            <span class="instance-selection-copy">
              <strong>{{ instanceDisplayName(instance) }}</strong>
              <small>
                <span>{{ connectionLabel(instance) }}</span>
                <span aria-hidden="true">·</span>
                <span>{{ nodeLabel(instance) }}</span>
              </small>
            </span>
            <ChevronRight :size="15" aria-hidden="true" />
          </button>
        </div>
      </ScrollArea>

      <div v-if="loading" class="instance-selection-loading" role="status">
        <LoaderCircle :size="14" aria-hidden="true" />
        <span>{{ t("instances.detail.loadingInstances") }}</span>
      </div>

      <div v-else-if="!instances.length && showNewInstance" class="instance-selection-actions">
        <Button size="sm" @click="$emit('newInstance')">
          <Plus :size="15" />
          <span>{{ t("instances.list.new") }}</span>
        </Button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronRight, LoaderCircle, Plus } from "@lucide/vue";
import type { InstanceBoardItem } from "../../../api/types";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { connectionStatusKeys, translateStatus } from "../../../i18n/status";

const props = withDefaults(defineProps<{
  instances: InstanceBoardItem[];
  loading: boolean;
  instanceDisplayName: (instance: InstanceBoardItem) => string;
  showNewInstance?: boolean;
}>(), {
  showNewInstance: true,
});

defineEmits<{
  selectInstance: [instanceId: string];
  newInstance: [];
}>();

const { t } = useI18n();

const heading = computed(() => props.instances.length
  ? t("instances.detail.selectTitle")
  : props.loading
    ? t("instances.detail.loadingInstancesTitle")
    : t("instances.detail.emptyTitle"));

const description = computed(() => props.instances.length
  ? t("instances.detail.selectDescription")
  : props.loading
    ? t("instances.detail.loadingInstancesDescription")
    : t("instances.detail.emptyDescription"));

function nodeLabel(instance: InstanceBoardItem) {
  return instance.node?.name || instance.nodeId;
}

function connectionLabel(instance: InstanceBoardItem) {
  return translateStatus(connectionStatusKeys, instance.connectionStatus, t);
}
</script>

<style scoped>
.instance-selection-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: clamp(24px, 7vh, 72px) 32px;
  overflow: hidden;
}

.instance-selection-panel {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: min(760px, 100%);
  max-height: 100%;
  min-height: 0;
}

.instance-selection-heading {
  display: grid;
  gap: 7px;
  justify-items: center;
  text-align: center;
}

.instance-selection-heading h1 {
  margin: 0;
  color: var(--text-strong);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
}

.instance-selection-heading p {
  max-width: 480px;
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 400;
  line-height: 1.55;
}

.instance-selection-scroll {
  min-height: 0;
  max-height: min(430px, calc(100vh - 320px));
}

.instance-selection-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 8px;
  padding: 1px 10px 1px 1px;
}

.instance-selection-item {
  display: grid;
  grid-template-columns: 9px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 58px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface-inset);
  color: var(--text-strong);
  padding: 9px 12px;
  text-align: left;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.instance-selection-item:hover,
.instance-selection-item:focus-visible {
  border-color: var(--control-plane-select-hover-border, var(--line-strong));
  background: var(--surface-hover);
  outline: none;
}

.instance-selection-item:focus-visible {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 26%, transparent);
}

.instance-selection-item > svg {
  color: var(--text-subtle);
}

.instance-selection-status {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--text-subtle);
}

.instance-selection-status[data-state="online"] {
  background: var(--status-success);
  box-shadow: 0 0 12px color-mix(in srgb, var(--status-success) 50%, transparent);
}

.instance-selection-status[data-state="offline"] {
  background: var(--status-warning);
}

.instance-selection-status[data-state="endpoint-unreachable"] {
  background: var(--status-danger);
}

.instance-selection-copy {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.instance-selection-copy strong,
.instance-selection-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.instance-selection-copy strong {
  font-size: 13px;
  font-weight: 500;
}

.instance-selection-copy small {
  display: flex;
  gap: 5px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.instance-selection-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.instance-selection-loading svg {
  flex: 0 0 auto;
  animation: instance-selection-spin 900ms linear infinite;
}

.instance-selection-actions {
  display: flex;
  justify-content: center;
}

@keyframes instance-selection-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 560px) {
  .instance-selection-empty {
    padding: 24px 16px;
  }

  .instance-selection-list {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .instance-selection-item {
    transition: none;
  }

  .instance-selection-loading svg {
    animation: none;
  }
}
</style>
