<template>
  <div
    class="control-plane-shell"
    :class="{ 'standalone-instance-detail': standaloneMode, 'main-window-compact': mainWindowCompactMode, 'compact-shell-mode': compactShellMode, 'has-security-warning': cloudDeviceTrustAutoApproveWarning }"
    :data-header-density="effectiveHeaderDensity"
  >
    <DefineAiSessionListToggle>
      <TooltipProvider v-if="aiSessionListToggleVisible" :delay-duration="120">
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="ai-session-list-toggle"
              :aria-label="aiSessionListToggleLabel"
              :aria-expanded="aiSessionListVisible"
              :title="aiSessionListToggleLabel"
              @pointerdown.stop
              @click.stop="toggleAiSessionList"
              @dblclick.stop
            >
              <PanelLeftClose v-if="aiSessionListVisible" :size="16" stroke-width="1.8" />
              <PanelLeftOpen v-else :size="16" stroke-width="1.8" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" :side-offset="8">{{ aiSessionListToggleLabel }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </DefineAiSessionListToggle>
    <ContextMenu>
      <ContextMenuTrigger as-child :disabled="compactShellMode">
    <template v-if="!compactShellMode">
    <header class="control-plane-topbar" @dblclick="controlWindow('toggle-maximize')">
      <div class="topbar-left">
        <div
          v-if="showCustomWindowControls"
          class="desktop-window-controls"
          :aria-label="t('navigation.windowControls')"
        >
          <button type="button" class="window-control close" :aria-label="t('common.actions.close')" :title="t('common.actions.close')" @click.stop="controlWindow('close')">
            <X :size="11" />
          </button>
          <button type="button" class="window-control minimize" :aria-label="t('common.actions.minimize')" :title="t('common.actions.minimize')" @click.stop="controlWindow('minimize')">
            <Minus :size="11" />
          </button>
          <button type="button" class="window-control maximize" :aria-label="t('common.actions.maximize')" :title="t('common.actions.maximize')" @click.stop="controlWindow('toggle-maximize')">
            <Maximize2 :size="10" />
          </button>
        </div>
        <div
          v-else-if="showNativeWindowControlSpace"
          class="desktop-window-controls native-window-control-space macos-native-window-control-space"
          aria-hidden="true"
        />
        <TooltipProvider v-if="storySidebarToggleVisible" :delay-duration="120">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="story-sidebar-toggle"
                :aria-label="t(storySidebarCollapsed ? 'stories.sidebar.expand' : 'stories.sidebar.collapse')"
                :aria-expanded="!storySidebarCollapsed"
                :title="t(storySidebarCollapsed ? 'stories.sidebar.expand' : 'stories.sidebar.collapse')"
                @pointerdown.stop
                @click.stop="toggleStorySidebar"
                @dblclick.stop
              >
                <PanelLeftClose v-if="!storySidebarCollapsed" :size="16" stroke-width="1.8" />
                <PanelLeftOpen v-else :size="16" stroke-width="1.8" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t(storySidebarCollapsed ? "stories.sidebar.expand" : "stories.sidebar.collapse") }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <div v-if="settingsMode" class="control-plane-title settings-topbar-title">
          <Button variant="ghost" size="sm" @click="closeSettings" @dblclick.stop>
            <ArrowLeft :size="15" aria-hidden="true" />{{ t("common.actions.back") }}
          </Button>
          <strong>{{ t("navigation.settings") }}</strong>
        </div>
        <div v-else-if="(storyMode || agentMode) && !standaloneMode" class="control-plane-title control-plane-instance-switcher-shell">
          <span class="control-plane-kicker">{{ topbarKicker }}</span>
          <DropdownMenu :open="nodeFilterOpen" @update:open="nodeFilterOpen = $event">
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                class="control-plane-instance-switcher"
                :aria-label="t('navigation.nodes')"
                @dblclick.stop
              >
                <span class="control-plane-instance-switcher-title">
                  <strong>{{ nodeFilterTitle }}</strong>
                  <ChevronDown class="control-plane-instance-switcher-chevron" :size="16" aria-hidden="true" />
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="control-plane-node-filter-menu" align="start" :collision-padding="12" :side-offset="8">
              <ScrollArea
                class="control-plane-node-filter-menu-scroll"
                :horizontal="false"
                :style="{ '--node-filter-menu-items': String(nodeFilterOptions.length + 1) }"
              >
                <div class="control-plane-node-filter-menu-list">
                  <DropdownMenuItem
                    class="control-plane-node-filter-menu-item control-plane-node-filter-menu-all"
                    :class="{ selected: nodeFilter.kind === 'all' }"
                    :aria-current="nodeFilter.kind === 'all' ? 'true' : undefined"
                    @select="selectAllNodes"
                  >
                    <ConnectionStatusIcon kind="node" />
                    <span class="control-plane-node-filter-menu-copy">
                      <strong>{{ t("instances.board.allNodes") }}</strong>
                    </span>
                    <Check v-if="nodeFilter.kind === 'all'" class="control-plane-node-filter-menu-check" aria-hidden="true" />
                  </DropdownMenuItem>
                  <div
                    v-for="node in nodeFilterOptions"
                    :key="node.id"
                    class="control-plane-node-filter-menu-item"
                    :class="{ selected: nodeIsSelected(nodeFilter, node.id) }"
                  >
                    <button
                      type="button"
                      class="control-plane-node-filter-menu-main"
                      :aria-current="nodeIsSelected(nodeFilter, node.id) ? 'true' : undefined"
                      @click="selectNodeFilter(node.id, $event)"
                    >
                      <ConnectionStatusIcon kind="node" :state="visibleNodeLoadState(node.id) === 'paused' ? 'paused' : node.status" />
                      <span class="control-plane-node-filter-menu-copy">
                        <strong>{{ node.name }}</strong>
                      </span>
                    </button>
                    <span v-if="visibleNodeLoadState(node.id) === 'paused'" class="control-plane-node-filter-menu-load" data-state="paused">
                      <Pause :size="13" aria-hidden="true" />
                      <span>{{ nodeLoadLabel.paused }}</span>
                    </span>
                    <span v-else-if="visibleNodeLoadState(node.id) === 'loading'" class="control-plane-node-filter-menu-load">
                      <LoaderCircle class="control-plane-node-filter-menu-spin" :size="13" aria-hidden="true" />
                      <span>{{ nodeLoadLabel.loading }}</span>
                    </span>
                    <button
                      v-else-if="visibleNodeLoadState(node.id) === 'unavailable'"
                      type="button"
                      class="control-plane-node-filter-menu-load control-plane-node-filter-menu-retry"
                      data-state="warning"
                      :title="nodeLoadRetryTitle(node.name)"
                      :aria-label="nodeLoadRetryTitle(node.name)"
                      :disabled="reloadingNodeIds.has(node.id)"
                      @click.stop="reloadNodeCatalog(node.id)"
                    >
                      <LoaderCircle v-if="reloadingNodeIds.has(node.id)" class="control-plane-node-filter-menu-spin" :size="13" aria-hidden="true" />
                      <CircleAlert v-else :size="13" aria-hidden="true" />
                      <span>{{ nodeLoadLabel.unavailable }}</span>
                      <RefreshCw v-if="!reloadingNodeIds.has(node.id)" :size="12" aria-hidden="true" />
                    </button>
                    <Checkbox
                      class="control-plane-node-filter-menu-checkbox"
                      :aria-label="node.name"
                      :model-value="nodeIsSelected(nodeFilter, node.id)"
                      @update:model-value="toggleNodeFilter(node.id, $event === true)"
                    />
                  </div>
                </div>
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div v-else class="control-plane-title control-plane-instance-switcher-shell">
          <span v-if="!standaloneMode" class="control-plane-kicker">{{ topbarKicker }}</span>
          <DropdownMenu :open="instanceSwitcherOpen" @update:open="updateInstanceSwitcherOpen">
            <DropdownMenuTrigger as-child>
              <button
                ref="instanceSwitcherElement"
                type="button"
                class="control-plane-instance-switcher"
                :data-overflow="instanceSwitcherOverflow ? 'true' : undefined"
                :aria-label="t('instances.list.switchInstance')"
                @dblclick.stop
              >
              <span ref="instanceSwitcherTitleElement" class="control-plane-instance-switcher-title">
                <span v-if="standaloneMode" class="control-plane-instance-switcher-icon" aria-hidden="true">
                  <InstanceRuntimeIcon :runtime-type="topbarRuntimeType" />
                </span>
                <TooltipProvider :delay-duration="120">
                  <Tooltip :disabled="!topbarNodeName || instanceSwitcherOpen">
                    <TooltipTrigger as-child>
                      <strong>{{ topbarTitle }}</strong>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" :side-offset="8">{{ topbarNodeName }}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <ChevronDown class="control-plane-instance-switcher-chevron" :size="16" aria-hidden="true" />
              </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="control-plane-instance-menu" align="start" :collision-padding="12" :side-offset="8">
            <ScrollArea
              class="control-plane-instance-menu-scroll"
              :horizontal="false"
              :style="{ '--instance-menu-rows': String(Math.max(switcherInstances.length, 1)), '--instance-menu-groups': String(switcherMenuGroupCount), '--instance-menu-row-height': switcherGroupedByNode ? 'var(--instance-menu-row-height-compact)' : undefined }"
            >
              <div class="control-plane-instance-menu-list">
                <template v-for="group in switcherInstanceGroups" :key="group.key">
                  <DropdownMenuLabel v-if="switcherGroupedByNode" class="control-plane-instance-menu-group">
                    {{ group.label }}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    v-for="instance in group.instances"
                    :key="instance.id"
                    class="control-plane-instance-menu-item"
                    :class="{ selected: instance.id === selectedInstanceId }"
                    :aria-current="instance.id === selectedInstanceId ? 'true' : undefined"
                    @select="selectInstance(instance.id)"
                  >
                    <ConnectionStatusIcon kind="instance" :runtime-type="instance.runtime?.type" :state="instance.connectionStatus" />
                    <span class="control-plane-instance-menu-copy">
                      <strong>{{ switcherInstanceName(instance) }}</strong>
                      <small v-if="!switcherGroupedByNode">{{ switcherNodeName(instance) }}</small>
                    </span>
                    <Check v-if="instance.id === selectedInstanceId" class="control-plane-instance-menu-check" aria-hidden="true" />
                  </DropdownMenuItem>
                </template>
                <DropdownMenuLabel v-if="!switcherInstances.length" class="control-plane-instance-menu-empty">
                  {{ t("instances.list.noMatches") }}
                </DropdownMenuLabel>
              </div>
            </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div v-if="!standaloneMode" ref="workbenchActions" class="control-plane-actions" @dblclick.stop>
        <TooltipProvider v-if="updateIndicatorVisible" :delay-duration="120">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                class="control-plane-icon-button update-indicator"
                :aria-label="updateIndicatorLabel"
                @click="openUpdateCenter($event, updatesIndicator.targetId)"
              >
                <Download :size="15" aria-hidden="true" />
                <svg v-if="updatesIndicator.active" class="update-indicator-ring" viewBox="0 0 32 32" aria-hidden="true">
                  <circle class="update-indicator-track" cx="16" cy="16" r="13" />
                  <circle :class="{ 'update-indicator-stage': updatesIndicator.percent === undefined }" cx="16" cy="16" r="13" pathLength="100"
                    :stroke-dasharray="`${updatesIndicator.percent ?? 25} 100`" />
                </svg>
                <span v-else-if="updateIndicatorDotVisible" class="update-indicator-dot" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ updateIndicatorLabel }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <div id="workbench-floating-panel-actions" class="contents" />
        <span class="story-resource-toggle-divider workbench-leading-divider" aria-hidden="true" />
        <div class="workbench-view-switcher" :class="{ inactive: settingsMode }" :data-active-view="workbenchView" :data-option-count="workbenchViewOptions.length" :style="workbenchViewSwitcherStyle" :aria-label="t('navigation.workbenchView')">
          <button
            v-for="option in workbenchViewOptions"
            :key="option.value"
            type="button"
            class="workbench-view-option"
            :class="{ active: !settingsMode && workbenchView === option.value }"
            :aria-pressed="!settingsMode && workbenchView === option.value"
            @click="setWorkbenchView(option.value)"
          >
            <component :is="option.icon" :size="15" />
            <span>{{ option.label }}</span>
          </button>
        </div>
        <Button v-if="showManualRefresh" variant="outline" size="sm" :aria-label="t('common.actions.refresh')" :title="t('common.actions.refresh')" :disabled="refreshing" @click="refresh">
          <RefreshCw :size="15" />
          <span>{{ t("common.actions.refresh") }}</span>
        </Button>
        <template v-if="desktopBridge">
          <Button variant="ghost" size="sm" class="control-plane-settings-trigger" :class="{ active: settingsMode }" :aria-label="t('navigation.settings')" :title="t('navigation.settings')" :aria-pressed="settingsMode" @click="toggleSettings">
            <Settings :size="15" />
            <span>{{ t("navigation.settings") }}</span>
          </Button>
        </template>
        <DropdownMenu v-else>
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm" class="control-plane-user-trigger" :class="{ active: settingsMode }" :aria-label="t('navigation.userMenu')" :title="t('navigation.userMenu')">
              <UserRound :size="15" />
              <span>{{ userMenuLabel }}</span>
              <ChevronDown :size="13" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent class="control-plane-user-menu" align="end" :collision-padding="12" :side-offset="8">
            <ScrollArea class="control-plane-user-menu-scroll" type="auto" :horizontal="false">
              <DropdownMenuLabel v-if="authSession.data.value?.enabled" class="control-plane-user-menu-identity">
                <span>{{ t("navigation.signedInAs") }}</span>
                <strong>{{ userMenuLabel }}</strong>
              </DropdownMenuLabel>
              <DropdownMenuSeparator v-if="authSession.data.value?.enabled" />
              <DropdownMenuItem v-if="authSession.data.value?.enabled" @select="openAccountSecurity">
                <UserRound />
                <span>{{ t("settings.account.navigation") }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem @select="openSettings()">
                <Settings />
                <span>{{ t("navigation.settings") }}</span>
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <CircleHelp />
                  <span>{{ t("navigation.help") }}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent class="control-plane-help-menu">
                  <DropdownMenuItem @select="openHelpLink(PRODUCT_WEBSITE_URL)">
                    <Globe />
                    <span>{{ t("navigation.helpLinks.website") }}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem @select="openHelpLink(productDocsUrl)">
                    <BookOpen />
                    <span>{{ t("navigation.helpLinks.docs") }}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem @select="openHelpLink(PRODUCT_REPOSITORY_URL)">
                    <span class="control-plane-help-github-mark" aria-hidden="true" />
                    <span>{{ t("navigation.helpLinks.github") }}</span>
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <WorkbenchPreferenceMenuItems />
              <DropdownMenuSeparator v-if="authSession.data.value?.enabled" />
              <DropdownMenuItem v-if="authSession.data.value?.enabled" :disabled="signingOut" class="control-plane-user-menu-sign-out" @select="signOut">
                <LogOut />
                <span>{{ signingOut ? t("auth.signingOut") : t("auth.signOut") }}</span>
              </DropdownMenuItem>
            </ScrollArea>
          </DropdownMenuContent>
        </DropdownMenu>
        <span class="story-resource-toggle-divider" aria-hidden="true" />
        <NotificationCenter v-if="notificationAccess" v-bind="notificationProps" @open="openNotification" @retry="recoverNotifications" />
        <Transition name="action-inbox-slot">
          <div v-if="actionInboxVisible && actionInboxCollapsed" class="action-inbox-slot">
            <ActionInboxTrigger
              :items="actionInboxItems"
              :expanded="!actionInboxCollapsed"
              :preview="actionInboxPreview"
              @toggle="toggleActionInbox"
            />
          </div>
        </Transition>
        <TooltipProvider :delay-duration="120">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button variant="ghost" size="icon" class="control-plane-icon-button" data-workbench-search-trigger :aria-label="t('navigation.search.title')" @click="openWorkbenchSearch">
                <Search :size="16" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8" data-workbench-search-tooltip class="flex items-center gap-2">
              <span>{{ t("navigation.search.title") }}</span>
              <kbd class="rounded border border-border/70 px-1.5 py-0.5 font-sans text-[11px] font-normal leading-none text-muted-foreground">{{ t("navigation.search.shortcut") }}</kbd>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <TooltipProvider :delay-duration="120">
          <Tooltip>
            <TooltipTrigger as-child>
              <span class="story-resource-toggle-trigger">
                <Button
                  variant="ghost"
                  size="icon"
                  class="control-plane-icon-button story-resource-toggle"
                  :class="{ active: storyResourceSidebar.visible.value }"
                  :disabled="!storyResourceTargetAiSessionId"
                  :aria-label="t(storyResourceSidebar.visible.value ? 'stories.resources.collapse' : 'stories.resources.expand')"
                  :aria-pressed="storyResourceSidebar.visible.value"
                  @click="storyResourceSidebar.visible.value = !storyResourceSidebar.visible.value"
                >
                  <PanelRight :size="16" stroke-width="1.8" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t(storyResourceSidebar.visible.value ? "stories.resources.collapse" : "stories.resources.expand") }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <div
          v-if="showWindowsNativeWindowControlSpace"
          class="desktop-window-controls native-window-control-space windows-native-window-control-space"
          aria-hidden="true"
        />
      </div>
      <div
        v-else-if="showWindowsNativeWindowControlSpace"
        class="desktop-window-controls native-window-control-space windows-native-window-control-space"
        aria-hidden="true"
      />
    </header>
    </template>
    <SimpleWindowTitlebar
      v-else
      :class="{ 'story-resource-tabs-bound': compactStoryResourceTabsBound }"
      :style="compactStoryResourceTabsBound ? { '--story-resource-tabs-width': `${storyResourceEffectiveWidth}px` } : undefined"
      :views="workbenchViewOptions"
      :current-view="workbenchView"
      :view-selected="!settingsMode && compactViewSelected"
      :settings-active="settingsMode"
      :update-visible="updateIndicatorVisible"
      :auth-enabled="Boolean(authSession.data.value?.enabled)"
      :user-label="userMenuLabel"
      :signing-out="signingOut"
      :show-custom-window-controls="showCustomWindowControls"
      :show-window-minimize="showCustomWindowControls"
      :show-window-maximize="showCustomWindowControls"
      :show-native-window-control-space="showNativeWindowControlSpace"
      :show-windows-native-window-control-space="showWindowsNativeWindowControlSpace"
      :show-tabs-divider="compactTabsDividerVisible"
      @window-action="controlWindow"
      @select-view="setWorkbenchView"
      @open-settings="openSettings"
      @open-update-center="openSimpleWindowUpdateCenter"
      @open-account-security="openAccountSecurity"
      @sign-out="signOut"
      @open-help-link="openHelpLink"
    >
      <template #context>
        <AiSessionListToggle />
        <TooltipProvider v-if="storySidebarToggleVisible" :delay-duration="120">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="story-sidebar-toggle"
                :aria-label="t(storySidebarCollapsed ? 'stories.sidebar.expand' : 'stories.sidebar.collapse')"
                :aria-expanded="!storySidebarCollapsed"
                :title="t(storySidebarCollapsed ? 'stories.sidebar.expand' : 'stories.sidebar.collapse')"
                @pointerdown.stop
                @click.stop="toggleStorySidebar"
                @dblclick.stop
              >
                <PanelLeftClose v-if="!storySidebarCollapsed" :size="16" stroke-width="1.8" />
                <PanelLeftOpen v-else :size="16" stroke-width="1.8" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t(storySidebarCollapsed ? "stories.sidebar.expand" : "stories.sidebar.collapse") }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <div v-if="storyMode || agentMode" class="control-plane-title control-plane-instance-switcher-shell">
          <DropdownMenu :open="nodeFilterOpen" @update:open="nodeFilterOpen = $event">
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                class="control-plane-instance-switcher"
                :aria-label="t('navigation.nodes')"
                @dblclick.stop
              >
                <span class="control-plane-instance-switcher-title">
                  <strong>{{ nodeFilterTitle }}</strong>
                  <ChevronDown class="control-plane-instance-switcher-chevron" :size="16" aria-hidden="true" />
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="control-plane-node-filter-menu" align="start" :collision-padding="12" :side-offset="8">
              <ScrollArea
                class="control-plane-node-filter-menu-scroll"
                :horizontal="false"
                :style="{ '--node-filter-menu-items': String(nodeFilterOptions.length + 1) }"
              >
                <div class="control-plane-node-filter-menu-list">
                  <DropdownMenuItem
                    class="control-plane-node-filter-menu-item control-plane-node-filter-menu-all"
                    :class="{ selected: nodeFilter.kind === 'all' }"
                    :aria-current="nodeFilter.kind === 'all' ? 'true' : undefined"
                    @select="selectAllNodes"
                  >
                    <ConnectionStatusIcon kind="node" />
                    <span class="control-plane-node-filter-menu-copy">
                      <strong>{{ t("instances.board.allNodes") }}</strong>
                    </span>
                    <Check v-if="nodeFilter.kind === 'all'" class="control-plane-node-filter-menu-check" aria-hidden="true" />
                  </DropdownMenuItem>
                  <div
                    v-for="node in nodeFilterOptions"
                    :key="node.id"
                    class="control-plane-node-filter-menu-item"
                    :class="{ selected: nodeIsSelected(nodeFilter, node.id) }"
                  >
                    <button
                      type="button"
                      class="control-plane-node-filter-menu-main"
                      :aria-current="nodeIsSelected(nodeFilter, node.id) ? 'true' : undefined"
                      @click="selectNodeFilter(node.id, $event)"
                    >
                      <ConnectionStatusIcon kind="node" :state="visibleNodeLoadState(node.id) === 'paused' ? 'paused' : node.status" />
                      <span class="control-plane-node-filter-menu-copy">
                        <strong>{{ node.name }}</strong>
                      </span>
                    </button>
                    <span v-if="visibleNodeLoadState(node.id) === 'paused'" class="control-plane-node-filter-menu-load" data-state="paused">
                      <Pause :size="13" aria-hidden="true" />
                      <span>{{ nodeLoadLabel.paused }}</span>
                    </span>
                    <span v-else-if="visibleNodeLoadState(node.id) === 'loading'" class="control-plane-node-filter-menu-load">
                      <LoaderCircle class="control-plane-node-filter-menu-spin" :size="13" aria-hidden="true" />
                      <span>{{ nodeLoadLabel.loading }}</span>
                    </span>
                    <button
                      v-else-if="visibleNodeLoadState(node.id) === 'unavailable'"
                      type="button"
                      class="control-plane-node-filter-menu-load control-plane-node-filter-menu-retry"
                      data-state="warning"
                      :title="nodeLoadRetryTitle(node.name)"
                      :aria-label="nodeLoadRetryTitle(node.name)"
                      :disabled="reloadingNodeIds.has(node.id)"
                      @click.stop="reloadNodeCatalog(node.id)"
                    >
                      <LoaderCircle v-if="reloadingNodeIds.has(node.id)" class="control-plane-node-filter-menu-spin" :size="13" aria-hidden="true" />
                      <CircleAlert v-else :size="13" aria-hidden="true" />
                      <span>{{ nodeLoadLabel.unavailable }}</span>
                      <RefreshCw v-if="!reloadingNodeIds.has(node.id)" :size="12" aria-hidden="true" />
                    </button>
                    <Checkbox
                      class="control-plane-node-filter-menu-checkbox"
                      :aria-label="node.name"
                      :model-value="nodeIsSelected(nodeFilter, node.id)"
                      @update:model-value="toggleNodeFilter(node.id, $event === true)"
                    />
                  </div>
                </div>
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div v-else class="control-plane-title control-plane-instance-switcher-shell">
          <DropdownMenu :open="instanceSwitcherOpen" @update:open="updateInstanceSwitcherOpen">
            <DropdownMenuTrigger as-child>
              <button
                ref="instanceSwitcherElement"
                type="button"
                class="control-plane-instance-switcher"
                :data-overflow="instanceSwitcherOverflow ? 'true' : undefined"
                :aria-label="t('instances.list.switchInstance')"
                @dblclick.stop
              >
              <span ref="instanceSwitcherTitleElement" class="control-plane-instance-switcher-title">
                <span v-if="compactShellMode" class="control-plane-instance-switcher-icon" aria-hidden="true">
                  <InstanceRuntimeIcon :runtime-type="topbarRuntimeType" />
                </span>
                <TooltipProvider :delay-duration="120">
                  <Tooltip :disabled="!topbarNodeName || instanceSwitcherOpen">
                    <TooltipTrigger as-child>
                      <strong>{{ topbarTitle }}</strong>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" :side-offset="8">{{ topbarNodeName }}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <ChevronDown class="control-plane-instance-switcher-chevron" :size="16" aria-hidden="true" />
              </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="control-plane-instance-menu" align="start" :collision-padding="12" :side-offset="8">
            <ScrollArea
              class="control-plane-instance-menu-scroll"
              :horizontal="false"
              :style="{ '--instance-menu-rows': String(Math.max(switcherInstances.length, 1)), '--instance-menu-groups': String(switcherMenuGroupCount), '--instance-menu-row-height': switcherGroupedByNode ? 'var(--instance-menu-row-height-compact)' : undefined }"
            >
              <div class="control-plane-instance-menu-list">
                <template v-for="group in switcherInstanceGroups" :key="group.key">
                  <DropdownMenuLabel v-if="switcherGroupedByNode" class="control-plane-instance-menu-group">
                    {{ group.label }}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    v-for="instance in group.instances"
                    :key="instance.id"
                    class="control-plane-instance-menu-item"
                    :class="{ selected: instance.id === selectedInstanceId }"
                    :aria-current="instance.id === selectedInstanceId ? 'true' : undefined"
                    @select="selectInstance(instance.id)"
                  >
                    <ConnectionStatusIcon kind="instance" :runtime-type="instance.runtime?.type" :state="instance.connectionStatus" />
                    <span class="control-plane-instance-menu-copy">
                      <strong>{{ switcherInstanceName(instance) }}</strong>
                      <small v-if="!switcherGroupedByNode">{{ switcherNodeName(instance) }}</small>
                    </span>
                    <Check v-if="instance.id === selectedInstanceId" class="control-plane-instance-menu-check" aria-hidden="true" />
                  </DropdownMenuItem>
                </template>
                <DropdownMenuLabel v-if="!switcherInstances.length" class="control-plane-instance-menu-empty">
                  {{ t("instances.list.noMatches") }}
                </DropdownMenuLabel>
              </div>
            </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </template>
      <template #actions>
        <div id="workbench-floating-panel-actions" class="contents" />
        <template v-if="storyResourceSidebar.panelVisible.value">
          <TooltipProvider :delay-duration="120">
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="story-resource-toggle-trigger">
                  <Button
                    variant="ghost"
                    size="icon"
                    class="control-plane-icon-button story-resource-fullscreen-toggle"
                    :aria-label="t(storyResourceFullscreen ? 'stories.resources.restore' : 'stories.resources.fullscreen')"
                    :aria-pressed="storyResourceFullscreen"
                    @click="storyResourceSidebar.toggleFullscreen"
                  >
                    <Minimize2 v-if="storyResourceFullscreen" :size="16" stroke-width="1.8" />
                    <Maximize2 v-else :size="16" stroke-width="1.8" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom" :side-offset="8">{{ t(storyResourceFullscreen ? "stories.resources.restore" : "stories.resources.fullscreen") }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </template>
        <NotificationCenter v-if="notificationAccess" v-bind="notificationProps" @open="openNotification" @retry="recoverNotifications" />
        <ActionInboxTrigger
          v-if="actionInboxVisible"
          :items="actionInboxItems"
          :expanded="!actionInboxCollapsed"
          :preview="actionInboxPreview"
          @toggle="toggleActionInbox"
        />
        <template v-if="storyMode && !settingsMode && !storyResourceFullscreen">
          <TooltipProvider :delay-duration="120">
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="story-resource-toggle-trigger">
                  <Button
                    variant="ghost"
                    size="icon"
                    class="control-plane-icon-button story-resource-toggle"
                    :class="{ active: storyResourceSidebar.visible.value }"
                    :disabled="!storyResourceTargetAiSessionId"
                    :aria-label="t(storyResourceSidebar.visible.value ? 'stories.resources.collapse' : 'stories.resources.expand')"
                    :aria-pressed="storyResourceSidebar.visible.value"
                    @click="storyResourceSidebar.visible.value = !storyResourceSidebar.visible.value"
                  >
                    <PanelRight :size="16" stroke-width="1.8" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom" :side-offset="8">{{ t(storyResourceSidebar.visible.value ? "stories.resources.collapse" : "stories.resources.expand") }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </template>
      </template>
    </SimpleWindowTitlebar>
      </ContextMenuTrigger>
      <WorkbenchLayoutContextMenu
        :instance-sidebar-visible="instancesSidebarVisible"
        :show-header-density="!compactShellMode && headerDensitySupported"
        :show-instance-sidebar="!compactShellMode && instanceViewMode && !settingsMode"
        @update:instance-sidebar-visible="setInstancesSidebarVisible"
      />
    </ContextMenu>

    <ActionInbox
      :items="actionInboxItems"
      :collapsed="actionInboxCollapsed"
      :busy-key="aiApprovalBusyKey || operationApprovalBusyKey || storyDecisionBusyKey || deviceTrustBusyKey || nodeControlPlaneTrustBusyKey || browserAccessBusyKey || thctlConnectionBusyKey || thMiniAppDebugBusyKey"
      :error="actionInboxError"
      @collapse="actionInboxCollapsed = true"
      @resolve="resolveActionInboxApproval"
      @decide="decideActionInboxOperation"
      @decide-device="decideActionInboxDeviceTrust"
      @decide-node-control-plane="decideActionInboxNodeControlPlaneTrust"
      @decide-browser-access="decideActionInboxBrowserAccess"
      @decide-thctl-connection="decideActionInboxThctlConnection"
      @decide-th-mini-app-debug="decideActionInboxThMiniAppDebug"
      @decide-story="decideActionInboxStoryDecision"
      @cancel-story="cancelActionInboxStoryDecision"
      @open-story="openActionInboxStory"
      @open-story-session="openActionInboxStoryDecisionSession"
    />

    <div v-if="cloudDeviceTrustAutoApproveWarning" class="control-plane-security-warning" role="alert">
      <CircleAlert :size="16" aria-hidden="true" />
      <div class="control-plane-security-warning-content">
        <span class="control-plane-security-warning-title">{{ t("navigation.securityWarnings.cloudDeviceTrustAutoApprove.title") }}</span>
        <span class="control-plane-security-warning-message">
          {{ t("navigation.securityWarnings.cloudDeviceTrustAutoApprove.prefix") }}
          <code>{{ CLOUD_DEVICE_TRUST_AUTO_APPROVE_ENV }}</code>
          {{ t("navigation.securityWarnings.cloudDeviceTrustAutoApprove.suffix") }}
        </span>
      </div>
    </div>

    <main ref="workbenchElement" class="control-plane-workbench" :class="{ 'instances-collapsed': instancesCollapsed, 'instances-sidebar-hidden': !instancesSidebarVisible, 'board-mode': !instanceViewMode || settingsMode, 'standalone-detail-mode': standaloneMode, 'compact-shell-detail-mode': compactShellMode }" :style="compactShellMode ? undefined : workbenchStyle">
      <InstanceList
        v-if="!compactShellMode && instanceViewMode && !settingsMode && instancesSidebarVisible"
        v-model:filter="instanceFilter"
        :active-action-label="activeActionLabel"
        :active-instance-action-label="activeInstanceActionLabel"
        :ai-session-count="instanceAiSessionCount"
        :active-instance-id="activeInstanceId"
        :can-export-config="canExportConfig"
        :collapsed="instancesCollapsed"
        :error="board.error.value ? errorText(board.error.value) : ''"
        v-model:group-by-node="groupInstancesByNode"
        :instance-display-name="instanceDisplayName"
        :instances="filteredInstances"
        :is-instance-action-busy="isInstanceActionBusy"
        :is-closing-all-sessions="isClosingAllInstanceSessions"
        :loading="nodes.isLoading.value"
        :node-action="instanceNodeAction"
        :node-states="board.nodeStates.value"
        :nodes="nodes.data.value || []"
        :open-menu-id="openInstanceMenuId"
        v-model:sort-mode="instanceSortMode"
        :total-instances="sortedInstances.length"
        @collapse="collapseInstances"
        @expand="expandInstances"
        @new-instance="newInstanceOpen = true"
        @open-settings="openInstanceSettings"
        @open-window="openInstanceWindow"
        @save-template="openSaveEnvironmentTemplate"
        @resize-start="startInstanceResize"
        @run-action="runRowInstanceAction"
        @close-all-sessions="confirmCloseAllInstanceSessions"
        @check-node="checkInstanceNodeConnection"
        @copy-node-id="copyNodeId"
        @open-config-sync="openConfigSync"
        @open-node-settings="openNodeSettings"
        @select-instance="selectInstance"
        @set-node-connection="setInstanceNodeConnection"
        @set-menu-open="setInstanceMenuOpen"
      />

      <InstanceBoardView
        v-if="boardMode && !settingsMode"
        v-model:app-filter="boardBulkAppFilter"
        v-model:filter="boardFilter"
        v-model:group-by-node="groupInstancesByNode"
        v-model:project-filter="boardProjectFilter"
        v-model:sort-mode="instanceSortMode"
        v-model:status-filter="boardStatusFilter"
        :active-action-label="activeActionLabel"
        :active-instance-id="activeInstanceId"
        :all-filter-value="ALL_BOARD_FILTER_VALUE"
        :app-options="boardAppOptions"
        :board-card-detail="boardCardDetail"
        :board-card-title="boardCardTitle"
        :board-ai-sessions="boardAiSessions"
        :board-preview-state="boardPreviewState"
        :board-primary-ai-session="boardPrimaryAiSession"
        :board-primary-session="boardPrimarySession"
        :board-session-frame-url="boardSessionFrameUrl"
        :board-sessions="boardSessions"
        :board-terminal-socket-url="boardTerminalSocketUrl"
        :error="board.error.value ? errorText(board.error.value) : ''"
        :instance-display-name="instanceDisplayName"
        :interactive="boardInteractive"
        :is-instance-action-busy="isInstanceActionBusy"
        :launching-app="launchingApp"
        :loading="board.isLoading.value"
        :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
        :project-options="boardProjectOptions"
        :set-board-terminal-host="setBoardTerminalHost"
        :size="boardSize"
        :size-options="boardSizeOptions"
        :status-options="boardStatusOptions"
        :total-instances="sortedInstances.length"
        :visible-instances="boardVisibleInstances"
        :th-mini-apps-for-instance="thMiniAppCatalog.apps"
        @open-launch-menu="thMiniAppCatalog.ensure([$event.id])"
        @open-th-mini-apps="openBoardThMiniAppsCatalog"
        @open-window="openInstanceWindow"
        @launch-app="launchBoardSelectedApp"
        @run-action="runInstanceAction"
        @select-board-session="selectBoardSession"
        @step-board-ai-session="stepBoardAiSession"
        @select-instance="selectInstance"
        @set-size="setBoardSize"
        @update:interactive="boardInteractive = $event"
      />

      <div
        v-if="storyMode && !settingsMode"
        ref="storyResourceLayoutElement"
        class="story-resource-layout"
        :class="{ 'sidebar-visible': storyResourceSidebar.visible.value, 'overlay-mode': storyResourceOverlay, 'resource-fullscreen': storyResourceFullscreen, 'story-tab-active': storyResourceStoryTabActive, 'story-list-overlay-open': storySidebarOverlayOpen, 'layout-animating': storyResourceLayoutAnimating, resizing: storyResourceResizing, 'context-changing': storyResourceContextChanging }"
        :style="{ '--story-resource-width': `${storyResourceEffectiveWidth}px` }"
        @keydown.esc="closeStoryResourceOverlay"
      >
        <StoryView
          ref="searchStoryView"
          v-model:selection="storySelection"
          :active-action-label="activeActionLabel"
          :can-export-config="canExportConfig"
          :can-interact-remote-desktop="canInteractRemoteDesktop"
          :choose-project-folder="desktopBridge?.chooseProjectFolder"
          :header-density="effectiveHeaderDensity"
          :is-closing-all-sessions="isClosingAllInstanceSessions"
          :is-instance-action-busy="isInstanceActionBusy"
          :node-filter="nodeFilter"
          :instances="boardInstancesWithAiSessions"
          :launching-app="storyResourceLaunching"
          :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
          :nodes="nodes.data.value || []"
          @launch-app="launchStoryResourceApp"
          @instance-context-menu-command="handleInstanceContextMenuCommand"
          @open-browser="openStoryEmbeddedBrowser"
          @open-browser-target="openBrowserTarget"
          @create-side-chat="createStorySideChat"
          @open-app-session="openMentionAppSession"
          @open-session="openStoryAiSessionResource"
          @select-ai-session="selectAiSessionTarget"
          @open-settings="openInstanceSettings"
          @open-repository-workspace="openStoryRepositoryWorkspace"
          @run-action="runStoryAction"
        />
        <button
          type="button"
          class="story-resource-resize-handle"
          :class="{ hidden: !storyResourceResizeAvailable }"
          role="separator"
          aria-orientation="vertical"
          :aria-hidden="!storyResourceResizeAvailable"
          :aria-label="t('stories.resources.resize')"
          :aria-valuemin="STORY_RESOURCE_SIDEBAR_MIN_WIDTH"
          :aria-valuemax="storyResourceResizeMaxWidth"
          :aria-valuenow="storyResourceEffectiveWidth"
          :disabled="!storyResourceResizeAvailable"
          :tabindex="storyResourceResizeAvailable ? 0 : -1"
          @pointerdown.prevent="startStoryResourceResize"
          @keydown="resizeStoryResourceWithKeyboard"
        />
        <Transition name="story-resource-scrim" :css="!storyResourceContextChanging">
          <button v-if="storyResourceResizeAvailable && storyResourceOverlay" type="button" class="story-resource-scrim" :aria-label="t('stories.resources.collapse')" @click="closeStoryResourceOverlay" />
        </Transition>
        <template v-if="!compactShellMode">
        <Transition name="story-resource-panel" :css="!storyResourceContextChanging">
          <StoryResourceSidebar
            v-if="storyResourceSidebar.visible.value"
            class="story-resource-panel"
          :resources="storyResourceSidebar.resources.value"
          :can-interact-remote-desktop="canInteractRemoteDesktop"
          :active-key="storyResourceSidebar.activeKey.value"
          :instances="boardInstancesWithAiSessions"
          :th-mini-apps="thMiniAppCatalog.apps(storyResourceTargetInstanceId)"
          :target-instance="storyResourceTargetInstance"
          :target-ai-session-id="storyResourceTargetAiSessionId"
            :favorite-owner-id="authSession.data.value?.user?.id"
            :launching="storyResourceLaunching"
            :closing-key="storyResourceClosingKey"
            :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
            :pending-keys="[...storyResourceSidebar.pendingSideChatKeys()]"
            :rename-resource="renameStoryResource"
            @select="storyResourceSidebar.activeKey.value = $event"
            @close="closeStoryResource"
            @collapse="storyResourceSidebar.visible.value = false"
            @open-remote-desktop="(instanceId, sessionId) => routeStoryRemoteDesktop({ instanceId, sessionId })"
            @reorder="storyResourceSidebar.reorder"
            @launch-app="launchStoryResourceApp"
            @open-th-mini-app="openStoryThMiniAppResource"
            @open-th-mini-apps="openStoryThMiniAppsResource"
            @open-browser="openStoryEmbeddedBrowser"
            @open-browser-target="openBrowserTarget"
            @open-app-session="openMentionAppSession"
            @select-ai-session="selectAiSessionTarget"
            @create-side-chat="createStorySideChat"
            @focus-app-session="(instanceId, sessionId) => storyResourceSidebar.focusApp(instanceId, sessionId)"
            @open-repository="openStoryRepositoryResource"
          />
        </Transition>
        </template>
        <StoryResourceSidebar
          v-if="compactShellMode && storyResourceSidebar.panelVisible.value"
          class="story-resource-panel"
          header-target="#instance-detail-titlebar-tabs"
          :story-tab-active="storyResourceStoryTabActive"
          :resources="storyResourceSidebar.resources.value"
          :can-interact-remote-desktop="canInteractRemoteDesktop"
          :active-key="storyResourcePanelActiveKey"
          :instances="boardInstancesWithAiSessions"
          :th-mini-apps="thMiniAppCatalog.apps(storyResourceTargetInstanceId)"
          :target-instance="storyResourceTargetInstance"
          :target-ai-session-id="storyResourceTargetAiSessionId"
          :favorite-owner-id="authSession.data.value?.user?.id"
          :launching="storyResourceLaunching"
          :closing-key="storyResourceClosingKey"
          :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
          :pending-keys="[...storyResourceSidebar.pendingSideChatKeys()]"
          :rename-resource="renameStoryResource"
          @select="storyResourceSidebar.activeKey.value = $event"
          @close="closeStoryResource"
          @collapse="storyResourceSidebar.collapse"
          @open-remote-desktop="(instanceId, sessionId) => routeStoryRemoteDesktop({ instanceId, sessionId })"
          @reorder="storyResourceSidebar.reorder"
          @launch-app="launchStoryResourceApp"
          @open-th-mini-app="openStoryThMiniAppResource"
          @open-th-mini-apps="openStoryThMiniAppsResource"
          @open-browser="openStoryEmbeddedBrowser"
          @open-browser-target="openBrowserTarget"
          @open-app-session="openMentionAppSession"
          @select-ai-session="selectAiSessionTarget"
          @create-side-chat="createStorySideChat"
          @focus-app-session="(instanceId, sessionId) => storyResourceSidebar.focusApp(instanceId, sessionId)"
          @open-repository="openStoryRepositoryResource"
        />
        <AiSessionBoardView
          v-if="storyResourceFloatingDockSession"
          dock-only
          :dock-session="storyResourceFloatingDockSession"
          :dock-mention="storyResourceDockMention"
          filter=""
          :approval-busy-key="aiApprovalBusyKey"
          :error="board.error.value ? errorText(board.error.value) : ''"
          :instance-display-name="instanceDisplayName"
          :instances="boardInstancesWithAiSessions"
          :loading="board.isLoading.value"
          :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
          @open-ai-session-app="openAiSessionAppFromBoard"
          @open-app-session="focusAppSessionById"
          @open-browser-target="openBrowserTarget"
          @open-session-file="openAiSessionFileFromBoard"
          @open-instance-settings="openInstanceSettings"
          @resolve-approval="resolveAiSessionApprovalAction"
          @select-instance="selectInstance"
        />
      </div>

      <AiSessionBoardView
        v-if="aiBoardMode && !settingsMode"
        v-model:filter="aiBoardFilter"
        :approval-busy-key="aiApprovalBusyKey"
        :error="board.error.value ? errorText(board.error.value) : ''"
        :instance-display-name="instanceDisplayName"
        :instances="boardInstancesWithAiSessions"
        :loading="board.isLoading.value"
        :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
        @open-ai-session-app="openAiSessionAppFromBoard"
        @open-app-session="focusAppSessionById"
        @open-browser-target="openBrowserTarget"
        @open-session-file="openAiSessionFileFromBoard"
        @open-instance-settings="openInstanceSettings"
        @resolve-approval="resolveAiSessionApprovalAction"
        @select-instance="selectInstance"
      />

      <AgentView v-if="agentMode && !settingsMode" :node-filter="nodeFilter" />

      <SettingsModal
        v-if="settingsMode"
        v-model:collapsed="settingsNavigationCollapsed"
        :choose-project-folder="desktopBridge?.chooseProjectFolder"
        :desktop-updates="desktopUpdates"
        :notification-preferences="notificationPreferences"
        :update-center-supported="updateCenter.supported.value === true"
        :update-center-disabled="updateCenter.disabled.value"
        :node-update-signal="nodeUpdateSignal"
        :initial-section="settingsSection"
        :initial-node-action="settingsNodeAction"
        :initial-node-id="settingsNodeId"
        :header-density="effectiveHeaderDensity"
        :main-window-style-editable="!standaloneMode"
        :instances="sortedInstances"
        :instance-action-menu="settingsInstanceActionMenu"
        :node-joined-event="lastNodeJoinedEvent"
        @instance-context-menu-command="handleInstanceContextMenuCommand"
        @new-instance="newInstanceOpen = true"
        @open-instance-settings="openInstanceSettings"
        @open-update-center="openUpdateCenter"
        @section-change="settingsSection = $event"
      />

      <InstanceSelectionEmpty
        v-else-if="!standaloneMode && instanceViewMode && !settingsMode && !activeInstanceWithAiSessions && !board.error.value"
        :instances="sortedInstances"
        :loading="board.isLoading.value"
        :instance-display-name="instanceDisplayName"
        @select-instance="selectInstance"
        @new-instance="newInstanceOpen = true"
      />

      <InstanceSelectionEmpty
        v-else-if="standaloneHomeSelectionVisible"
        :instances="sortedInstances"
        :loading="board.isLoading.value"
        :instance-display-name="instanceDisplayName"
        :show-new-instance="false"
        @select-instance="selectInstance"
      />

      <AiSessionListScope
        v-else-if="instanceViewMode && !settingsMode && !workbenchLoadingOverlayVisible"
        :controller="aiSessionList"
      >
        <InstanceDetail
          :class="{ 'preview-expanded': sessionPreviewExpanded }"
          v-model:app-launch-menu-open="appLaunchMenuOpen"
          v-model:preview-expanded="sessionPreviewExpanded"
          v-model:session-menu-open="sessionMenuOpen"
          :active-action-label="activeActionLabel"
          :active-instance-action="activeInstanceAction"
          :active-attach-url="activeAttachUrl"
          :active-instance-web-url="activeInstanceWebUrl"
          :active-open-url="activeOpenUrl"
          :active-session="activeSession"
          :active-session-frame-url="activeSessionFrameUrl"
          :active-session-key="activeSessionKey"
          :active-terminal-socket-url="activeTerminalSocketUrl"
          :app-launch-button-label="appLaunchButtonLabel"
          :app-launch-button-title="appLaunchButtonTitle"
          :can-export-config="canExportConfig"
          :can-interact-remote-desktop="canInteractRemoteDesktop"
          :can-launch-app="canLaunchApp"
          :can-manage-remote-desktop="canManageRemoteDesktop"
          :compact-shell="compactShellMode"
          :copied-text="copiedText"
          :choose-project-folder="activeProjectFolderChooser"
          :error="standaloneDetailError || (board.error.value ? errorText(board.error.value) : '')"
          :instance="standaloneOwnershipReady ? activeInstanceWithAiSessions : undefined"
          :instance-display-name="instanceDisplayName"
          :instance-sidebar-visible="instancesSidebarVisible"
          :is-closing-all-sessions="isClosingAllInstanceSessions"
          :is-instance-action-busy="isInstanceActionBusy"
          :last-refresh-label="lastRefreshLabel"
          :left-session="leftSession"
          :left-session-key="leftSessionKey"
          :left-session-tabs="leftOrderedSessionTabs"
          :launchable-apps="launchableApps"
          :th-mini-apps="thMiniAppCatalog.apps(activeInstanceId)"
          :launching-app="launchingApp"
          :loading="board.isLoading.value || selectedInstancePending || (standaloneMode && (!standaloneOwnershipResolved || standaloneBoardPending))"
          :standalone="standaloneMode"
          :resource-metrics="activeInstanceResourceMetrics"
          :resource-metrics-error="activeInstanceResourceMetricsError"
          :right-session="rightSession"
          :right-session-key="rightSessionKey"
          :right-session-tabs="rightOrderedSessionTabs"
          :focused-session-pane="focusedSessionPane"
          :has-session-split="hasSessionSplit"
          :session-split-ratio="sessionSplitRatio"
          :node-local-folders="activeNodeLocalFolders"
          :rename-instance="renameInstance"
          :rename-session="renameSession"
          :selected-ai-session="selectedAiSession"
          :ordered-session-tabs="orderedSessionTabs"
          :session-tabs="sessionTabs"
          :stopping-session-id="stoppingSessionId"
          :session-toolbar-target="compactSessionToolbarTarget"
          @close-all-sessions="confirmCloseAllInstanceSessions"
          @copy-registration="copyRegistration"
          @instance-context-menu-command="handleInstanceContextMenuCommand"
          @launch-app="launchSelectedApp"
          @new-instance="newInstanceOpen = true"
          @open-ai-session-app="openAiSessionApp"
          @open-app-session="focusAppSessionById"
          @open-browser="openComposerBrowser"
          @open-browser-target="openBrowserTarget"
          @open-th-mini-app="openThMiniAppFromSettings"
          @open-th-mini-apps-catalog="openActiveThMiniAppsCatalog"
          @open-config-sync="openConfigSync"
          @open-repository-workspace="openRepositoryWorkspace"
          @open-settings="openInstanceSettings"
          @open-window="openInstanceWindow"
          @open-url="openAppUrl"
          @move-session-tab="moveSessionTab"
          @move-session-to-pane="moveSessionToPane"
          @focus-session-pane="focusSessionPane"
          @open-session-split="openSessionSplit"
          @close-session-split="closeSessionSplit"
          @set-session-split-ratio="setSessionSplitRatio"
          @run-action="runInstanceAction"
          @save-template="openSaveEnvironmentTemplate"
          @select-ai-session="selectAiSessionTarget"
          @select-session="selectSession"
          @stop-session="stopSelectedAppSession"
          @update:instance-sidebar-visible="setInstancesSidebarVisible"
        >
          <template #before-ai-tab>
            <AiSessionListToggle />
          </template>
        </InstanceDetail>
      </AiSessionListScope>
      <template v-if="homeAppKey && activeInstanceWithAiSessions && activeSession">
        <Sheet v-model:open="homeDock.drawerOpen.value">
          <SheetContent
            side="left"
            class="h-auto w-fit overflow-hidden p-0 sm:max-w-none"
            overlay-class="bg-black/10"
            :style="{ top: `${workbenchTop}px` }"
            :overlay-style="{ top: `${workbenchTop}px` }"
            :show-close="false"
          >
            <SheetTitle class="sr-only">{{ t('sessions.panel.sessionList') }}</SheetTitle>
            <SheetDescription class="sr-only">{{ t('sessions.panel.sessionListDescription') }}</SheetDescription>
            <AiSessionPanel
              :key="homeAppKey"
              dock-list
              :active-session="activeSession"
              :instance="activeInstanceWithAiSessions"
              :selected-ai-session="() => homeDock.sessions.value.find((session) => session.id === homeDock.sessionId.value)"
              :launchable-apps="launchableApps"
              :launching-app="launchingApp"
              :node-local-folders="activeNodeLocalFolders"
              :choose-project-folder="activeProjectFolderChooser"
              :can-interact-remote-desktop="canInteractRemoteDesktop"
              @create-dock-session="createHomeDockSession"
              @select-ai-session="selectHomeDrawerSession"
              @launch-app="launchSelectedApp"
              @open-ai-session-app="openAiSessionApp"
              @open-app-session="focusAppSessionById"
              @open-browser="openComposerBrowser"
              @open-browser-target="openBrowserTarget"
              @open-th-mini-app="openThMiniAppFromSettings"
              @open-repository-workspace="openRepositoryWorkspace"
              @open-settings="openInstanceSettings"
            />
          </SheetContent>
        </Sheet>
        <AiSessionBoardView
          ref="homeDockView"
          :key="JSON.stringify([homeAppKey, homeDock.sessionId.value])"
          dock-only
          :app-dock-key="homeAppKey"
          :dock-session="homeDock.sessionId.value ? { instanceId: activeInstanceWithAiSessions.id, sessionId: homeDock.sessionId.value } : undefined"
          :dock-mention="homeDockMention"
          filter=""
          :approval-busy-key="aiApprovalBusyKey"
          :instance-display-name="instanceDisplayName"
          :instances="[activeInstanceWithAiSessions]"
          :loading="false"
          :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
          @select-dock-session="selectHomeDockSession"
          @open-ai-session-app="openAiSessionAppFromBoard"
          @open-app-session="focusAppSessionById"
          @open-browser-target="openBrowserTarget"
          @open-session-file="openAiSessionFileFromBoard"
          @open-instance-settings="openInstanceSettings"
          @resolve-approval="resolveAiSessionApprovalAction"
          @select-instance="selectInstance"
        >
          <template #creation="{ expanded, expand, focusHeader }">
            <AiSessionPanel
              :key="homeDock.creation.value?.storyId || ''"
              creation-only
              creation-embedded
              :creation-dock="{ key: homeAppKey, expanded, expand, mention: homeDockMention, begin: beginHomeDockCreation }"
              :creation-story-id="homeDock.creation.value?.storyId"
              :creation-initial-agent="homeDock.creation.value?.agent"
              :creation-initial-cwd-folder-id="homeDock.creation.value?.cwdFolderId"
              :creation-initial-cwd="homeDockMention?.kind === 'terminal' ? homeDockMention.cwd : undefined"
              :creation-submitting="homeDock.pending.value"
              :active-session="activeSession"
              :instance="activeInstanceWithAiSessions"
              :selected-ai-session="() => undefined"
              :launchable-apps="launchableApps"
              :node-local-folders="activeNodeLocalFolders"
              :choose-project-folder="activeProjectFolderChooser"
              @open-settings="openInstanceSettings"
              @open-app-session="focusAppSessionById"
              @open-browser-target="openBrowserTarget"
            >
              <template #dock-controls>
                <Button variant="ghost" size="icon" class="size-7" :title="t('sessions.detail.showDockControls')" :aria-label="t('sessions.detail.showDockControls')" @click="focusHeader">
                  <ChevronUp :size="16" />
                </Button>
              </template>
            </AiSessionPanel>
          </template>
        </AiSessionBoardView>
      </template>

      <EmbeddedBrowserSurfaceLayer
        ref="browserSurfaceLayer"
        :active-instance-id="browserLayerActiveInstanceId"
        :browser-session-tabs="combinedBrowserSessionTabs"
        :browser-pages="combinedBrowserPages"
        :browser-surface-state="combinedBrowserSurfaceState"
        @update-browser-tab="updateCombinedBrowserTab"
        @close-browser-tab="closeCombinedBrowserTab"
        @open-browser-page="openCombinedBrowserPage"
        @close-browser-page="closeCombinedBrowserPage"
      />
      <RemoteDesktopSurfaceLayer
        :active-instance-id="remoteDesktopLayerActiveInstanceId"
        :can-interact="canInteractRemoteDesktop"
        :can-manage="canManageRemoteDesktop"
        :instance-capabilities="remoteDesktopSurfaceCapabilities"
        :session-tabs="remoteDesktopSessionTabs"
        :surface-state="browserSurfaceState"
      />
      <SessionRemoteDesktopSurfaceHost v-if="canInteractRemoteDesktop" :surfaces="sessionDesktopSurfaces" :can-manage="canManageRemoteDesktop" />
    </main>

    <Transition name="workbench-loading">
      <div
        v-if="workbenchLoadingOverlayVisible"
        class="workbench-loading-overlay"
        role="status"
        aria-live="polite"
      >
        <span class="workbench-loading-indicator">
          <LoaderCircle :size="17" aria-hidden="true" />
          {{ t(standaloneMode ? "instances.detail.loading" : "instances.list.loading") }}
        </span>
      </div>
    </Transition>

    <WorkbenchSearchPalette
      v-if="!standaloneMode"
      v-model:open="workbenchSearchOpen"
      v-model:query="workbenchSearchQuery"
      v-model:category="workbenchSearchCategory"
      :categories="workbenchSearchCategories"
      :groups="workbenchSearchGroups"
      :status="workbenchSearchStatus"
      :history-available="workbenchHistoryAvailable"
      :history-busy="workbenchHistoryBusy"
      :history-status="workbenchHistoryStatus"
      @search-history="runWorkbenchHistorySearch"
      @activate="activateWorkbenchSearchResult"
      @restore-focus="restoreWorkbenchSearchFocus"
    />

    <NewInstanceModal v-if="!standaloneMode && newInstanceOpen" :choose-project-folder="desktopBridge?.chooseProjectFolder" @close="newInstanceOpen = false" @created="handleInstanceCreated" @open-model-settings="openControlPlaneModelSettings" />

    <AccountSecurityDialog v-model:open="accountSecurityOpen" />

    <ConfigSyncDialog
      v-model:open="configSyncDialogOpen"
      :direction="configSyncDirection"
      :instance="configSyncInstance"
      @completed="refresh"
    />

    <InstanceDeleteDialog
      :open="Boolean(deleteDialogInstance)"
      :instance="deleteDialogInstance"
      :submitting="Boolean(deleteDialogInstance && isInstanceActionBusy(deleteDialogInstance))"
      :result="deleteResult"
      :error="deleteError"
      @update:open="(open) => { if (!open) closeDeleteDialog() }"
      @confirm="confirmDeleteInstance"
    />

    <SaveEnvironmentTemplateDialog
      :open="Boolean(saveTemplateInstance)"
      :instance="saveTemplateInstance"
      :submitting="savingEnvironmentTemplate"
      :error="saveTemplateError"
      @update:open="(open) => { if (!open) closeSaveEnvironmentTemplate() }"
      @confirm="confirmSaveEnvironmentTemplate"
    />

    <InstanceSettingsDialog
      v-model:open="instanceSettingsOpen"
      :initial-section="instanceSettingsSection"
      :instance="instanceSettingsInstance"
      :instances="sortedInstances"
      :models="models.data.value || []"
      :app-management="instanceSettingsAppManagement?.snapshot"
      :app-management-loading="instanceSettingsAppManagement?.loading || false"
      :app-management-error="instanceSettingsAppManagement?.error || ''"
      :refresh-app-management="recoverInstanceAppManagement"
      :manage-app="manageInstanceApp"
      :check-app-update="runInstanceAppUpdateCheck"
      :open-update-center="updateCenter.supported.value === true && !standaloneMode ? openAppUpdateCenter : undefined"
      :update-instance="updateInstanceSettings"
      :th-mini-app-snapshot="instanceSettingsId ? thMiniAppCatalog.snapshots[instanceSettingsId] : undefined"
      :th-mini-app-loading="Boolean(instanceSettingsId && thMiniAppCatalog.loading[instanceSettingsId])"
      :th-mini-app-error="instanceSettingsId ? thMiniAppCatalog.errors[instanceSettingsId] || '' : ''"
      :refresh-th-mini-apps="thMiniAppCatalog.refresh"
      :update-th-mini-app-settings="thMiniAppCatalog.updateSettings"
      @open-app-session="focusAppSessionById"
      @open-th-mini-app="openThMiniAppFromSettings"
      @open-model-settings="openControlPlaneModelSettings"
      @select-instance="switchInstanceSettings"
    />
    <UpdateCenterDialog
      :open="updateCenter.open.value"
      :supported="updateCenter.supported.value"
      :targets="updateCenter.targets.value"
      :summary="updateCenter.summary.value"
      :desktop="desktopUpdates"
      :syncing="updateCenter.syncing.value"
      :checking="checkingAllUpdates"
      :can-check="Boolean((updateCenter.summary.value?.canCheck && !updateCenter.syncing.value) || desktopCanCheck)"
      :loading="updateCenter.loading.value"
      :has-more="updateCenter.hasMore.value"
      :focus-id="updateCenter.focusId.value"
      :error="checkAllUpdatesError || (updateCenter.error.value ? errorText(updateCenter.error.value) : undefined)"
      :return-focus="restoreUpdateCenterFocus"
      @update:open="updateCenter.setOpen"
      @check="checkAllUpdates"
      @more="updateCenter.loadMore"
      @retry="updateCenter.retry"
    />

  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, provide, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatTime } from "../../i18n/presentation";
import type { SupportedLocale } from "../../i18n/locale";
import { translateApiError } from "../../i18n/apiError";
import { useQueries, useQueryClient } from "@tanstack/vue-query";
import { createReusableTemplate, useElementBounding, useEventListener, useMediaQuery } from "@vueuse/core";
import { ArrowLeft, BookOpen, Bot, Boxes, Check, ChevronDown, ChevronUp, CircleAlert, CircleHelp, Download, Globe, House, LayoutGrid, LoaderCircle, LogOut, Maximize2, Minimize2, Minus, PanelLeftClose, PanelLeftOpen, PanelRight, Pause, RefreshCw, Search, Settings, UserRound, X } from "@lucide/vue";
import "@xterm/xterm/css/xterm.css";
import { cancelStoryDecision, checkInstanceAppUpdate, controlPlaneAiSessionsQueryOptions, controlPlaneAppSessionsQueryOptions, controlPlaneQueryKeys, createAiSessionSideChat, decideNodeControlPlaneTrust, decideStoryDecision, deleteAiSessionSideChat, fetchInstanceBoardPayload, getInstanceAppManagement, getInstanceResourceMetrics, installInstanceApp, instanceBoardQueryOptions, launchAppSession, listAiSessionSideChats, listNodeControlPlaneTrust, logoutControlPlane, nodeLocalFoldersQueryOptions, renameAppSession, resolveAiSessionApproval, saveEnvironmentTemplate, sendAiSessionMessage, stopAppSession, uninstallInstanceApp, updateControlledInstance, updateInstanceApp, useAuthSessionQuery, useControlPlaneAiSessionsQuery, useControlPlaneAppSessionsQuery, useControlPlaneSettingsQuery, useControlPlaneStatusQuery, useCurrentAccessQuery, useInstanceBoardQuery, useInstanceDirectoryQuery, useModelsQuery, useNodesQuery } from "../../api/queries";
import { clearThMiniAppFrontendCache } from "./instance-detail/thMiniAppFrontendRuntime.ts";
import { useThMiniAppWidgetStore } from "./instance-detail/useThMiniAppWidgetStore.ts";
import { sharedControlPlaneClient } from "../../api/sharedClient";
import { authorizationCacheEpoch as currentAccessEpoch, authorizationCacheEpochChanged as authorizationEpochChanged, preserveAcrossAuthorizationChange, signedOutAuthSession } from "../../api/authorizationCache";
import type { ControlPlaneInstanceResourceEntry } from "@task-handoff/control-plane-client";
import type { ConfigSyncDirection } from "@task-handoff/protocol/config-sync";
import { type AiSessionSummary, type AppManagementOperation, type InstanceBoardItem, type InstanceBoardItemWithAppSessions, type InstanceResourceMetrics, type Node, type NodeLocalFolder, type NodeStatus, type UpdateControlledInstanceInput } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { ContextMenu, ContextMenuTrigger } from "../../components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../components/ui/dropdown-menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../components/ui/tooltip";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { PRODUCT_REPOSITORY_URL, PRODUCT_WEBSITE_URL, productDocsUrl as productDocsUrlForLocale } from "../../lib/productLinks";
import { createBrowserUuid } from "../../lib/random-id";
import AiSessionBoardView from "./ai-board/AiSessionBoardView.vue";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../components/ui/sheet";
import { homeAppDockKey, useHomeAppDock, type HomeDockCreation } from "./ai-board/useHomeAppDock";
import AiSessionPanel from "./instance-detail/AiSessionPanel.vue";
import ActionInbox from "./action-inbox/ActionInbox.vue";
import type { Item as ActionInboxItem } from "./action-inbox/ActionInbox.vue";
import ActionInboxTrigger from "./action-inbox/ActionInboxTrigger.vue";
import NotificationCenter from "./notifications/NotificationCenter.vue";
import { notificationSessionViewKey, useNotificationCenter, type CenterItem } from "./notifications/useNotificationCenter";
import { useNotificationPreference } from "./notifications/useNotificationPreference";
import { useDesktopNotifications, type DesktopNotificationBridge } from "./notifications/useDesktopNotifications";
import { nodeAgentCapabilitiesFromPublicNode, supportsNodeNotifications, supportsSessionCompletionNotifications } from "@task-handoff/protocol/node-agent-capabilities";
import { aiSessionApprovalItems, type AiSessionApprovalDecision } from "./action-inbox/aiSessionApprovals";
import { mergeActionInboxItems } from "./action-inbox/items";
import { applyStoryDecisionUpdate, isStoryDecisionResumePending, storyDecisionItemsOutsideSessionDisplay, type StoryDecisionList } from "./action-inbox/storyDecisionItems";
import { useOperationApprovalStore } from "./action-inbox/useOperationApprovalStore";
import { canReadOperationApprovals } from "./action-inbox/operationApprovalState";
import { useDeviceTrustStore } from "./action-inbox/useDeviceTrustStore";
import { useNodeControlPlaneTrustInbox } from "./action-inbox/useNodeControlPlaneTrustInbox";
import { useStoryDecisionInbox } from "./action-inbox/useStoryDecisionInbox";
import { browserAccessKey, useBrowserAccessRequests } from "./action-inbox/useBrowserAccessRequests";
import { useThMiniAppDebugRequests } from "./action-inbox/useThMiniAppDebugRequests";
import { thctlInstanceConnectionsContextKey, useThctlInstanceConnections } from "./action-inbox/useThctlInstanceConnections";
import { thctlConnectionInstancesForMode } from "./action-inbox/thctlInstanceConnectionProjection";
import AgentView from "./agent/AgentView.vue";
import { useAgentCatalog } from "./agent/useAgentCatalog";
import StoryView from "./story/StoryView.vue";
import type { StorySelection } from "./story/storySelection";
import { storyDecisionSessionInstance } from "./story/storyDecisionSession";
import { inSessionDisplayedDecisionIds } from "./story/sessionDecisionDisplay";
import StoryResourceSidebar from "./story/StoryResourceSidebar.vue";
import { closeStoryResourceTarget, repositoryResource, storyResourceKey, storySessionSelectionForAiSession, type StoryRepositoryPage } from "./story/storyResources";
import { matchingAuthoritativeSideChat, resolveCreatedStorySideChat } from "./story/storySideChat";
import { storyResourceOverlayMaxWidth, storyResourcePanelWidth, storyResourceSidebarKeyboardWidth, storyResourceSidebarMaxWidth, storyResourceSidebarMode, storyResourceSidebarProportionalWidth } from "./story/storyResourceLayout";
import { STORY_RESOURCE_STORY_TAB_KEY } from "./story/storyResourceTabs";
import { STORY_RESOURCE_SIDEBAR_MIN_WIDTH, normalizeStoryResourceSidebarWidth, useStoryResourceSidebar } from "./story/useStoryResourceSidebar";
import type { NodeLoadState } from "./shared/nodeQueryLoad";
import { loadNodeVisibilityFilter, persistNodeVisibilityFilter } from "./shared/nodeVisibilityPreference";
import { useNodeConnectionActions } from "./useNodeConnectionActions";
import { useStoryCatalog } from "./story/useStoryCatalog";
import { aiSessionHistorySearchIncomplete, allNodesVisible, matchAiSessionPreview, nodeIsVisible, nodeIsSelected, normalizeNodeVisibilityFilter, selectOnlyNode, toggleNodeVisibility, type NodeVisibilityFilter } from "@task-handoff/control-plane-client";
import { AI_SESSION_HISTORY_SEARCH_QUERY_MAX, type ControlPlaneAiSessionHistorySearchResult } from "@task-handoff/protocol/ai-sessions";
import InstanceBoardView from "./board/InstanceBoardView.vue";
import InstanceDetail from "./instance-detail/InstanceDetail.vue";
import InstanceSelectionEmpty from "./instance-detail/InstanceSelectionEmpty.vue";
import WorkbenchSearchPalette from "./WorkbenchSearchPalette.vue";
import { newWorkbenchSession, useWorkbenchFileSearch, useWorkbenchSearchShortcut, workbenchHistoryTarget, workbenchOpenFiles, type SearchCategory, type SearchGroup } from "./workbenchSearch";
import { createRepositoryComposer, repositoryComposerKey } from "./repositoryComposer";
import { getRepositoryContext, searchRepositoryPaths, searchRuntimeFiles, type RepositorySessionTarget } from "../../api/repository";
import { joinRuntimePath, runtimePathWithin } from "./instance-detail/runtimeFilePath";
import { supportsControlledInstanceRuntimeFiles, supportsRepositoryPathSearch } from "@task-handoff/protocol/control-plane";
import EmbeddedBrowserSurfaceLayer from "./instance-detail/EmbeddedBrowserSurfaceLayer.vue";
import ConnectionStatusIcon from "../../components/ConnectionStatusIcon.vue";
import InstanceRuntimeIcon from "../../components/InstanceRuntimeIcon.vue";
import SessionRemoteDesktopSurfaceHost from "../../components/remote-desktop/SessionRemoteDesktopSurfaceHost.vue";
import { createAiSessionListController } from "./instance-detail/aiSessionList";
import AiSessionListScope from "./instance-detail/AiSessionListScope.vue";
import { createSessionRemoteDesktopSurfaces, sessionRemoteDesktopSurfacesKey } from "./instance-detail/sessionRemoteDesktopSurfaces";
import { CLOSE_SESSION_REMOTE_DESKTOP_EVENT, type CloseSessionRemoteDesktopDetail, type OpenSessionRemoteDesktopDetail } from "./instance-detail/sessionRemoteDesktopEvents";
import { rememberSessionRemoteDesktopLink, sessionRemoteDesktopLinks } from "./instance-detail/sessionRemoteDesktopLinks";
import { remoteDesktopAvailable } from "./remoteDesktopCapability";
import RemoteDesktopSurfaceLayer from "./instance-detail/RemoteDesktopSurfaceLayer.vue";
import InstanceList from "./instance-list/InstanceList.vue";
import ConfigSyncDialog from "./instance-list/ConfigSyncDialog.vue";
import InstanceDeleteDialog from "./instance-list/InstanceDeleteDialog.vue";
import SaveEnvironmentTemplateDialog from "./instance-list/SaveEnvironmentTemplateDialog.vue";
import InstanceSettingsDialog from "./instance-settings/InstanceSettingsDialog.vue";
import { useInstanceAppManagement } from "./instance-settings/useInstanceAppManagement";
import NewInstanceModal from "./NewInstanceModal.vue";
import AccountSecurityDialog from "./settings/AccountSecurityDialog.vue";
import SettingsModal from "./settings/SettingsModal.vue";
import { useDesktopUpdates } from "./settings/useDesktopUpdates";
import UpdateCenterDialog from "./updates/UpdateCenterDialog.vue";
import { useUpdateCenter } from "./updates/useUpdateCenter";
import { useUpdateReadState } from "./updates/useUpdateReadState";
import { updateIndicator, updateIndicatorDisplay, updateStatusLabel } from "./updates/updateCenterPresentation";
import { updateCenterAppKey } from "@task-handoff/protocol/update-center";
import type { SettingsSection } from "./settings/settingsSections";
import { ControlPlaneSecurityWarningCode, supportsControlledInstanceThMiniApps, type NodeJoinedEvent } from "@task-handoff/protocol/control-plane";
import { ThMiniAppDebugSessionChangedEventSchema } from "@task-handoff/protocol/th-mini-app-debug";
import type { RepositorySessionKind } from "@task-handoff/protocol/repository";
import { isAiSessionSideChat } from "@task-handoff/protocol/ai-sessions";
import type { Story, StoryAction, StoryDecision } from "@task-handoff/protocol/stories";
import { useActiveInstanceSessions, type BrowserPageSurface } from "./instance-detail/useActiveInstanceSessions";
import { useBoardTerminalPreviews } from "./board/useBoardTerminalPreviews";
import { useInstanceActions } from "./useInstanceActions";
import { useWorkbenchLayoutPreferences, type WindowChromeDensity } from "./useWorkbenchLayoutPreferences";
import { useInstanceBoardSessions, type BoardSessionTab } from "./board/useInstanceBoardSessions";
import { aiSessionAppTab, aiSessionLaunchableAppsForInstance, appDisplayName, buildAppSessionTabs, EMBEDDED_BROWSER_APP_ID, type RepositoryWorkspaceTabTarget, type SessionTab } from "./useInstanceSessions";
import { isInstanceAppReady, needsInstanceBoardConnectionRefresh } from "./useInstanceStatus";
import { applyInstanceBoardTargetSnapshot } from "./instanceBoardCache.ts";
import { useResizableInstancesSidebar } from "./instance-list/useResizableInstancesSidebar";
import { useWorkbenchInstances } from "./instance-list/useWorkbenchInstances";
import { canManageAiSessionsKey, useAiSessionStore } from "./useAiSessionStore";
import { useAppSessionStore } from "./useAppSessionStore";
import { useControlPlaneEvents } from "./useControlPlaneEvents";
import { useThMiniAppCatalog } from "./useThMiniAppCatalog";
import { showDelayedControlPlaneLoadingToast, useControlPlaneToasts } from "./useControlPlaneToasts";
import { useImagePullProgress } from "./useImagePullProgress";
import { useGitProvisioningProgress } from "./useGitProvisioningProgress";
import { openInstanceDetailWindow, switchDesktopSimpleWindow, type SimpleWindowResult } from "./instance-detail/instanceDetailWindow";
import { consumeInstanceDetailSelection, instanceDetailSelectionStorageKey, persistInstanceDetailSelection, type InstanceDetailSelection } from "./instance-detail/instanceDetailSelection";
import { createWebInstanceWindowCoordinator } from "./instance-detail/instanceWindowCoordinator";
import { identityKeyForView, instanceIdForIdentityKey, instanceIdentityKey, parseSimpleWindowIdentityKey, simpleWindowPath, type SimpleWindowIdentityKey, type WorkbenchView } from "./simple-window/simpleWindowIdentity";
import SimpleWindowTitlebar from "./simple-window/SimpleWindowTitlebar.vue";
import { canUseNativeProjectFolderPicker } from "./nodePath";
import { canUseDesktopBrowserContext, canUseDesktopThMiniAppDebug, listDesktopBrowserTabs, onDesktopBrowserGuestPointerDown, onDesktopWorkbenchSearchOpen, openDesktopExternalUrl } from "../../lib/desktopBridge";
import { dismissHostFloatingLayersForBrowserGuest } from "../../lib/browserGuestDismissal";
import WorkbenchLayoutContextMenu from "./shared/WorkbenchLayoutContextMenu.vue";
import WorkbenchPreferenceMenuItems from "./shared/WorkbenchPreferenceMenuItems.vue";
import { closeAiSessionBatch } from "./closeAiSessionBatch";
import type { InstanceActionMenuState, InstanceContextMenuCommandEvent } from "./shared/instanceContextMenu";
import { provideComposerHoverMentionController, terminalTabMentionCandidate } from "../../components/ai-session/hoverMention";
import { aiSessionMentionInstancesKey } from "../../components/ai-session/useAiSessionMentions";

type ProjectFolderSelection = string | { path: string; ownerNodeId?: string };

type DesktopBridge = {
  notifications?: DesktopNotificationBridge;
  chooseProjectFolder?: () => Promise<ProjectFolderSelection | undefined>;
  openAppWindow?: (url: string) => Promise<{ ok: boolean }>;
  openControlPlaneWindow?: (url: string) => Promise<{ ok: boolean }>;
  openInstanceDetailWindow?: (instanceId: string) => Promise<{ ok: boolean; action?: string; code?: string }>;
  switchInstanceDetailWindow?: (instanceId: string) => Promise<{ ok: boolean; action?: "switched" | "focused" | "error"; code?: string }>;
  openSimpleWindow?: (key: string) => Promise<SimpleWindowResult>;
  switchSimpleWindow?: (key: string) => Promise<SimpleWindowResult>;
  onOpenSettings?: (listener: () => void) => () => void;
  onBrowserNewTab?: (listener: (input: { instanceId?: string; url?: string; title?: string; creationRef?: string; requesterSessionRef?: string }) => void) => () => void;
  ensureBrowserAgentControl?: (instanceId: string) => Promise<{ ok: boolean; code?: string; sourceRef?: string; ready?: boolean }>;
  logBrowserDiagnostic?: (input: { message: string; instanceId?: string }) => void;
  setDiagnosticLogsEnabled?: (enabled: boolean) => Promise<{ enabled: boolean }>;
  windowChrome?: { mode: "custom" | "macos-overlay" | "windows-overlay"; supportsDensity?: boolean };
  setWindowChromeDensity?: (density: WindowChromeDensity) => Promise<{ ok: boolean }>;
  windowAction?: (action: "minimize" | "toggle-maximize" | "close") => Promise<{ ok: boolean; maximized?: boolean }>;
};

const props = withDefaults(defineProps<{
  mode?: "workbench" | "standalone";
  initialInstanceId?: string;
  initialView?: WorkbenchView;
  initialWindowKey?: string;
}>(), {
  mode: "workbench",
  initialInstanceId: "",
  initialView: "instance",
  initialWindowKey: "",
});
const { headerDensity, mainWindowStyle } = useWorkbenchLayoutPreferences();
const standaloneMode = computed(() => props.mode === "standalone");
const mainWindowCompactMode = computed(() => !standaloneMode.value && mainWindowStyle.value === "compact");
const compactShellMode = computed(() => standaloneMode.value || mainWindowCompactMode.value);
const aiSessionList = createAiSessionListController();
function initialStandaloneWindowKey(): SimpleWindowIdentityKey | "" {
  if (!standaloneMode.value) return "";
  const parsed = parseSimpleWindowIdentityKey(props.initialWindowKey);
  if (parsed) return parsed;
  const instanceId = props.initialInstanceId.trim();
  return instanceId && !instanceId.includes("/") ? instanceIdentityKey(instanceId) : "";
}
const initialWindowKey = initialStandaloneWindowKey();
const standaloneWindowKey = ref<SimpleWindowIdentityKey | "">(initialWindowKey);
const workbenchView = ref<WorkbenchView>(props.initialView);
const standaloneInstanceId = ref(initialWindowKey ? instanceIdForIdentityKey(initialWindowKey) : props.initialInstanceId);
const pendingInstanceDetailSelection = ref<InstanceDetailSelection | undefined>(standaloneMode.value && props.initialInstanceId
  ? consumeInstanceDetailSelection(props.initialInstanceId)
  : undefined);
const standaloneOwnershipResolved = ref(!standaloneMode.value);
const standaloneOwnershipReady = ref(!standaloneMode.value);
const standaloneOwnershipConflict = ref(false);
const instanceSwitcherOpen = ref(false);
const instanceSwitcherElement = ref<HTMLButtonElement>();
const instanceSwitcherTitleElement = ref<HTMLElement>();
const instanceSwitcherOverflow = ref(false);
const instanceSwitchLoadingVisible = ref(false);
const initialWorkbenchLoadingVisible = ref(true);
const initialWorkbenchLoadingFinished = ref(false);
let instanceSwitchLoadingTimer: number | undefined;
let instanceSwitchSequence = 0;
let instanceSwitcherResizeObserver: ResizeObserver | undefined;

function syncInstanceSwitcherOverflow() {
  const trigger = instanceSwitcherElement.value;
  instanceSwitcherOverflow.value = Boolean(trigger && trigger.scrollWidth > trigger.clientWidth + 1);
}

function observeInstanceSwitcherOverflow() {
  if (!compactShellMode.value) {
    instanceSwitcherResizeObserver?.disconnect();
    instanceSwitcherOverflow.value = false;
    return;
  }
  instanceSwitcherResizeObserver?.disconnect();
  if (typeof ResizeObserver !== "undefined") {
    instanceSwitcherResizeObserver = new ResizeObserver(syncInstanceSwitcherOverflow);
    if (instanceSwitcherElement.value) instanceSwitcherResizeObserver.observe(instanceSwitcherElement.value);
    if (instanceSwitcherTitleElement.value) instanceSwitcherResizeObserver.observe(instanceSwitcherTitleElement.value);
  }
  syncInstanceSwitcherOverflow();
}

watch([compactShellMode, workbenchView], async ([compact]) => {
  if (!compact) return;
  await nextTick();
  observeInstanceSwitcherOverflow();
}, { immediate: true, flush: "post" });

type BoardSize = "small" | "medium" | "large";
const BOARD_SIZE_STORAGE_KEY = "task-handoff.control-plane.board-size";
const BOARD_INTERACTIVE_STORAGE_KEY = "task-handoff.control-plane.board-interactive";
const MAIN_SESSION_PREVIEW_EXPANDED_STORAGE_KEY = "task-handoff.control-plane.session-preview-expanded";
const ALL_BOARD_FILTER_VALUE = "__all__";
const STORY_RESOURCE_LAYOUT_ANIMATION_MS = 200;
const BOARD_SIZE_VALUES = new Set<BoardSize>(["small", "medium", "large"]);

function storedBoardSize(): BoardSize {
  const stored = window.localStorage?.getItem(BOARD_SIZE_STORAGE_KEY);
  return BOARD_SIZE_VALUES.has(stored as BoardSize) ? (stored as BoardSize) : "medium";
}

function storedBoardInteractive() {
  return window.localStorage?.getItem(BOARD_INTERACTIVE_STORAGE_KEY) === "true";
}

function storedSessionPreviewExpanded() {
  const stored = window.localStorage?.getItem(MAIN_SESSION_PREVIEW_EXPANDED_STORAGE_KEY);
  return stored === null || stored === undefined ? true : stored === "true";
}

const queryClient = useQueryClient();
const { locale, t } = useI18n();
const productDocsUrl = computed(() => productDocsUrlForLocale(locale.value));
const sessionDesktopSurfaces = createSessionRemoteDesktopSurfaces();
provide(sessionRemoteDesktopSurfacesKey, sessionDesktopSurfaces);
provideComposerHoverMentionController();
const authSession = useAuthSessionQuery();
const currentAccess = useCurrentAccessQuery(computed(() => Boolean(authSession.data.value?.authenticated)));
const canManageAiSessions = computed(() => authSession.data.value?.enabled === false
  || currentAccess.data.value?.permissionIds.includes("ai-sessions:manage") === true);
provide(canManageAiSessionsKey, canManageAiSessions);
const canManageSettings = computed(() => currentAccess.data.value?.permissionIds.includes("settings:manage") === true);
const canManageRemoteDesktop = computed(() => currentAccess.data.value?.permissionIds.includes("instances:manage") === true);
const canInteractRemoteDesktop = computed(() => currentAccess.data.value?.permissionIds.includes("instances:interactive") === true);
const controlPlane = useControlPlaneStatusQuery();
const CLOUD_DEVICE_TRUST_AUTO_APPROVE_ENV = "TASK_HANDOFF_CLOUD_DEVICE_TRUST_AUTO_APPROVE";
const cloudDeviceTrustAutoApproveWarning = computed(() => controlPlane.data.value?.securityWarnings?.some(
  (warning) => warning.code === ControlPlaneSecurityWarningCode.CloudDeviceTrustAutoApprove,
) === true);
const sessionQueryInstanceId = computed(() => standaloneMode.value && workbenchView.value === "instance" ? standaloneInstanceId.value : "");
const sessionQueriesEnabled = computed(() => !standaloneMode.value || standaloneOwnershipReady.value);
const board = useInstanceBoardQuery(sessionQueryInstanceId, sessionQueriesEnabled);
const instanceDirectoryEventsAuthoritative = ref(false);
const instanceDirectoryComplete = computed(() => {
  if (!board.isSuccess.value) return false;
  const instanceStates = board.nodeStates.value.filter((state) => state.resource === "instances");
  // Compatibility for v0.0.21: its blocking board response has no nodeStates.
  return instanceStates.length === 0 || instanceStates.every((state) => state.phase === "ready");
});
const instanceDirectory = useInstanceDirectoryQuery(standaloneMode, instanceDirectoryEventsAuthoritative);
const controlPlaneAiSessions = useControlPlaneAiSessionsQuery(sessionQueryInstanceId, sessionQueriesEnabled);
const controlPlaneAppSessions = useControlPlaneAppSessionsQuery(sessionQueryInstanceId, sessionQueriesEnabled);
const scopeSnapshotReady = ref(!standaloneMode.value);
let scopeSnapshotGeneration = 0;

async function recoverScopeSnapshot(scope: string, generation: number) {
  try {
    await Promise.allSettled([
      queryClient.fetchQuery({
        ...instanceBoardQueryOptions(scope),
        queryKey: controlPlaneQueryKeys.scopedInstanceBoard(scope),
        staleTime: 0,
      }),
      queryClient.fetchQuery({
        ...controlPlaneAiSessionsQueryOptions(scope),
        queryKey: controlPlaneQueryKeys.aiSessions(scope),
        staleTime: 0,
      }),
      queryClient.fetchQuery({
        ...controlPlaneAppSessionsQueryOptions(scope),
        queryKey: controlPlaneQueryKeys.appSessions(scope),
        staleTime: 0,
      }),
    ]);
  } finally {
    if (generation === scopeSnapshotGeneration && sessionQueriesEnabled.value && scope === sessionQueryInstanceId.value) {
      scopeSnapshotReady.value = true;
    }
  }
}

watch([sessionQueriesEnabled, sessionQueryInstanceId], ([enabled, scope], previous) => {
  if (!standaloneMode.value) {
    scopeSnapshotReady.value = true;
    return;
  }
  const generation = ++scopeSnapshotGeneration;
  scopeSnapshotReady.value = false;
  if (!enabled) return;
  const previousScope = previous?.[1] ?? "";
  if (scope !== previousScope) {
    void queryClient.cancelQueries({ queryKey: controlPlaneQueryKeys.scopedInstanceBoard(previousScope), exact: true });
    void queryClient.cancelQueries({ queryKey: controlPlaneQueryKeys.aiSessions(previousScope), exact: true });
    void queryClient.cancelQueries({ queryKey: controlPlaneQueryKeys.appSessions(previousScope), exact: true });
  }
  void recoverScopeSnapshot(scope, generation);
}, { immediate: true, flush: "sync" });
// HTTP owns the initial authoritative snapshot. Opening the session stream
// before both initial queries settle makes every hello descriptor race an
// empty cache and issue a redundant per-instance recovery request.
const sessionEventsEnabled = computed(() => sessionQueriesEnabled.value
  && !controlPlaneAiSessions.isPending.value
  && !controlPlaneAppSessions.isPending.value
  && scopeSnapshotReady.value);
// The standalone switcher uses the compact instance directory, so resolve node labels from the shared node directory.
const nodes = useNodesQuery();
const nodesById = computed(() => new Map((nodes.data.value || []).map((node) => [node.id, node])));
let authorizationCacheEpoch = "";
watch(() => currentAccessEpoch(currentAccess.data.value), (epoch) => {
  if (!epoch || !authorizationCacheEpoch) {
    authorizationCacheEpoch = epoch;
    return;
  }
  if (!authorizationEpochChanged(authorizationCacheEpoch, epoch)) return;
  authorizationCacheEpoch = epoch;
  queryClient.removeQueries({
    predicate: (query) => !preserveAcrossAuthorizationChange(query.queryKey),
  });
}, { immediate: true });
const standaloneBoardPending = computed(() => standaloneMode.value
  && Boolean(sessionQueryInstanceId.value)
  && !(board.data.value || []).some((instance) => instance.id === sessionQueryInstanceId.value)
  && board.nodeStates.value.some((state) => state.resource === "instances" && (state.phase === "uninitialized" || state.phase === "loading")));
const workbenchLoadingOverlayVisible = computed(() => initialWorkbenchLoadingVisible.value
  || (standaloneMode.value && instanceSwitchLoadingVisible.value));

watch(
  () => standaloneMode.value
    ? !standaloneOwnershipResolved.value || board.isLoading.value || standaloneBoardPending.value
    : board.isLoading.value,
  (loading) => {
    if (loading || initialWorkbenchLoadingFinished.value) return;
    initialWorkbenchLoadingFinished.value = true;
    window.requestAnimationFrame(() => {
      initialWorkbenchLoadingVisible.value = false;
    });
  },
  { flush: "post", immediate: true },
);

const workbenchViewOptions = computed<Array<{ value: WorkbenchView; label: string; icon: typeof LayoutGrid }>>(() => [
  { value: "instance", label: t("navigation.home"), icon: House },
  { value: "story", label: t("navigation.story"), icon: BookOpen },
  ...(isFeatureEnabled("agentRuns") ? [{ value: "agent" as const, label: t("agents.view"), icon: Boxes }] : []),
  { value: "board", label: t("navigation.board"), icon: LayoutGrid },
  { value: "ai", label: t("navigation.ai"), icon: Bot },
]);
const workbenchViewSwitcherStyle = computed<Record<string, string>>(() => {
  const count = workbenchViewOptions.value.length;
  const width = count * 76;
  const activeIndex = Math.max(0, workbenchViewOptions.value.findIndex((option) => option.value === workbenchView.value));
  return {
    "--workbench-view-count": String(count),
    "--workbench-view-width": `${width}px`,
    "--workbench-view-item-width": `calc(100% / ${count})`,
    "--workbench-view-active-offset": activeIndex === 0 ? "0px" : `calc(100% / ${count} * ${activeIndex})`,
  };
});
const currentWorkbenchViewOption = computed(() => workbenchViewOptions.value.find((option) => option.value === workbenchView.value) || workbenchViewOptions.value[0]);
const instanceViewMode = computed(() => workbenchView.value === "instance");
const boardMode = computed(() => workbenchView.value === "board");
const aiBoardMode = computed(() => workbenchView.value === "ai");
const storyMode = computed(() => workbenchView.value === "story");
const agentMode = computed(() => workbenchView.value === "agent");
const compactContextInstanceId = computed(() => standaloneMode.value ? standaloneInstanceId.value : activeInstanceId.value);
const compactTabsDividerVisible = computed(() => compactShellMode.value && !settingsMode.value && (storyMode.value
  || (instanceViewMode.value && Boolean(compactContextInstanceId.value) && !hasSessionSplit.value)));
// Story lists load per node; the node menu reflects which nodes are still answering.
const storyCatalog = useStoryCatalog(storyMode);
// Agent 视图的节点作用域取自它自己的权威目录；视图未打开时不发请求。
const agentCatalog = useAgentCatalog({ enabled: agentMode });
const reloadingNodeIds = ref<Set<string>>(new Set());
// 顶部节点菜单展示当前视图目录的按节点加载态：Story 与 Agent 都按节点独立应答，
// 先应答的节点先进入列表，尚未应答的节点在菜单里保持可见的加载/不可用提示。
function visibleNodeLoadState(nodeId: string): NodeLoadState {
  if (nodesById.value.get(nodeId)?.connectionEnabled === false) return "paused";
  if (agentMode.value) return agentCatalog.nodeLoadState(nodeId);
  if (storyMode.value) return storyCatalog.nodeLoadState(nodeId);
  return "ready";
}
// 加载态文案随视图切换：两种目录各用自己的本地化文案，不互相复用。
const nodeLoadLabel = computed(() => (agentMode.value
  ? { loading: t("agents.list.loadingNode"), unavailable: t("agents.list.unavailableNode"), paused: t("common.status.paused") }
  : { loading: t("stories.nodeLoad.loading"), unavailable: t("stories.nodeLoad.unavailable"), paused: t("common.status.paused") }));
function nodeLoadRetryTitle(nodeName: string) {
  return agentMode.value
    ? t("agents.list.retryNode", { name: nodeName })
    : t("stories.nodeLoad.retryNode", { name: nodeName });
}
async function reloadNodeCatalog(nodeId: string) {
  if (reloadingNodeIds.value.has(nodeId)) return;
  const reloading = new Set(reloadingNodeIds.value);
  reloading.add(nodeId);
  reloadingNodeIds.value = reloading;
  try {
    if (agentMode.value) await agentCatalog.refetch(nodeId);
    else await storyCatalog.refetch(nodeId);
  } finally {
    const remaining = new Set(reloadingNodeIds.value);
    remaining.delete(nodeId);
    reloadingNodeIds.value = remaining;
  }
}
const storySelection = ref<StorySelection>();
const nodeFilter = ref<NodeVisibilityFilter>(loadNodeVisibilityFilter());
const nodeFilterOpen = ref(false);
// 顶部导航的节点作用域由 Story 与 Agent 视图共用，但选项取当前视图自己的权威节点集合：
// Story 用实例板节点（含在线状态），Agent 用它的目录快照，切换视图时不可用的选择会被归一化。
const nodeFilterOptions = computed<{ id: string; name: string; status?: string }[]>(() => {
  if (agentMode.value) return agentCatalog.catalog.value.nodes.map((node) => ({ id: node.id, name: node.label, status: nodesById.value.get(node.id)?.status }));
  return (nodes.data.value || []).map((node) => ({ id: node.id, name: node.name, status: node.status }));
});
const nodeFilterTitle = computed(() => {
  if (nodeFilter.value.kind === "all") return t("instances.board.allNodes");
  if (nodeFilter.value.nodeIds.length > 1) return t("instances.board.selectedNodes", { count: nodeFilter.value.nodeIds.length });
  const nodeId = nodeFilter.value.nodeIds[0] || "";
  return nodeFilterOptions.value.find((node) => node.id === nodeId)?.name || nodeId;
});
function selectAllNodes() {
  nodeFilter.value = allNodesVisible();
  nodeFilterOpen.value = false;
  closeFloatingLayers();
}
function selectNodeFilter(nodeId: string, event: MouseEvent) {
  if (event.metaKey || event.ctrlKey) {
    toggleNodeFilter(nodeId, !nodeIsSelected(nodeFilter.value, nodeId));
    return;
  }
  nodeFilter.value = selectOnlyNode(nodeId);
  nodeFilterOpen.value = false;
  closeFloatingLayers();
}
function toggleNodeFilter(nodeId: string, checked: boolean) {
  nodeFilter.value = toggleNodeVisibility(nodeFilter.value, nodeId, checked, nodeFilterOptions.value.map((node) => node.id));
}
watch(() => nodeFilterOptions.value.map((node) => node.id).join("\0"), () => {
  nodeFilter.value = normalizeNodeVisibilityFilter(nodeFilter.value, nodeFilterOptions.value.map((node) => node.id));
});
watch(nodeFilter, (filter) => persistNodeVisibilityFilter(filter));
const settingsMode = ref(false);
const settingsSection = ref<SettingsSection>("nodes");
const settingsNavigationCollapsed = ref(false);
const settingsNodeId = ref("");
const settingsNodeAction = ref<"rename">();
const accountSecurityOpen = ref(false);
const boardFilter = ref("");
const aiBoardFilter = ref("");
const boardProjectFilter = ref(ALL_BOARD_FILTER_VALUE);
const boardStatusFilter = ref(ALL_BOARD_FILTER_VALUE);
const boardBulkAppFilter = ref(ALL_BOARD_FILTER_VALUE);
const boardSize = ref<BoardSize>(storedBoardSize());
const boardInteractive = ref(storedBoardInteractive());
const mainSessionPreviewExpanded = ref(storedSessionPreviewExpanded());
const sessionPreviewExpanded = computed({
  get: () => standaloneMode.value || mainSessionPreviewExpanded.value,
  set: (expanded: boolean) => {
    if (!standaloneMode.value) mainSessionPreviewExpanded.value = expanded;
  },
});
const newInstanceOpen = ref(false);
const saveTemplateInstance = ref<InstanceBoardItem>();
const savingEnvironmentTemplate = ref(false);
const saveTemplateError = ref("");
const configSyncInstanceId = ref("");
const configSyncDirection = ref<ConfigSyncDirection>("import");
const configSyncDialogOpen = computed({
  get: () => Boolean(configSyncInstanceId.value),
  set: (open: boolean) => {
    if (!open) configSyncInstanceId.value = "";
  },
});
const instanceSettingsId = ref("");
const instanceSettingsSection = ref<"general" | "ai" | "browser" | "codex" | "models" | "subscriptions" | "git-credentials" | "remote-desktop" | "apps" | "th-mini-apps">("general");
const instanceSettingsOpen = computed({
  get: () => Boolean(instanceSettingsId.value),
  set: (open: boolean) => {
    if (!open) instanceSettingsId.value = "";
  },
});
const models = useModelsQuery(computed(() => !standaloneMode.value || instanceSettingsOpen.value));
const copiedText = ref("");
const { clearToasts, showToast } = useControlPlaneToasts();
const successToast = "success" as const;
const errorToast = "error" as const;
const closingAllSessionInstanceId = ref("");
const isClosingAllInstanceSessions = (instance: InstanceBoardItem) => closingAllSessionInstanceId.value === instance.id;
const instanceAiSessions = (instanceId: string) => controlPlaneAiSessions.data.value?.instances
  .find((entry) => entry.instanceId === instanceId)?.aiSessions.sessions
  .filter((session) => !isAiSessionSideChat(session) && session.actions?.close !== false) ?? [];
const instanceAiSessionCount = (instance: InstanceBoardItem) => instanceAiSessions(instance.id).length;

function confirmCloseAllInstanceSessions(instance: InstanceBoardItem) {
  const sessions = instanceAiSessions(instance.id);
  if (!sessions.length || closingAllSessionInstanceId.value) return;
  openInstanceMenuId.value = "";
  if (!window.confirm(t("instances.actions.closeAllSessionsConfirm", { count: sessions.length, name: instanceDisplayName(instance) }))) return;
  void closeAllInstanceSessions(instance, sessions);
}

function handleInstanceContextMenuCommand({ command, instance }: InstanceContextMenuCommandEvent) {
  switch (command.type) {
    case "run-action":
      runInstanceAction(command.action, instance);
      return;
    case "open-config-sync":
      openConfigSync(command.direction, instance);
      return;
    case "open-settings":
      openInstanceSettings(instance.id);
      return;
    case "open-window":
      openInstanceWindow(instance);
      return;
    case "save-template":
      openSaveEnvironmentTemplate(instance);
      return;
    case "close-all-sessions":
      confirmCloseAllInstanceSessions(instance);
      return;
  }
}

async function closeAllInstanceSessions(instance: InstanceBoardItem, sessions: AiSessionSummary[]) {
  closingAllSessionInstanceId.value = instance.id;
  try {
    const result = await closeAiSessionBatch(sessions.map((session) => ({ instanceId: instance.id, sessionId: session.id })));
    const { failed, total } = result;
    const toastVariant = failed ? "error" : "success";
    showToast(failed
      ? t("instances.actions.closeAllSessionsPartial", { failed, total })
      : t("instances.actions.closeAllSessionsSuccess", { count: total }), toastVariant);
    await refresh();
  } finally {
    closingAllSessionInstanceId.value = "";
  }
}
const lastRefreshAt = ref(new Date().toISOString());
const appLaunchMenuOpen = ref(false);
const sessionMenuOpen = ref(false);
const openInstanceMenuId = ref("");

async function refreshNodeConnectionViews() {
  await Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodes }),
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
  ]);
}

function updateNodeConnectionView(updated: Node) {
  queryClient.setQueryData<Node[]>(controlPlaneQueryKeys.nodes, (current) => current?.map((node) => (
    node.id === updated.id ? updated : node
  )));
}

const {
  actionFor: nodeConnectionAction,
  checkNodeConnection: checkInstanceNodeConnection,
  setNodeConnection: setInstanceNodeConnection,
} = useNodeConnectionActions({
  confirmDisconnect: (node) => window.confirm(t("instances.nodeConnection.disconnectConfirm", { name: node.name || node.id })),
  notify: showToast,
  onNodeChecked: (status: NodeStatus) => {
    if (status.status !== "online" && status.status !== "offline") return;
    queryClient.setQueryData<Node[]>(controlPlaneQueryKeys.nodes, (current) => current?.map((node) => (
      node.id === status.id ? { ...node, status: status.status as Node["status"] } : node
    )));
  },
  onNodeUpdated: updateNodeConnectionView,
  refresh: refreshNodeConnectionViews,
  translate: t,
  translateError: errorText,
});

const instanceNodeAction = (node: Node) => nodeConnectionAction(node.id);
const signingOut = ref(false);
const aiApprovalBusyKey = ref("");
const boardSessionKeys = reactive<Record<string, string>>({});
const pendingFocusedAppSession = ref<{ instanceId: string; sessionId: string }>();
const desktopBridge = (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
const controlPlaneSettings = useControlPlaneSettingsQuery();
watch(
  () => controlPlaneSettings.data.value?.diagnosticLogs,
  (enabled) => {
    if (typeof enabled !== "boolean") return;
    void desktopBridge?.setDiagnosticLogsEnabled?.(enabled);
  },
  { immediate: true },
);
const userMenuLabel = computed(() => authSession.data.value?.user?.displayName
  || authSession.data.value?.user?.primaryUsername
  || t("navigation.user"));
const stopDesktopOpenSettings = desktopBridge?.onOpenSettings?.(() => {
  if (!standaloneMode.value) openSettings();
});
const hasDesktopWindowSwitch = Boolean(desktopBridge?.switchSimpleWindow || desktopBridge?.switchInstanceDetailWindow);
const webWindowCoordinator = standaloneMode.value && !hasDesktopWindowSwitch
  ? createWebInstanceWindowCoordinator({
      onOwnershipLost: (identityKey) => {
        if (standaloneWindowKey.value !== identityKey) return;
        standaloneOwnershipResolved.value = true;
        standaloneOwnershipReady.value = false;
        standaloneOwnershipConflict.value = true;
      },
    })
  : undefined;
const desktopUpdates = useDesktopUpdates();
const updateScope = computed(() => {
  const session = authSession.data.value;
  if (!session) return undefined;
  return session.enabled ? (session.authenticated ? currentAccessEpoch(currentAccess.data.value) || undefined : undefined) : "local";
});
const updateCenter = useUpdateCenter(updateScope);
const desktopUpdateIndicatorState = computed(() => (
  updateScope.value && !updateCenter.disabled.value ? desktopUpdates.state.value : undefined
));
const updateReadState = useUpdateReadState({
  scope: updateScope,
  summary: updateCenter.summary,
  open: updateCenter.open,
  desktop: desktopUpdateIndicatorState,
});
const updatesIndicator = computed(() => updateIndicator(updateCenter.summary.value, desktopUpdateIndicatorState.value));
const indicatorDisplay = computed(() => updateIndicatorDisplay(updatesIndicator.value, updateReadState.unreadAvailable.value));
const updateIndicatorVisible = computed(() => indicatorDisplay.value.visible);
const updateIndicatorDotVisible = computed(() => indicatorDisplay.value.dot);
const updateIndicatorLabel = computed(() => {
  const { active, available, local } = updatesIndicator.value;
  const first = updateCenter.summary.value?.firstActive;
  const phase = active === 1 && local.active
    ? local.percent === undefined ? t(`settings.updateCenter.desktop.${desktopUpdates.state.value?.phase}`) : t("settings.updateCenter.downloadingPercent", { percent: local.percent })
    : active === 1 && first ? `${first.name}: ${updateStatusLabel(t, first)}` : "";
  const count = available ? t("settings.updateCenter.availableCount", { count: available }) : "";
  const label = phase || (active ? t("settings.updateCenter.activeCount", { count: active }) : local.ready ? t("settings.updateCenter.desktop.downloaded") : "");
  return [label, local.ready && !active ? "" : count, updateCenter.syncing.value && updateCenter.summary.value ? t("settings.updateCenter.syncing") : ""].filter(Boolean).join(" · ");
});
const desktopCanCheck = computed(() => {
  const state = desktopUpdates.state.value;
  return Boolean(state?.capabilities.check && !["checking", "downloading", "downloaded", "installing"].includes(state.phase));
});
const checkingAllUpdates = ref(false);
const checkAllUpdatesError = ref("");
const nodeUpdateSignal = ref<{ nodeId?: string }>();
watch(updateScope, () => { checkAllUpdatesError.value = ""; }, { flush: "sync" });
const workbenchActions = ref<HTMLElement>();
let updateCenterTrigger: HTMLElement | undefined;

function focusUpdateFallback() {
  const fallback = workbenchActions.value?.querySelector<HTMLElement>(".control-plane-settings-trigger, .control-plane-user-trigger, .workbench-view-option.active")
    ?? document.querySelector<HTMLElement>(".simple-window-view-switcher");
  fallback?.focus();
}

watch(updateIndicatorVisible, (visible) => {
  if (!visible && !updateCenter.open.value && document.activeElement?.classList.contains("update-indicator")) focusUpdateFallback();
}, { flush: "sync" });

function openUpdateCenter(event?: Event, targetId?: string, triggerOverride?: HTMLElement) {
  const trigger = triggerOverride ?? event?.currentTarget ?? document.activeElement;
  updateCenterTrigger = trigger instanceof HTMLElement && trigger !== document.body ? trigger : undefined;
  updateCenter.show(targetId);
}

function openSimpleWindowUpdateCenter() {
  const trigger = document.querySelector<HTMLElement>(".simple-window-view-switcher") ?? undefined;
  openUpdateCenter(undefined, updatesIndicator.value.targetId, trigger);
}

function openAppUpdateCenter(event: Event, instanceId: string, appId: string) {
  openUpdateCenter(event, updateCenterAppKey(instanceId, appId));
}

function restoreUpdateCenterFocus() {
  if (updateCenterTrigger?.isConnected) updateCenterTrigger.focus();
  else focusUpdateFallback();
  updateCenterTrigger = undefined;
}

async function checkAllUpdates() {
  if (checkingAllUpdates.value) return;
  const scope = updateScope.value;
  checkingAllUpdates.value = true;
  checkAllUpdatesError.value = "";
  try {
    const results = await Promise.allSettled([
      ...(desktopCanCheck.value ? [desktopUpdates.check()] : []),
      updateCenter.check(),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (scope === updateScope.value && failure) checkAllUpdatesError.value = errorText(failure.reason);
  } finally {
    checkingAllUpdates.value = false;
  }
}
const hasDesktopWindowControls = Boolean(desktopBridge?.windowAction);
const windowChromeMode = desktopBridge?.windowChrome?.mode;
const headerDensitySupported = !desktopBridge
  || windowChromeMode === "custom"
  || desktopBridge.windowChrome?.supportsDensity === true;
const effectiveHeaderDensity = computed<WindowChromeDensity>(() => {
  if (compactShellMode.value) return "compact-window";
  return headerDensitySupported ? headerDensity.value : "normal";
});
const showCustomWindowControls = hasDesktopWindowControls && windowChromeMode === "custom";
const showNativeWindowControlSpace = hasDesktopWindowControls && windowChromeMode === "macos-overlay";
const showWindowsNativeWindowControlSpace = hasDesktopWindowControls && windowChromeMode === "windows-overlay";

watch(effectiveHeaderDensity, (density) => {
  if (!standaloneMode.value) void desktopBridge?.setWindowChromeDensity?.(density);
}, { immediate: true });
const { collapseInstances, expandInstances, instancesCollapsed, instancesSidebarVisible, setInstancesSidebarVisible, startInstanceResize, stopInstanceResize, workbenchStyle } = useResizableInstancesSidebar();
const imagePullProgress = useImagePullProgress();
const gitProvisioningProgress = useGitProvisioningProgress();
const boardInstances = computed(() => (board.data.value || []).map((instance) => {
  const progress = imagePullProgress.state(instance.id);
  const gitProgress = gitProvisioningProgress.state(instance.id);
  return {
    ...instance,
    ...(progress && progress.generation === instance.imageProvisioning?.generation ? { imagePullProgress: progress } : {}),
    ...(gitProgress && gitProgress.generation === instance.workspace.gitProvisioning?.generation ? { gitProvisioningProgress: gitProgress } : {}),
  };
}));
const appSessionStore = useAppSessionStore({
  boardInstances: () => boardInstances.value,
  appSessions: () => controlPlaneAppSessions.data.value,
  queryKey: () => controlPlaneQueryKeys.appSessions(sessionQueryInstanceId.value),
});
const boardInstancesWithAppSessions = appSessionStore.boardInstancesWithAppSessions;
const aiSessionStore = useAiSessionStore({
  boardInstances: () => boardInstancesWithAppSessions.value,
  aiSessions: () => controlPlaneAiSessions.data.value,
  queryKey: () => controlPlaneQueryKeys.aiSessions(sessionQueryInstanceId.value),
});
const boardInstancesWithAiSessions = aiSessionStore.boardInstancesWithAiSessions;
provide(aiSessionMentionInstancesKey, boardInstancesWithAiSessions);
const operationApprovalStore = useOperationApprovalStore();
const currentControlPlaneId = ref<string>();
const operationApprovalsAccessible = computed(() => canReadOperationApprovals(authSession.data.value));
const deviceTrustStore = useDeviceTrustStore();
const thMiniAppCatalog = useThMiniAppCatalog();
const thMiniAppWidgets = useThMiniAppWidgetStore();
const managedNodeControlPlaneTrust = useNodeControlPlaneTrustInbox(() => canManageSettings.value);
watch(() => [authSession.data.value?.user?.id, operationApprovalsAccessible.value, canManageSettings.value] as const, ([userId, operationApprovals, manageSettings], previous) => {
  if (userId === previous?.[0] && operationApprovals === previous?.[1] && manageSettings === previous?.[2]) return;
  operationApprovalStore.reset();
  deviceTrustStore.reset();
  if (operationApprovals) void operationApprovalStore.recover().catch(() => undefined);
  if (userId && authSession.data.value?.enabled && manageSettings) void deviceTrustStore.recover().catch(() => undefined);
}, { immediate: true });
const storyDecisionInbox = useStoryDecisionInbox();
const browserAccessRequests = useBrowserAccessRequests(
  () => boardInstancesWithAiSessions.value,
  () => true,
  {
    currentControlPlaneId: () => currentControlPlaneId.value,
    automatic: () => {
      const policy = controlPlaneSettings.data.value?.embeddedBrowser;
      return controlPlaneSettings.isSuccess.value && (!policy || (policy.automationEnabled && policy.authorizationMode === "automatic"));
    },
  },
);
provide(browserAccessKey, browserAccessRequests);
const thMiniAppDebugRequests = useThMiniAppDebugRequests(
  () => boardInstancesWithAiSessions.value,
  () => canUseDesktopThMiniAppDebug(),
);
const browserAccessRequestItems = computed(() => browserAccessRequests.items.value.map((item) => {
  const instance = boardInstancesWithAiSessions.value.find((entry) => entry.id === item.instanceId);
  const session = instance?.aiSessions.sessions.find((entry) => entry.id === item.request.requesterSessionRef && !isAiSessionSideChat(entry));
  return {
    ...item,
    ...(instance?.name ? { instanceName: instance.name } : {}),
    ...(session?.title ? { sessionTitle: session.title } : {}),
  };
}));
const thMiniAppDebugRequestItems = computed(() => thMiniAppDebugRequests.items.value.map((item) => {
  const appName = thMiniAppCatalog.app(item.instanceId, item.request.binding.appId)?.name;
  return appName ? { ...item, appName } : item;
}));
const thctlConnectionInstances = computed(() => thctlConnectionInstancesForMode(
  boardInstancesWithAiSessions.value,
  standaloneMode.value,
  standaloneInstanceId.value,
  workbenchView.value,
));
const thctlConnections = useThctlInstanceConnections(() => thctlConnectionInstances.value);
provide(thctlInstanceConnectionsContextKey, thctlConnections);
// 会话内提示正在展示的决策不再进入右上角浮层，避免同一决策在会话和审批中心重复出现。
const actionInboxItems = computed<ActionInboxItem[]>(() => mergeActionInboxItems(
  aiSessionApprovalItems(boardInstancesWithAiSessions.value),
  operationApprovalStore.snapshot.value.requests,
  storyDecisionItemsOutsideSessionDisplay(storyDecisionInbox.items.value, inSessionDisplayedDecisionIds().value),
  deviceTrustStore.snapshot.value,
  managedNodeControlPlaneTrust.trust.value,
  browserAccessRequestItems.value,
  thctlConnections.items.value,
  thMiniAppDebugRequestItems.value,
));
const actionInboxCollapsed = ref(false);
const actionInboxError = ref("");
const actionInboxVisible = computed(() => actionInboxItems.value.length > 0 || Boolean(actionInboxError.value));
const operationApprovalBusyKey = ref("");
const storyDecisionBusyKey = ref("");
const deviceTrustBusyKey = ref("");
const nodeControlPlaneTrustBusyKey = ref("");
const browserAccessBusyKey = ref("");
const thctlConnectionBusyKey = ref("");
const thMiniAppDebugBusyKey = ref("");

function actionInboxPreview(item: ActionInboxItem) {
  if (item.type === "ai-session-approval") return `${item.instanceName} · ${item.session.title || item.session.id}`;
  if (item.type === "story-decision") return `${t("navigation.storyDecision")} · ${item.story.title}`;
  if (item.type === "device-trust") return `${t("navigation.deviceTrust.title")} · ${item.request.device.name}`;
  if (item.type === "node-control-plane-trust") return `${t("navigation.nodeControlPlaneTrust.title")} · ${item.trust.displayName || item.trust.nodeHandle}`;
  if (item.type === "browser-access-request") return `${t("navigation.browserAccessRequest.title")} · ${item.instanceName}`;
  if (item.type === "thctl-instance-connection-request") return `${t("navigation.thctlInstanceConnection.title")} · ${item.instanceName}`;
  if (item.type === "th-mini-app-debug-request") return `${t("navigation.thMiniAppDebugRequest.title")} · ${item.instanceName}`;
  return `${t("navigation.operationApproval")} · ${item.request.targetId}`;
}

function toggleActionInbox() {
  if (!actionInboxItems.value.length && !actionInboxError.value) return;
  actionInboxCollapsed.value = !actionInboxCollapsed.value;
}

async function decideActionInboxOperation(item: Extract<ActionInboxItem, { type: "operation-approval" }>, decision: "approve" | "deny") {
  if (operationApprovalBusyKey.value) return;
  actionInboxError.value = "";
  operationApprovalBusyKey.value = item.key;
  try {
    await sharedControlPlaneClient.approvals.decide(item.request.id, decision);
    await operationApprovalStore.recover();
  } catch (error) {
    actionInboxError.value = errorText(error);
    await operationApprovalStore.recover().catch(() => undefined);
  } finally {
    operationApprovalBusyKey.value = "";
  }
}

async function decideActionInboxDeviceTrust(
  item: Extract<ActionInboxItem, { type: "device-trust" }>,
  decision: { decision: "approve" } | { decision: "reject" },
) {
  if (deviceTrustBusyKey.value) return;
  actionInboxError.value = "";
  deviceTrustBusyKey.value = item.key;
  try {
    await deviceTrustStore.decide(item.request.requestId, {
      ...decision,
      expectedFingerprint: item.request.fingerprint,
      expectedRevision: item.request.revision,
    });
  } catch (error) {
    actionInboxError.value = errorText(error);
    await deviceTrustStore.recover().catch(() => undefined);
  } finally {
    deviceTrustBusyKey.value = "";
  }
}

async function decideActionInboxNodeControlPlaneTrust(
  item: Extract<ActionInboxItem, { type: "node-control-plane-trust" }>,
  decision: "approve" | "reject",
) {
  if (nodeControlPlaneTrustBusyKey.value) return;
  actionInboxError.value = "";
  nodeControlPlaneTrustBusyKey.value = item.key;
  try {
    const snapshot = await listNodeControlPlaneTrust(item.nodeId);
    const request = snapshot.requests.find((candidate) => candidate.requestId === item.trust.requestId && candidate.status === "pending");
    if (!request) throw new Error(t("navigation.nodeControlPlaneTrust.stale"));
    await decideNodeControlPlaneTrust(item.nodeId, request.requestId, decision === "approve" ? {
      action: "approve",
      expectedFingerprint: request.fingerprint,
      expectedRevision: request.revision,
    } : {
      action: "reject",
      expectedFingerprint: request.fingerprint,
      expectedRevision: request.revision,
    });
    await managedNodeControlPlaneTrust.refetch(item.nodeId);
  } catch (error) {
    actionInboxError.value = t("navigation.nodeControlPlaneTrust.failed", { message: errorText(error) });
    await managedNodeControlPlaneTrust.refetch(item.nodeId).catch(() => undefined);
  } finally {
    nodeControlPlaneTrustBusyKey.value = "";
  }
}

async function decideActionInboxBrowserAccess(
  item: Extract<ActionInboxItem, { type: "browser-access-request" }>,
  decision: "approve" | "deny",
) {
  if (browserAccessBusyKey.value) return;
  actionInboxError.value = "";
  browserAccessBusyKey.value = item.key;
  try {
    if (decision === "approve") await browserAccessRequests.approve(item);
    else await browserAccessRequests.deny(item);
  } catch (error) {
    actionInboxError.value = errorText(error);
    await browserAccessRequests.recover().catch(() => undefined);
  } finally {
    browserAccessBusyKey.value = "";
  }
}

async function decideActionInboxThctlConnection(
  item: Extract<ActionInboxItem, { type: "thctl-instance-connection-request" }>,
  decision: "approve" | "deny",
) {
  if (thctlConnectionBusyKey.value) return;
  actionInboxError.value = "";
  thctlConnectionBusyKey.value = item.key;
  try {
    if (decision === "approve") await thctlConnections.approve(item);
    else await thctlConnections.deny(item);
  } catch (error) {
    actionInboxError.value = errorText(error);
    await thctlConnections.refresh(item.instanceId).catch(() => undefined);
  } finally {
    thctlConnectionBusyKey.value = "";
  }
}

async function decideActionInboxThMiniAppDebug(
  item: Extract<ActionInboxItem, { type: "th-mini-app-debug-request" }>,
  decision: "approve" | "deny",
  options: { expectedControlPlaneId?: string } = {},
): Promise<boolean> {
  if (thMiniAppDebugBusyKey.value) return false;
  actionInboxError.value = "";
  thMiniAppDebugBusyKey.value = item.key;
  try {
    if (decision === "deny") {
      await thMiniAppDebugRequests.deny(item);
      return true;
    }
    const stillMatchesExpected = () => {
      if (!options.expectedControlPlaneId) return true;
      if (currentControlPlaneId.value !== options.expectedControlPlaneId) return false;
      const latest = thMiniAppDebugRequestItems.value.find((current) => (
        current.request.requestRef === item.request.requestRef
      ));
      return latest?.request.expectedControlPlaneId === options.expectedControlPlaneId;
    };
    if (!stillMatchesExpected()) return false;
    if (!canUseDesktopThMiniAppDebug()) throw new Error(t("sessions.tabs.thMiniAppDebugUnavailable"));
    await thMiniAppCatalog.ensure([item.instanceId]);
    // Catalog loading can outlive a Control Plane switch. Never claim through a
    // different Control Plane, or a request whose expected sender changed while
    // this attempt was waiting.
    if (!stillMatchesExpected()) return false;
    const app = thMiniAppCatalog.app(item.instanceId, item.request.binding.appId);
    if (!app) throw new Error(t("sessions.tabs.thMiniAppLoadFailed"));
    const claim = await sharedControlPlaneClient.thMiniApps.claimDebugRequest(
      item.instanceId,
      item.request.binding.appId,
      {
        requestRef: item.request.requestRef,
        hostRef: thMiniAppDebugHostRef,
      },
    );
    thMiniAppDebugRequests.remove(item);
    openThMiniAppTab(item.instanceId, app, "electron-debug", {
      requestRef: claim.requestRef,
      debugSessionRef: claim.debugSessionRef,
      revision: claim.binding.revision,
      frontendDigest: claim.binding.frontendDigest,
    });
    return true;
  } catch (error) {
    actionInboxError.value = errorText(error);
    await thMiniAppDebugRequests.refresh(item.instanceId).catch(() => undefined);
    return true;
  } finally {
    thMiniAppDebugBusyKey.value = "";
  }
}

const autoClaimedThMiniAppDebugRequests = new Set<string>();
function thMiniAppDebugAutoClaimKey(item: Extract<ActionInboxItem, { type: "th-mini-app-debug-request" }>) {
  return `${item.request.requestRef}:${item.request.expectedControlPlaneId || ""}:${item.request.updatedAt}`;
}
let thMiniAppAutoClaimQueue = Promise.resolve();
watch([thMiniAppDebugRequestItems, currentControlPlaneId], ([items, controlPlaneId]) => {
  const pendingAttempts = new Set(items.map(thMiniAppDebugAutoClaimKey));
  for (const attemptKey of autoClaimedThMiniAppDebugRequests) {
    if (!pendingAttempts.has(attemptKey)) autoClaimedThMiniAppDebugRequests.delete(attemptKey);
  }
  if (!controlPlaneId || !canUseDesktopThMiniAppDebug() || standaloneMode.value) return;
  for (const item of items) {
    const requestRef = item.request.requestRef;
    const attemptKey = thMiniAppDebugAutoClaimKey(item);
    if (item.request.expectedControlPlaneId !== controlPlaneId || autoClaimedThMiniAppDebugRequests.has(attemptKey)) continue;
    // The approval handler is intentionally single-flight. Serialize matching
    // requests so a second request is not dropped by that busy guard.
    thMiniAppAutoClaimQueue = thMiniAppAutoClaimQueue.then(async () => {
      if (currentControlPlaneId.value !== item.request.expectedControlPlaneId) return;
      const latest = thMiniAppDebugRequestItems.value.find((current) => current.request.requestRef === requestRef);
      if (!latest
        || latest.request.expectedControlPlaneId !== item.request.expectedControlPlaneId
        || latest.request.updatedAt !== item.request.updatedAt
        || autoClaimedThMiniAppDebugRequests.has(attemptKey)) return;
      autoClaimedThMiniAppDebugRequests.add(attemptKey);
      const handled = await decideActionInboxThMiniAppDebug(item, "approve", { expectedControlPlaneId: controlPlaneId });
      if (!handled) autoClaimedThMiniAppDebugRequests.delete(attemptKey);
    }).catch(() => undefined);
  }
}, { immediate: true });

async function decideActionInboxStoryDecision(item: Extract<ActionInboxItem, { type: "story-decision" }>, input: { optionId?: string; response?: string }) {
  if (storyDecisionBusyKey.value) return;
  actionInboxError.value = "";
  storyDecisionBusyKey.value = item.key;
  const key = controlPlaneQueryKeys.storyDecisions(item.story.ownerNodeId, item.story.id);
  try {
    let updated: StoryDecision;
    try {
      updated = await decideStoryDecision(item.story.id, item.decision.id, item.story.ownerNodeId, { expectedRevision: item.decision.revision, ...input });
    } catch (error) {
      if (!isStoryDecisionResumePending(error) || !window.confirm(t("stories.decisions.resumePending"))) throw error;
      updated = await decideStoryDecision(item.story.id, item.decision.id, item.story.ownerNodeId, { expectedRevision: item.decision.revision, ...input, retry: true });
    }
    queryClient.setQueryData(key, (current: StoryDecisionList | undefined) => applyStoryDecisionUpdate(current, updated));
  } catch (error) {
    actionInboxError.value = errorText(error);
    await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.stories() });
  } finally {
    storyDecisionBusyKey.value = "";
  }
}

async function cancelActionInboxStoryDecision(item: Extract<ActionInboxItem, { type: "story-decision" }>) {
  if (storyDecisionBusyKey.value) return;
  actionInboxError.value = "";
  storyDecisionBusyKey.value = item.key;
  const key = controlPlaneQueryKeys.storyDecisions(item.story.ownerNodeId, item.story.id);
  try {
    const updated = await cancelStoryDecision(item.story.id, item.decision.id, item.story.ownerNodeId, { expectedRevision: item.decision.revision });
    queryClient.setQueryData(key, (current: StoryDecisionList | undefined) => applyStoryDecisionUpdate(current, updated));
  } catch (error) {
    actionInboxError.value = errorText(error);
    await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.stories() });
  } finally {
    storyDecisionBusyKey.value = "";
  }
}

// Story 名字是进入 Story 详情的入口，与左树选择同源：先放开节点作用域，否则目标 Story 会被当前过滤掉。
function openActionInboxStory(item: Extract<ActionInboxItem, { type: "story-decision" }>) {
  actionInboxError.value = "";
  if (!nodeIsVisible(nodeFilter.value, item.story.ownerNodeId)) {
    nodeFilter.value = toggleNodeVisibility(nodeFilter.value, item.story.ownerNodeId, true, nodeFilterOptions.value.map((node) => node.id));
  }
  storySelection.value = { kind: "story", ownerNodeId: item.story.ownerNodeId, storyId: item.story.id };
  setWorkbenchView("story");
}

// 决策条目可以在审批中心就地答复；这里额外提供进入其发起会话的入口，并把 Story 视图的节点作用域带过去，
// 否则目标 Story 会被当前过滤掉，点击只会落到其它 Story 上。
function openActionInboxStoryDecisionSession(item: Extract<ActionInboxItem, { type: "story-decision" }>) {
  const instance = storyDecisionSessionInstance(boardInstancesWithAiSessions.value, item.decision);
  if (!instance) {
    actionInboxError.value = t("stories.decisions.sessionUnavailable");
    return;
  }
  actionInboxError.value = "";
  if (!nodeIsVisible(nodeFilter.value, item.story.ownerNodeId)) {
    nodeFilter.value = toggleNodeVisibility(nodeFilter.value, item.story.ownerNodeId, true, nodeFilterOptions.value.map((node) => node.id));
  }
  storySelection.value = { kind: "session", ownerNodeId: item.story.ownerNodeId, storyId: item.story.id, instanceId: instance.id, sessionId: item.decision.sessionId };
  setWorkbenchView("story");
}

async function resolveActionInboxApproval(item: Extract<ActionInboxItem, { type: "ai-session-approval" }>, decision: AiSessionApprovalDecision) {
  actionInboxError.value = "";
  const instance = boardInstancesWithAiSessions.value.find((candidate) => candidate.id === item.instanceId);
  if (!instance) return;
  try {
    await resolveAiSessionApprovalAction(instance, item.session, decision);
  } catch (error) {
    actionInboxError.value = errorText(error);
  }
}
const storyResourceTargetAiSessionId = computed(() => storyMode.value && !settingsMode.value && storySelection.value?.kind === "session" ? storySelection.value.sessionId : "");
const storyResourceTargetInstanceId = computed(() => storyMode.value && !settingsMode.value && storySelection.value?.kind === "session" ? storySelection.value.instanceId : "");
const storyResourceTargetInstance = computed(() => {
  const selection = storySelection.value;
  return selection?.kind === "session"
    ? boardInstancesWithAiSessions.value.find((instance) => instance.id === selection.instanceId)
    : undefined;
});
watch(
  () => {
    const instance = storyResourceTargetInstance.value;
    return instance && supportsControlledInstanceThMiniApps(instance.capabilities) ? [instance.id] : [];
  },
  (instanceIds) => { void thMiniAppCatalog.ensure(instanceIds); },
  { immediate: true },
);
const storyResourceSidebar = useStoryResourceSidebar({
  aiSessionId: storyResourceTargetAiSessionId,
  instanceId: storyResourceTargetInstanceId,
  instances: boardInstancesWithAiSessions,
  compactShellMode,
});
const {
  contextKey: storyResourceContextKey,
  fullscreen: storyResourceFullscreen,
  storyTabActive: storyResourceStoryTabActive,
} = storyResourceSidebar;
const storyResourceFloatingDockSession = computed(() => {
  const resource = storyResourceSidebar.activeResource.value;
  if (!storyResourceFullscreen.value || storyResourceStoryTabActive.value || !resource || resource.kind === "side-chat") return undefined;
  if (!storyResourceTargetInstanceId.value || !storyResourceTargetAiSessionId.value) return undefined;
  return { instanceId: storyResourceTargetInstanceId.value, sessionId: storyResourceTargetAiSessionId.value };
});
const browserSurfaceLayer = ref<InstanceType<typeof EmbeddedBrowserSurfaceLayer>>();
const storyResourceDockMention = computed(() => {
  const resource = storyResourceSidebar.activeResource.value;
  if (!resource || resource.instanceId !== storyResourceFloatingDockSession.value?.instanceId) return undefined;
  if (resource.kind === "embedded-browser") {
    return browserSurfaceLayer.value?.pageMentionCandidate(resource.instanceId, storyResourceSidebar.browserPageKeyOf(resource));
  }
  if (resource.kind !== "app-session") return undefined;
  const tab = buildAppSessionTabs(storyResourceTargetInstance.value, t).find((item) => item.key === resource.sessionId);
  return terminalTabMentionCandidate(resource.instanceId, tab);
});
const activeStoryBrowserResource = computed(() => {
  const resource = storyResourceSidebar.displayedResource.value;
  return resource?.kind === "embedded-browser" ? resource : undefined;
});
const storyResourceLaunching = ref(false);
const storyResourceClosingKey = ref("");
const storyResourceLayoutElement = ref<HTMLElement>();
const storyResourceLayoutWidth = ref(0);
const storyResourceResizing = ref(false);
const storyResourceContextChanging = ref(false);
const storyResourceLayoutAnimating = ref(false);
let storyResourceLayoutAnimationTimer: number | undefined;
const storyResourceOverlay = computed(() => storyResourceSidebarMode(storyResourceLayoutWidth.value) === "overlay");
const storyResourceMaxWidth = computed(() => storyResourceSidebarMaxWidth(storyResourceLayoutWidth.value));
const storyResourceOverlayMaxWidthValue = computed(() => storyResourceOverlayMaxWidth(storyResourceLayoutWidth.value));
const storyResourceResizeMaxWidth = computed(() => storyResourceOverlay.value
  ? storyResourceOverlayMaxWidthValue.value
  : storyResourceMaxWidth.value);
const storyResourceEffectiveWidth = computed(() => storyResourcePanelWidth(
  storyResourceOverlay.value ? "overlay" : "inline",
  storyResourceOverlay.value ? storyResourceSidebar.overlayWidth.value : storyResourceSidebar.width.value,
  storyResourceLayoutWidth.value,
));
const storyResourceResizeAvailable = computed(() => storyResourceSidebar.visible.value && !storyResourceFullscreen.value);
const storyResourcePanelActiveKey = computed(() => storyResourceFullscreen.value && storyResourceStoryTabActive.value
  ? STORY_RESOURCE_STORY_TAB_KEY
  : storyResourceSidebar.activeKey.value);
const compactStoryResourceTabsBound = computed(() => compactShellMode.value && storyResourceResizeAvailable.value);
let storyResourceResizeObserver: ResizeObserver | undefined;
let storyResourceResizePointerId: number | undefined;

function observeStoryResourceLayout() {
  storyResourceResizeObserver?.disconnect();
  const element = storyResourceLayoutElement.value;
  if (!element || typeof ResizeObserver === "undefined") return;
  storyResourceResizeObserver = new ResizeObserver(([entry]) => {
    const previousLayoutWidth = storyResourceLayoutWidth.value;
    const nextLayoutWidth = entry?.contentRect.width || element.clientWidth;
    const previousMode = storyResourceSidebarMode(previousLayoutWidth);
    const nextMode = storyResourceSidebarMode(nextLayoutWidth);
    storyResourceLayoutWidth.value = nextLayoutWidth;
    if (storyResourceFullscreen.value) return;
    if (!storyResourceSidebar.visible.value) {
      storyResourceSidebar.width.value = Math.min(storyResourceSidebar.width.value, storyResourceMaxWidth.value);
      return;
    }
    if (nextMode !== "inline") return;
    storyResourceSidebar.width.value = previousMode === "inline"
      ? storyResourceSidebarProportionalWidth(storyResourceSidebar.width.value, previousLayoutWidth, nextLayoutWidth)
      : Math.min(storyResourceMaxWidth.value, normalizeStoryResourceSidebarWidth(storyResourceSidebar.width.value));
  });
  storyResourceResizeObserver.observe(element);
}

function playStoryResourceLayoutAnimation() {
  if (storyResourceLayoutAnimationTimer !== undefined) window.clearTimeout(storyResourceLayoutAnimationTimer);
  storyResourceLayoutAnimating.value = true;
  storyResourceLayoutAnimationTimer = window.setTimeout(() => {
    storyResourceLayoutAnimationTimer = undefined;
    storyResourceLayoutAnimating.value = false;
  }, STORY_RESOURCE_LAYOUT_ANIMATION_MS);
}

watch([storyMode, settingsMode], async ([isStory, isSettings]) => {
  if (!isStory || isSettings) {
    storyResourceResizeObserver?.disconnect();
    storyResourceLayoutWidth.value = 0;
    return;
  }
  await nextTick();
  observeStoryResourceLayout();
}, { immediate: true });

watch(storyResourceContextKey, async () => {
  storyResourceContextChanging.value = true;
  await nextTick();
  storyResourceContextChanging.value = false;
}, { flush: "sync", immediate: true });

watch([storyResourceResizeAvailable, storyResourceOverlay], async ([visible, overlay]) => {
  if (!visible || !overlay) return;
  await nextTick();
  (document.querySelector(".story-resource-panel") as HTMLElement | null)?.focus();
});

watch([() => storyResourceSidebar.visible.value, storyResourceContextKey], ([visible, contextKey], [previousVisible, previousContextKey]) => {
  if (visible === previousVisible || contextKey !== previousContextKey || storyResourceContextChanging.value) return;
  playStoryResourceLayoutAnimation();
});

function startStoryResourceResize(event: PointerEvent) {
  if (!storyResourceResizeAvailable.value) return;
  storyResourceResizing.value = true;
  storyResourceResizePointerId = event.pointerId;
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  window.addEventListener("pointermove", resizeStoryResource);
  window.addEventListener("pointerup", stopStoryResourceResize);
  window.addEventListener("pointercancel", stopStoryResourceResize);
}

function setStoryResourceWidth(width: number) {
  if (storyResourceOverlay.value) storyResourceSidebar.overlayWidth.value = width;
  else storyResourceSidebar.width.value = width;
}

function resizeStoryResource(event: PointerEvent) {
  if (event.pointerId !== storyResourceResizePointerId || !storyResourceLayoutElement.value) return;
  const bounds = storyResourceLayoutElement.value.getBoundingClientRect();
  setStoryResourceWidth(Math.min(storyResourceResizeMaxWidth.value, normalizeStoryResourceSidebarWidth(bounds.right - event.clientX)));
}

function stopStoryResourceResize(event?: PointerEvent) {
  if (event && event.pointerId !== storyResourceResizePointerId) return;
  storyResourceResizing.value = false;
  storyResourceResizePointerId = undefined;
  window.removeEventListener("pointermove", resizeStoryResource);
  window.removeEventListener("pointerup", stopStoryResourceResize);
  window.removeEventListener("pointercancel", stopStoryResourceResize);
}

function resizeStoryResourceWithKeyboard(event: KeyboardEvent) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const currentWidth = storyResourceOverlay.value ? storyResourceSidebar.overlayWidth.value : storyResourceSidebar.width.value;
  setStoryResourceWidth(storyResourceSidebarKeyboardWidth(currentWidth, event.key, storyResourceResizeMaxWidth.value));
}

function closeStoryResourceOverlay() {
  if (!storyResourceOverlay.value || !storyResourceResizeAvailable.value) return;
  storyResourceSidebar.collapse();
  nextTick(() => (document.querySelector(".story-resource-toggle") as HTMLElement | null)?.focus());
}
const switcherInstances = computed<Array<InstanceBoardItem | ControlPlaneInstanceResourceEntry>>(() => {
  if (!standaloneMode.value) return sortedInstances.value;
  return [...(instanceDirectory.data.value || [])].sort((a, b) => a.nodeId.localeCompare(b.nodeId) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
});
const standaloneDirectoryInstance = computed(() => standaloneMode.value
  ? switcherInstances.value.find((instance) => instance.id === standaloneInstanceId.value)
  : undefined);
const switcherDuplicateNames = computed(() => {
  const counts = new Map<string, number>();
  for (const instance of switcherInstances.value) counts.set(instance.name, (counts.get(instance.name) || 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
});
const switcherInstanceName = (instance: InstanceBoardItem | ControlPlaneInstanceResourceEntry) => switcherDuplicateNames.value.has(instance.name)
  ? `${instance.name} (${instance.id})`
  : instance.name;
const switcherNodeName = (instance: InstanceBoardItem | ControlPlaneInstanceResourceEntry) => {
  if ("node" in instance && instance.node?.name) return instance.node.name;
  return nodes.data.value?.find((node) => node.id === instance.nodeId)?.name || instance.nodeId;
};
const instanceSettingsInstance = computed(() => boardInstancesWithAppSessions.value.find((instance) => instance.id === instanceSettingsId.value));
const instanceAppManagement = useInstanceAppManagement({ load: getInstanceAppManagement, errorText });
const instanceSettingsAppManagement = computed(() => instanceSettingsId.value ? instanceAppManagement.state(instanceSettingsId.value) : undefined);
const {
  activeInstance,
  activeInstanceId,
  filteredInstances,
  groupInstancesByNode,
  instanceDisplayName,
  instanceFilter,
  instanceSortMode,
  selectInstance: setActiveInstance,
  sortedInstances,
} = useWorkbenchInstances({
  instances: boardInstancesWithAiSessions,
  selection: standaloneMode.value
    ? { mode: "standalone", activeInstanceId: standaloneInstanceId }
    : { mode: "persistent", directoryComplete: instanceDirectoryComplete },
});
const switcherGroupedByNode = computed(() => !standaloneMode.value && groupInstancesByNode.value);
const switcherInstanceGroups = computed(() => {
  if (!switcherGroupedByNode.value) {
    return [{ key: "__all__", label: "", instances: switcherInstances.value }];
  }
  const groups = new Map<string, { key: string; label: string; instances: typeof switcherInstances.value }>();
  for (const instance of switcherInstances.value) {
    const key = instance.nodeId || "__unknown__";
    const current = groups.get(key);
    if (current) {
      current.instances.push(instance);
      continue;
    }
    groups.set(key, { key, label: switcherNodeName(instance), instances: [instance] });
  }
  return [...groups.values()];
});
const switcherMenuGroupCount = computed(() => switcherGroupedByNode.value ? switcherInstanceGroups.value.length : 0);
const selectedInstancePending = computed(() => !standaloneMode.value
  && Boolean(activeInstanceId.value)
  && !activeInstance.value
  && !instanceDirectoryComplete.value);
const nodeLocalFolderNodeIds = ref<string[]>([]);
watch([sortedInstances, activeInstanceId], ([instances]) => {
  const visibleInstances = standaloneMode.value && instanceViewMode.value && activeInstance.value ? [activeInstance.value] : instances;
  const next = [...new Set(visibleInstances.map((instance) => instance.nodeId).filter(Boolean))].sort();
  if (next.length === nodeLocalFolderNodeIds.value.length
    && next.every((nodeId, index) => nodeId === nodeLocalFolderNodeIds.value[index])) return;
  nodeLocalFolderNodeIds.value = next;
}, { immediate: true });
const nodeLocalFolderQueries = useQueries({
  queries: () => nodeLocalFolderNodeIds.value.map((nodeId) => nodeLocalFoldersQueryOptions(nodeId)),
});
const nodeLocalFoldersByNodeId = computed<Record<string, NodeLocalFolder[]>>(() => Object.fromEntries(
  nodeLocalFolderQueries.value.map((query, index) => [nodeLocalFolderNodeIds.value[index], query.data || []]),
));
const activeInstanceWithAiSessions = computed(() => activeInstance.value);
const activeProjectFolderChooser = computed(() => {
  return canUseNativeProjectFolderPicker(activeInstance.value, Boolean(desktopBridge?.chooseProjectFolder))
    ? desktopBridge?.chooseProjectFolder
    : undefined;
});
const standaloneDetailError = computed(() => {
  if (!standaloneMode.value) return "";
  if (!standaloneWindowKey.value) return t("instances.window.invalidRoute");
  if (standaloneOwnershipConflict.value) return t("instances.window.alreadyOpen");
  if (!instanceViewMode.value) return "";
  if (!standaloneInstanceId.value) return "";
  if (standaloneBoardPending.value) return "";
  if (standaloneOwnershipResolved.value && !activeInstance.value) return t("instances.window.instanceUnavailable");
  return "";
});
const standaloneHomeSelectionVisible = computed(() => standaloneMode.value
  && instanceViewMode.value
  && !settingsMode.value
  && standaloneOwnershipResolved.value
  && Boolean(standaloneWindowKey.value)
  && !standaloneOwnershipConflict.value
  && !standaloneInstanceId.value
  && !activeInstanceWithAiSessions.value
  && !board.error.value);
const resourceMetricsByInstanceId = reactive<Record<string, InstanceResourceMetrics>>({});
const resourceMetricsErrorByInstanceId = reactive<Record<string, string>>({});
const activeInstanceResourceMetrics = computed(() => activeInstance.value?.runtime?.type === "docker" ? resourceMetricsByInstanceId[activeInstance.value.id] : undefined);
const activeInstanceResourceMetricsError = computed(() => activeInstance.value?.runtime?.type === "docker" ? resourceMetricsErrorByInstanceId[activeInstance.value.id] : undefined);
const resourceMetricEventInstanceIds = computed(() => instanceViewMode.value && activeInstance.value?.runtime?.type === "docker"
  ? [activeInstance.value.id]
  : []);
const boardSizeOptions = computed<Array<{ value: BoardSize; label: string }>>(() => [
  { value: "small", label: t("instances.board.small") },
  { value: "medium", label: t("instances.board.medium") },
  { value: "large", label: t("instances.board.large") },
]);

const boardProjectOptions = computed(() => {
  const byId = new Map<string, { id: string; name: string }>();
  for (const instance of sortedInstances.value) {
    if (!instance.projectId) {
      continue;
    }
    byId.set(instance.projectId, { id: instance.projectId, name: instance.project?.name || instance.projectId });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
});
const boardStatusOptions = computed<string[]>(() => [...new Set(sortedInstances.value.map((instance) => instance.connectionStatus as string))].sort());
const boardVisibleInstances = computed(() => {
  const term = boardFilter.value.trim().toLowerCase();
  return sortedInstances.value.filter((instance) => {
    if (boardProjectFilter.value !== ALL_BOARD_FILTER_VALUE && instance.projectId !== boardProjectFilter.value) {
      return false;
    }
    if (boardStatusFilter.value !== ALL_BOARD_FILTER_VALUE && instance.connectionStatus !== boardStatusFilter.value) {
      return false;
    }
    if (!term) {
      return true;
    }
    const sessionLabels = buildAppSessionTabs(instance, t)
      .map((session) => session.label)
      .join(" ");
    const haystack = [instance.name, instance.project?.name, instance.projectId, instance.image?.name, instance.imageSelection?.imageId, instance.node?.name, instance.nodeId, instance.status, instance.connectionStatus, sessionLabels]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(term);
  });
});
const boardAppOptions = computed(() => {
  const counts = new Map<string, number>();
  for (const instance of boardVisibleInstances.value) {
    const appIds = new Set(buildAppSessionTabs(instance, t).map((session) => session.label).filter(Boolean));
    for (const appId of appIds) {
      counts.set(appId, (counts.get(appId) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([appId, count]) => ({ appId, count }))
    .sort((a, b) => appDisplayName(a.appId, t).localeCompare(appDisplayName(b.appId, t)));
});
watch(
  () => activeInstance.value && supportsControlledInstanceThMiniApps(activeInstance.value.capabilities)
    ? [activeInstance.value.id]
    : [],
  (instanceIds) => { void thMiniAppCatalog.ensure(instanceIds); },
  { immediate: true },
);
watch(
  () => boardMode.value
    ? boardVisibleInstances.value
      .filter((instance) => supportsControlledInstanceThMiniApps(instance.capabilities))
      .map((instance) => instance.id)
    : [],
  (instanceIds) => { void thMiniAppCatalog.ensure(instanceIds); },
  { immediate: true },
);
const activeNodeLocalFolders = computed(() => activeInstance.value ? nodeLocalFoldersByNodeId.value[activeInstance.value.nodeId] || [] : []);
const configSyncInstance = computed(() => sortedInstances.value.find((instance) => instance.id === configSyncInstanceId.value));
const topbarKicker = computed(() => (settingsMode.value ? t("navigation.settings") : t("common.productName")));
const selectedInstanceId = computed(() => standaloneMode.value ? standaloneInstanceId.value : activeInstanceId.value);
const topbarTitle = computed(() => {
  if (!settingsMode.value) {
    const selectedDetail = !standaloneMode.value || activeInstance.value?.id === standaloneInstanceId.value
      ? activeInstance.value
      : undefined;
    if (standaloneMode.value && !standaloneInstanceId.value) {
      return instanceViewMode.value ? t("navigation.home") : t("instances.list.switchInstance");
    }
    return selectedDetail?.name || standaloneDirectoryInstance.value?.name || t("navigation.controlPlane");
  }
  return t("navigation.settings");
});
const topbarRuntimeType = computed(() => {
  if (!standaloneMode.value) return activeInstance.value?.runtime?.type;
  if (activeInstance.value?.id === standaloneInstanceId.value) return activeInstance.value.runtime?.type;
  return standaloneDirectoryInstance.value?.runtime.type;
});
const topbarNodeName = computed(() => {
  if (standaloneMode.value && activeInstance.value?.id !== standaloneInstanceId.value) return "";
  return activeInstance.value?.node?.name || "";
});
const showManualRefresh = false;
const refreshing = computed(() => board.isFetching.value || controlPlane.isFetching.value);
const lastNodeJoinedEvent = ref<NodeJoinedEvent>();
const thMiniAppDebugHostRef = `desktop_host_${createBrowserUuid()}`;

function handleThMiniAppDebugRequest(payload: unknown) {
  if (thMiniAppDebugRequests.applyEvent(payload)) return true;
  const sessionEvent = ThMiniAppDebugSessionChangedEventSchema.safeParse(payload);
  if (!sessionEvent.success) return false;
  const event = sessionEvent.data;
  if (event.status === "revoked" || event.status === "expired" || event.status === "failed" || event.status === "closed") {
    closeThMiniAppTab(event.instanceId, event.appId, event.debugSessionRef);
  }
  return true;
}

async function recoverThMiniAppDebugRequests() {
  await thMiniAppDebugRequests.recover();
}

const notificationNodes = computed(() => (nodes.data.value ?? []).filter((node) =>
  supportsNodeNotifications(nodeAgentCapabilitiesFromPublicNode(node.capabilities))));
const notificationAccess = computed(() => {
  const access = currentAccess.data.value;
  if (!authSession.data.value?.authenticated || !access?.permissionIds.includes("ai-sessions:read")) return "";
  if (access.permissionIds.includes("nodes:read") && !notificationNodes.value.length) return "";
  return currentAccessEpoch(access);
});
const notificationUserId = computed(() => currentAccess.data.value?.userId);
const bannersEnabled = useNotificationPreference(notificationUserId, "banners", true);
const desktopNotifications = useDesktopNotifications(
  desktopBridge?.notifications, notificationAccess, notificationUserId,
  (completion) => t(completion ? "navigation.notifications.completed" : "navigation.notifications.systemSummary"),
  (target) => {
    const item = notificationCenter.resolve(target);
    if (!item) {
      notificationCenter.setExpanded(true);
      return;
    }
    notificationCenter.dismiss(item);
    void notificationCenter.read(item);
    openNotification(item);
  },
);
const notificationCenter = useNotificationCenter(sharedControlPlaneClient.aiSessions, desktopNotifications?.present,
  desktopNotifications?.dismiss, bannersEnabled, standaloneMode.value ? desktopNotifications?.setViewedSessions : undefined);
provide(notificationSessionViewKey, notificationCenter.viewSession);
const notificationPreferences = computed(() => {
  if (!notificationAccess.value) return;
  const managedNodes = currentAccess.data.value?.permissionIds.includes("secrets:manage") ? notificationNodes.value : [];
  return {
    bannersEnabled,
    desktop: desktopNotifications,
    nodes: managedNodes.map((node) => ({
      id: node.id, name: node.name,
      supportsCompletion: supportsSessionCompletionNotifications(nodeAgentCapabilitiesFromPublicNode(node.capabilities)),
    })),
    policyVersions: notificationCenter.policyVersions.value,
  };
});
const notificationProps = computed(() => ({
  center: notificationCenter,
  preferences: notificationPreferences.value,
  sources: boardInstancesWithAiSessions.value.map((instance) => ({
    id: instance.id, name: instanceDisplayName(instance),
  })),
}));
function recoverNotifications() {
  if (notificationAccess.value) void notificationCenter.recover(sessionQueryInstanceId.value || undefined);
  else notificationCenter.reset();
}
function openNotification(item: CenterItem) {
  void selectAiSessionTarget(item.instanceId, item.sessionId, item.nodeId);
}
watch([notificationAccess, sessionQueryInstanceId], recoverNotifications, { immediate: true, flush: "sync" });
onBeforeUnmount(notificationCenter.reset);

useControlPlaneEvents({
  notifications: notificationCenter,
  instanceId: sessionQueryInstanceId,
  resourceMetricInstanceIds: resourceMetricEventInstanceIds,
  enabled: sessionEventsEnabled,
  updateCenter: {
    applyEvent: updateCenter.applyEvent,
    onNodeCommit: (nodeId) => { nodeUpdateSignal.value = { nodeId }; },
  },
  aiSessions: aiSessionStore,
  appSessions: appSessionStore,
  thctlConnections,
  appManagement: {
    applyEvent: (instanceId, event) => instanceId !== instanceSettingsId.value || instanceAppManagement.applyEvent(instanceId, event),
    recoverOpen: () => instanceSettingsId.value ? instanceAppManagement.recover(instanceSettingsId.value) : undefined,
  },
  resourceMetrics: {
    applyEvent(metrics) {
      if (!metrics.instanceId) return false;
      resourceMetricsByInstanceId[metrics.instanceId] = metrics;
      delete resourceMetricsErrorByInstanceId[metrics.instanceId];
      return true;
    },
    recoverOpen: loadActiveInstanceResourceMetrics,
  },
  imagePullProgress,
  gitProvisioningProgress,
  nodes: {
    joined(event) {
      lastNodeJoinedEvent.value = event;
    },
  },
  operationApprovals: {
    applyEvent: (payload) => { if (operationApprovalsAccessible.value) operationApprovalStore.applyEvent(payload); },
    recoverOpen: () => operationApprovalsAccessible.value ? operationApprovalStore.recover() : undefined,
  },
  deviceTrust: {
    applyEvent: (payload) => { if (canManageSettings.value) deviceTrustStore.applyEvent(payload); },
    recoverOpen: () => canManageSettings.value ? deviceTrustStore.recover() : undefined,
  },
  thMiniApps: thMiniAppCatalog,
  thMiniAppWidgets,
  thMiniAppDebug: { applyEvent: handleThMiniAppDebugRequest, recoverOpen: recoverThMiniAppDebugRequests },
  onAuthoritativeState(authoritative, authorizationLost) {
    if (authorizationLost) notificationCenter.reset();
    else if (authoritative) recoverNotifications();
    if (authoritative) {
      updateCenter.recover();
      nodeUpdateSignal.value = {};
    } else updateCenter.disconnect(authorizationLost || !updateScope.value);
    if (!authoritative) {
      deviceTrustStore.reset();
    } else {
      void reconcileStorySideChats();
    }
    instanceDirectoryEventsAuthoritative.value = authoritative;
  },
});
const lastRefreshLabel = computed(() => formatTime(lastRefreshAt.value, locale.value as SupportedLocale));
const connectingInstanceIds = computed(() => sortedInstances.value.filter(needsInstanceBoardConnectionRefresh).map((instance) => instance.id).join("\n"));
const {
  applyBoardAppSelection,
  boardAiSessions,
  boardCardDetail,
  boardCardTitle,
  boardPreviewState,
  boardPrimarySession,
  boardPrimaryAiSession,
  boardSessionFrameUrl,
  boardSessions,
  boardTerminalSocketUrl,
  selectBoardSession,
  stepBoardAiSession,
} = useInstanceBoardSessions({ boardInteractive, boardSessionKeys, boardVisibleInstances, locale, t });
const {
  activeAttachUrl,
  activeInstanceWebUrl,
  activeOpenUrl,
  activeSession,
  activeSessionFrameUrl,
  activeSessionKey,
  activeTerminalSocketUrl,
  appLaunchButtonLabel,
  appLaunchButtonTitle,
  browserSessionTabs,
  browserSurfaceState,
  canLaunchApp,
  launchableApps,
  launchingApp,
  launchSelectedApp,
  leftOrderedSessionTabs,
  leftSession,
  leftSessionKey,
  moveSessionTab,
  moveSessionToPane,
  openAiSessionApp,
  openSessionSplit,
  openRepositoryWorkspace,
  orderedSessionTabs,
  closeSessionSplit,
  focusSessionPane,
  focusedSessionPane,
  hasSessionSplit,
  rightOrderedSessionTabs,
  rightSession,
  rightSessionKey,
  selectAiSession,
  selectSession,
  selectedAiSession,
  sessionTabs,
  sessionSplitRatio,
  setSessionSplitRatio,
  setAppLaunchMenuOpen,
  setSessionMenuOpen,
  stoppingSessionId,
  stopSelectedAppSession,
  openBrowserTab,
  pruneBrowserInstances,
  remoteDesktopSessionTabs,
  updateBrowserTab,
  browserPages,
  openBrowserPageTab,
  openThMiniAppsTab,
  openThMiniAppTab,
  closeThMiniAppTab,
} = useActiveInstanceSessions({
  activeInstance: activeInstanceWithAiSessions,
  routeSessionRemoteDesktop: routeStoryRemoteDesktop,
  appLaunchMenuOpen,
  boardSessionKeys,
  canInteractRemoteDesktop,
  closeFloatingLayers,
  errorText,
  focusAppSession,
  notifyError: (message: string) => showToast(message, errorToast),
  thMiniAppsForInstance: thMiniAppCatalog.apps,
  refresh,
  sessionMenuOpen,
  t,
});
const compactSessionToolbarVisible = computed(() => compactShellMode.value
  && instanceViewMode.value
  && sessionPreviewExpanded.value
  && !hasSessionSplit.value
  && !settingsMode.value
  && !workbenchLoadingOverlayVisible.value
  && standaloneOwnershipReady.value
  && Boolean(activeInstanceWithAiSessions.value)
  && !standaloneDetailError.value
  && !board.error.value);
const compactSessionToolbarTarget = computed(() => compactSessionToolbarVisible.value
  ? "#instance-detail-titlebar-tabs"
  : undefined);
const compactViewSelected = computed(() => {
  if (workbenchView.value === "story" && storyResourceFullscreen.value) return storyResourceStoryTabActive.value;
  if (!compactShellMode.value || workbenchView.value !== "instance") return true;
  return !compactContextInstanceId.value || activeSessionKey.value === "ai-sessions";
});
const workbenchElement = ref<HTMLElement>();
const { top: workbenchTop } = useElementBounding(workbenchElement);
const homeDockView = ref<InstanceType<typeof AiSessionBoardView>>();
const homeAppKey = computed(() => {
  const instance = activeInstanceWithAiSessions.value;
  if (!instanceViewMode.value || settingsMode.value || workbenchLoadingOverlayVisible.value
    || !standaloneOwnershipReady.value || standaloneDetailError.value || board.error.value || !instance || !canManageAiSessions.value
    || !controlPlaneAiSessions.data.value?.instances.some((entry) => entry.instanceId === instance.id)) return undefined;
  return homeAppDockKey(authSession.data.value?.user?.id || "", instance.id, activeSession.value);
});
const homeDock = useHomeAppDock({
  key: () => homeAppKey.value,
  sessions: () => activeInstanceWithAiSessions.value?.aiSessions.sessions ?? [],
  source: () => {
    const instance = activeInstanceWithAiSessions.value;
    const tab = activeSession.value;
    if (!instance || !tab) return undefined;
    return instance.aiSessions.sessions.find((session) => !isAiSessionSideChat(session) && session.appSessionId === tab.key)?.id
      ?? instance.aiSessions.sessions.find((session) => !isAiSessionSideChat(session) && aiSessionAppTab(instance, session)?.key === tab.key)?.id;
  },
  storage: () => window.localStorage,
});
useEventListener(window, "storage", homeDock.onStorage);
const homeDockMention = computed(() => {
  const tab = activeSession.value;
  const instanceId = activeInstanceWithAiSessions.value?.id;
  if (!instanceId || !homeAppKey.value) return undefined;
  if (tab?.kind === "embedded-browser" && typeof tab.source?.pageKey === "string") {
    return browserSurfaceLayer.value?.pageMentionCandidate(instanceId, tab.source.pageKey);
  }
  return terminalTabMentionCandidate(instanceId, tab);
});
function selectHomeDrawerSession(instanceId: string, sessionId: string) {
  if (instanceId === activeInstanceWithAiSessions.value?.id) selectHomeDockSession(sessionId);
  else void selectAiSessionTarget(instanceId, sessionId);
}
function createHomeDockSession(defaults: HomeDockCreation) {
  homeDock.select("", defaults);
  void nextTick(() => homeDockView.value?.expandDock());
}
function selectHomeDockSession(sessionId: string) {
  homeDock.select(sessionId);
  void nextTick(() => homeDockView.value?.expandDock());
}
function beginHomeDockCreation() {
  const key = homeAppKey.value;
  const instanceId = activeInstanceWithAiSessions.value?.id;
  if (!key || !instanceId) return;
  const finish = homeDock.beginCreation();
  if (!finish) return;
  return async (id?: string) => {
    try {
      if (id && !controlPlaneAiSessions.data.value?.instances.find((item) => item.instanceId === instanceId)
        ?.aiSessions.sessions.some((session) => session.id === id)) await aiSessionStore.verifySnapshot(instanceId);
    } catch (error) {
      showToast(errorText(error), errorToast);
    } finally {
      finish(id);
    }
    if (id && key === homeAppKey.value && homeDock.sessionId.value === id) {
      await nextTick();
      homeDockView.value?.expandDock();
    }
  };
}
const [DefineAiSessionListToggle, AiSessionListToggle] = createReusableTemplate();
const aiSessionListVisible = computed(() => homeAppKey.value ? homeDock.drawerOpen.value : aiSessionList.visible.value);
const aiSessionListToggleLabel = computed(() => t(aiSessionListVisible.value ? "sessions.panel.collapseList" : "sessions.panel.expandList"));
const aiSessionListToggleVisible = computed(() => instanceViewMode.value
  && !settingsMode.value
  && (activeSession.value?.kind === "ai" || Boolean(homeAppKey.value))
  && Boolean(activeInstanceWithAiSessions.value));
function toggleAiSessionList() {
  if (homeAppKey.value) homeDock.drawerOpen.value = !homeDock.drawerOpen.value;
  else aiSessionList.toggle();
}
async function launchBoardSelectedApp(instance: InstanceBoardItem, appId: string, cwdFolderId?: string, options?: Record<string, unknown>) {
  if (thMiniAppCatalog.app(instance.id, appId)) {
    const switched = await openInstanceViewFor(instance.id);
    if (!switched) return;
    await nextTick();
  }
  await launchSelectedApp(instance, appId, cwdFolderId, options);
}

async function openBoardThMiniAppsCatalog(instance: InstanceBoardItem) {
  const switched = await openInstanceViewFor(instance.id);
  if (!switched) return;
  await nextTick();
  openThMiniAppsTab(instance.id);
}

function openActiveThMiniAppsCatalog() {
  if (activeInstanceId.value) openThMiniAppsTab(activeInstanceId.value);
}
const remoteDesktopSurfaceCapabilities = computed<Record<string, Record<string, unknown> | undefined>>(() => {
  const capabilities: Record<string, Record<string, unknown> | undefined> = {};
  for (const instanceId of Object.keys(remoteDesktopSessionTabs)) {
    const instance = sortedInstances.value.find((item) => item.id === instanceId);
    capabilities[instanceId] = instance?.capabilities as Record<string, unknown> | undefined;
  }
  return capabilities;
});
const storyBrowserSessionTabs = computed<Record<string, SessionTab[]>>(() => {
  const tabs: Record<string, SessionTab[]> = {};
  for (const resource of storyResourceSidebar.allBrowserResources.value) {
    (tabs[resource.instanceId] ||= []).push({
      key: storyResourceKey(resource),
      kind: "embedded-browser",
      label: EMBEDDED_BROWSER_APP_ID,
      title: resource.title || t("sessions.tabs.embeddedBrowser"),
      status: resource.status || "running",
      source: {
        pageKey: storyResourceSidebar.browserPageKeyOf(resource),
        browserTabId: resource.browserTabId,
        ...(resource.initialUrl ? { initialUrl: resource.initialUrl } : {}),
        ...(resource.currentUrl ? { currentUrl: resource.currentUrl } : {}),
        ...(resource.faviconUrl ? { faviconUrl: resource.faviconUrl } : {}),
      },
    });
  }
  return tabs;
});
const combinedBrowserSessionTabs = computed<Record<string, SessionTab[]>>(() => {
  const instanceIds = new Set([...Object.keys(browserSessionTabs.value), ...Object.keys(storyBrowserSessionTabs.value)]);
  return Object.fromEntries([...instanceIds].map((instanceId) => [
    instanceId,
    [...(browserSessionTabs.value[instanceId] || []), ...(storyBrowserSessionTabs.value[instanceId] || [])],
  ]));
});
const combinedBrowserPages = computed<Record<string, BrowserPageSurface[]>>(() => {
  const pages: Record<string, BrowserPageSurface[]> = {};
  for (const [instanceId, instancePages] of Object.entries(browserPages)) {
    pages[instanceId] = instancePages.map((page) => ({
      key: page.key,
      title: page.title,
      status: page.status,
      ...(page.faviconUrl ? { faviconUrl: page.faviconUrl } : {}),
      initialUrl: page.initialUrl,
      currentUrl: page.currentUrl,
      creationRef: page.creationRef,
    }));
  }
  for (const [instanceId, instancePages] of Object.entries(storyResourceSidebar.browserPageSurfaces.value)) {
    (pages[instanceId] ||= []).push(...instancePages);
  }
  return pages;
});
const combinedBrowserSurfaceState = computed(() => {
  if (!storyMode.value) return browserSurfaceState.value;
  const resource = activeStoryBrowserResource.value;
  if (!resource) return {};
  return {
    [resource.instanceId]: {
      leftSessionKey: storyResourceKey(resource),
      rightSessionKey: "",
    },
  };
});
const browserLayerActiveInstanceId = computed(() => storyMode.value
  ? activeStoryBrowserResource.value?.instanceId || ""
  : instanceViewMode.value && !settingsMode.value ? activeInstanceId.value : "");
const remoteDesktopLayerActiveInstanceId = computed(() => instanceViewMode.value && !settingsMode.value
  ? activeInstanceId.value
  : "");

function updateCombinedBrowserTab(instanceId: string, sessionKey: string, patch: { title?: string; url?: string; status?: string; faviconUrl?: string }) {
  const storyResource = storyResourceSidebar.allBrowserResources.value.find((resource) => (
    resource.instanceId === instanceId && storyResourceKey(resource) === sessionKey
  ));
  if (storyResource) {
    storyResourceSidebar.updateBrowser(storyResource, patch);
    return;
  }
  if (storyResourceSidebar.updateBrowserPage(sessionKey, patch)) return;
  updateBrowserTab(instanceId, sessionKey, patch);
}

function closeCombinedBrowserTab(instanceId: string, sessionKey: string) {
  const storyResource = storyResourceSidebar.allBrowserResources.value.find((resource) => (
    resource.instanceId === instanceId && storyResourceKey(resource) === sessionKey
  ));
  if (storyResource) {
    storyResourceSidebar.removeBrowser(storyResource);
    return;
  }
  const session = browserSessionTabs.value[instanceId]?.find((candidate) => candidate.key === sessionKey);
  const instance = sortedInstances.value.find((candidate) => candidate.id === instanceId) || (activeInstance.value?.id === instanceId ? activeInstance.value : undefined);
  if (session && instance) void stopSelectedAppSession(instance, session);
}

function combinedBrowserPageMetadata(instanceId: string, page: { key: string; title?: string; url?: string; status?: string; faviconUrl?: string }) {
  const surface = combinedBrowserPages.value[instanceId]?.find((candidate) => candidate.key === page.key);
  return {
    key: page.key,
    title: page.title?.trim() || surface?.title,
    status: page.status?.trim() || surface?.status,
    faviconUrl: page.faviconUrl || surface?.faviconUrl,
    url: page.url?.trim() || surface?.currentUrl || surface?.initialUrl,
    initialUrl: surface?.initialUrl,
    currentUrl: page.url?.trim() || surface?.currentUrl,
    creationRef: surface?.creationRef,
  };
}

async function openCombinedBrowserPage(instanceId: string, page: { key: string; title?: string; url?: string; status?: string; faviconUrl?: string }) {
  const pageKey = page.key?.trim();
  if (!pageKey) return;
  const metadata = combinedBrowserPageMetadata(instanceId, page);
  const sourceStory = storyResourceSidebar.allBrowserResources.value.find((resource) => (
    resource.instanceId === instanceId && storyResourceSidebar.browserPageKeyOf(resource) === pageKey
  ));
  const sourceLocalTab = browserSessionTabs.value[instanceId]?.find((tab) => tab.source?.pageKey === pageKey);
  if (storyMode.value && storyResourceTargetAiSessionId.value && storyResourceTargetInstanceId.value === instanceId) {
    if (sourceStory && sourceStory.aiSessionId === storyResourceTargetAiSessionId.value) {
      storyResourceSidebar.select(sourceStory);
      desktopBridge?.logBrowserDiagnostic?.({ message: `browser page opened existing story resource=${storyResourceKey(sourceStory).slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
      return;
    }
    const resource = storyResourceSidebar.openBrowserPageForAiSession(instanceId, storyResourceTargetAiSessionId.value, pageKey, metadata);
    if (!resource) return;
    if (sourceStory) {
      storyResourceSidebar.removeBrowser(sourceStory);
    } else if (sourceLocalTab) {
      const sourceInstance = sortedInstances.value.find((candidate) => candidate.id === instanceId) || (activeInstance.value?.id === instanceId ? activeInstance.value : undefined);
      if (sourceInstance) void stopSelectedAppSession(sourceInstance, sourceLocalTab);
    }
    desktopBridge?.logBrowserDiagnostic?.({ message: `browser page opened new story resource=${storyResourceKey(resource).slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
    return;
  }
  const switched = await openInstanceViewFor(instanceId);
  if (!switched) return;
  const sessionKey = openBrowserPageTab(instanceId, metadata);
  if (!sessionKey) {
    desktopBridge?.logBrowserDiagnostic?.({ message: `browser page open failed page=${pageKey.slice(0, 160)}`, instanceId });
    return;
  }
  await nextTick();
  selectSession(sessionKey);
  if (sourceStory) storyResourceSidebar.removeBrowser(sourceStory);
  desktopBridge?.logBrowserDiagnostic?.({ message: `browser page opened instance sessionKey=${sessionKey.slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
}

function closeCombinedBrowserPage(instanceId: string, pageKey: string) {
  if (!pageKey) return;
  const localTab = browserSessionTabs.value[instanceId]?.find((tab) => tab.source?.pageKey === pageKey);
  if (localTab) {
    const instance = sortedInstances.value.find((candidate) => candidate.id === instanceId) || (activeInstance.value?.id === instanceId ? activeInstance.value : undefined);
    if (instance) {
      void stopSelectedAppSession(instance, localTab);
      desktopBridge?.logBrowserDiagnostic?.({ message: `browser page closed instance sessionKey=${localTab.key.slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
      return;
    }
  }
  const storyResource = storyResourceSidebar.allBrowserResources.value.find((resource) => (
    resource.instanceId === instanceId && storyResourceSidebar.browserPageKeyOf(resource) === pageKey
  ));
  if (storyResource) {
    storyResourceSidebar.removeBrowser(storyResource);
    desktopBridge?.logBrowserDiagnostic?.({ message: `browser page closed story resource=${storyResourceKey(storyResource).slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
    return;
  }
  desktopBridge?.logBrowserDiagnostic?.({ message: `browser page close target unavailable page=${pageKey.slice(0, 160)}`, instanceId });
}

const authoritativeInstanceIds = computed<ReadonlySet<string> | undefined>(() => {
  if (standaloneMode.value) {
    return instanceDirectory.isSuccess.value
      ? new Set((instanceDirectory.data.value || []).map((instance) => instance.id))
      : undefined;
  }
  return instanceDirectoryComplete.value
    ? new Set(sortedInstances.value.map((instance) => instance.id))
    : undefined;
});
watch(authoritativeInstanceIds, (instanceIds) => {
  if (instanceIds) pruneBrowserInstances(instanceIds);
}, { immediate: true });
const stopDesktopBrowserNewTab = desktopBridge?.onBrowserNewTab?.(({ instanceId: sourceInstanceId, url, title, creationRef, requesterSessionRef }) => {
  const instanceId = sourceInstanceId || activeStoryBrowserResource.value?.instanceId || activeInstanceId.value;
  desktopBridge?.logBrowserDiagnostic?.({ message: `popup event received url=${String(url || "").slice(0, 200)}`, instanceId: instanceId || undefined });
  if (!instanceId || typeof url !== "string" || !url.trim()) return;
  if (requesterSessionRef) {
    const requesterStory = storySessionSelectionForAiSession(instanceId, requesterSessionRef, boardInstancesWithAiSessions.value);
    if (requesterStory) {
      storyResourceSidebar.openBrowserForAiSession(instanceId, requesterSessionRef, url, { title, creationRef });
      desktopBridge?.logBrowserDiagnostic?.({
        message: `browser tab routed to requester story session=${requesterSessionRef} url=${url.slice(0, 200)}`,
        instanceId,
      });
      return;
    }
    // Requirement: an Agent Session without a Story falls back to an ordinary
    // instance tab, but a background request must not move the user's view.
    openBrowserTab(instanceId, url, { title, creationRef, activate: false });
    desktopBridge?.logBrowserDiagnostic?.({
      message: `browser tab routed to requester instance tab session=${requesterSessionRef} url=${url.slice(0, 200)}`,
      instanceId,
    });
    return;
  }
  if (storyMode.value) {
    if (storyResourceTargetAiSessionId.value && storyResourceTargetInstanceId.value === instanceId) {
      storyResourceSidebar.openBrowser(instanceId, url, { title, creationRef });
      desktopBridge?.logBrowserDiagnostic?.({ message: `popup browser tab created url=${url.slice(0, 200)}`, instanceId });
      return;
    }
  }
  if (settingsMode.value) closeSettings();
  void openInstanceViewFor(instanceId).then((switched) => {
    if (!switched) return;
    openBrowserTab(instanceId, url, { title, creationRef });
    desktopBridge?.logBrowserDiagnostic?.({ message: `popup browser tab created url=${url.slice(0, 200)}`, instanceId });
  });
});

const browserAgentControlInstanceIds = computed(() => [...new Set(sortedInstances.value
  .filter((instance) => isInstanceAppReady(instance))
  .map((instance) => instance.id))].sort());
const browserAgentControlRegisteredInstanceIds = new Set<string>();
const browserAgentControlRegisteringInstanceIds = new Set<string>();

function registerBrowserAgentControl(instanceId: string) {
  if (!desktopBridge?.ensureBrowserAgentControl
    || browserAgentControlRegisteredInstanceIds.has(instanceId)
    || browserAgentControlRegisteringInstanceIds.has(instanceId)) return;
  browserAgentControlRegisteringInstanceIds.add(instanceId);
  void desktopBridge.ensureBrowserAgentControl(instanceId).then((result) => {
    if (result?.ok) {
      browserAgentControlRegisteredInstanceIds.add(instanceId);
      return;
    }
    if (result?.code && result.code !== "BROWSER_PAGE_HOST_UNAVAILABLE") {
      desktopBridge?.logBrowserDiagnostic?.({ message: `browser agent control registration failed code=${result.code}`, instanceId });
    }
  }).catch((error) => {
    desktopBridge?.logBrowserDiagnostic?.({
      message: `browser agent control registration failed error=${error instanceof Error ? error.message : String(error)}`,
      instanceId,
    });
  }).finally(() => {
    browserAgentControlRegisteringInstanceIds.delete(instanceId);
  });
}

watch(browserAgentControlInstanceIds, (instanceIds) => {
  const eligibleInstanceIds = new Set(instanceIds);
  for (const instanceId of browserAgentControlRegisteredInstanceIds) {
    if (!eligibleInstanceIds.has(instanceId)) browserAgentControlRegisteredInstanceIds.delete(instanceId);
  }
  for (const instanceId of instanceIds) registerBrowserAgentControl(instanceId);
}, { immediate: true });

function applyPendingInstanceDetailSelection() {
  const selection = pendingInstanceDetailSelection.value;
  const instanceId = activeInstance.value?.id;
  if (!standaloneMode.value || !selection || !instanceId || instanceId !== standaloneInstanceId.value) return;
  if (selection.kind === "ai") {
    if (!sessionTabs.value.some((session) => session.key === "ai-sessions")) return;
    selectAiSession(instanceId, selection.aiSessionId);
    selectSession("ai-sessions");
  } else {
    if (!sessionTabs.value.some((session) => session.key === selection.sessionKey)) return;
    selectSession(selection.sessionKey);
  }
  pendingInstanceDetailSelection.value = undefined;
}

watch(
  [activeInstanceId, () => sessionTabs.value.map((session) => session.key).join("\n"), pendingInstanceDetailSelection],
  applyPendingInstanceDetailSelection,
  { immediate: true },
);

useEventListener(window, "storage", (event) => {
  if (!standaloneMode.value || event.key !== instanceDetailSelectionStorageKey(standaloneInstanceId.value)) return;
  const selection = consumeInstanceDetailSelection(standaloneInstanceId.value);
  if (!selection) return;
  pendingInstanceDetailSelection.value = selection;
});

const { disposeBoardTerminalPreviews, disposeHiddenBoardTerminalPreviews, mountBoardTerminalPreviews, setBoardTerminalHost } = useBoardTerminalPreviews(boardMode, boardInteractive);

let connectingRefreshTimer: ReturnType<typeof setInterval> | undefined;
const connectingRefreshLoads = new Set<string>();

const standaloneDocumentTitle = computed(() => {
  if (!standaloneMode.value) return "";
  if (workbenchView.value === "instance") return topbarTitle.value;
  return workbenchViewOptions.value.find((option) => option.value === workbenchView.value)?.label || topbarTitle.value;
});

watch(
  [standaloneDocumentTitle, standaloneWindowKey],
  () => {
    closeFloatingLayers();
    if (standaloneMode.value) {
      document.title = `${standaloneDocumentTitle.value} · TaskHandoff`;
    }
  },
  { immediate: true },
);

watch(boardProjectFilter, (projectId) => {
  if (projectId !== ALL_BOARD_FILTER_VALUE && !boardProjectOptions.value.some((project) => project.id === projectId)) {
    boardProjectFilter.value = ALL_BOARD_FILTER_VALUE;
  }
});

watch(boardStatusFilter, (status) => {
  if (status !== ALL_BOARD_FILTER_VALUE && !boardStatusOptions.value.includes(status)) {
    boardStatusFilter.value = ALL_BOARD_FILTER_VALUE;
  }
});

watch(
  () => boardAppOptions.value.map((app) => app.appId).join("\n"),
  () => {
    if (boardBulkAppFilter.value !== ALL_BOARD_FILTER_VALUE && !boardAppOptions.value.some((app) => app.appId === boardBulkAppFilter.value)) {
      boardBulkAppFilter.value = ALL_BOARD_FILTER_VALUE;
    }
  },
);

watch(boardBulkAppFilter, (appId) => {
  if (appId === ALL_BOARD_FILTER_VALUE) {
    return;
  }
  applyBoardAppSelection(appId);
});

watch(mainSessionPreviewExpanded, (expanded) => {
  window.localStorage?.setItem(MAIN_SESSION_PREVIEW_EXPANDED_STORAGE_KEY, String(expanded));
});

watch(boardInteractive, (interactive) => {
  window.localStorage?.setItem(BOARD_INTERACTIVE_STORAGE_KEY, String(interactive));
});

watch(
  () => (boardMode.value ? `${boardInteractive.value}\n${boardVisibleInstances.value.map((instance) => `${instance.id}:${boardTerminalSocketUrl(instance)}`).join("\n")}` : ""),
  () => {
    if (!boardMode.value) {
      disposeBoardTerminalPreviews();
      return;
    }
    const visibleIds = new Set(boardVisibleInstances.value.map((instance) => instance.id));
    disposeHiddenBoardTerminalPreviews(visibleIds);
    void mountBoardTerminalPreviews();
  },
  { flush: "post" },
);

const resourceMetricsLoads = new Map<string, Promise<void>>();

watch(
  [
    () => activeInstanceId.value,
    () => activeInstance.value?.runtime?.type,
    () => activeInstance.value?.runtime?.containerId,
    () => activeInstance.value?.runtime?.containerName,
  ],
  () => void loadActiveInstanceResourceMetrics(),
  { immediate: true },
);

watch(boardInstancesWithAppSessions, (instances) => {
  const currentIds = new Set(instances.map((instance) => instance.id));
  for (const instanceId of Object.keys(resourceMetricsByInstanceId)) {
    if (!currentIds.has(instanceId)) delete resourceMetricsByInstanceId[instanceId];
  }
  for (const instanceId of Object.keys(resourceMetricsErrorByInstanceId)) {
    if (!currentIds.has(instanceId)) delete resourceMetricsErrorByInstanceId[instanceId];
  }
});

async function loadActiveInstanceResourceMetrics() {
  const instance = activeInstance.value;
  if (!instance || instance.runtime?.type !== "docker") return;
  const requestedId = instance.id;
  const currentLoad = resourceMetricsLoads.get(requestedId);
  if (currentLoad) return currentLoad;
  const load = (async () => {
    try {
      const metrics = await getInstanceResourceMetrics(requestedId);
      if (activeInstanceId.value === requestedId) {
        resourceMetricsByInstanceId[requestedId] = metrics;
        delete resourceMetricsErrorByInstanceId[requestedId];
      }
    } catch (error) {
      if (activeInstanceId.value === requestedId && !resourceMetricsByInstanceId[requestedId]) {
        resourceMetricsErrorByInstanceId[requestedId] = errorText(error);
      }
    } finally {
      resourceMetricsLoads.delete(requestedId);
    }
  })();
  resourceMetricsLoads.set(requestedId, load);
  return load;
}

watch(
  connectingInstanceIds,
  (ids) => {
    if (ids && !connectingRefreshTimer) {
      connectingRefreshTimer = setInterval(() => {
        for (const instanceId of connectingInstanceIds.value.split("\n").filter(Boolean)) {
          if (connectingRefreshLoads.has(instanceId)) continue;
          connectingRefreshLoads.add(instanceId);
          void fetchInstanceBoardPayload(undefined, instanceId)
            .then((payload) => applyInstanceBoardTargetSnapshot(
              queryClient,
              sessionQueryInstanceId.value,
              instanceId,
              payload.data.find((instance) => instance.id === instanceId),
            ))
            .catch(() => undefined)
            .finally(() => connectingRefreshLoads.delete(instanceId));
        }
      }, 2000);
      return;
    }
    if (!ids && connectingRefreshTimer) {
      clearInterval(connectingRefreshTimer);
      connectingRefreshTimer = undefined;
    }
  },
  { immediate: true },
);

useEventListener(window, "click", handleGlobalClick);
useEventListener(window, "keydown", handleGlobalKeydown);

const searchStoryView = ref<InstanceType<typeof StoryView>>();
const storySidebarToggleVisible = computed(() => storyMode.value && !settingsMode.value);
const storySidebarUsesFullscreenOverlay = computed(() => storyResourceFullscreen.value && !storyResourceStoryTabActive.value);
const storySidebarOverlayOpen = computed(() => storySidebarUsesFullscreenOverlay.value
  && searchStoryView.value?.storySidebarOverlayOpen === true);
const storySidebarCollapsed = computed(() => {
  const storyView = searchStoryView.value;
  if (!storyView) return true;
  return storySidebarUsesFullscreenOverlay.value
    ? storyView.storySidebarOverlayOpen !== true
    : storyView.storySidebarDisplayVisible !== true;
});
function toggleStorySidebar() {
  const storyView = searchStoryView.value;
  if (!storyView) return;
  if (storySidebarUsesFullscreenOverlay.value) {
    storyView.toggleStorySidebarOverlay();
    return;
  }
  storyView.toggleSidebarCollapsed();
}
watch([storyResourceFullscreen, storyResourceStoryTabActive], ([fullscreen, storyTabActive]) => {
  if (!fullscreen || storyTabActive) searchStoryView.value?.closeStorySidebarOverlay();
});
const workbenchSearchOpen = ref(false);
const workbenchSearchQuery = ref("");
const workbenchSearchCategory = ref<SearchCategory>("all");
const newWorkbenchSessionRequest = ref<{ instanceId: string }>();
provide(newWorkbenchSession, newWorkbenchSessionRequest);
const workbenchHistorySelection = ref<{ instanceId: string; sessionId: string; turnId: string; archived: boolean }>();
provide(workbenchHistoryTarget, workbenchHistorySelection);
const workbenchFileReaders = reactive(new Set<() => { target: RepositorySessionTarget; files: string[] }>());
provide(workbenchOpenFiles, workbenchFileReaders);
provide(repositoryComposerKey, createRepositoryComposer(
  ({ instanceId, sessionId }) => boardInstancesWithAiSessions.value.find((instance) => instance.id === instanceId)?.aiSessions.sessions.find((session) => session.id === sessionId),
  selectAiSessionTarget,
));
let workbenchSearchPreviousFocus: HTMLElement | undefined;
let workbenchSearchResultActivated = false;

function searchShortcutBlocked() {
  return standaloneMode.value || workbenchSearchOpen.value || document.visibilityState !== "visible"
    || Boolean(document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'));
}

const resetWorkbenchSearchGesture = useWorkbenchSearchShortcut(openWorkbenchSearch, () => !document.hasFocus() || searchShortcutBlocked()
  || Boolean(document.activeElement?.closest(".remote-desktop-surface, iframe, webview")));

function openWorkbenchSearch() {
  if (searchShortcutBlocked()) return;
  workbenchSearchPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  workbenchSearchResultActivated = false;
  workbenchSearchQuery.value = "";
  workbenchSearchCategory.value = "all";
  resetWorkbenchSearchGesture();
  workbenchSearchOpen.value = true;
}

function restoreWorkbenchSearchFocus(event: Event) {
  event.preventDefault();
  if (workbenchSearchResultActivated) return;
  const previous = workbenchSearchPreviousFocus;
  const trigger = document.querySelector<HTMLElement>("[data-workbench-search-trigger]");
  if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true });
  if (document.activeElement !== previous || previous === document.body) trigger?.focus({ preventScroll: true });
}

const workbenchSearchTerm = computed(() => workbenchSearchQuery.value.trim().toLocaleLowerCase());
const workbenchSearchIdentity = computed(() => JSON.stringify([authSession.data.value?.user?.id, currentAccess.data.value?.permissionIds]));
watch(workbenchSearchIdentity, () => { workbenchSearchOpen.value = false; });

const workbenchHistoryAvailable = computed(() => workbenchSearchOpen.value && !standaloneMode.value
  && ["all", "sessions"].includes(workbenchSearchCategory.value) && canUseWorkbenchSearchPermission("ai-sessions:read")
  && workbenchSearchQuery.value.trim().length > 0 && workbenchSearchQuery.value.trim().length <= AI_SESSION_HISTORY_SEARCH_QUERY_MAX);
const workbenchHistoryResult = ref<ControlPlaneAiSessionHistorySearchResult>();
const workbenchHistoryBusy = ref(false);
const workbenchHistoryFailed = ref(false);
let workbenchHistoryRequest: AbortController | undefined;
function clearWorkbenchHistorySearch() {
  workbenchHistoryRequest?.abort();
  workbenchHistoryRequest = undefined;
  workbenchHistoryResult.value = undefined;
  workbenchHistoryBusy.value = false;
  workbenchHistoryFailed.value = false;
}
watch([workbenchSearchQuery, workbenchSearchCategory, workbenchSearchIdentity, workbenchHistoryAvailable, activeInstanceId, workbenchView], clearWorkbenchHistorySearch, { flush: "sync" });
onBeforeUnmount(clearWorkbenchHistorySearch);
async function runWorkbenchHistorySearch() {
  if (!workbenchHistoryAvailable.value || workbenchHistoryBusy.value) return;
  clearWorkbenchHistorySearch();
  const request = new AbortController();
  workbenchHistoryRequest = request;
  workbenchHistoryBusy.value = true;
  try {
    const result = await sharedControlPlaneClient.aiSessions.searchHistory(workbenchSearchQuery.value, request.signal);
    if (workbenchHistoryRequest === request) workbenchHistoryResult.value = result;
  } catch {
    if (workbenchHistoryRequest === request) workbenchHistoryFailed.value = true;
  } finally {
    if (workbenchHistoryRequest === request) workbenchHistoryBusy.value = false;
  }
}
const workbenchHistoryStatus = computed(() => {
  if (workbenchHistoryBusy.value) return t("navigation.search.searchingHistory");
  if (workbenchHistoryFailed.value) return t("navigation.search.historyUnavailable");
  const result = workbenchHistoryResult.value;
  if (!result) return "";
  if (aiSessionHistorySearchIncomplete(result)) return t("navigation.search.historyCoverage", result.coverage);
  return result.hits.length ? "" : t("navigation.search.noHistoryResults");
});

async function openWorkbenchHistoryHit(hit: ControlPlaneAiSessionHistorySearchResult["hits"][number]) {
  const instance = boardInstancesWithAiSessions.value.find((candidate) => candidate.id === hit.instanceId);
  if (!instance) {
    showToast(t("navigation.search.historyUnavailable"), errorToast);
    return;
  }
  settingsMode.value = false;
  const switched = await openInstanceViewFor(hit.instanceId);
  if (!switched) return;
  closeFloatingLayers();
  if (!hit.archived) selectAiSession(hit.instanceId, hit.sessionId);
  selectSession("ai-sessions");
  workbenchHistorySelection.value = hit;
}
function canUseWorkbenchSearchPermission(permission: "ai-sessions:read" | "ai-sessions:manage" | "repositories:read") {
  return currentAccess.data.value?.permissionIds.includes(permission) === true;
}

const workbenchFileTarget = computed(() => {
  if (!workbenchSearchOpen.value || settingsMode.value || !canUseWorkbenchSearchPermission("repositories:read")) return;
  const inStory = storyMode.value;
  const instance = inStory ? storyResourceTargetInstance.value : instanceViewMode.value ? activeInstanceWithAiSessions.value : undefined;
  if (!instance || instance.connectionStatus !== "online") return;
  const runtime = supportsControlledInstanceRuntimeFiles(instance.capabilities);
  if (!runtime && !supportsRepositoryPathSearch(instance.capabilities)) return;
  const aiSession = inStory
    ? instance.aiSessions.sessions.find((session) => session.id === storyResourceTargetAiSessionId.value)
    : instance.aiSessions.sessions.find((session) => session.id === selectedAiSession(instance, instance.aiSessions.sessions)?.id);
  if (inStory && !aiSession) return;
  const storyResource = storyResourceSidebar.displayedResource.value;
  const repository = inStory
    ? storyResource?.kind === "repository" ? storyResource : undefined
    : activeSession.value?.kind === "repository" ? activeSession.value.source : undefined;
  const sessionKind = repository?.sessionKind === "app-session" ? "app-session" : "ai-session";
  const sessionId = typeof repository?.sessionId === "string" ? repository.sessionId : aiSession?.id;
  if (!sessionId) return;
  const target: RepositorySessionTarget = { instanceId: instance.id, sessionId, sessionKind };
  return {
    target, inStory, runtime,
    cwd: sessionKind === "ai-session" ? instance.aiSessions.sessions.find((session) => session.id === sessionId)?.cwd : undefined,
    cwdFolderId: typeof repository?.cwdFolderId === "string" ? repository.cwdFolderId : aiSession?.cwdFolderId,
  };
});

const workbenchSearchCategories = computed<SearchCategory[]>(() => workbenchFileTarget.value
  ? ["all", "sessions", "actions", "files"] : ["all", "sessions", "actions"]);
watch(workbenchSearchCategories, (categories) => {
  if (!categories.includes(workbenchSearchCategory.value)) workbenchSearchCategory.value = "all";
});

const workbenchFileResults = useWorkbenchFileSearch(() => {
  const scope = workbenchFileTarget.value;
  const query = workbenchSearchQuery.value.trim();
  if (!scope || !query || !["all", "files"].includes(workbenchSearchCategory.value)) return;
  return {
    key: JSON.stringify([
      scope.target.instanceId,
      scope.target.sessionId,
      scope.target.sessionKind,
      scope.runtime,
      scope.cwd || "",
      scope.cwdFolderId || "",
    ]),
    query,
    search: async (input, signal) => {
      const context = scope.cwd && scope.runtime ? undefined : await getRepositoryContext(scope.target, { signal });
      if (!scope.runtime) {
        const result = await searchRepositoryPaths(scope.target, input, 60, { signal });
        const prefix = context?.cwdRelativePath?.replace(/\/+$/, "");
        return { ...result, entries: result.entries.filter((entry) => !prefix || entry.path.startsWith(`${prefix}/`)) };
      }
      const root = scope.cwd || (context?.repositoryRoot && joinRuntimePath(context.repositoryRoot, context.cwdRelativePath || ""));
      if (!root) throw new Error("Workspace root unavailable");
      return searchRuntimeFiles(scope.target, root, input, 60, { signal });
    },
  };
});

function openWorkbenchFile(scope: NonNullable<typeof workbenchFileTarget.value>, filePath?: string) {
  const { target, cwdFolderId } = scope;
  if (scope.inStory) openStoryRepositoryResource(target.instanceId, target.sessionKind, target.sessionId, "files", filePath, cwdFolderId);
  else openRepositoryWorkspace({ initialView: "files", ...target, filePath, cwdFolderId });
}

const workbenchSearchGroups = computed<SearchGroup[]>(() => {
  if (!workbenchSearchOpen.value) return [];
  const groups: SearchGroup[] = [];
  const query = workbenchSearchTerm.value;
  const include = (category: SearchCategory) => workbenchSearchCategory.value === "all" || workbenchSearchCategory.value === category;
  const matches = (label: string) => label.toLocaleLowerCase().includes(query);
  const scope = workbenchFileTarget.value;

  if (include("actions")) {
    const actions: SearchGroup["items"] = [];
    const instance = activeInstanceWithAiSessions.value;
    const newTitle = t("navigation.search.newSession");
    if (!settingsMode.value && matches(newTitle) && canUseWorkbenchSearchPermission("ai-sessions:manage")) {
      if (storyMode.value && searchStoryView.value?.canStartSelectedStorySession()) {
        actions.push({ id: "new-session", title: newTitle, run: () => searchStoryView.value?.startSelectedStorySession() });
      } else if (!storyMode.value && instance?.connectionStatus === "online" && sessionTabs.value.some((tab) => tab.key === "ai-sessions") && aiSessionLaunchableAppsForInstance(instance, t).length) {
        actions.push({ id: JSON.stringify(["new-session", instance.id]), title: newTitle, run: async () => {
          const switched = await openInstanceViewFor(instance.id);
          if (!switched) return;
          selectSession("ai-sessions");
          newWorkbenchSessionRequest.value = { instanceId: instance.id };
        } });
      }
    }
    const filesTitle = t("navigation.search.openFiles");
    if (scope && matches(filesTitle)) actions.push({ id: JSON.stringify(["open-files", scope.target]), title: filesTitle, run: () => openWorkbenchFile(scope) });
    if (actions.length) groups.push({ category: "actions", title: t("navigation.search.quickActions"), items: actions });
  }

  if (include("sessions") && canUseWorkbenchSearchPermission("ai-sessions:read")) {
    const visibleStories = storyMode.value ? new Set(storyCatalog.stories.value
      .filter((story) => !story.archivedAt && nodeIsVisible(nodeFilter.value, story.ownerNodeId))
      .map((story) => JSON.stringify([story.ownerNodeId, story.id]))) : undefined;
    const sessions = boardInstancesWithAiSessions.value.flatMap((instance) => {
      if (instanceViewMode.value && activeInstanceId.value !== instance.id) return [];
      return instance.aiSessions.sessions.flatMap((session) => {
        if (isAiSessionSideChat(session) || (visibleStories && !visibleStories.has(JSON.stringify([instance.nodeId, session.storyId])))) return [];
        const title = session.title?.trim() || session.id;
        const previewMatch = matchAiSessionPreview(session, workbenchSearchQuery.value);
        if (!matches(title) && !previewMatch) return [];
        return [{
          id: JSON.stringify(["session", instance.id, session.id]), title,
          detail: previewMatch ? t("navigation.search.previewMatch", { snippet: previewMatch, instance: instanceDisplayName(instance) }) : instanceDisplayName(instance),
          updated: session.updatedAt || "", run: () => { settingsMode.value = false; void selectAiSessionTarget(instance.id, session.id); },
        }];
      });
    });
    sessions.sort((left, right) => right.updated.localeCompare(left.updated) || left.id.localeCompare(right.id));
    if (sessions.length) groups.push({ category: "sessions", title: t(query ? "navigation.search.category.sessions" : "navigation.search.recentSessions"), items: sessions.slice(0, query ? 60 : 8) });
  }

  const files = workbenchFileResults.value;
  if (workbenchHistoryAvailable.value && workbenchHistoryResult.value?.hits.length) {
    groups.push({ category: "history", title: t("navigation.search.historyResults"), items: workbenchHistoryResult.value.hits.map((hit) => ({
      id: JSON.stringify(["history", hit.instanceId, hit.sessionId, hit.turnId]),
      title: hit.title || hit.sessionId, detail: hit.snippet, run: () => openWorkbenchHistoryHit(hit),
    })) });
  }
  if (scope && include("files")) {
    const paths = query
      ? files.phase === "ready" ? files.value.entries.filter((entry) => entry.kind === "file").map((entry) => entry.path) : []
      : [...workbenchFileReaders].flatMap((reader) => {
        const { target, files } = reader();
        if (target.instanceId !== scope.target.instanceId || target.sessionId !== scope.target.sessionId || target.sessionKind !== scope.target.sessionKind) return [];
        return scope.runtime && scope.cwd ? files.filter((path) => runtimePathWithin(scope.cwd!, path)) : files;
      });
    const items = [...new Set(paths)].slice(0, query ? 60 : 6).map((path) => ({
      id: JSON.stringify(["file", scope.target, path]), title: path.split("/").at(-1) || path,
      detail: path, run: () => openWorkbenchFile(scope, path),
    }));
    if (items.length) groups.push({ category: "files", title: t(query ? "navigation.search.category.files" : "navigation.search.recentFiles"), items });
  }
  return groups;
});

const workbenchSearchStatus = computed(() => {
  if (!workbenchSearchOpen.value) return "";
  const files = workbenchFileResults.value;
  if (files.phase === "loading") return t("navigation.search.loadingFiles");
  if (files.phase === "failed") return t("navigation.search.filesUnavailable");
  if (files.phase === "ready" && files.value.truncated) return t("navigation.search.filesTruncated");
  return workbenchSearchGroups.value.length ? "" : t("navigation.search.noResults");
});

function activateWorkbenchSearchResult(id: string) {
  const result = workbenchSearchGroups.value.flatMap((group) => group.items).find((item) => item.id === id);
  if (!result) return;
  workbenchSearchResultActivated = true;
  workbenchSearchOpen.value = false;
  result.run();
}

const stopDesktopWorkbenchSearch = onDesktopWorkbenchSearchOpen(openWorkbenchSearch);
const stopDesktopBrowserGuestPointerDown = onDesktopBrowserGuestPointerDown(() => {
  dismissHostFloatingLayersForBrowserGuest();
  closeFloatingLayers();
});

onBeforeUnmount(() => {
  stopDesktopWorkbenchSearch?.();
  stopDesktopBrowserGuestPointerDown?.();
  window.removeEventListener("task-handoff:open-instance-git-credentials", openActiveInstanceGitCredentials);
  instanceSwitcherResizeObserver?.disconnect();
  instanceSwitcherResizeObserver = undefined;
  finishInstanceSwitch(instanceSwitchSequence);
  stopDesktopOpenSettings?.();
  stopDesktopBrowserNewTab?.();
  webWindowCoordinator?.dispose();
  clearToasts();
  if (connectingRefreshTimer) {
    clearInterval(connectingRefreshTimer);
    connectingRefreshTimer = undefined;
  }
  connectingRefreshLoads.clear();
  disposeBoardTerminalPreviews();
  stopInstanceResize();
  storyResourceResizeObserver?.disconnect();
  storyResourceResizeObserver = undefined;
  stopStoryResourceResize();
  window.clearTimeout(storyResourceLayoutAnimationTimer);
  storyResourceLayoutAnimationTimer = undefined;
});

onMounted(async () => {
  void sharedControlPlaneClient.auth.identity()
    .then((identity) => { currentControlPlaneId.value = identity.data.payload.controlPlaneId; })
    .catch(() => undefined);
  window.addEventListener("task-handoff:open-instance-git-credentials", openActiveInstanceGitCredentials);
  if (!standaloneMode.value) return;
  await nextTick();
  observeInstanceSwitcherOverflow();
  if (!standaloneWindowKey.value) {
    standaloneOwnershipResolved.value = true;
    standaloneOwnershipReady.value = false;
    return;
  }
  if (!webWindowCoordinator) {
    standaloneOwnershipResolved.value = true;
    standaloneOwnershipReady.value = true;
    return;
  }
  const result = await webWindowCoordinator.claim(standaloneWindowKey.value);
  standaloneOwnershipResolved.value = true;
  standaloneOwnershipReady.value = result.action === "claimed";
  standaloneOwnershipConflict.value = result.action === "focused";
  // i18n-audit-allow-next-line code-token: toast presentation variant
  if (result.action === "focused") showToast(t("instances.window.alreadyOpen"), "info");
});

function openActiveInstanceGitCredentials() {
  if (standaloneMode.value || !activeInstanceId.value) return;
  openInstanceSettings(activeInstanceId.value, "git-credentials");
}

function handleGlobalClick() {
  closeFloatingLayers();
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    closeFloatingLayers();
  }
}

function closeFloatingLayers(except?: "instance" | "session" | "app") {
  if (except !== "instance") {
    openInstanceMenuId.value = "";
  }
  if (except !== "session") {
    sessionMenuOpen.value = false;
  }
  if (except !== "app") {
    appLaunchMenuOpen.value = false;
  }
}

function setBoardSize(size: BoardSize) {
  boardSize.value = size;
  window.localStorage?.setItem(BOARD_SIZE_STORAGE_KEY, size);
}

async function refresh() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["control-plane-status"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-projects"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-models"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-images"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-nodes"] }),
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodeLocalFolders() }),
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodeRuntimes }),
    queryClient.refetchQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
    queryClient.refetchQueries({ queryKey: ["control-plane-app-sessions"] }),
    queryClient.refetchQueries({ queryKey: ["control-plane-ai-sessions"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-triggers"] }),
  ]);
  lastRefreshAt.value = new Date().toISOString();
}

async function resolveAiSessionApprovalAction(instance: InstanceBoardItem, session: AiSessionSummary, decision: "allow" | "deny" | "skip") {
  const busyKey = `${instance.id}:${session.id}:${decision}`;
  if (aiApprovalBusyKey.value) {
    return;
  }
  aiApprovalBusyKey.value = busyKey;
  try {
    await resolveAiSessionApproval(instance.id, session.id, decision, session.actions?.approvalRequest?.id);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
      queryClient.invalidateQueries({ queryKey: ["control-plane-app-sessions"] }),
      queryClient.invalidateQueries({ queryKey: ["control-plane-ai-sessions"] }),
    ]);
  } finally {
    aiApprovalBusyKey.value = "";
  }
}

const {
  activeActionLabel,
  activeInstanceAction,
  activeInstanceActionLabel,
  canExportConfig,
  closeDeleteDialog,
  confirmDeleteInstance,
  deleteDialogInstance,
  deleteError,
  deleteResult,
  isInstanceActionBusy,
  runInstanceAction,
  runRowInstanceAction,
} = useInstanceActions({
  clearActiveInstance(instanceId) {
    if (activeInstanceId.value === instanceId) {
      activeInstanceId.value = "";
    }
  },
  closeInstanceMenu() {
    openInstanceMenuId.value = "";
  },
  errorText,
  notifyError: (message: string) => showToast(message, errorToast),
  refresh,
  instances: () => sortedInstances.value,
  translate: t,
});

const settingsInstanceActionMenu: InstanceActionMenuState = {
  activeActionLabel,
  aiSessionCount: instanceAiSessionCount,
  canExportConfig,
  isClosingAllSessions: isClosingAllInstanceSessions,
  isInstanceActionBusy,
};

function openSaveEnvironmentTemplate(instance: InstanceBoardItem) {
  openInstanceMenuId.value = "";
  saveTemplateError.value = "";
  saveTemplateInstance.value = instance;
}

function closeSaveEnvironmentTemplate() {
  if (savingEnvironmentTemplate.value) return;
  saveTemplateInstance.value = undefined;
  saveTemplateError.value = "";
}

async function confirmSaveEnvironmentTemplate(name: string) {
  const instance = saveTemplateInstance.value;
  if (!instance || savingEnvironmentTemplate.value) return;
  savingEnvironmentTemplate.value = true;
  saveTemplateError.value = "";
  try {
    await saveEnvironmentTemplate(instance.id, name);
    await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.environmentTemplates(instance.nodeId) });
    showToast(t("instances.environmentTemplateDialog.saved", { name }), successToast);
    saveTemplateInstance.value = undefined;
  } catch (error) {
    saveTemplateError.value = errorText(error);
  } finally {
    savingEnvironmentTemplate.value = false;
  }
}

function openConfigSync(direction: ConfigSyncDirection, instance: InstanceBoardItem) {
  configSyncDirection.value = direction;
  configSyncInstanceId.value = instance.id;
  openInstanceMenuId.value = "";
}

function openSettings(section: SettingsSection = settingsSection.value, nodeIntent?: { action?: "rename"; nodeId: string }) {
  settingsSection.value = section;
  settingsNodeId.value = nodeIntent?.nodeId || "";
  settingsNodeAction.value = nodeIntent?.action;
  settingsMode.value = true;
  closeFloatingLayers();
}

function openNodeSettings(node: Node, action?: "rename") {
  openSettings("nodes", { action, nodeId: node.id });
}

async function copyNodeId(node: Node) {
  const value = node.id.trim();
  if (!value) return;
  if (!navigator.clipboard?.writeText) {
    showToast(t("instances.nodeActions.copyFailed"), errorToast);
    return;
  }
  try {
    await copyText(value);
    showToast(t("instances.nodeActions.idCopied"), successToast);
  } catch {
    showToast(t("instances.nodeActions.copyFailed"), errorToast);
  }
}

// Model selection can be empty until a provider is registered, so route the user
// to the control plane model settings. Close any open instance dialog first so the
// settings view is actually visible and a single top-level dialog stays in focus,
// then confirm the jump so the user knows where they landed. Standalone detail
// windows cannot render the settings view, so they open the control plane instead.
function openControlPlaneModelSettings() {
  instanceSettingsId.value = "";
  newInstanceOpen.value = false;
  if (standaloneMode.value) {
    notifyModelSettingsOpened();
    void openControlPlaneRootWindow();
    return;
  }
  openSettings("models");
  notifyModelSettingsOpened();
}

function notifyModelSettingsOpened() {
  // i18n-audit-allow-next-line code-token: toast presentation variant
  showToast(t("instances.modelEntities.openedSettings"), "info");
}

async function openControlPlaneRootWindow() {
  const url = new URL("/", window.location.origin).toString();
  if (desktopBridge?.openControlPlaneWindow) {
    try {
      await desktopBridge.openControlPlaneWindow(url);
      return;
    } catch {
      // Fall through to a browser tab when the desktop bridge rejects the request.
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function openAccountSecurity() {
  accountSecurityOpen.value = true;
  closeFloatingLayers();
}

async function openHelpLink(url: string) {
  const result = await openDesktopExternalUrl(url);
  if (!result.ok && typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
}

function toggleSettings() {
  if (settingsMode.value) {
    closeSettings();
    return;
  }
  openSettings();
}

function closeSettings() {
  settingsMode.value = false;
  settingsNodeId.value = "";
  settingsNodeAction.value = undefined;
  closeFloatingLayers();
}

function handleInstanceCreated(instance: InstanceBoardItem) {
  activeInstanceId.value = instance.id;
  if (settingsMode.value) closeSettings();
}

async function renameInstance(instance: InstanceBoardItem, name: string) {
  await updateControlledInstance(instance.id, { name });
  await refresh();
}

async function updateInstanceSettings(instance: InstanceBoardItem, input: UpdateControlledInstanceInput) {
  await updateControlledInstance(instance.id, input);
  await refresh();
}

function recoverInstanceAppManagement(instanceId: string) {
  return instanceAppManagement.recover(instanceId);
}

async function manageInstanceApp(instanceId: string, appId: string, operation: AppManagementOperation, targetVersion?: string) {
  const requestId = `appop_${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
  const response = operation === "install"
    ? await installInstanceApp(instanceId, appId, requestId, targetVersion)
    : operation === "update"
      ? await updateInstanceApp(instanceId, appId, requestId, targetVersion)
      : await uninstallInstanceApp(instanceId, appId, requestId);
  instanceAppManagement.applyJob(instanceId, response.job);
}

async function runInstanceAppUpdateCheck(instanceId: string, appId: string) {
  await checkInstanceAppUpdate(instanceId, appId);
}

function openInstanceSettings(instanceId: string, section: "general" | "ai" | "browser" | "codex" | "models" | "subscriptions" | "git-credentials" | "remote-desktop" | "apps" | "th-mini-apps" = "general") {
  if (!boardInstancesWithAppSessions.value.some((instance) => instance.id === instanceId)) return;
  instanceSettingsSection.value = section;
  instanceSettingsId.value = instanceId;
  closeFloatingLayers();
}

function switchInstanceSettings(instanceId: string) {
  if (!instanceId || instanceId === instanceSettingsId.value) return;
  if (!boardInstancesWithAppSessions.value.some((instance) => instance.id === instanceId)) return;
  instanceSettingsId.value = instanceId;
}

async function openThMiniAppFromSettings(instanceId: string, appId: string) {
  const instance = boardInstancesWithAppSessions.value.find((candidate) => candidate.id === instanceId);
  if (!instance) return;
  instanceSettingsOpen.value = false;
  await nextTick();
  await launchBoardSelectedApp(instance, appId);
}

function applyPendingFocusedAppSession() {
  const pending = pendingFocusedAppSession.value;
  if (!pending || activeInstanceId.value !== pending.instanceId) return;
  if (!sessionTabs.value.some((session) => session.key === pending.sessionId)) return;
  selectSession(pending.sessionId);
  pendingFocusedAppSession.value = undefined;
}

watch(
  [activeInstanceId, () => sessionTabs.value.map((session) => session.key).join("\n")],
  applyPendingFocusedAppSession,
);

// Profile 运行会话的唯一权威入口：切换实例视图并聚焦该会话，不发起新的启动请求。
async function switchDesktopWindowIdentity(key: SimpleWindowIdentityKey): Promise<SimpleWindowResult | undefined> {
  if (desktopBridge?.switchSimpleWindow || desktopBridge?.switchInstanceDetailWindow) {
    return switchDesktopSimpleWindow(key);
  }
  return undefined;
}

function applyStandaloneWindowRoute(view: WorkbenchView, key: SimpleWindowIdentityKey, instanceId = "") {
  standaloneWindowKey.value = key;
  workbenchView.value = view;
  if (key === "home") standaloneInstanceId.value = "";
  else if (instanceIdForIdentityKey(key)) standaloneInstanceId.value = instanceId || instanceIdForIdentityKey(key);
  else if (instanceId) standaloneInstanceId.value = instanceId;
  standaloneOwnershipResolved.value = true;
  standaloneOwnershipReady.value = true;
  standaloneOwnershipConflict.value = false;
  const nextPath = simpleWindowPath(key);
  if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextPath) {
    window.history.replaceState(null, "", nextPath);
  }
  void nextTick(observeInstanceSwitcherOverflow);
}

async function switchStandaloneWindow(params: {
  key: SimpleWindowIdentityKey;
  view: WorkbenchView;
  instanceId?: string;
  warmInstanceId?: string;
}): Promise<boolean> {
  if (!standaloneMode.value) {
    if (params.view === "instance" && params.instanceId) setActiveInstance(params.instanceId);
    workbenchView.value = params.view;
    settingsMode.value = false;
    closeFloatingLayers();
    return true;
  }
  if (!standaloneWindowKey.value) return false;
  if (params.key === standaloneWindowKey.value) {
    applyStandaloneWindowRoute(params.view, params.key, params.instanceId);
    settingsMode.value = false;
    closeFloatingLayers();
    return true;
  }
  closeFloatingLayers();
  const switchSequence = beginInstanceSwitch();
  if (params.warmInstanceId) {
    try {
      await queryClient.ensureQueryData(instanceBoardQueryOptions(params.warmInstanceId));
    } catch {
      // The scoped query retains the authoritative error for the target detail view.
    }
    if (switchSequence !== instanceSwitchSequence) return false;
  }
  const desktopResult = await switchDesktopWindowIdentity(params.key);
  if (switchSequence !== instanceSwitchSequence) return false;
  if (desktopResult?.action === "focused") {
    finishInstanceSwitch(switchSequence);
    // i18n-audit-allow-next-line code-token: toast presentation variant
    showToast(t("instances.window.focusedExisting"), "info");
    return false;
  }
  if (desktopResult && desktopResult.action !== "switched") {
    finishInstanceSwitch(switchSequence);
    showToast(t("instances.window.switchFailed"), errorToast);
    return false;
  }
  if (!desktopResult && webWindowCoordinator) {
    const webResult = await webWindowCoordinator.claim(params.key);
    if (switchSequence !== instanceSwitchSequence) return false;
    if (webResult.action === "focused") {
      finishInstanceSwitch(switchSequence);
      // i18n-audit-allow-next-line code-token: toast presentation variant
      showToast(t("instances.window.focusedExisting"), "info");
      return false;
    }
  } else if (!desktopResult) {
    finishInstanceSwitch(switchSequence);
    showToast(t("instances.window.switchFailed"), errorToast);
    return false;
  }
  if (switchSequence !== instanceSwitchSequence) return false;
  applyStandaloneWindowRoute(params.view, params.key, params.instanceId);
  settingsMode.value = false;
  await nextTick();
  window.requestAnimationFrame(() => finishInstanceSwitch(switchSequence));
  return true;
}

async function openInstanceViewFor(instanceId: string): Promise<boolean> {
  if (!standaloneMode.value) {
    setActiveInstance(instanceId);
    workbenchView.value = "instance";
    settingsMode.value = false;
    closeFloatingLayers();
    return true;
  }
  if (!instanceId) return false;
  return switchStandaloneWindow({
    key: instanceIdentityKey(instanceId),
    view: "instance",
    instanceId,
    warmInstanceId: instanceId,
  });
}

async function focusAppSession(instance: InstanceBoardItem, sessionId: string) {
  const instanceChanged = activeInstanceId.value !== instance.id;
  if (standaloneMode.value) {
    const switched = await openInstanceViewFor(instance.id);
    if (!switched) return;
  } else {
    setActiveInstance(instance.id);
    workbenchView.value = "instance";
  }
  boardSessionKeys[instance.id] = sessionId;
  closeFloatingLayers();
  pendingFocusedAppSession.value = { instanceId: instance.id, sessionId };
  if (instanceChanged) await nextTick();
  applyPendingFocusedAppSession();
  void refresh();
}

async function focusAppSessionById(instanceId: string, sessionId: string) {
  const instance = boardInstancesWithAppSessions.value.find((candidate) => candidate.id === instanceId);
  if (instance) await focusAppSession(instance, sessionId);
}

async function renameSession(instance: InstanceBoardItem, session: SessionTab, title: string) {
  const sessionId = typeof session.source?.id === "string" ? session.source.id : session.key;
  await renameAppSession(instance.id, sessionId, title);
}

async function renameStoryResource(instanceId: string, sessionId: string, title: string) {
  await renameAppSession(instanceId, sessionId, title);
}

async function controlWindow(action: "minimize" | "toggle-maximize" | "close") {
  await desktopBridge?.windowAction?.(action);
}

function updateInstanceSwitcherOpen(open: boolean) {
  instanceSwitcherOpen.value = open;
}

async function openAppUrl(url: string) {
  if (desktopBridge?.openAppWindow) {
    await desktopBridge.openAppWindow(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

async function openInstanceWindow(instance: InstanceBoardItem, session?: BoardSessionTab, aiSession?: AiSessionSummary) {
  if (session?.kind === "ai" && aiSession) {
    persistInstanceDetailSelection(instance.id, { kind: "ai", aiSessionId: aiSession.id });
  } else if (session) {
    persistInstanceDetailSelection(instance.id, { kind: "app", sessionKey: session.key });
  }
  const result = await openInstanceDetailWindow(instance.id);
  if (!result.ok) {
    try {
      window.localStorage?.removeItem(instanceDetailSelectionStorageKey(instance.id));
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
    showToast(t(result.code === "popup-blocked" ? "instances.window.popupBlocked" : "instances.window.switchFailed"), errorToast);
  }
  // i18n-audit-allow-next-line code-token: toast presentation variant
  else if (result.action === "focused") showToast(t("instances.window.focusedExisting"), "info");
  closeFloatingLayers();
}

async function selectInstance(id: string) {
  if (!standaloneMode.value) {
    setActiveInstance(id);
    closeFloatingLayers();
    return;
  }
  if (workbenchView.value === "instance" && id === standaloneInstanceId.value) {
    closeFloatingLayers();
    return;
  }
  await switchStandaloneWindow({
    key: instanceIdentityKey(id),
    view: "instance",
    instanceId: id,
    warmInstanceId: id,
  });
}

let sessionTargetRequest = 0;
async function selectAiSessionTarget(instanceId: string, sessionId: string, sourceNodeId?: string) {
  const request = ++sessionTargetRequest;
  const view = workbenchView.value;
  const access = notificationAccess.value;
  const current = () => request === sessionTargetRequest && view === workbenchView.value
    && (!sourceNodeId || (access && access === notificationAccess.value));
  if (sourceNodeId && (board.isLoading.value || controlPlaneAiSessions.isLoading.value)) {
    await Promise.all([
      board.isLoading.value && board.refetch({ cancelRefetch: false }),
      controlPlaneAiSessions.isLoading.value && controlPlaneAiSessions.refetch({ cancelRefetch: false }),
    ]);
    if (!current()) return;
  }
  const findSource = () => boardInstancesWithAiSessions.value.find((instance) =>
    instance.id === instanceId && (!sourceNodeId || instance.nodeId === sourceNodeId));
  const hasSession = () => findSource()?.aiSessions.sessions.some((session) => session.id === sessionId);
  if (sourceNodeId) {
    if (!current() || !hasSession()) {
      showToast(t("sessions.composer.aiSessionUnavailable"), errorToast);
      return;
    }
    settingsMode.value = false;
  }
  if (storyMode.value) {
    const target = storySessionSelectionForAiSession(instanceId, sessionId, boardInstancesWithAiSessions.value);
    if (target) {
      if (storyCatalog.nodeLoadState(target.ownerNodeId) === "loading") await storyCatalog.refetch(target.ownerNodeId);
      if (!current()) return;
      if (!nodeIsVisible(nodeFilter.value, target.ownerNodeId)) {
        nodeFilter.value = toggleNodeVisibility(nodeFilter.value, target.ownerNodeId, true, nodeFilterOptions.value.map((node) => node.id));
      }
      await nextTick();
      if (!current()) return;
      const source = findSource();
      const selection = source && storySessionSelectionForAiSession(instanceId, sessionId, [source]);
      if (selection && searchStoryView.value?.focusStorySession(selection)) {
        storySelection.value = selection;
        storyResourceSidebar.showStory();
        closeStoryResourceOverlay();
        return;
      }
    }
  }
  if (storyMode.value || activeInstanceId.value !== instanceId) {
    if (!hasSession()) {
      showToast(t("sessions.composer.aiSessionUnavailable"), errorToast);
      return;
    }
    const switched = await openInstanceViewFor(instanceId);
    if (!switched || request !== sessionTargetRequest) return;
    closeFloatingLayers();
  }
  selectAiSession(instanceId, sessionId);
  await nextTick();
  if (activeInstanceId.value === instanceId) selectSession("ai-sessions");
}

function openMentionAppSession(instanceId: string, sessionId: string) {
  if (storyMode.value && storyResourceTargetInstanceId.value === instanceId) {
    storyResourceSidebar.focusApp(instanceId, sessionId);
    return;
  }
  void focusAppSessionById(instanceId, sessionId);
}

async function openBrowserTarget(instanceId: string, targetId: string) {
  const result = await listDesktopBrowserTabs(instanceId).catch(() => undefined);
  const desktopTab = result?.ok ? result.tabs?.find((tab) => tab.tabRef === targetId) : undefined;
  const pageKey = desktopTab?.sessionKey?.trim();
  if (!pageKey) {
    showToast(t("sessions.composer.browserTabUnavailable"), errorToast);
    return;
  }

  const storyResource = storyResourceSidebar.allBrowserResources.value.find((resource) => (
    resource.instanceId === instanceId && storyResourceSidebar.browserPageKeyOf(resource) === pageKey
  ));
  if (storyResource) {
    const selection = storySessionSelectionForAiSession(storyResource.instanceId, storyResource.aiSessionId, boardInstancesWithAiSessions.value);
    if (selection) {
      if (!nodeIsVisible(nodeFilter.value, selection.ownerNodeId)) {
        nodeFilter.value = toggleNodeVisibility(nodeFilter.value, selection.ownerNodeId, true, nodeFilterOptions.value.map((node) => node.id));
      }
      storySelection.value = selection;
      const switched = await setWorkbenchView("story");
      if (!switched) return;
      await nextTick();
      storyResourceSidebar.select(storyResource);
      if (storyResourceSidebar.activeKey.value === storyResourceKey(storyResource)) {
        desktopBridge?.logBrowserDiagnostic?.({ message: `browser mention selected story resource=${storyResourceKey(storyResource).slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
        return;
      }
    }
  }

  const localTab = browserSessionTabs.value[instanceId]?.find((tab) => tab.source?.pageKey === pageKey);
  if (localTab) {
    const switched = await openInstanceViewFor(instanceId);
    if (!switched) return;
    await nextTick();
    selectSession(localTab.key);
    desktopBridge?.logBrowserDiagnostic?.({ message: `browser mention selected instance sessionKey=${localTab.key.slice(0, 160)} page=${pageKey.slice(0, 160)}`, instanceId });
    return;
  }

  const page = combinedBrowserPages.value[instanceId]?.find((candidate) => candidate.key === pageKey);
  if (page) {
    await openCombinedBrowserPage(instanceId, {
      key: page.key,
      title: page.title,
      status: page.status,
      url: page.currentUrl || page.initialUrl,
    });
    return;
  }

  showToast(t("sessions.composer.browserTabUnavailable"), errorToast);
}

function beginInstanceSwitch() {
  instanceSwitchSequence += 1;
  if (instanceSwitchLoadingTimer) window.clearTimeout(instanceSwitchLoadingTimer);
  const sequence = instanceSwitchSequence;
  instanceSwitchLoadingTimer = window.setTimeout(() => {
    if (sequence === instanceSwitchSequence) instanceSwitchLoadingVisible.value = true;
  }, 90);
  return sequence;
}

function finishInstanceSwitch(sequence: number) {
  if (sequence !== instanceSwitchSequence) return;
  if (instanceSwitchLoadingTimer) window.clearTimeout(instanceSwitchLoadingTimer);
  instanceSwitchLoadingTimer = undefined;
  instanceSwitchLoadingVisible.value = false;
}

async function openAiSessionAppFromBoard(instance: InstanceBoardItemWithAppSessions, session?: AiSessionSummary) {
  const switched = await openInstanceViewFor(instance.id);
  if (!switched) return;
  openAiSessionApp(instance, session);
  closeFloatingLayers();
}

async function openAiSessionFileFromBoard(instanceId: string, session: AiSessionSummary, filePath: string) {
  const switched = await openInstanceViewFor(instanceId);
  if (!switched) return;
  openRepositoryWorkspace({ initialView: "files", filePath, cwdFolderId: session.cwdFolderId, sessionId: session.id, sessionKind: "ai-session" });
  closeFloatingLayers();
}

const storyResourceErrorToast = "error" as const;

async function launchStoryResourceApp(instance: InstanceBoardItem, appId: string, cwdFolderId?: string, options?: Record<string, unknown>) {
  const aiSessionId = storyResourceTargetAiSessionId.value;
  if (!aiSessionId || storyResourceTargetInstanceId.value !== instance.id || storyResourceLaunching.value) return;
  if (appId === EMBEDDED_BROWSER_APP_ID) {
    storyResourceSidebar.openBrowser(instance.id);
    return;
  }
  storyResourceLaunching.value = true;
  try {
    const session = await launchAppSession(instance.id, {
      appId,
      ...(cwdFolderId ? { cwdFolderId } : {}),
      ...(options ? { options } : {}),
    });
    if (storyResourceTargetAiSessionId.value === aiSessionId && storyResourceTargetInstanceId.value === instance.id) {
      storyResourceSidebar.focusApp(instance.id, session.id);
    }
  } catch (error) {
    showToast(errorText(error), storyResourceErrorToast);
  } finally {
    storyResourceLaunching.value = false;
  }
}

function openStoryAiSessionResource(instance: InstanceBoardItemWithAppSessions, session?: AiSessionSummary) {
  if (session?.appSessionId) storyResourceSidebar.focusApp(instance.id, session.appSessionId);
}

function routeStoryRemoteDesktop(detail: OpenSessionRemoteDesktopDetail) {
  if (!storyMode.value || settingsMode.value) return false;
  // Story owns its own destination. Never fall through into the AI workbench.
  const instance = storyResourceTargetInstance.value;
  if (!canInteractRemoteDesktop.value || !instance || !remoteDesktopAvailable(instance)
    || detail.instanceId !== instance.id || detail.sessionId !== storyResourceTargetAiSessionId.value) return true;
  if (detail.target) rememberSessionRemoteDesktopLink({ instanceId: detail.instanceId, sessionId: detail.sessionId, target: detail.target });
  storyResourceSidebar.openRemoteDesktop(detail.instanceId, detail.sessionId);
  return true;
}
function closeStoryRemoteDesktop(event: Event) {
  const detail = (event as CustomEvent<CloseSessionRemoteDesktopDetail>).detail;
  if (!detail?.instanceId || !detail.sessionId) return;
  storyResourceSidebar.removeRemoteDesktop({ kind: "remote-desktop", instanceId: detail.instanceId, aiSessionId: detail.sessionId });
  sessionDesktopSurfaces.forget(detail.instanceId, detail.sessionId);
}
watch(sessionRemoteDesktopLinks, (next, previous) => {
  for (const key of Object.keys(previous.bySession)) {
    if (next.bySession[key]) continue;
    const [instanceId, sessionId] = JSON.parse(key) as [string, string];
    storyResourceSidebar.removeRemoteDesktop({ kind: "remote-desktop", instanceId, aiSessionId: sessionId });
    sessionDesktopSurfaces.forget(instanceId, sessionId);
  }
});
onMounted(() => window.addEventListener(CLOSE_SESSION_REMOTE_DESKTOP_EVENT, closeStoryRemoteDesktop));
onBeforeUnmount(() => window.removeEventListener(CLOSE_SESSION_REMOTE_DESKTOP_EVENT, closeStoryRemoteDesktop));

async function openInstanceSubscriptionBrowser(detail: { instanceId?: string; url?: string }) {
  if (!canUseDesktopBrowserContext()) return;
  const instanceId = detail.instanceId;
  const url = detail.url?.trim();
  if (!instanceId || !url) return;
  if (settingsMode.value) closeSettings();
  instanceSettingsOpen.value = false;
  const switched = await openInstanceViewFor(instanceId);
  if (switched) openBrowserTab(instanceId, url);
}

function handleInstanceSubscriptionBrowser(event: Event) {
  void openInstanceSubscriptionBrowser((event as CustomEvent<{ instanceId?: string; url?: string }>).detail || {});
}

onMounted(() => window.addEventListener("task-handoff:open-instance-browser", handleInstanceSubscriptionBrowser));
onBeforeUnmount(() => window.removeEventListener("task-handoff:open-instance-browser", handleInstanceSubscriptionBrowser));

function openStoryEmbeddedBrowser(instanceId: string, url?: string) {
  if (!storyResourceTargetAiSessionId.value || storyResourceTargetInstanceId.value !== instanceId) return;
  storyResourceSidebar.openBrowser(instanceId, url);
}

function openComposerBrowser(instanceId: string, url?: string) {
  if (storyMode.value) {
    openStoryEmbeddedBrowser(instanceId, url);
    return;
  }
  if (instanceId !== activeInstanceId.value) return;
  openBrowserTab(instanceId, url?.trim() || undefined);
}

function openStoryRepositoryWorkspace(target: RepositoryWorkspaceTabTarget & { instanceId: string }) {
  openStoryRepositoryResource(
    target.instanceId,
    target.sessionKind,
    target.sessionId,
    target.page === "changes-review" || target.page === "worktrees" ? target.page : "files",
    target.filePath,
    target.cwdFolderId,
  );
}

function openStoryRepositoryResource(
  instanceId: string,
  sessionKind: RepositorySessionKind,
  sessionId: string,
  page: StoryRepositoryPage,
  filePath?: string,
  cwdFolderId?: string,
) {
  const aiSessionId = storyResourceTargetAiSessionId.value;
  if (!aiSessionId || storyResourceTargetInstanceId.value !== instanceId || !boardInstancesWithAiSessions.value.some((instance) => instance.id === instanceId)) return;
  storyResourceSidebar.openRepository(repositoryResource(aiSessionId, instanceId, sessionKind, sessionId, page, filePath, cwdFolderId));
}

function openStoryThMiniAppResource(instanceId: string, appId: string) {
  const aiSessionId = storyResourceTargetAiSessionId.value;
  if (!aiSessionId || storyResourceTargetInstanceId.value !== instanceId || !thMiniAppCatalog.app(instanceId, appId)) return;
  storyResourceSidebar.openThMiniApp(instanceId, appId);
}

function openStoryThMiniAppsResource(instanceId: string, aiSessionId: string) {
  if (!aiSessionId || instanceId !== storyResourceTargetInstanceId.value || aiSessionId !== storyResourceTargetAiSessionId.value) return;
  storyResourceSidebar.openThMiniAppCatalog(instanceId, aiSessionId);
}

async function createStorySideChat(targetInstanceId?: string, targetParentAiSessionId?: string, initialMessage?: string) {
  const instanceId = targetInstanceId || storyResourceTargetInstanceId.value;
  const parentAiSessionId = targetParentAiSessionId || storyResourceTargetAiSessionId.value;
  if (!instanceId || !parentAiSessionId) return;
  if (instanceId !== storyResourceTargetInstanceId.value || parentAiSessionId !== storyResourceTargetAiSessionId.value) return;
  const pending = storyResourceSidebar.beginSideChat(instanceId, parentAiSessionId);
  if (!pending) return;
  let created: Awaited<ReturnType<typeof createAiSessionSideChat>> | undefined;
  try {
    created = await createAiSessionSideChat(instanceId, parentAiSessionId, {
      clientRequestId: `story-side-chat-${createBrowserUuid()}`,
    });
    const authoritative = await resolveCreatedStorySideChat({
      expected: created,
      readAuthoritative: () => matchingAuthoritativeSideChat(
        boardInstancesWithAiSessions.value.find((instance) => instance.id === instanceId),
        created!,
      ),
      subscribeAuthoritative: (notify) => watch(boardInstancesWithAiSessions, () => notify()),
      listActive: () => listAiSessionSideChats(instanceId, parentAiSessionId),
    });
    if (!authoritative) {
      storyResourceSidebar.failSideChat(pending);
      await deleteAiSessionSideChat(instanceId, parentAiSessionId, created.aiSessionId).catch(() => undefined);
      showToast(t("stories.resources.sideChatCreateTimeout"), storyResourceErrorToast);
      return;
    }
    const retained = storyResourceSidebar.completeSideChat(pending, created.aiSessionId);
    if (!retained) {
      await deleteAiSessionSideChat(instanceId, parentAiSessionId, created.aiSessionId);
      return;
    }
    if (initialMessage?.trim()) {
      await sendAiSessionMessage(instanceId, created.aiSessionId, initialMessage.trim()).catch((error) => {
        showToast(translateApiError(error, t, t("sessions.panel.sendFailed")), storyResourceErrorToast);
      });
    }
  } catch (error) {
    storyResourceSidebar.failSideChat(pending);
    if (created) await deleteAiSessionSideChat(instanceId, parentAiSessionId, created.aiSessionId).catch(() => undefined);
    showToast(t("stories.resources.sideChatCreateFailed"), storyResourceErrorToast);
  }
}

async function reconcileStorySideChats() {
  const instanceId = storyResourceTargetInstanceId.value;
  const parentAiSessionId = storyResourceTargetAiSessionId.value;
  if (!instanceId || !parentAiSessionId) return;
  try {
    const active = await listAiSessionSideChats(instanceId, parentAiSessionId);
    if (
      storyResourceTargetInstanceId.value === instanceId
      && storyResourceTargetAiSessionId.value === parentAiSessionId
    ) {
      storyResourceSidebar.reconcileSideChats(parentAiSessionId, active.items.map((item) => item.aiSessionId));
    }
  } catch (error) {
    console.warn("STORY_SIDE_CHAT_RECONCILE_FAILED", error);
  }
}

async function closeStoryResource(key: string) {
  const resource = storyResourceSidebar.resources.value.find((candidate) => storyResourceKey(candidate) === key);
  if (!resource || storyResourceClosingKey.value) return;
  if (resource.kind === "app-session") storyResourceClosingKey.value = key;
  try {
    await closeStoryResourceTarget(resource, {
      stopAppSession: async (instanceId, sessionId) => {
        await stopAppSession(instanceId, sessionId);
      },
      closeRepository: storyResourceSidebar.removeRepository,
      closeEmbeddedBrowser: storyResourceSidebar.removeBrowser,
      closeRemoteDesktop: storyResourceSidebar.removeRemoteDesktop,
      closeThMiniApp: storyResourceSidebar.removeThMiniApp,
      closeThMiniAppCatalog: storyResourceSidebar.removeThMiniAppCatalog,
      closeSideChat: async (sideChat) => {
        await deleteAiSessionSideChat(sideChat.instanceId, sideChat.parentAiSessionId, sideChat.sideChatSessionId);
        storyResourceSidebar.removeSideChat(sideChat);
      },
      closePendingSideChat: (sideChat) => {
        if (!sideChat.sideChatSessionId.startsWith("pending:")) return false;
        storyResourceSidebar.removeSideChat(sideChat);
        return true;
      },
    });
  } catch (error) {
    showToast(
      resource.kind === "side-chat" ? t("stories.resources.sideChatDeleteFailed") : errorText(error),
      storyResourceErrorToast,
    );
  } finally {
    storyResourceClosingKey.value = "";
  }
}

const storyActionErrorToast = "error" as const;
const storyActionSuccessToast = "success" as const;

async function runStoryAction(story: Story, action: StoryAction, onCreated: (instanceId: string, sessionId: string) => void) {
  if (!action.targetInstanceId) { showToast(t("stories.run.noTarget"), storyActionErrorToast); return; }
  if (!window.confirm(t("stories.run.confirm", { name: action.title }))) return;
  const loadingToast = showDelayedControlPlaneLoadingToast(t("stories.run.creating"));
  try {
    const result = await sharedControlPlaneClient.stories.runAction(story.id, action.id, story.ownerNodeId, `story-action-${createBrowserUuid()}`);
    onCreated(result.targetInstanceId, result.aiSessionId);
    showToast(t("stories.run.created"), storyActionSuccessToast);
  } catch (cause) { showToast(cause instanceof Error ? cause.message : String(cause), storyActionErrorToast); }
  finally { loadingToast.dismiss(); }
}

function setWorkbenchView(view: WorkbenchView): boolean | Promise<boolean> {
  if (view === "story" && workbenchView.value === "story" && storyResourceFullscreen.value) {
    storyResourceSidebar.showStory();
    settingsMode.value = false;
    closeFloatingLayers();
    return true;
  }
  if (!standaloneMode.value) {
    if (compactShellMode.value && view === "instance" && activeInstanceId.value) {
      selectSession("ai-sessions");
    }
    workbenchView.value = view;
    settingsMode.value = false;
    closeFloatingLayers();
    return true;
  }
  const key = view === "instance"
    ? identityKeyForView("instance", standaloneInstanceId.value)
    : view;
  const switching = switchStandaloneWindow({
    key,
    view,
    ...(view === "instance" && standaloneInstanceId.value ? { instanceId: standaloneInstanceId.value } : {}),
  });
  if (view !== "instance") return switching;
  return switching.then((switched) => {
    if (switched) selectSession("ai-sessions");
    return switched;
  });
}

async function signOut() {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    const currentSession = authSession.data.value;
    await logoutControlPlane();
    await clearThMiniAppFrontendCache().catch(() => undefined);
    await queryClient.cancelQueries();
    queryClient.removeQueries({ predicate: (query) => String(query.queryKey[0] || "") !== "auth-session" });
    if (currentSession) {
      queryClient.setQueryData(["auth-session"], signedOutAuthSession(currentSession));
    } else {
      await queryClient.refetchQueries({ queryKey: ["auth-session"], type: "active" });
    }
  } finally {
    signingOut.value = false;
  }
}

function setInstanceMenuOpen(id: string, open: boolean) {
  if (open) {
    closeFloatingLayers("instance");
    openInstanceMenuId.value = id;
    return;
  }
  if (openInstanceMenuId.value === id) {
    openInstanceMenuId.value = "";
  }
}

async function copyRegistration(instance: InstanceBoardItem) {
  await copyText(instance.id);
}

async function copyText(value: string) {
  await navigator.clipboard?.writeText(value);
  copiedText.value = value;
  setTimeout(() => {
    if (copiedText.value === value) {
      copiedText.value = "";
    }
  }, 1600);
}

function errorText(error: unknown) {
  return translateApiError(error, t);
}
</script>

<style scoped src="./ControlPlaneWorkbench.css"></style>
<style scoped>
.update-indicator { position: relative; }
.update-indicator-dot { position: absolute; inset: 4px 4px auto auto; width: 5px; height: 5px; border-radius: 50%; background: var(--brand-accent); }
.update-indicator .update-indicator-ring { position: absolute; inset: 0; width: 100%; height: 100%; fill: none; stroke: var(--brand-accent); stroke-width: 2.5; transform: rotate(-90deg); pointer-events: none; }
.update-indicator-track { opacity: 0.22; }
.update-indicator-stage { transform-origin: center; animation: update-indicator-spin 1.6s linear infinite; }
@keyframes update-indicator-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .update-indicator-stage { animation: none; } }
</style>
