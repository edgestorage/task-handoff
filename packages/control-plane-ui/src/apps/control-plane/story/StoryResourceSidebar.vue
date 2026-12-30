<template>
  <aside class="story-resource-sidebar" tabindex="-1" :class="{ 'header-embedded': Boolean(headerTarget), 'panel-hidden': panelHidden }" :aria-label="t('stories.resources.title')">
    <Teleport :to="headerTarget || 'body'" :disabled="!headerTarget">
    <header class="story-resource-header" :class="{ 'in-titlebar': Boolean(headerTarget) }">
      <StoryResourceTabStrip
        :items="tabItems"
        :active-key="activeKey"
        :defer-enter="deferResourceTabEnter"
        :rename-resource="renameAppSessionResource"
        @select="$emit('select', $event)"
        @close="$emit('close', $event)"
        @reorder="(sourceKey, targetKey, placement) => $emit('reorder', sourceKey, targetKey, placement)"
      />
      <StoryResourceAddMenu
        v-slot="{ cancelHoverClose, scheduleHoverClose }"
        :disabled="resourceOpenBlocked"
        :expanded="newTabVisible && !storyTabActive"
        :has-leading-tabs="tabItems.length > 0"
        :label="resourceMenuLabel"
        :close-label="t('stories.resources.closeTab')"
        :context-key="targetAiSessionId"
        @home="emit('select', '')"
        @close-home="emit('closeNewTab')"
      >
            <DropdownMenuLabel class="story-resource-target-label">
              <span class="story-resource-instance-status" :data-state="targetInstance?.connectionStatus" />
              <span class="story-resource-target-instance">
                <Boxes :size="14" aria-hidden="true" />
                <strong>{{ targetInstance?.name }}</strong>
              </span>
              <span class="story-resource-target-separator" aria-hidden="true">·</span>
              <span class="story-resource-target-node">
                <NodeIcon :size="14" aria-hidden="true" />
                <span>{{ targetInstance?.node?.name || targetInstance?.nodeId }}</span>
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuLabel v-if="targetApps.length || desktopAvailable || !thMiniApps.length">{{ t("stories.resources.apps") }}</DropdownMenuLabel>
            <AppLaunchMenuItems
              v-if="targetInstance && (targetApps.length || thMiniApps.length || desktopAvailable)"
              :apps="targetApps"
              :cwd-selection="false"
              :has-app-actions="desktopAvailable"
              :instance="targetInstance"
              :launching="launching"
              :th-mini-apps="thMiniApps"
              single-line-apps
              @launch="launchTargetApp"
              @focus-session="(sessionId) => $emit('focusAppSession', targetInstance?.id || '', sessionId)"
              @more-th-mini-apps="openThMiniAppsCatalog"
              @submenu-pointer-enter="cancelHoverClose"
              @submenu-pointer-leave="scheduleHoverClose"
            >
              <template v-if="desktopAvailable" #app-actions>
                <DropdownMenuItem class="app-launch-menu-item story-resource-menu-item" @select="openDesktop">
                  <Monitor />{{ t("instances.remoteDesktop.title") }}
                </DropdownMenuItem>
              </template>
            </AppLaunchMenuItems>
            <DropdownMenuItem v-else class="app-launch-menu-item story-resource-menu-item" disabled>{{ targetInstance && supportsApps(targetInstance) ? t("stories.resources.noApps") : t("stories.resources.appsUnsupported") }}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{{ t("stories.resources.repository") }}</DropdownMenuLabel>
            <DropdownMenuItem v-for="option in repositoryOpenOptions" :key="option.key" class="app-launch-menu-item story-resource-menu-item" @select="runOpenOption(option)">
              <component :is="option.icon" />{{ option.label }}
            </DropdownMenuItem>
            <template v-if="sideChatAvailable">
              <DropdownMenuSeparator />
              <DropdownMenuItem class="app-launch-menu-item story-resource-menu-item" @select="requestSideChat">
                <MessageCircle />{{ t("stories.resources.sideChat") }}
              </DropdownMenuItem>
            </template>
            <template v-if="browserAvailable">
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{{ t("sessions.tabs.embeddedBrowser") }}</DropdownMenuLabel>
              <DropdownMenuItem class="app-launch-menu-item story-resource-menu-item" @select="openTargetBrowser()">
                <Globe2 />{{ t("sessions.browser.newTab") }}
              </DropdownMenuItem>
            </template>
      </StoryResourceAddMenu>
    </header>
    </Teleport>

    <div class="story-resource-body">
    <FileManagerTabCache :workspace-keys="workspaceKeys" :active-key="activeKey">
    <ScrollArea v-if="!activeResource && !resourceOpenBlocked" type="auto" :horizontal="false" class="story-resource-home-scroll">
      <div class="story-resource-home">
        <StoryBrowserQuickOpen
          v-if="browserAvailable && targetInstance"
          :key="targetInstance.id"
          :instance-id="targetInstance.id"
          :favorite-urls="websiteUrls"
          :website-favorites-full="websiteLimitReached"
          @open="openTargetBrowser"
          @toggle-favorite="toggleWebsite"
        />
        <section v-if="favoriteOptions.length" class="story-resource-favorites" :aria-label="t('stories.resources.favorites')">
          <h2><Star :size="14" aria-hidden="true" />{{ t("stories.resources.favorites") }}</h2>
          <TransitionGroup name="favorite-row" tag="ul" class="story-resource-favorites-list" @dragover="previewFavoriteDrop" @drop="commitFavoriteDrag">
            <StoryResourceHomeRow
              v-for="(option, index) in favoriteOptions"
              :key="option.key"
              :data-favorite-key="option.key"
              :label="option.label"
              :disabled="optionDisabled(option)"
              :reorderable="favoriteOptions.length > 1"
              :data-dragging="draggingFavoriteKey === option.key || undefined"
              favorite
              @open="runOpenOption(option)"
              @toggle-favorite="toggleFavorite(option)"
              @move="moveFavoriteBy(index, $event)"
              @dragstart="startFavoriteDrag($event, option.key)"
              @dragend="resetFavoriteDrag"
            >
              <template #icon>
                <AppLaunchIcon v-if="option.kind === 'app'" :app="option.app" :size="16" aria-hidden="true" />
                <ThMiniAppIcon v-else-if="option.kind === 'th-mini-app'" :app="option.app" :size="16" />
                <component :is="option.icon" v-else :size="16" aria-hidden="true" />
              </template>
            </StoryResourceHomeRow>
          </TransitionGroup>
        </section>
        <div class="story-resource-shortcuts" :class="{ 'has-divider': hasHomeLeadingContent }" :aria-label="t('stories.resources.quickActions')" role="group">
          <section v-for="group in openOptionGroups" :key="group.key" class="story-resource-shortcut-group" :aria-label="group.label">
            <h2>{{ group.label }}</h2>
            <ul class="story-resource-shortcut-list">
              <StoryResourceHomeRow
                v-for="option in group.options"
                :key="option.key"
                :label="option.label"
                :disabled="optionDisabled(option)"
                :favorite="isFavorite(option)"
                @open="runOpenOption(option)"
                @toggle-favorite="toggleFavorite(option)"
              >
                <template #icon>
                  <AppLaunchIcon v-if="option.kind === 'app'" :app="option.app" :size="16" aria-hidden="true" />
                  <ThMiniAppIcon v-else-if="option.kind === 'th-mini-app'" :app="option.app" :size="16" />
                  <component :is="option.icon" v-else :size="16" aria-hidden="true" />
                </template>
              </StoryResourceHomeRow>
            </ul>
          </section>
        </div>
      </div>
    </ScrollArea>
    <div v-else-if="!activeResource" class="story-resource-empty">
      <PanelRight :size="28" aria-hidden="true" />
      <strong>{{ t("stories.resources.empty") }}</strong>
      <span class="story-resource-empty-hint">{{ t("stories.resources.selectAiSessionFirst") }}</span>
    </div>
    <div v-else-if="!activeInstance" class="story-resource-empty story-resource-unavailable">
      <CircleAlert :size="28" />
      <strong>{{ t("stories.resources.unavailable") }}</strong>
    </div>
    <div v-else-if="activeResource?.kind === 'th-mini-app' && !activeThMiniApp" class="story-resource-empty story-resource-unavailable">
      <CircleAlert :size="28" />
      <strong>{{ t("stories.resources.thMiniAppUnavailable") }}</strong>
    </div>
    <ThMiniAppsCatalog
      v-else-if="activeResource?.kind === 'th-mini-app-catalog'"
      :instance="activeInstance"
      :apps="thMiniApps"
      @open="openCatalogThMiniApp"
    />
    <SessionRemoteDesktopSurface
      v-else-if="activeResource?.kind === 'remote-desktop' && canInteractRemoteDesktop"
      :instance-id="activeResource.instanceId"
      :session-id="activeResource.aiSessionId"
      :capabilities="activeInstance.capabilities"
      :target="sessionRemoteDesktopLinkFor(activeResource.instanceId, activeResource.aiSessionId)?.target"
    />
    <AiSessionPanel
      v-else-if="activeResource?.kind === 'side-chat' && activeSideChatSession && activeSession && activeInstance"
      class="story-resource-side-chat-panel"
      detail-only
      :active-session="activeSession"
      :instance="activeInstance"
      :launchable-apps="[]"
      :node-local-folders="nodeLocalFoldersByNodeId[activeInstance.nodeId] || []"
      :selected-ai-session="selectedSideChatSession"
      @open-app-session="(instanceId, sessionId) => emit('open-app-session', instanceId, sessionId)"
      @open-browser="(instanceId, url) => emit('openBrowser', instanceId, url)"
      @open-browser-target="(instanceId, targetId) => emit('open-browser-target', instanceId, targetId)"
      @open-repository-workspace="openRepositoryFromContent"
      @select-ai-session="(instanceId, sessionId) => emit('select-ai-session', instanceId, sessionId)"
    />
    <div v-else-if="activeResource?.kind === 'side-chat' && isSideChatPending(activeResource)" class="story-resource-empty">
      <LoaderCircle class="story-resource-spinner" :size="28" aria-hidden="true" />
      <strong>{{ t("stories.resources.sideChatStarting") }}</strong>
    </div>
    <div v-else-if="activeResource?.kind === 'side-chat'" class="story-resource-empty story-resource-unavailable">
      <CircleAlert :size="28" />
      <strong>{{ t("stories.resources.sideChatUnavailable") }}</strong>
    </div>
    <SessionPaneContent
      v-else-if="activeSession"
      class="story-resource-content"
      :active-action-label="idleActionLabel"
      app-launch-button-title=""
      :can-launch-app="false"
      :instance="activeInstance"
      :is-instance-action-busy="notBusy"
      :launchable-apps="[]"
      :launching-app="launching"
      :th-mini-apps="thMiniApps"
      :node-local-folders="nodeLocalFoldersByNodeId[activeInstance.nodeId] || []"
      pane="left"
      :selected-ai-session="noSelectedAiSession"
      :session="activeSession"
      :session-key="activeSession.key"
      @open-repository-workspace="openRepositoryFromContent"
    />
    </FileManagerTabCache>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, type Component } from "vue";
import { isAiSessionRootSession } from "@task-handoff/protocol/ai-sessions";
import { useI18n } from "vue-i18n";
import { Boxes, CircleAlert, FileDiff, FolderTree, GitBranch, Globe2, LayoutGrid, LoaderCircle, MessageCircle, Monitor, PanelRight, Star } from "@lucide/vue";
import { NodeIcon } from "../../../components/nodeIcon";
import { normalizeControlledInstanceCapabilities, supportsBrowserTunnel } from "@task-handoff/protocol/control-plane";
import { supportsDirectoryBrowserTunnel } from "@task-handoff/protocol/control-plane-directory";
import { canOpenThMiniAppTab, type ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import type { RepositorySessionKind } from "@task-handoff/protocol/repository";
import type { AiSessionSummary, InstanceBoardItem, InstanceWithAiSessions, NodeLocalFolder } from "../../../api/types";
import { canUseDesktopBrowserContext } from "../../../lib/desktopBridge";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { terminalTabMentionCandidate } from "../../../components/ai-session/hoverMention";
import SessionRemoteDesktopSurface from "../../../components/remote-desktop/SessionRemoteDesktopSurface.vue";
import { remoteDesktopAvailable } from "../remoteDesktopCapability";
import { sessionRemoteDesktopLinkFor } from "../instance-detail/sessionRemoteDesktopLinks";
import SessionPaneContent from "../instance-detail/SessionPaneContent.vue";
import FileManagerTabCache from "../instance-detail/FileManagerTabCache";
import AppLaunchIcon from "../shared/AppLaunchIcon.vue";
import AppLaunchMenuItems from "../shared/AppLaunchMenuItems.vue";
import AiSessionPanel from "../instance-detail/AiSessionPanel.vue";
import ThMiniAppsCatalog from "../shared/ThMiniAppsCatalog.vue";
import ThMiniAppIcon from "../shared/ThMiniAppIcon.vue";
import { hasMoreThMiniApps, recentThMiniApps } from "../shared/thMiniAppLaunch";
import { buildAppSessionTabs, canRenameAppSession, EMBEDDED_BROWSER_APP_ID, launchableAppsForInstance, type LaunchableApp, type RepositoryWorkspaceTabTarget, type SessionTab } from "../useInstanceSessions";
import StoryBrowserQuickOpen from "./StoryBrowserQuickOpen.vue";
import StoryResourceAddMenu from "./StoryResourceAddMenu.vue";
import StoryResourceHomeRow from "./StoryResourceHomeRow.vue";
import { storyResourceKey, type StoryRepositoryPage, type StoryResourceRef } from "./storyResources";
import { storySideChatAvailable, storySideChatTabNumber } from "./storySideChat";
import StoryResourceTabStrip, { type StoryResourceTabItem } from "./StoryResourceTabStrip.vue";
import { previewFavoriteOrder, type FavoriteRowBounds, type StoryResourceDropPlacement } from "./storyResourceOrder.ts";
import { favoriteWebsiteKey, favoriteWebsiteUrl, useStoryResourceFavorites } from "./useStoryResourceFavorites";

const props = defineProps<{
  resources: StoryResourceRef[];
  canInteractRemoteDesktop?: boolean;
  activeKey: string;
  instances: InstanceWithAiSessions[];
  targetInstance?: InstanceWithAiSessions;
  targetAiSessionId?: string;
  favoriteOwnerId?: string;
  thMiniApps: ThMiniAppRecord[];
  launching: boolean;
  closingKey?: string;
  nodeLocalFoldersByNodeId?: Record<string, NodeLocalFolder[]>;
  renameResource?: (instanceId: string, sessionId: string, title: string) => Promise<void>;
  pendingKeys?: string[];
  headerTarget?: string;
  panelHidden?: boolean;
  storyTabActive?: boolean;
}>();
const emit = defineEmits<{
  select: [key: string];
  openRemoteDesktop: [instanceId: string, aiSessionId: string];
  close: [key: string];
  closeNewTab: [];
  collapse: [];
  reorder: [sourceKey: string, targetKey: string, placement: StoryResourceDropPlacement];
  launchApp: [instance: InstanceBoardItem, appId: string, cwdFolderId?: string, options?: Record<string, unknown>];
  openThMiniApp: [instanceId: string, appId: string];
  openThMiniApps: [instanceId: string, aiSessionId: string];
  openBrowser: [instanceId: string, url?: string];
  "open-app-session": [instanceId: string, sessionId: string];
  "open-browser-target": [instanceId: string, targetId: string];
  focusAppSession: [instanceId: string, sessionId: string];
  openRepository: [instanceId: string, sessionKind: RepositorySessionKind, sessionId: string, page: StoryRepositoryPage, filePath?: string, cwdFolderId?: string];
  createSideChat: [];
  "select-ai-session": [instanceId: string, sessionId: string];
}>();
const { t } = useI18n();

type StoryResourceAppOpenOption = { key: string; kind: "app"; app: LaunchableApp; label: string };
type StoryResourceThMiniAppOpenOption = { key: string; kind: "th-mini-app"; app: ThMiniAppRecord; label: string };
type StoryResourceThMiniAppCatalogOpenOption = { key: "th-mini-app-catalog"; kind: "th-mini-app-catalog"; label: string; icon: Component };
type StoryResourceRepositoryOpenOption = { key: string; kind: "repository"; page: StoryRepositoryPage; label: string; icon: Component };
type StoryResourceWebsiteOpenOption = { key: string; kind: "website"; url: string; label: string; icon: Component };
type StoryResourceSideChatOpenOption = { key: "side-chat"; kind: "side-chat"; label: string; icon: Component };
type StoryResourceOpenOption = StoryResourceAppOpenOption | StoryResourceThMiniAppOpenOption | StoryResourceThMiniAppCatalogOpenOption | StoryResourceRepositoryOpenOption | StoryResourceWebsiteOpenOption | StoryResourceSideChatOpenOption | { key: "remote-desktop"; kind: "remote-desktop"; label: string; icon: Component };

const REPOSITORY_OPEN_OPTIONS: readonly { page: StoryRepositoryPage; labelKey: string; icon: Component }[] = [
  { page: "files", labelKey: "stories.resources.files", icon: FolderTree },
  { page: "changes-review", labelKey: "stories.resources.reviewChanges", icon: FileDiff },
  { page: "worktrees", labelKey: "stories.resources.worktrees", icon: GitBranch },
];

const resourceMenuLabel = computed(() => resourceOpenBlocked.value ? t("stories.resources.selectAiSessionFirst") : t("sessions.browser.newTab"));
const targetAiSession = computed(() => props.targetInstance?.aiSessions.sessions.find((session) => session.id === props.targetAiSessionId && isAiSessionRootSession(session)));
const thMiniAppById = (appId: string) => props.thMiniApps.find((app) => app.id === appId && canOpenThMiniAppTab(app));
const resourceOpenBlocked = computed(() => !props.targetInstance || !props.targetAiSessionId);
const targetApps = computed(() => props.targetInstance && supportsApps(props.targetInstance) ? launchableAppsForInstance(props.targetInstance, t) : []);
const browserAvailable = computed(() => {
  const capabilities = props.targetInstance?.capabilities;
  return !!props.targetInstance && canUseDesktopBrowserContext()
    && (supportsBrowserTunnel(capabilities) || supportsDirectoryBrowserTunnel(capabilities));
});
const repositoryOpenOptions = computed<StoryResourceRepositoryOpenOption[]>(() => REPOSITORY_OPEN_OPTIONS.map((option) => ({
  key: `repository:${option.page}`,
  kind: "repository",
  page: option.page,
  label: t(option.labelKey),
  icon: option.icon,
})));
const sideChatAvailable = computed(() => storySideChatAvailable(props.targetInstance, props.targetAiSessionId));
const sideChatOptions = computed<StoryResourceSideChatOpenOption[]>(() => sideChatAvailable.value
  ? [{ key: "side-chat", kind: "side-chat", label: t("stories.resources.sideChat"), icon: MessageCircle }]
  : []);
const desktopAvailable = computed(() => props.canInteractRemoteDesktop === true && !!props.targetInstance && remoteDesktopAvailable(props.targetInstance));
const { shortcutKeys, websites, websiteUrls, websiteLimitReached, orderedFavoriteKeys, setFavoriteOrder, moveFavorite, toggleShortcut, toggleWebsite } = useStoryResourceFavorites(
  () => props.targetInstance?.id || "", () => props.favoriteOwnerId || "",
);
const thMiniAppCatalogOption = computed<StoryResourceThMiniAppCatalogOpenOption>(() => ({ key: "th-mini-app-catalog", kind: "th-mini-app-catalog", label: t("sessions.tabs.allThMiniApps"), icon: LayoutGrid }));
function thMiniAppOption(app: ThMiniAppRecord): StoryResourceThMiniAppOpenOption {
  return { key: `th-mini-app:${app.id}`, kind: "th-mini-app", app, label: app.name };
}
const openOptionGroups = computed(() => {
  const apps: StoryResourceOpenOption[] = targetApps.value.map((app) => ({ key: `app:${app.id}`, kind: "app", app, label: app.label }));
  if (desktopAvailable.value) apps.push({ key: "remote-desktop", kind: "remote-desktop", label: t("instances.remoteDesktop.title"), icon: Monitor });
  const thMiniApps: StoryResourceOpenOption[] = recentThMiniApps(props.thMiniApps).map(thMiniAppOption);
  if (hasMoreThMiniApps(props.thMiniApps)) thMiniApps.push(thMiniAppCatalogOption.value);
  return [
    { key: "apps", label: t("stories.resources.apps"), options: apps },
    { key: "th-mini-apps", label: t("sessions.tabs.thMiniApps"), options: thMiniApps },
    { key: "ai-sessions", label: t("sessions.title"), options: sideChatOptions.value },
    { key: "repository", label: t("stories.resources.repository"), options: repositoryOpenOptions.value },
  ].filter((group) => group.options.length);
});
const availableShortcuts = computed(() => {
  const options = [...openOptionGroups.value.flatMap((group) => group.options), ...props.thMiniApps.filter(canOpenThMiniAppTab).map(thMiniAppOption)];
  if (props.thMiniApps.length) options.push(thMiniAppCatalogOption.value);
  return new Map(options.map((option) => [option.key, option]));
});
function websiteOption(url: string, label: string): StoryResourceWebsiteOpenOption {
  return { key: favoriteWebsiteKey(url), kind: "website", url, label, icon: Globe2 };
}
const draggingFavoriteKey = ref("");
const favoriteDragRows = ref<FavoriteRowBounds[]>([]);
const favoritePreviewOrder = ref<string[]>([]);
const favoriteOrder = computed(() => favoritePreviewOrder.value.length ? favoritePreviewOrder.value : orderedFavoriteKeys.value);
const favoriteOptions = computed(() => {
  const available = new Map(availableShortcuts.value);
  if (browserAvailable.value) {
    for (const item of websites.value) {
      const option = websiteOption(item.url, item.name);
      available.set(option.key, option);
    }
  }
  return favoriteOrder.value.flatMap((key) => {
    const option = available.get(key);
    return option ? [option] : [];
  });
});
watch(() => [props.targetInstance?.id, props.targetAiSessionId, props.favoriteOwnerId, props.activeKey], resetFavoriteDrag);

function resetFavoriteDrag() {
  draggingFavoriteKey.value = "";
  favoriteDragRows.value = [];
  favoritePreviewOrder.value = [];
}
function startFavoriteDrag(event: DragEvent, key: string) {
  if (favoriteOptions.value.length < 2 || !event.dataTransfer) return;
  const target = event.currentTarget instanceof Element ? event.currentTarget : undefined;
  const list = target?.closest<HTMLElement>(".story-resource-favorites-list");
  if (!list) return;
  draggingFavoriteKey.value = key;
  favoriteDragRows.value = [...list.querySelectorAll<HTMLElement>("[data-favorite-key]")].flatMap((row) => {
    const rowKey = row.dataset.favoriteKey;
    if (!rowKey) return [];
    const bounds = row.getBoundingClientRect();
    return [{ key: rowKey, top: bounds.top, bottom: bounds.bottom, left: bounds.left, width: bounds.width }];
  });
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("application/x-taskhandoff-favorite", key);
}
function previewFavoriteDrop(event: DragEvent) {
  const sourceKey = draggingFavoriteKey.value;
  const list = event.currentTarget;
  if (!sourceKey || !favoriteDragRows.value.length || !(list instanceof HTMLElement)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const next = previewFavoriteOrder(favoriteDragRows.value, sourceKey, { x: event.clientX, y: event.clientY });
  if (next.some((key, index) => key !== favoritePreviewOrder.value[index]) || next.length !== favoritePreviewOrder.value.length) favoritePreviewOrder.value = next;
}
function commitFavoriteDrag(event: DragEvent) {
  if (!draggingFavoriteKey.value || !favoritePreviewOrder.value.length) return;
  event.preventDefault();
  setFavoriteOrder(favoritePreviewOrder.value);
  resetFavoriteDrag();
}
function moveFavoriteBy(index: number, direction: -1 | 1) {
  const source = favoriteOptions.value[index];
  const target = favoriteOptions.value[index + direction];
  if (source && target) moveFavorite(source.key, target.key);
}

const hasHomeLeadingContent = computed(() => favoriteOptions.value.length > 0 || (browserAvailable.value && Boolean(props.targetInstance)));
function isFavorite(option: StoryResourceOpenOption) {
  return option.kind === "website" ? websiteUrls.value.has(option.url) : shortcutKeys.value.includes(option.key);
}
function toggleFavorite(option: StoryResourceOpenOption) {
  if (option.kind === "website") toggleWebsite(option.url, option.label);
  else toggleShortcut(option.key);
}

function tabFavoriteOption(resource: StoryResourceRef, label: string, appId: unknown) {
  if (resource.kind === "embedded-browser") {
    const url = favoriteWebsiteUrl(resource.currentUrl ?? resource.initialUrl);
    return url && browserAvailable.value ? websiteOption(url, label) : undefined;
  }
  if (resource.kind === "th-mini-app") return availableShortcuts.value.get(`th-mini-app:${resource.appId}`);
  if (resource.kind === "repository") return availableShortcuts.value.get(`repository:${resource.page}`);
  if (resource.kind === "app-session") return typeof appId === "string" ? availableShortcuts.value.get(`app:${appId}`) : undefined;
  return availableShortcuts.value.get(resource.kind);
}
function openTargetBrowser(url?: string) {
  if (browserAvailable.value && props.targetInstance && props.targetAiSessionId) emit("openBrowser", props.targetInstance.id, url);
}
function openDesktop() {
  if (desktopAvailable.value && props.targetInstance && props.targetAiSessionId) emit("openRemoteDesktop", props.targetInstance.id, props.targetAiSessionId);
}
function openThMiniAppsCatalog() {
  if (props.targetInstance && props.targetAiSessionId) emit("openThMiniApps", props.targetInstance.id, props.targetAiSessionId);
}
function requestSideChat() {
  if (sideChatAvailable.value) emit("createSideChat");
}

const activeResource = computed(() => props.resources.find((resource) => storyResourceKey(resource) === props.activeKey));
const newTabVisible = computed(() => !resourceOpenBlocked.value && !activeResource.value);
const RESOURCE_TAB_REPLACE_SEQUENCE_MS = 420;
const resourceKeys = computed(() => props.resources.map(storyResourceKey));
const workspaceKeys = computed(() => props.resources.filter((resource) => resource.kind === "repository" && resource.page === "files").map(storyResourceKey));
const deferResourceTabEnter = ref(false);
let deferResourceTabEnterTimer: ReturnType<typeof setTimeout> | undefined;
function clearDeferResourceTabEnterTimer() {
  clearTimeout(deferResourceTabEnterTimer);
  deferResourceTabEnterTimer = undefined;
}
watch([resourceKeys, activeResource], ([keys, resource], [previousKeys, previousResource]) => {
  const key = resource ? storyResourceKey(resource) : "";
  clearDeferResourceTabEnterTimer();
  deferResourceTabEnter.value = false;
  if (!resource || previousResource || !key || !keys.includes(key) || previousKeys.includes(key)) return;
  deferResourceTabEnter.value = true;
  deferResourceTabEnterTimer = setTimeout(() => {
    deferResourceTabEnter.value = false;
    deferResourceTabEnterTimer = undefined;
  }, RESOURCE_TAB_REPLACE_SEQUENCE_MS);
});
onBeforeUnmount(clearDeferResourceTabEnterTimer);
const activeInstance = computed(() => props.instances.find((instance) => instance.id === activeResource.value?.instanceId));
const activeThMiniApp = computed(() => activeResource.value?.kind === "th-mini-app" ? thMiniAppById(activeResource.value.appId) : undefined);
const activeSession = computed<SessionTab | undefined>(() => {
  const resource = activeResource.value;
  const instance = activeInstance.value;
  if (!resource || !instance || resource.kind === "remote-desktop" || resource.kind === "th-mini-app-catalog") return undefined;
  if (resource.kind === "side-chat") {
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === resource.sideChatSessionId);
    if (!session) return undefined;
    return {
      key: storyResourceKey(resource),
      kind: "ai",
      label: t("stories.resources.sideChat"),
      status: session.status,
      aiSessions: [session],
    };
  }
  if (resource.kind === "th-mini-app") {
    const app = thMiniAppById(resource.appId);
    if (!app) return undefined;
    return {
      key: storyResourceKey(resource),
      kind: "th-mini-app",
      label: app.name,
      title: app.name,
      status: "open",
      source: {
        appId: app.id,
        aiSessionId: resource.aiSessionId,
        appRevision: app.revision,
        frontendDigest: app.frontend.digest,
        ...(app.storyId ? { storyId: app.storyId } : {}),
      },
    };
  }
  if (resource.kind === "app-session") return buildAppSessionTabs(instance, t).find((session) => session.key === resource.sessionId);
  if (resource.kind === "embedded-browser") return {
    key: storyResourceKey(resource),
    kind: "embedded-browser",
    label: EMBEDDED_BROWSER_APP_ID,
    title: resource.title || t("sessions.tabs.embeddedBrowser"),
    status: resource.status || "running",
    source: {
      browserTabId: resource.browserTabId,
      ...(resource.initialUrl ? { initialUrl: resource.initialUrl } : {}),
      ...(resource.currentUrl ? { currentUrl: resource.currentUrl } : {}),
      ...(resource.faviconUrl ? { faviconUrl: resource.faviconUrl } : {}),
    },
  };
  return {
    key: storyResourceKey(resource),
    kind: "repository",
    label: repositoryLabel(resource.page),
    status: "open",
    source: {
      sessionKind: resource.sessionKind,
      sessionId: resource.sessionId,
      ...(resource.cwdFolderId ? { cwdFolderId: resource.cwdFolderId } : {}),
      page: resource.page === "files" ? "workspace" : resource.page,
      initialView: resource.page === "changes-review" ? "changes" : "files",
      ...(resource.filePath ? { filePath: resource.filePath, fileRequestId: resource.fileRequestId } : {}),
    },
  };
});
const activeSideChatSession = computed<AiSessionSummary | undefined>(() => {
  const resource = activeResource.value;
  if (resource?.kind !== "side-chat") return undefined;
  return activeInstance.value?.aiSessions.sessions.find((session) => session.id === resource.sideChatSessionId);
});
function selectedSideChatSession(_instance: InstanceBoardItem, sessions?: AiSessionSummary[]) {
  const sideChatSessionId = activeResource.value?.kind === "side-chat" ? activeResource.value.sideChatSessionId : "";
  return sessions?.find((session) => session.id === sideChatSessionId);
}
function isSideChatPending(resource: StoryResourceRef) {
  return resource.kind === "side-chat" && Boolean(props.pendingKeys?.includes(storyResourceKey(resource)));
}
const tabItems = computed<StoryResourceTabItem[]>(() => props.resources.map((resource) => {
  const instance = props.instances.find(candidate => candidate.id === resource.instanceId);
  const app = resource.kind === "app-session" ? buildAppSessionTabs(instance, t).find(session => session.key === resource.sessionId) : undefined;
  const thMiniApp = resource.kind === "th-mini-app" ? thMiniAppById(resource.appId) : undefined;
  const instanceLabel = instance?.name || resource.instanceId;
  const sideChatNumber = resource.kind === "side-chat" ? storySideChatTabNumber(props.resources, resource) : 0;
  const label = resource.kind === "repository" ? repositoryLabel(resource.page)
    : resource.kind === "side-chat" ? (sideChatNumber <= 1 ? t("stories.resources.sideChat") : t("stories.resources.sideChatNumbered", { count: sideChatNumber }))
    : resource.kind === "th-mini-app" ? thMiniApp?.name || t("sessions.tabs.thMiniApps")
    : resource.kind === "th-mini-app-catalog" ? t("sessions.tabs.allThMiniApps")
    : resource.kind === "embedded-browser" ? resource.title || t("sessions.tabs.embeddedBrowser")
    : resource.kind === "remote-desktop" ? t("instances.remoteDesktop.title")
    : app?.title || app?.label || resource.sessionId;
  const favorite = tabFavoriteOption(resource, label, app?.source?.appId);
  const mentionCandidate = terminalTabMentionCandidate(resource.instanceId, app);
  return {
    key: storyResourceKey(resource), label, instanceLabel, description: `${label} · ${instanceLabel}`,
    thMiniApp,
    closeLabel: resource.kind === "app-session" ? t("stories.resources.stopApp") : t("stories.resources.closeTab"),
    kind: resource.kind === "repository" ? resource.page : resource.kind === "th-mini-app" ? "th-mini-app" : resource.kind === "th-mini-app-catalog" ? "th-mini-app-catalog" : resource.kind === "embedded-browser" || resource.kind === "remote-desktop" ? resource.kind : app?.kind === "terminal" ? "terminal" : "app",
    ...(resource.kind === "embedded-browser" && resource.faviconUrl ? { faviconUrl: resource.faviconUrl } : {}),
    ...(mentionCandidate ? { mentionCandidate } : {}),
    closing: props.closingKey === storyResourceKey(resource), rename: storyResourceRenameState(resource, instance),
    status: resource.kind === "side-chat" && isSideChatPending(resource) ? "pending" : resource.kind === "embedded-browser" ? resource.status : app?.status,
    ...(favorite ? { favorite: {
      selected: isFavorite(favorite),
      disabled: favorite.kind === "website" && websiteLimitReached.value && !isFavorite(favorite),
      toggle: () => toggleFavorite(favorite),
    } } : {}),
  };
}));

function storyResourceRenameState(resource: StoryResourceRef, instance: InstanceWithAiSessions | undefined): StoryResourceTabItem["rename"] {
  if (resource.kind !== "app-session" || !props.renameResource) return undefined;
  return canRenameAppSession(instance, resource.sessionId) ? "enabled" : "unavailable";
}

async function renameAppSessionResource(key: string, title: string) {
  const resource = props.resources.find((candidate) => storyResourceKey(candidate) === key);
  if (resource?.kind !== "app-session" || !props.renameResource) return;
  await props.renameResource(resource.instanceId, resource.sessionId, title);
}

function supportsApps(instance: InstanceWithAiSessions) { return normalizeControlledInstanceCapabilities(instance.capabilities).features.appRuntime; }
function optionDisabled(option: StoryResourceOpenOption) {
  return resourceOpenBlocked.value || (option.kind === "app" && props.launching);
}
function runOpenOption(option: StoryResourceOpenOption) {
  if (optionDisabled(option)) return;
  if (option.kind === "side-chat") requestSideChat();
  else if (option.kind === "website") openTargetBrowser(option.url);
  else if (option.kind === "remote-desktop") openDesktop();
  else if (option.kind === "th-mini-app-catalog") openThMiniAppsCatalog();
  else if (option.kind === "th-mini-app") emit("openThMiniApp", props.targetInstance!.id, option.app.id);
  else if (option.kind === "app") launchTargetApp(option.app.id);
  else openTargetRepository(option.page);
}
function openCatalogThMiniApp(appId: string) {
  const resource = activeResource.value;
  if (resource?.kind === "th-mini-app-catalog") emit("openThMiniApp", resource.instanceId, appId);
}
function launchTargetApp(appId: string, _cwdFolderId?: string, profileId?: string) {
  const thMiniApp = thMiniAppById(appId);
  if (thMiniApp && props.targetInstance) {
    emit("openThMiniApp", props.targetInstance.id, thMiniApp.id);
    return;
  }
  if (!props.targetInstance || !targetAiSession.value?.cwd) return;
  emit("launchApp", props.targetInstance, appId, undefined, { cwd: targetAiSession.value.cwd, ...(profileId ? { profileId } : {}) });
}
function openTargetRepository(page: StoryRepositoryPage) {
  if (!props.targetInstance || !props.targetAiSessionId) return;
  emit("openRepository", props.targetInstance.id, "ai-session", props.targetAiSessionId, page, undefined, targetAiSession.value?.cwdFolderId);
}
function repositoryLabel(page: StoryRepositoryPage) {
  if (page === "changes-review") return t("stories.resources.reviewChanges");
  if (page === "worktrees") return t("stories.resources.worktrees");
  return t("stories.resources.files");
}
function openRepositoryFromContent(target: RepositoryWorkspaceTabTarget) {
  const resource = activeResource.value;
  if (!resource) return;
  emit("openRepository", resource.instanceId, target.sessionKind, target.sessionId, target.page === "changes-review" || target.page === "worktrees" ? target.page : "files", target.filePath, target.cwdFolderId);
}
const idleActionLabel = (_instance: InstanceBoardItem, _action: unknown, label: string) => label;
const notBusy = () => false;
const noSelectedAiSession = (_instance: InstanceBoardItem, _sessions?: AiSessionSummary[]) => undefined;
</script>

<style scoped>
.story-resource-sidebar { display:grid; grid-template-rows:auto minmax(0,1fr); width:100%; height:100%; min-width:0; min-height:0; overflow:hidden; background:var(--terminal-bg); color:var(--terminal-text); }
.story-resource-sidebar.header-embedded { grid-template-rows:minmax(0,1fr); }
.story-resource-sidebar.panel-hidden { display:none; }
.story-resource-body { display:grid; grid-template-rows:minmax(0,1fr); min-width:0; min-height:0; overflow:hidden; }
.story-resource-header { display:flex; min-width:0; height:40px; align-items:stretch; padding-inline:8px; border-bottom:1px solid var(--line); background:var(--surface-raised); color:var(--text-muted); }
.story-resource-header.in-titlebar { flex:1 1 auto; height:var(--control-plane-titlebar-height, 42px); padding-inline:0 8px; border-bottom:0; background:transparent; }
.story-resource-header.in-titlebar :deep(.session-tab-strip-frame) { flex:0 1 auto; min-width:0; }
.story-resource-empty { display:grid; place-items:center; align-content:center; gap:8px; min-width:0; min-height:0; overflow:auto; padding:24px; background:var(--terminal-bg); color:var(--text-muted); text-align:center; }
.story-resource-empty strong { color:var(--text); font-size:13px; font-weight:500; }
.story-resource-empty-hint { max-width:280px; font-size:12px; }
.story-resource-home-scroll { min-width:0; min-height:0; }
.story-resource-home { --story-resource-row-inset:8px; box-sizing:border-box; display:grid; width:min(100%,600px); min-width:0; gap:20px; margin-inline:auto; padding:clamp(28px,6%,48px) clamp(14px,4%,28px) 28px; }
.story-resource-favorites { min-width:0; }
.story-resource-favorites > h2 { display:flex; align-items:center; gap:6px; margin:0 0 4px; padding-inline:var(--story-resource-row-inset); color:var(--text-muted); font-size:12px; line-height:18px; font-weight:500; }
.story-resource-favorites-list { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,160px),1fr)); gap:2px 8px; list-style:none; margin:0; padding:0; }
.story-resource-favorites-list > [data-dragging] { opacity:.55; }
.story-resource-favorites-list > .favorite-row-move { transition:transform 160ms ease; }
@media (prefers-reduced-motion: reduce) { .story-resource-favorites-list > .favorite-row-move { transition:none; } }
.story-resource-shortcuts { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr)); align-items:start; min-width:0; gap:16px; }
.story-resource-shortcuts.has-divider { border-top:1px solid var(--line-subtle); padding-top:14px; }
.story-resource-shortcut-group { min-width:0; }
.story-resource-shortcut-group > h2 { margin:0 0 4px; padding-inline:var(--story-resource-row-inset); color:var(--text-muted); font-size:12px; line-height:18px; font-weight:500; }
.story-resource-shortcut-list { display:grid; gap:2px; list-style:none; margin:0; padding:0; }
.story-resource-content { min-width:0; min-height:0; }
.story-resource-side-chat-panel { min-width:0; min-height:0; }
@media (min-width: 921px) { .story-resource-side-chat-panel.session-ai-panel { padding-left:0; } }
.story-resource-spinner { animation: story-resource-spin 1.1s linear infinite; }
@keyframes story-resource-spin { to { transform:rotate(360deg); } }
:global(.story-resource-target-label) { display:flex; align-items:center; gap:6px; min-width:0; }
:global(.story-resource-target-instance), :global(.story-resource-target-node) { display:inline-flex; align-items:center; gap:var(--control-plane-menu-icon-gap); min-width:0; }
:global(.story-resource-target-instance > strong), :global(.story-resource-target-node > span) { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; letter-spacing:0; }
:global(.story-resource-target-instance > strong) { font-size:12px; font-weight:500; }
:global(.story-resource-target-node) { color:var(--text-muted); font-size:12px; font-weight:400; }
:global(.story-resource-target-instance > svg), :global(.story-resource-target-node > svg) { flex:0 0 auto; }
:global(.story-resource-target-separator) { flex:0 0 auto; color:var(--line-strong); }
:global(.app-launch-menu-item.story-resource-menu-item) { min-height:32px; }
:global(.app-launch-menu.story-resource-add-menu .app-launch-menu-item) { font-size:13px; font-weight:400; }
:global(.app-launch-menu.story-resource-add-menu .app-launch-menu-item strong) { font-size:13px; font-weight:400; }
.story-resource-instance-status { width:7px; height:7px; flex:0 0 auto; border-radius:50%; background:var(--text-muted); }
.story-resource-instance-status[data-state="online"] { background:var(--status-success); }
</style>
