<template>
  <header class="control-plane-topbar simple-window-titlebar">
    <div class="topbar-left simple-window-titlebar-left">
      <div
        v-if="showCustomWindowControls"
        class="desktop-window-controls"
        :aria-label="t('navigation.windowControls')"
      >
        <button type="button" class="window-control close" :aria-label="t('common.actions.close')" :title="t('common.actions.close')" @click.stop="$emit('windowAction', 'close')">
          <X :size="11" />
        </button>
      </div>
      <div
        v-else-if="showNativeWindowControlSpace"
        class="desktop-window-controls native-window-control-space macos-native-window-control-space"
        aria-hidden="true"
      />

      <slot name="context" />

      <span class="simple-window-titlebar-divider" aria-hidden="true" />
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="simple-window-view-switcher"
            :data-active-view="currentView"
            :aria-label="t('navigation.workbenchView')"
            :title="currentOption?.label || ''"
            @dblclick.stop
          >
            <component :is="currentOption?.icon" :size="14" aria-hidden="true" />
            <span>{{ currentOption?.label }}</span>
            <ChevronDown :size="14" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent class="simple-window-view-menu" align="start" :collision-padding="12" :side-offset="8">
          <DropdownMenuItem
            v-for="option in views"
            :key="option.value"
            class="simple-window-view-menu-item"
            :class="{ selected: option.value === currentView }"
            :aria-current="option.value === currentView ? 'true' : undefined"
            @select="$emit('selectView', option.value)"
          >
            <component :is="option.icon" :size="15" aria-hidden="true" />
            <span>{{ option.label }}</span>
            <Check v-if="option.value === currentView" class="simple-window-view-menu-check" :size="15" aria-hidden="true" />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span v-if="showTabsDivider" class="instance-detail-titlebar-divider" aria-hidden="true" />
      <div id="instance-detail-titlebar-tabs" class="instance-detail-titlebar-tabs" />
    </div>
    <div v-if="$slots.actions || showWindowsNativeWindowControlSpace" class="simple-window-titlebar-actions" @dblclick.stop>
      <slot name="actions" />
      <div
        v-if="showWindowsNativeWindowControlSpace"
        class="desktop-window-controls native-window-control-space windows-native-window-control-space"
        aria-hidden="true"
      />
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, X } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import type { WorkbenchView } from "./simpleWindowIdentity";

type WindowAction = "close";

const props = withDefaults(defineProps<{
  views: Array<{ value: WorkbenchView; label: string; icon: Component }>;
  currentView: WorkbenchView;
  showCustomWindowControls?: boolean;
  showNativeWindowControlSpace?: boolean;
  showWindowsNativeWindowControlSpace?: boolean;
  showTabsDivider?: boolean;
}>(), {
  showCustomWindowControls: false,
  showNativeWindowControlSpace: false,
  showWindowsNativeWindowControlSpace: false,
  showTabsDivider: true,
});
defineEmits<{
  windowAction: [action: WindowAction];
  selectView: [view: WorkbenchView];
}>();
const { t } = useI18n();
const currentOption = computed(() => props.views.find((option) => option.value === props.currentView) || props.views[0]);
</script>

<style scoped>
.simple-window-titlebar {
  -webkit-app-region: drag;
  --topbar-divider-color: color-mix(in srgb, var(--line-strong) 72%, transparent);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: var(--control-plane-titlebar-height);
  border-bottom: 1px solid var(--control-plane-topbar-border, var(--line));
  background: var(--control-plane-topbar-bg, var(--surface));
  backdrop-filter: blur(14px);
  padding: 0 12px;
}

.simple-window-titlebar-left {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1 1 auto;
  gap: 0;
  overflow: hidden;
}

.simple-window-titlebar-actions {
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}

.simple-window-titlebar-actions :slotted(.control-plane-icon-button) {
  display: inline-flex;
  width: 30px;
  height: 30px;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: var(--text-muted);
}

.simple-window-titlebar-actions :slotted(.control-plane-icon-button:hover:not(:disabled)),
.simple-window-titlebar-actions :slotted(.control-plane-icon-button.active) {
  background: var(--surface-hover);
  color: var(--text-strong);
}

.simple-window-titlebar-actions :slotted(.control-plane-icon-button.active) {
  background: var(--surface-active);
}

.simple-window-titlebar-actions :slotted(.control-plane-icon-button:disabled) {
  opacity: 0.45;
  cursor: default;
}

.simple-window-titlebar-actions :slotted(.control-plane-icon-button:focus-visible) {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset);
}

.simple-window-titlebar-divider,
.instance-detail-titlebar-divider {
  width: 1px;
  height: 20px;
  margin: 0 8px;
  flex: 0 0 auto;
  background: color-mix(in srgb, var(--line) 70%, transparent);
}

.simple-window-view-switcher {
  -webkit-app-region: no-drag;
  display: inline-flex;
  min-width: 0;
  max-width: 132px;
  height: 30px;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  padding: 0 8px;
  font-size: 13px;
  font-weight: 500;
}

.simple-window-view-switcher:hover,
.simple-window-view-switcher:focus-visible,
.simple-window-view-switcher[data-state="open"] {
  background: var(--surface-hover);
  color: var(--text-strong);
}

.simple-window-view-switcher span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.simple-window-view-switcher > svg:last-child {
  flex: 0 0 auto;
}

.instance-detail-titlebar-tabs {
  -webkit-app-region: drag;
  display: flex;
  min-width: 0;
  height: var(--control-plane-titlebar-height);
  align-items: stretch;
  flex: 1 1 auto;
  overflow: hidden;
}

.instance-detail-titlebar-tabs :deep(.session-preview-toolbar.in-titlebar) {
  -webkit-app-region: drag;
  width: 100%;
  min-width: 0;
  height: var(--control-plane-titlebar-height);
  border-bottom: 0;
  background: transparent;
  padding-left: 0;
}

.instance-detail-titlebar-tabs :deep(.story-resource-header.in-titlebar) {
  -webkit-app-region: drag;
  width: 100%;
  min-width: 0;
  height: var(--control-plane-titlebar-height);
  padding-inline: 0 8px;
  border-bottom: 0;
  background: transparent;
}

.instance-detail-titlebar-tabs :deep(button),
.instance-detail-titlebar-tabs :deep(input),
.instance-detail-titlebar-tabs :deep([role="tab"]),
.instance-detail-titlebar-tabs :deep(.session-tab-sortable-shell),
.instance-detail-titlebar-tabs :deep(.story-resource-tab-shell),
.instance-detail-titlebar-tabs :deep(.story-resource-add-switch) {
  -webkit-app-region: no-drag;
}

.desktop-window-controls {
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  gap: 7px;
  width: 56px;
  flex: 0 0 56px;
}

.topbar-left > .desktop-window-controls:not(.macos-native-window-control-space) {
  margin-right: 12px;
}

.native-window-control-space {
  pointer-events: none;
}

.macos-native-window-control-space {
  --macos-native-window-control-width: var(--native-titlebar-controls-left-width);
  width: var(--macos-native-window-control-width);
  flex: 0 0 var(--macos-native-window-control-width);
}

.windows-native-window-control-space {
  --windows-native-window-control-width: var(--native-titlebar-controls-right-width);
  position: relative;
  width: var(--windows-native-window-control-width);
  flex: 0 0 var(--windows-native-window-control-width);
}

.windows-native-window-control-space::before {
  content: "";
  position: absolute;
  top: 50%;
  left: 0;
  width: 1px;
  height: 18px;
  background: var(--topbar-divider-color);
  transform: translateY(-50%);
}

.window-control {
  display: grid;
  width: 14px;
  height: 14px;
  place-items: center;
  border: 0;
  border-radius: 50%;
  color: transparent;
  cursor: pointer;
  padding: 0;
}

.desktop-window-controls:hover .window-control,
.window-control:focus-visible {
  color: var(--text);
}

.window-control.close { background: var(--window-close); }
.window-control.minimize { background: var(--window-minimize); }
.window-control.maximize { background: var(--window-maximize); }

.window-control:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset);
}

:global(.simple-window-view-menu.simple-window-view-menu) {
  min-width: 168px;
}

:global(.simple-window-view-menu .simple-window-view-menu-item) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  font-size: 13px;
  font-weight: 500;
}

:global(.simple-window-view-menu .simple-window-view-menu-item svg) {
  flex: 0 0 auto;
  color: var(--text-muted);
}

:global(.simple-window-view-menu .simple-window-view-menu-item.selected) {
  background: var(--surface-active);
  color: var(--text-strong);
}

:global(.simple-window-view-menu .simple-window-view-menu-check) {
  margin-left: auto;
  color: var(--text-strong);
}

@media (max-width: 520px) {
  .simple-window-view-switcher span {
    display: none;
  }
}
</style>
