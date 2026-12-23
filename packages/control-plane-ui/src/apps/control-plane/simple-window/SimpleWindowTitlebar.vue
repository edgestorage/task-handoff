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
          :style="viewMenuStyle"
          align="start"
          :collision-padding="12"
          :side-offset="8"
        >
          <ScrollArea class="simple-window-view-menu-inner" type="auto" :horizontal="false">
            <DropdownMenuGroup class="simple-window-view-segments" :aria-label="t('navigation.workbenchView')">
              <DropdownMenuItem
                v-for="option in views"
                :key="option.value"
                class="simple-window-view-menu-item simple-window-view-segment"
                :aria-current="!settingsActive && option.value === currentView ? 'true' : undefined"
                :title="option.label"
                @keydown.left.prevent.stop="focusAdjacentMenuItem($event, 'previousElementSibling')"
                @keydown.right.prevent.stop="focusAdjacentMenuItem($event, 'nextElementSibling')"
                @select="selectViewFromMenu(option.value)"
              >
                <component :is="option.icon" :size="16" aria-hidden="true" />
                <span>{{ option.label }}</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              class="simple-window-view-menu-item simple-window-view-menu-command"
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
            <DropdownMenuSeparator />
            <div class="simple-window-view-menu-item control-plane-menu-item simple-window-theme-row">
              <Contrast :size="15" aria-hidden="true" />
              <span aria-hidden="true">{{ t("settings.appearance.title") }}</span>
              <DropdownMenuRadioGroup
                class="simple-window-theme-options"
                :aria-label="t('settings.appearance.theme')"
                :model-value="themePreference"
                @update:model-value="selectThemePreference"
              >
                <TooltipProvider :delay-duration="200">
                  <Tooltip v-for="option in themeOptions" :key="option.value">
                    <TooltipTrigger as-child>
                      <DropdownMenuRadioItem
                        class="simple-window-theme-option"
                        :value="option.value"
                        :aria-label="option.label"
                        :text-value="option.label"
                        @keydown.left.prevent.stop="focusAdjacentMenuItem($event, 'previousElementSibling')"
                        @keydown.right.prevent.stop="focusAdjacentMenuItem($event, 'nextElementSibling')"
                        @select.prevent
                      >
                        <component :is="option.icon" :size="14" aria-hidden="true" />
                      </DropdownMenuRadioItem>
                    </TooltipTrigger>
                    <TooltipContent>{{ option.label }}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </DropdownMenuRadioGroup>
            </div>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger class="simple-window-view-menu-item simple-window-view-menu-command">
                <Languages :size="15" aria-hidden="true" />
                <span>{{ t("common.language.label") }}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent class="simple-window-language-menu min-w-0 p-0" :collision-padding="12">
                <ScrollArea class="simple-window-view-menu-inner" type="auto" :horizontal="false">
                  <DropdownMenuRadioGroup
                    :aria-label="t('common.language.label')"
                    :model-value="localePreference"
                    @update:model-value="setLocalePreference(sanitizeLocalePreference($event))"
                  >
                    <DropdownMenuRadioItem value="system">{{ t("common.language.system") }}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="en-US" lang="en-US">{{ t("common.language.enUS") }}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="zh-CN" lang="zh-CN">{{ t("common.language.zhCN") }}</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </ScrollArea>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuGroup v-if="authEnabled" class="simple-window-view-account" :aria-label="t('navigation.signedInAs')">
              <DropdownMenuItem class="simple-window-view-menu-item simple-window-view-identity" @select="openAccountSecurityFromMenu">
                <span class="simple-window-view-avatar" aria-hidden="true">{{ userInitial }}</span>
                <span class="simple-window-view-user-identity">
                  <span :title="userLabel">{{ userLabel }}</span>
                  <span>{{ t("settings.account.navigation") }}</span>
                </span>
                <UserRound :size="15" aria-hidden="true" />
              </DropdownMenuItem>
              <DropdownMenuItem :disabled="signingOut" class="simple-window-view-menu-item simple-window-view-menu-command" @select="signOutFromMenu">
                <LogOut :size="15" aria-hidden="true" />
                <span>{{ signingOut ? t("auth.signingOut") : t("auth.signOut") }}</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </ScrollArea>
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
import { BookOpen, Check, ChevronDown, CircleHelp, Contrast, Download, Globe, Languages, LogOut, Maximize2, Minus, Moon, Settings, SlidersHorizontal, Sun, UserRound, X } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { useControlPlaneLocale } from "../../../i18n";
import { sanitizeLocalePreference } from "../../../i18n/locale";
import { PRODUCT_REPOSITORY_URL, PRODUCT_WEBSITE_URL, productDocsUrl as productDocsUrlForLocale } from "../../../lib/productLinks";
import { saveThemePreference, useSelectedThemePreference } from "../../../utils/theme";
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
const { preference: localePreference, setPreference: setLocalePreference } = useControlPlaneLocale();
const themePreference = useSelectedThemePreference();
const themeOptions = computed(() => [
  { value: "system", label: t("settings.appearance.system"), icon: SlidersHorizontal },
  { value: "light", label: t("settings.appearance.light"), icon: Sun },
  { value: "dark", label: t("settings.appearance.dark"), icon: Moon },
] as const);
const currentOption = computed(() => props.views.find((option) => option.value === props.currentView) || props.views[0]);
const viewMenuStyle = computed(() => ({ "--simple-window-view-menu-width": `${props.views.length * 47 + 16}px` }));
const userInitial = computed(() => new Intl.Segmenter().segment(props.userLabel.trim()).containing(0)?.segment.toUpperCase());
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

function focusAdjacentMenuItem(event: KeyboardEvent, direction: "previousElementSibling" | "nextElementSibling") {
  const adjacent = event.currentTarget instanceof HTMLElement && event.currentTarget[direction];
  if (adjacent instanceof HTMLElement) adjacent.focus();
}

function selectThemePreference(value: unknown) {
  const option = themeOptions.value.find((option) => option.value === value);
  if (option && option.value !== themePreference.value) saveThemePreference(option.value);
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

.simple-window-titlebar-actions > .windows-native-window-control-space {
  margin-left: 4px;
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
  background: var(--text-muted);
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
  width: min(var(--simple-window-view-menu-width, 204px), var(--reka-dropdown-menu-content-available-width, 100vw));
  min-width: 0;
  max-height: var(--reka-dropdown-menu-content-available-height);
  padding: 0;
  border-color: var(--line);
  border-radius: 10px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-popover);
  color: var(--text);
}

:global(.simple-window-view-menu-inner [data-task-handoff-scroll-viewport]) {
  max-height: max(0px, calc(var(--reka-dropdown-menu-content-available-height) - 2px));
  padding: 4px;
}

:global(.simple-window-view-menu-item.control-plane-menu-item) {
  gap: 8px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 6px;
  font-weight: 400;
}

:global(.simple-window-view-menu-item:not(.simple-window-view-segment) > :is(svg, .simple-window-help-github-mark)) {
  color: inherit;
}

:global(.simple-window-view-menu-command[aria-current]) {
  background: var(--surface-active);
  color: var(--text-strong);
}

:global(.simple-window-view-segments) {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  column-gap: 4px;
  margin: 0;
  padding: 0;
  background: transparent;
}

:global(.simple-window-view-segments .simple-window-view-segment) {
  --control-plane-menu-icon-size: 16px;
  min-width: 0;
  min-height: 44px;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  padding: 5px 2px 4px;
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  color: var(--text-muted);
}

:global(.simple-window-view-segment[data-highlighted]) {
  background: var(--surface-hover);
  color: var(--text);
}

:global(.simple-window-view-segments .simple-window-view-segment[aria-current]) {
  background: var(--surface-active);
  color: var(--text-strong);
}

:global(.simple-window-view-menu .simple-window-view-menu-item:focus-visible) {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: -1px;
}

:global(.simple-window-view-segment span),
.simple-window-view-user-identity span {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.simple-window-view-menu-check,
.simple-window-view-menu-update-dot {
  margin-left: auto;
}

.simple-window-view-menu-update-dot {
  width: 5px;
  height: 5px;
  flex: 0 0 5px;
  border-radius: 50%;
  background: var(--text-muted);
}

:global(.simple-window-view-help-menu) {
  min-width: 158px;
}

:global(.simple-window-view-help-menu .simple-window-view-menu-item) {
  min-height: 32px;
}

:global(.simple-window-language-menu) {
  width: min(158px, var(--reka-dropdown-menu-content-available-width));
  max-height: var(--reka-dropdown-menu-content-available-height);
}

:global(.simple-window-language-menu .control-plane-menu-item) {
  min-height: 32px;
  border-radius: 6px;
}

.simple-window-view-menu-item.simple-window-theme-row {
  display: flex;
  align-items: center;
  padding-block: 1px;
  padding-inline-end: 3px;
  font-size: 13px;
  user-select: none;
}

.simple-window-theme-row > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.simple-window-theme-options {
  display: flex;
  flex: none;
  margin-inline-start: auto;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-subtle);
}

.simple-window-theme-options .simple-window-theme-option {
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 5px;
  cursor: pointer;
  color: var(--text-muted);
}

.simple-window-theme-option > :deep(span) {
  display: none;
}

.simple-window-theme-options .simple-window-theme-option[data-highlighted] {
  background: var(--surface-active);
  color: var(--text-strong);
}

.simple-window-theme-options .simple-window-theme-option[aria-checked="true"] {
  background: var(--surface-inset);
  box-shadow: 0 0 0 1px var(--line), 0 1px 2px var(--line-strong);
  color: var(--text-strong);
}

.simple-window-theme-option:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: -1px;
}

:global(.simple-window-view-account) {
  margin: 4px -4px -4px;
  padding: 4px;
  border-top: 1px solid var(--line);
  background: var(--surface);
}

:global(.simple-window-view-account .simple-window-view-identity) {
  gap: 7px;
  padding-left: 4px;
  min-height: 42px;
}

.simple-window-view-avatar {
  display: grid;
  place-items: center;
  flex: 0 0 27px;
  height: 27px;
  border-radius: 50%;
  background: var(--surface-active);
  color: var(--text-muted);
}

.simple-window-view-user-identity {
  display: grid;
  flex: 1;
  min-width: 0;
  line-height: 16px;
}

.simple-window-view-user-identity span:last-child {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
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
