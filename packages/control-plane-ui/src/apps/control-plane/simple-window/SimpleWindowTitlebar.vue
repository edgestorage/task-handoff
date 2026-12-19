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
        <button v-if="showWindowMinimize" type="button" class="window-control minimize" :aria-label="t('common.actions.minimize')" :title="t('common.actions.minimize')" @click.stop="$emit('windowAction', 'minimize')">
          <Minus :size="11" />
        </button>
        <button v-if="showWindowMaximize" type="button" class="window-control maximize" :aria-label="t('common.actions.maximize')" :title="t('common.actions.maximize')" @click.stop="$emit('windowAction', 'toggle-maximize')">
          <Maximize2 :size="10" />
        </button>
      </div>
      <div
        v-else-if="showNativeWindowControlSpace"
        class="desktop-window-controls native-window-control-space macos-native-window-control-space"
        aria-hidden="true"
      />

      <slot name="context" />

      <span class="simple-window-titlebar-divider" aria-hidden="true" />
      <DropdownMenu :open="viewMenuOpen" :modal="false" @update:open="setViewMenuOpen">
        <DropdownMenuTrigger as-child>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="simple-window-view-switcher hover:bg-transparent"
            :class="{ active: viewSelected }"
            :data-active-view="currentView"
            :data-update-visible="updateVisible ? 'true' : undefined"
            :aria-current="viewSelected ? 'true' : undefined"
            :aria-label="t('navigation.workbenchView')"
            :title="currentOption?.label || ''"
            @click.capture="handleViewSwitcherClick"
            @contextmenu.prevent="setViewMenuOpen(true)"
            @keydown.down.prevent.stop="setViewMenuOpen(true)"
            @dblclick.stop
          >
            <component :is="currentOption?.icon" :size="14" aria-hidden="true" />
            <span class="simple-window-view-label">{{ currentOption?.label }}</span>
            <span class="simple-window-view-menu-trigger" aria-hidden="true">
              <ChevronDown :size="14" />
            </span>
            <span v-if="updateVisible" class="simple-window-view-update-dot" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          class="simple-window-view-menu"
          align="start"
          :collision-padding="12"
          :side-offset="8"
        >
          <div class="simple-window-view-menu-inner">
            <DropdownMenuItem
              v-for="option in views"
              :key="option.value"
              class="simple-window-view-menu-item simple-window-view-menu-view"
              :class="{ selected: !settingsActive && option.value === currentView }"
              :aria-current="!settingsActive && option.value === currentView ? 'true' : undefined"
              @select="selectViewFromMenu(option.value)"
            >
              <component :is="option.icon" :size="15" aria-hidden="true" />
              <span>{{ option.label }}</span>
              <Check v-if="!settingsActive && option.value === currentView" class="simple-window-view-menu-check" :size="15" aria-hidden="true" />
            </DropdownMenuItem>
            <DropdownMenuSeparator class="simple-window-view-menu-separator" />
            <DropdownMenuItem
              class="simple-window-view-menu-item simple-window-view-menu-command"
              :class="{ selected: settingsActive }"
              :aria-current="settingsActive ? 'true' : undefined"
              @select="openSettingsFromMenu"
            >
              <Settings :size="15" aria-hidden="true" />
              <span>{{ t("navigation.settings") }}</span>
              <Check v-if="settingsActive" class="simple-window-view-menu-check" :size="15" aria-hidden="true" />
            </DropdownMenuItem>
            <DropdownMenuItem
              v-if="updateVisible"
              class="simple-window-view-menu-item simple-window-view-menu-command"
              @select="openUpdateCenterFromMenu"
            >
              <Download :size="15" aria-hidden="true" />
              <span>{{ t("navigation.updateAvailable") }}</span>
              <span class="simple-window-view-menu-update-dot" aria-hidden="true" />
            </DropdownMenuItem>
            <DropdownMenuSeparator class="simple-window-view-menu-separator" />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger class="simple-window-view-menu-item simple-window-view-menu-command">
                <CircleHelp :size="15" aria-hidden="true" />
                <span>{{ t("navigation.help") }}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent class="simple-window-view-help-menu" :collision-padding="12">
                <DropdownMenuItem class="simple-window-view-menu-item" @select="openHelpLink(PRODUCT_WEBSITE_URL)">
                  <Globe :size="15" aria-hidden="true" />
                  <span>{{ t("navigation.helpLinks.website") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem class="simple-window-view-menu-item" @select="openHelpLink(productDocsUrl)">
                  <BookOpen :size="15" aria-hidden="true" />
                  <span>{{ t("navigation.helpLinks.docs") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem class="simple-window-view-menu-item" @select="openHelpLink(PRODUCT_REPOSITORY_URL)">
                  <span class="simple-window-help-github-mark" aria-hidden="true" />
                  <span>{{ t("navigation.helpLinks.github") }}</span>
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <template v-if="authEnabled">
              <DropdownMenuSeparator class="simple-window-view-menu-separator" />
              <DropdownMenuLabel class="simple-window-view-user-identity">
                <span>{{ t("navigation.signedInAs") }}</span>
                <strong>{{ userLabel }}</strong>
              </DropdownMenuLabel>
              <DropdownMenuItem class="simple-window-view-menu-item simple-window-view-menu-command" @select="openAccountSecurityFromMenu">
                <UserRound :size="15" aria-hidden="true" />
                <span>{{ t("settings.account.navigation") }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem :disabled="signingOut" class="simple-window-view-menu-item simple-window-view-menu-command simple-window-view-menu-sign-out" @select="signOutFromMenu">
                <LogOut :size="15" aria-hidden="true" />
                <span>{{ signingOut ? t("auth.signingOut") : t("auth.signOut") }}</span>
              </DropdownMenuItem>
            </template>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div class="simple-window-titlebar-trailing">
      <span v-if="showTabsDivider" class="instance-detail-titlebar-divider" aria-hidden="true" />
      <div id="instance-detail-titlebar-tabs" class="instance-detail-titlebar-tabs" />
      <div v-if="$slots.actions || showWindowsNativeWindowControlSpace" class="simple-window-titlebar-actions" @dblclick.stop>
        <slot name="actions" />
        <div
          v-if="showWindowsNativeWindowControlSpace"
          class="desktop-window-controls native-window-control-space windows-native-window-control-space"
          aria-hidden="true"
        />
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed, ref, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { BookOpen, Check, ChevronDown, CircleHelp, Download, Globe, LogOut, Maximize2, Minus, Settings, UserRound, X } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { PRODUCT_REPOSITORY_URL, PRODUCT_WEBSITE_URL, productDocsUrl as productDocsUrlForLocale } from "../../../lib/productLinks";
import type { WorkbenchView } from "./simpleWindowIdentity";

type WindowAction = "close" | "minimize" | "toggle-maximize";

const props = withDefaults(defineProps<{
  views: Array<{ value: WorkbenchView; label: string; icon: Component }>;
  currentView: WorkbenchView;
  viewSelected?: boolean;
  settingsActive?: boolean;
  updateVisible?: boolean;
  showCustomWindowControls?: boolean;
  showWindowMinimize?: boolean;
  showWindowMaximize?: boolean;
  showNativeWindowControlSpace?: boolean;
  showWindowsNativeWindowControlSpace?: boolean;
  showTabsDivider?: boolean;
  authEnabled?: boolean;
  userLabel?: string;
  signingOut?: boolean;
}>(), {
  showCustomWindowControls: false,
  showWindowMinimize: false,
  showWindowMaximize: false,
  showNativeWindowControlSpace: false,
  showWindowsNativeWindowControlSpace: false,
  showTabsDivider: true,
  viewSelected: true,
  settingsActive: false,
  updateVisible: false,
  authEnabled: false,
  userLabel: "",
  signingOut: false,
});
const emit = defineEmits<{
  windowAction: [action: WindowAction];
  selectView: [view: WorkbenchView];
  openSettings: [];
  openUpdateCenter: [];
  openAccountSecurity: [];
  signOut: [];
  openHelpLink: [url: string];
}>();
const { t, locale } = useI18n();
const currentOption = computed(() => props.views.find((option) => option.value === props.currentView) || props.views[0]);
const productDocsUrl = computed(() => productDocsUrlForLocale(locale.value));
const viewMenuOpen = ref(false);

function setViewMenuOpen(open: boolean) {
  viewMenuOpen.value = open;
}

function isViewMenuTriggerTarget(event: MouseEvent) {
  return event.target instanceof Element && Boolean(event.target.closest(".simple-window-view-menu-trigger"));
}

function handleViewSwitcherClick(event: MouseEvent) {
  if (event.button !== 0 || event.ctrlKey) return;
  if (isViewMenuTriggerTarget(event)) return;
  event.stopImmediatePropagation();
  setViewMenuOpen(false);
  emit("selectView", props.currentView);
}

function selectViewFromMenu(view: WorkbenchView) {
  setViewMenuOpen(false);
  emit("selectView", view);
}

function openSettingsFromMenu() {
  setViewMenuOpen(false);
  emit("openSettings");
}

function openUpdateCenterFromMenu() {
  setViewMenuOpen(false);
  emit("openUpdateCenter");
}

function openAccountSecurityFromMenu() {
  setViewMenuOpen(false);
  emit("openAccountSecurity");
}

function signOutFromMenu() {
  setViewMenuOpen(false);
  emit("signOut");
}

function openHelpLink(url: string) {
  setViewMenuOpen(false);
  emit("openHelpLink", url);
}
</script>

<style scoped>
.simple-window-titlebar {
  -webkit-app-region: drag;
  --topbar-divider-color: color-mix(in srgb, var(--line-strong) 72%, transparent);
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: var(--control-plane-titlebar-height);
  border-bottom: 1px solid var(--control-plane-topbar-border, var(--line));
  background: var(--control-plane-topbar-bg, var(--surface));
  backdrop-filter: blur(14px);
  padding: 0 12px;
}

.control-plane-topbar.simple-window-titlebar {
  gap: 0;
}

.simple-window-titlebar-left {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 0 1 auto;
  gap: 0;
  overflow: hidden;
}

.simple-window-titlebar-trailing {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  align-items: center;
  justify-content: flex-end;
}

.simple-window-titlebar.story-resource-tabs-bound .simple-window-titlebar-trailing {
  flex: 0 0 var(--story-resource-tabs-width);
  width: var(--story-resource-tabs-width);
}

.simple-window-titlebar.story-resource-tabs-bound .instance-detail-titlebar-divider {
  margin-left: 0;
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
  background: var(--topbar-divider-color);
}

.simple-window-view-switcher {
  -webkit-app-region: no-drag;
  position: relative;
  display: inline-flex;
  min-width: 0;
  max-width: 132px;
  height: 30px;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  padding: 0 0 0 8px;
  font-size: 13px;
  font-weight: 500;
}

.simple-window-view-update-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--brand-accent);
  pointer-events: none;
}

.simple-window-view-switcher:not(.active):hover:not(:has(.simple-window-view-menu-trigger:hover)),
.simple-window-view-switcher:focus-visible,
.simple-window-view-switcher[data-state="open"] {
  background: var(--surface-hover);
  color: var(--text-strong);
}

.simple-window-view-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.simple-window-view-menu-trigger {
  position: relative;
  display: grid;
  width: 24px;
  height: 30px;
  flex: 0 0 24px;
  place-items: center;
  border-radius: 0 6px 6px 0;
}

.simple-window-view-menu-trigger:hover {
  background: var(--brand-accent-soft);
  color: var(--text-strong);
}

.simple-window-view-switcher.active {
  background: var(--surface-active);
  color: var(--text-strong);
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

.simple-window-view-menu-update-dot {
  width: 5px;
  height: 5px;
  flex: 0 0 5px;
  margin-left: auto;
  border-radius: 50%;
  background: var(--brand-accent);
}

:global(.simple-window-view-help-menu) {
  min-width: 158px;
}

:global(.simple-window-view-help-menu .simple-window-view-menu-item) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  font-size: 13px;
  font-weight: 500;
}

:global(.simple-window-view-help-menu .simple-window-view-menu-item svg) {
  flex: 0 0 auto;
  color: var(--text-muted);
}

:global(.simple-window-view-user-identity) {
  display: grid;
  gap: 2px;
  font-weight: 400;
}

:global(.simple-window-view-user-identity span) {
  color: var(--text-muted);
  font-size: 12px;
}

:global(.simple-window-view-user-identity strong) {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
}

:global(.simple-window-view-menu-sign-out) {
  color: var(--status-danger);
}

:global(.simple-window-help-github-mark) {
  width: 15px;
  height: 15px;
  flex: 0 0 15px;
  background: currentColor;
  mask: url("../../../assets/github-mark.svg") center / contain no-repeat;
}

@media (max-width: 520px) {
  .simple-window-view-label {
    display: none;
  }
}
</style>
