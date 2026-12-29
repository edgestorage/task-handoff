<template>
  <template v-for="app in apps" :key="app.id">
    <DropdownMenuSub v-if="app.supportsProfiles">
      <DropdownMenuSubTrigger class="app-launch-menu-item app-launch-menu-app-item" :class="{ 'app-launch-menu-app-item--single-line': singleLineApps }" :disabled="launching">
        <AppLaunchIcon :app="app" />
        <span>
          <strong>{{ app.label }}</strong>
          <small v-if="!singleLineApps">{{ defaultProfile ? defaultProfileLabel(defaultProfile) : app.id }}</small>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent class="app-launch-menu">
        <ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll" @pointerenter="emit('submenuPointerEnter', $event)" @pointerleave="emit('submenuPointerLeave', $event)">
          <DropdownMenuItem v-for="profile in orderedProfiles" :key="profile.id" class="app-launch-menu-item" :disabled="launching" @select="selectProfile(app.id, profile)">
            <Globe2 :size="14" />
            <span>
              <strong>{{ profileLabel(profile) }}</strong>
              <small>{{ profileMeta(profile) }}</small>
            </span>
            <Badge v-if="profile.isDefault && !usesDefaultProfileName(profile)" variant="secondary">{{ t("sessions.tabs.profileDefault") }}</Badge>
          </DropdownMenuItem>
          <p v-if="profilesQuery.isPending.value" class="app-launch-project-empty">{{ t("sessions.tabs.profileLoading") }}</p>
          <p v-else-if="profilesQuery.isError.value" class="app-launch-project-empty">{{ t("sessions.tabs.profileLoadFailed") }}</p>
          <DropdownMenuSeparator />
          <DropdownMenuItem class="app-launch-menu-item" :disabled="launching" @select="$emit('launch', app.id)">
            <Globe2 :size="14" />
            <span>
              <strong>{{ t("sessions.tabs.profileTemporary") }}</strong>
              <small>{{ t("sessions.tabs.profileTemporaryDescription") }}</small>
            </span>
          </DropdownMenuItem>
        </ScrollArea>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
    <DropdownMenuSub v-else-if="app.supportsCwdSelection && cwdSelection">
      <DropdownMenuSubTrigger class="app-launch-menu-item app-launch-menu-app-item" :class="{ 'app-launch-menu-app-item--single-line': singleLineApps }" :disabled="launching" @click.prevent.stop="$emit('launch', app.id)">
        <AppLaunchIcon :app="app" />
        <span>
          <strong>{{ app.label }}</strong>
          <small v-if="!singleLineApps">{{ app.description || app.id }}</small>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent :class="submenuClass || 'app-launch-menu'">
        <ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll" @pointerenter="emit('submenuPointerEnter', $event)" @pointerleave="emit('submenuPointerLeave', $event)">
          <div class="app-launch-project-search" @click.stop @keydown.stop>
            <Search :size="13" />
            <input v-model="folderSearch" type="search" :placeholder="t('sessions.tabs.searchProjects')" :aria-label="t('sessions.tabs.searchProjects')" />
          </div>
          <DropdownMenuItem v-for="folder in filteredCwdFolders" :key="`${app.id}-${folder.id}`" class="app-launch-menu-item" :disabled="launching" @select="$emit('launch', app.id, folder.id)">
            <Folder :size="14" />
            <span>
              <strong>{{ nodeLocalFolderDisplayName(folder, locale) }}</strong>
              <small>{{ folder.path }}</small>
            </span>
          </DropdownMenuItem>
          <p v-if="!filteredCwdFolders.length" class="app-launch-project-empty">{{ t("sessions.tabs.noProjects") }}</p>
          <DropdownMenuSeparator />
          <DropdownMenuItem class="app-launch-menu-item" :disabled="launching" @select="$emit('new-project')">
            <FolderPlus :size="14" />
            <span><strong>{{ t("sessions.tabs.newProject") }}</strong><small>{{ t("sessions.tabs.addFolderFromNode") }}</small></span>
          </DropdownMenuItem>
        </ScrollArea>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
    <DropdownMenuItem v-else class="app-launch-menu-item app-launch-menu-app-item" :class="{ 'app-launch-menu-app-item--single-line': singleLineApps }" :disabled="launching" @select="$emit('launch', app.id)">
      <AppLaunchIcon :app="app" />
      <span>
        <strong>{{ app.label }}</strong>
        <small v-if="!singleLineApps">{{ app.description || app.id }}</small>
      </span>
    </DropdownMenuItem>
  </template>
  <slot name="app-actions" />
  <template v-if="thMiniApps && miniAppsAvailable">
    <DropdownMenuSeparator v-if="apps.length || hasAppActions" />
    <DropdownMenuLabel class="app-launch-menu-label">{{ t("sessions.tabs.thMiniApps") }}</DropdownMenuLabel>
    <template v-for="app in recentThMiniAppItems" :key="`th-mini-app-${app.id}`">
      <DropdownMenuSub v-if="thMiniAppDebugAvailable || app.retention === 'temporary'">
        <DropdownMenuSubTrigger class="app-launch-menu-item" :disabled="launching">
          <ThMiniAppIcon :app="app" :size="14" />
          <span>
            <strong>{{ app.name }}</strong>
            <small>{{ app.description || `${t("sessions.tabs.thMiniAppRevision", { revision: app.revision })} · ${app.id}` }}</small>
          </span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent class="app-launch-menu">
          <DropdownMenuItem class="app-launch-menu-item" :disabled="launching" @select="$emit('launch', app.id)">
            <Boxes :size="14" />
            <span>
              <strong>{{ t("common.actions.open") }}</strong>
              <small>{{ t("sessions.tabs.thMiniAppOpenDescription") }}</small>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem v-if="app.retention === 'temporary'" class="app-launch-menu-item" @select="saveMiniApp(app)">
            <Star :size="14" />{{ t('instances.settings.miniSave') }}
          </DropdownMenuItem>
          <DropdownMenuItem v-if="thMiniAppDebugAvailable" class="app-launch-menu-item" :disabled="launching" @select="$emit('debugLaunch', app.id)">
            <Bug :size="14" />
            <span>
              <strong>{{ t("sessions.tabs.thMiniAppDebugOpen") }}</strong>
              <small>{{ t("sessions.tabs.thMiniAppDebugOpenDescription") }}</small>
            </span>
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem
        v-else
        class="app-launch-menu-item"
        :disabled="launching"
        @select="$emit('launch', app.id)"
      >
        <ThMiniAppIcon :app="app" :size="14" />
        <span>
          <strong>{{ app.name }}</strong>
          <small>{{ app.description || `${t("sessions.tabs.thMiniAppRevision", { revision: app.revision })} · ${app.id}` }}</small>
        </span>
      </DropdownMenuItem>
    </template>
    <DropdownMenuItem
      class="app-launch-menu-item"
      :disabled="launching"
      @select="$emit('more-th-mini-apps')"
    >
      <LayoutGrid :size="14" />
      <span>
        <strong>{{ t("sessions.tabs.allThMiniApps") }}</strong>
        <small>{{ t('instances.settings.miniMine') }} · {{ t('instances.settings.miniHistory') }} · {{ t('instances.settings.thMiniAppStoreTabStore') }}</small>
      </span>
    </DropdownMenuItem>
  </template>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Boxes, Bug, Folder, FolderPlus, Globe2, LayoutGrid, Search, Star } from "@lucide/vue";
import type { AppProfile } from "@task-handoff/protocol/app-profiles";
import { supportsControlledInstanceThMiniAppDebug, supportsControlledInstanceThMiniApps } from "@task-handoff/protocol/control-plane";
import { isFeatureEnabled } from "../../../lib/featureFlags";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import type { InstanceBoardItem, NodeLocalFolder } from "../../../api/types";
import { Badge } from "../../../components/ui/badge";
import { nodeLocalFolderDisplayName } from "../nodePath";
import { filterInstanceCwdFolders, selectableInstanceCwdFolders } from "./instanceCwdFolders";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import type { LaunchableApp } from "../useInstanceSessions";
import AppLaunchIcon from "./AppLaunchIcon.vue";
import { recentThMiniApps } from "./thMiniAppLaunch";
import ThMiniAppIcon from "./ThMiniAppIcon.vue";
import { useSaveMiniApp } from "./useSaveMiniApp";
import { useBrowserProfiles, usesDefaultProfileName } from "../useBrowserProfiles";
import { formatBytes } from "../../../i18n/presentation";
import { useControlPlaneLocale } from "../../../i18n/index";
import { canUseDesktopThMiniAppDebug } from "../../../lib/desktopBridge";

const props = withDefaults(defineProps<{
  apps: LaunchableApp[];
  cwdSelection?: boolean;
  folders?: NodeLocalFolder[];
  instance: InstanceBoardItem;
  launching: boolean;
  thMiniApps?: ThMiniAppRecord[];
  hasAppActions?: boolean;
  singleLineApps?: boolean;
  submenuClass?: string;
}>(), {
  cwdSelection: true,
  hasAppActions: false,
  singleLineApps: false,
});
const { t } = useI18n();
const { locale } = useControlPlaneLocale();

const emit = defineEmits<{
  launch: [appId: string, cwdFolderId?: string, profileId?: string];
  debugLaunch: [appId: string];
  focusSession: [sessionId: string];
  "more-th-mini-apps": [];
  "new-project": [];
  submenuPointerEnter: [event: PointerEvent];
  submenuPointerLeave: [event: PointerEvent];
}>();

const folderSearch = ref("");
const cwdFolders = computed(() => selectableInstanceCwdFolders(props.instance, props.folders || []));
const filteredCwdFolders = computed(() => filterInstanceCwdFolders(cwdFolders.value, folderSearch.value));
const recentThMiniAppItems = computed(() => recentThMiniApps(props.thMiniApps || []));
const miniAppsAvailable = computed(() => isFeatureEnabled("thMiniApps") && supportsControlledInstanceThMiniApps(props.instance.capabilities));
const { saveMiniApp } = useSaveMiniApp();
const thMiniAppDebugAvailable = computed(() => canUseDesktopThMiniAppDebug()
  && supportsControlledInstanceThMiniAppDebug(props.instance.capabilities));

const profileApps = computed(() => props.apps.filter((app) => app.supportsProfiles === true));
const profilesEnabled = computed(() => profileApps.value.length > 0 && Boolean(props.instance?.id));
const profileAppId = computed(() => profileApps.value[0]?.id || "chromium");
// 菜单只在打开时挂载，Profile 列表因此按需加载并复用同一权威查询。
const { query: profilesQuery, profiles, defaultProfile } = useBrowserProfiles({
  instanceId: () => props.instance?.id || "",
  appId: profileAppId,
  enabled: profilesEnabled,
});

// 默认 Profile 排在最前，作为启动入口的预选目标。
const orderedProfiles = computed(() => [...profiles.value].sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.name.localeCompare(right.name)));

// 运行中的 Profile 直接聚焦已有会话，不再发起必然失败的重复启动。
function selectProfile(appId: string, profile: AppProfile) {
  if (profile.runningSessionId) emit("focusSession", profile.runningSessionId);
  else emit("launch", appId, undefined, profile.id);
}

// 副标题只展示用户关心的状态：运行中的会话优先，其次该 Profile 的磁盘占用。
// 占用统计取自权威列表接口，失败或旧实例未上报时降级为明确的不可用提示，不暴露 brp_ 内部 ID。
function profileMeta(profile: AppProfile) {
  if (profile.runningSessionId) return t("sessions.tabs.profileRunning");
  return profile.diskUsageBytes === undefined
    ? t("sessions.tabs.profileDiskUnknown")
    : t("sessions.tabs.profileDiskUsage", { size: formatBytes(profile.diskUsageBytes, locale.value) });
}

/** The untouched default profile shows the localized name instead of the placeholder. */
function profileLabel(profile: AppProfile) {
  return usesDefaultProfileName(profile) ? t("sessions.tabs.profileDefault") : profile.name;
}

function defaultProfileLabel(profile: AppProfile) {
  return usesDefaultProfileName(profile) ? t("sessions.tabs.profileDefault") : t("sessions.tabs.profileDefaultHint", { name: profile.name });
}

</script>

<style scoped>
:global(.app-launch-menu) {
  --app-launch-menu-chrome: 12px;
  display: flex;
  flex-direction: column;
  width: min(220px, var(--reka-dropdown-menu-content-available-width));
  max-height: var(--reka-dropdown-menu-content-available-height);
  gap: 2px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-popover);
  padding: 5px;
}

:global(.board-launch-menu) {
  --app-launch-menu-chrome: 12px;
  display: flex;
  flex-direction: column;
  max-height: var(--reka-dropdown-menu-content-available-height);
}

:global(.app-launch-menu-scroll) {
  min-height: 0;
  max-height: calc(var(--reka-dropdown-menu-content-available-height) - var(--app-launch-menu-chrome, 12px));
}

:global(.app-launch-menu-scroll > [data-task-handoff-scroll-viewport]) {
  display: grid;
  align-content: start;
  gap: 2px;
  height: auto;
  max-height: inherit;
}

:global(.app-launch-menu-item) {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 42px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--control-plane-menu-text);
  cursor: pointer;
  padding: 0 9px;
  text-align: left;
}

:global(.app-launch-menu-app-item--single-line) {
  min-height: 32px;
}

:global(.app-launch-menu-item:hover),
:global(.app-launch-menu-item:focus-visible),
:global(.app-launch-menu-item[data-highlighted]) {
  background: var(--surface-hover);
  color: var(--control-plane-menu-hover-text);
  outline: none;
}

:global(.app-launch-menu-item[data-disabled]) {
  cursor: default;
  opacity: 0.52;
}

:global(.app-launch-menu .app-launch-menu-item span) {
  display: grid;
  min-width: 0;
  gap: 2px;
}

:global(.app-launch-menu .app-launch-menu-item strong),
:global(.app-launch-menu .app-launch-menu-item small) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.25;
}

:global(.app-launch-menu .app-launch-menu-item strong) {
  font-size: 12px;
}

:global(.app-launch-menu .app-launch-menu-item small) {
  color: var(--text-muted);
  font-size: 11px;
}

:global(.app-launch-project-search) {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  border-bottom: 1px solid var(--line);
  color: var(--text-muted);
  margin-bottom: 2px;
  padding: 0 8px 4px;
}

:global(.app-launch-project-search input) {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--control-plane-menu-text);
  font-size: 12px;
  outline: none;
}

:global(.app-launch-project-empty) {
  display: grid;
  place-items: center;
  min-height: 64px;
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  text-align: center;
}

:global(.app-launch-menu .app-launch-menu-item strong),
:global(.board-launch-menu .app-launch-menu-item strong) {
  font-weight: 500;
}

:global(.app-launch-menu .app-launch-menu-item small),
:global(.board-launch-menu .app-launch-menu-item small) {
  font-weight: 400;
}
</style>
