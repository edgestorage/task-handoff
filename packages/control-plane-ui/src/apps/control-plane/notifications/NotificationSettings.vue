<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, watch, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import type { NotificationPolicy as Policy } from "@task-handoff/protocol/node-notifications";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { Switch } from "../../../components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import NotificationPolicy from "./NotificationPolicy.vue";
import type { useDesktopNotifications } from "./useDesktopNotifications";

export type NotificationPreferences = {
  bannersEnabled: Ref<boolean>;
  desktop?: ReturnType<typeof useDesktopNotifications>;
  nodes: { id: string; name: string; supportsCompletion?: boolean }[];
  policyVersions: Record<string, number>;
};

type PolicyState = {
  policy?: Policy;
  controller?: AbortController;
  error?: "updateFailed" | "policyFailed";
};

const props = defineProps<NotificationPreferences & { page?: boolean }>();
const { t } = useI18n();
const states = reactive(new Map<string, PolicyState>());
const completionNodes = computed(() => props.nodes.filter(node => node.supportsCompletion && states.get(node.id)?.policy?.sessionCompletion !== undefined));
const enabledCount = computed(() => completionNodes.value.filter(node => states.get(node.id)?.policy?.sessionCompletion).length);
const completionBusy = computed(() => props.nodes.some(node => node.supportsCompletion && states.get(node.id)?.controller));

async function request(nodeId: string, change?: Partial<Pick<Policy, "enabled" | "sessionCompletion">>) {
  const state = states.get(nodeId);
  if (!state) return;
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  state.error = undefined;
  const { signal } = controller;
  const api = sharedControlPlaneClient.nodeAdmin;
  try {
    if (change && state.policy) {
      try {
        const result = await api.updateNotificationPolicy(nodeId, { enabled: state.policy.enabled, ...change, expectedRevision: state.policy.revision });
        if (!signal.aborted) state.policy = result;
        return;
      } catch {
        if (signal.aborted) return;
        state.error = "updateFailed";
      }
    }
    const result = await api.getNotificationPolicy(nodeId, signal);
    if (!signal.aborted) state.policy = result;
  } catch {
    if (signal.aborted) return;
    state.policy = undefined;
    state.error = "policyFailed";
  } finally {
    if (!signal.aborted) state.controller = undefined;
  }
}

function setCompletion(sessionCompletion: boolean) {
  if (completionBusy.value) return;
  for (const { id } of completionNodes.value) {
    if (states.get(id)?.policy?.sessionCompletion !== sessionCompletion) void request(id, { sessionCompletion });
  }
}

function setSystemMode(mode: unknown) {
  if (props.desktop?.notifyWhenAway && (mode === "background" || mode === "away")) {
    props.desktop.notifyWhenAway.value = mode === "away";
  }
}

watch(() => new Map(props.nodes.map(node => [node.id, {
  supportsCompletion: node.supportsCompletion, revision: props.policyVersions[node.id],
}])), (nodes, previous) => {
  for (const [id, state] of states) {
    if (nodes.has(id)) continue;
    state.controller?.abort();
    states.delete(id);
  }
  for (const [id, { supportsCompletion, revision }] of nodes) {
    const prior = previous?.get(id);
    if (!states.has(id)) states.set(id, {});
    if (!prior || prior.supportsCompletion !== supportsCompletion || (prior.revision !== revision
      && (revision === undefined || revision > (states.get(id)?.policy?.revision ?? -1)))) void request(id);
  }
}, { immediate: true });
onBeforeUnmount(() => states.forEach(state => state.controller?.abort()));
</script>

<template>
  <div class="notification-settings" :class="{ 'basic-settings-page': page }">
    <div class="preferences" :class="{ 'group-surface': page }">
      <label class="preference">{{ t('navigation.notifications.banners') }}
        <Switch v-model="bannersEnabled.value" :aria-label="t('navigation.notifications.banners')" />
      </label>
      <label v-if="desktop" class="preference">{{ t('navigation.notifications.system') }}
        <Switch v-model="desktop.enabled.value" :aria-label="t('navigation.notifications.system')" />
      </label>
      <div v-if="desktop?.notifyWhenAway" class="preference system-mode">
        <span>{{ t('navigation.notifications.systemMode') }}</span>
        <ToggleGroup type="single" class="setup-modes" :disabled="!desktop.enabled.value"
          :aria-label="t('navigation.notifications.systemMode')" :model-value="desktop.notifyWhenAway.value ? 'away' : 'background'"
          @update:model-value="setSystemMode">
          <ToggleGroupItem value="background">{{ t('navigation.notifications.backgroundOnly') }}</ToggleGroupItem>
          <ToggleGroupItem value="away">{{ t('navigation.notifications.whenAway') }}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <label v-if="desktop" class="preference">{{ t('navigation.notifications.preview') }}
        <Switch v-model="desktop.preview.value" :disabled="!desktop.enabled.value" :aria-label="t('navigation.notifications.preview')" />
      </label>
      <label v-if="completionNodes.length" class="preference">
        <span class="setting-copy">{{ t('navigation.notifications.completion') }}
          <small v-if="enabledCount && enabledCount < completionNodes.length">{{ t('navigation.notifications.completionPartial') }}</small>
        </span>
        <Switch :model-value="enabledCount === completionNodes.length" :disabled="completionBusy"
          :aria-label="t('navigation.notifications.completion')" @update:model-value="setCompletion" />
      </label>
    </div>
    <section v-if="nodes.length" :class="{ 'settings-group': page }">
      <div :class="{ 'group-heading': page }"><h3>{{ t('navigation.notifications.nodes') }}</h3></div>
      <ul :class="{ 'group-surface': page }">
        <NotificationPolicy v-for="node in nodes" :key="node.id" :node="node" :policy="states.get(node.id)?.policy"
          :busy="Boolean(states.get(node.id)?.controller)" :error="states.get(node.id)?.error"
          @retry="request(node.id)" @update-enabled="request(node.id, { enabled: $event })" />
      </ul>
    </section>
  </div>
</template>

<style scoped src="../settings/SettingsFormLayout.css"></style>
<style scoped src="../settings/NodeSetupModes.css"></style>
<style scoped>
.notification-settings { font-size: 13px; line-height: 1.5; color: var(--text-strong); }
.notification-settings:not(.basic-settings-page) .preferences { padding-block: 5px; }
.notification-settings:not(.basic-settings-page) section { border-top: 1px solid var(--line); padding-bottom: 5px; }
.notification-settings:not(.basic-settings-page) h3 { padding: 10px 14px 2px; color: var(--text-muted); font-size: 12px; font-weight: 400; }
.group-surface .preference + .preference, .group-surface .policy + .policy { border-top: 1px solid var(--line); }
.preference, .policy { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; min-height: 38px; padding: 6px 14px; overflow-wrap: anywhere; }
.group-surface > :is(.preference, .policy) { min-height: 46px; padding-inline: 16px; }
.system-mode { grid-template-columns: minmax(0, 1fr); gap: 6px; }
.system-mode .setup-modes { max-width: 380px; }
</style>
