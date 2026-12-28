<script setup lang="ts">
import { shallowRef, watch, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import type { createNotificationPreferences } from "@task-handoff/control-plane-client";
import { Switch } from "../../../components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import type { useDesktopNotifications } from "./useDesktopNotifications";

export type NotificationPreferences = {
  bannersEnabled: Ref<boolean>;
  desktop?: ReturnType<typeof useDesktopNotifications>;
  personal: ReturnType<typeof createNotificationPreferences>;
  legacyNodes?: boolean;
};

const props = defineProps<NotificationPreferences & { page?: boolean }>();
const { t } = useI18n();
const state = shallowRef(props.personal?.snapshot());
watch(() => props.personal, (store, _previous, cleanup) => {
  state.value = store?.snapshot();
  if (store) cleanup(store.subscribe(() => { state.value = store.snapshot(); }));
}, { immediate: true });

function setSystemMode(mode: unknown) {
  if (props.desktop?.notifyWhenAway && (mode === "background" || mode === "away")) {
    props.desktop.notifyWhenAway.value = mode === "away";
  }
}

</script>

<template>
  <div class="notification-settings" :class="{ 'basic-settings-page': page }">
    <template v-if="state?.value">
      <div :class="{ 'group-heading': page }"><h3>{{ t('navigation.notifications.title') }}</h3></div>
      <div class="preferences" :class="{ 'group-surface': page }">
        <label class="preference">
          <span class="setting-copy">{{ t('navigation.notifications.completion') }}
            <small v-if="legacyNodes">{{ t('navigation.notifications.legacyNodes') }}</small>
            <small v-else-if="!state.value.revision">{{ t('navigation.notifications.defaultOn') }}</small>
          </span>
          <Switch :model-value="state.value.sessionCompletion" :disabled="state.busy" :aria-label="t('navigation.notifications.completion')"
            @update:model-value="personal.change('sessionCompletion', $event)" />
        </label>
        <label class="preference">{{ t('navigation.notifications.agent') }}
          <Switch :model-value="state.value.agent" :disabled="state.busy" :aria-label="t('navigation.notifications.agent')"
            @update:model-value="personal.change('agent', $event)" />
        </label>
        <p v-if="state.failed" class="error" role="alert">{{ t('navigation.notifications.preferenceFailed') }}</p>
      </div>
      <div :class="{ 'group-heading': page }"><h3>{{ t('navigation.notifications.device') }}</h3></div>
    </template>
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
    </div>
  </div>
</template>

<style scoped src="../settings/SettingsFormLayout.css"></style>
<style scoped src="../settings/NodeSetupModes.css"></style>
<style scoped>
.notification-settings { font-size: 13px; line-height: 1.5; color: var(--text-strong); }
.notification-settings:not(.basic-settings-page) .preferences { padding-block: 5px; }
.setting-copy { display: grid; gap: 2px; }
.setting-copy small { font-size: 12px; color: var(--text-muted); }
.error { color: hsl(var(--destructive)); padding: 6px 14px; }
.notification-settings:not(.basic-settings-page) h3 { padding: 10px 14px 2px; color: var(--text-muted); font-size: 12px; font-weight: 400; }
.group-surface .preference + .preference { border-top: 1px solid var(--line); }
.preference { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; min-height: 38px; padding: 6px 14px; overflow-wrap: anywhere; }
.group-surface > .preference { min-height: 46px; padding-inline: 16px; }
.system-mode { grid-template-columns: minmax(0, 1fr); gap: 6px; }
.system-mode .setup-modes { max-width: 380px; }
</style>
