<template>
  <div ref="panelEl" class="session-ai-panel" :class="{ 'creation-embedded': creationEmbedded, 'creation-dock': creationDock, 'dock-list': dockList, 'has-detail-list-button': !dockList && !creationOnly && !detailOnly && !aiSessionListController }" :style="workspaceStyle">
    <Sheet v-model:open="sessionListOverlayOpen">
    <div class="session-ai-workspace" :class="{ 'creation-only': creationOnly, 'detail-only': detailOnly, 'list-collapsed': sessionListCollapsed || sessionListCompact }">
      <component
        v-if="!creationOnly && !detailOnly && !sessionListCollapsed && !dockHistoryDetail"
        :is="sessionListInDrawer ? SheetContent : 'div'"
        class="session-ai-sidebar-shell"
        :class="{ 'session-ai-sidebar-sheet': sessionListInDrawer, 'session-ai-sidebar-floating': sessionListFloating }"
        v-bind="sessionListInDrawer ? {
          overlayClass: 'session-ai-sidebar-overlay',
          overlayStyle: sessionListOverlayBackdropStyle,
          showClose: false,
          side: 'left',
          style: sessionListOverlayStyle,
        } : {}"
      >
        <SheetTitle v-if="sessionListInDrawer" class="sr-only">{{ t("sessions.panel.sessionList") }}</SheetTitle>
        <SheetDescription v-if="sessionListInDrawer" class="sr-only">{{ t("sessions.panel.sessionListDescription") }}</SheetDescription>
        <aside ref="sidebarEl" class="session-ai-sidebar" :class="{ 'has-history-entry': !historyMode }">
        <div class="session-ai-sidebar-head">
          <div v-if="historyMode" class="session-ai-history-head">
            <Button
              variant="ghost"
              size="icon"
              class="session-ai-history-back"
              :aria-label="t('sessions.panel.backCurrent')"
              :title="t('sessions.panel.backCurrent')"
              @click="leaveHistoryMode"
            >
              <ArrowLeft :size="15" />
            </Button>
            <strong>{{ t("sessions.panel.history") }}</strong>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="outline" size="sm" class="session-ai-options-trigger" :aria-label="t('sessions.panel.historyOptions')" :title="t('sessions.panel.historyOptions')">
                  <SlidersHorizontal :size="16" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent class="session-ai-options-menu" align="end" :side-offset="6">
                <DropdownMenuLabel class="session-ai-options-label">{{ t("sessions.panel.view") }}</DropdownMenuLabel>
                <DropdownMenuRadioGroup v-model="groupMode">
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="none">{{ t("sessions.panel.noGrouping") }}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="path">{{ t("sessions.panel.groupByPath") }}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="story">{{ t("sessions.panel.groupByStory") }}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div v-else class="session-ai-sidebar-actions">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <button type="button" class="session-ai-filter-trigger">
                  <Filter :size="14" />
                  <span>{{ selectedStatusFilter.label }}</span>
                  <strong>{{ selectedStatusFilter.count }}</strong>
                  <ChevronDown :size="14" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent class="session-ai-filter-menu" align="end" :side-offset="6">
                <DropdownMenuLabel class="session-ai-filter-label">{{ t("sessions.panel.status") }}</DropdownMenuLabel>
                <DropdownMenuItem
                  v-for="option in statusFilterOptions"
                  :key="option.key"
                  class="session-ai-filter-item"
                  :data-selected="sessionStatusFilter === option.key ? 'true' : undefined"
                  @select="sessionStatusFilter = option.key"
                >
                  <Check v-if="sessionStatusFilter === option.key" />
                  <span v-else class="session-ai-filter-check-spacer" />
                  <span>{{ option.label }}</span>
                  <strong>{{ option.count }}</strong>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="outline" size="sm" class="session-ai-options-trigger" :aria-label="t('sessions.panel.listOptions')" :title="t('sessions.panel.listOptions')">
                  <SlidersHorizontal :size="16" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent class="session-ai-options-menu" align="end" :side-offset="6">
                <DropdownMenuLabel class="session-ai-options-label">{{ t("sessions.panel.view") }}</DropdownMenuLabel>
                <DropdownMenuRadioGroup :model-value="sessionListLayout" @update:model-value="sessionListLayout = $event as AiSessionListLayout">
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="list">{{ t("sessions.panel.listLayout") }}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="cards">{{ t("sessions.panel.cardLayout") }}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup v-model="groupMode">
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="none">{{ t("sessions.panel.noGrouping") }}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="path">{{ t("sessions.panel.groupByPath") }}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem class="session-ai-options-item option-item" value="story">{{ t("sessions.panel.groupByStory") }}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuCheckboxItem v-if="groupSessionsByPath" class="session-ai-options-item option-item" :model-value="showEmptyPathGroups" @update:model-value="(value) => showEmptyPathGroups = Boolean(value)">
                  {{ t("sessions.panel.showEmptyPathGroups") }}
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem class="session-ai-options-item option-item" :model-value="sortSessionsByStatus" @update:model-value="(value) => sortSessionsByStatus = Boolean(value)">
                  {{ t("sessions.panel.sortByStatus") }}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <button type="button" class="session-ai-new-button" :aria-label="t('sessions.panel.newSession')" :title="t('sessions.panel.newSession')" @click="openNewSession">
              <Plus :size="15" />
            </button>
          </div>
        </div>
        <ScrollArea class="session-ai-list" :class="{ 'has-history-entry': !historyMode }">
          <div v-if="!historyMode" class="session-ai-list-content">
            <section
              v-for="group in displayedSessionGroups"
              :key="group.key"
              class="session-ai-path-group"
              :class="{ 'is-compact-list': sessionListLayout === 'list' }"
              :data-collapsed="groupSessionsByPath && collapsedPathGroups[group.key] ? 'true' : undefined"
            >
              <AiSessionPathContextMenu
                v-if="groupSessionsByPath"
                :can-copy="group.kind === 'path'"
                :can-open="group.kind === 'path' && canOpenPathGroupFolder"
                :can-open-builtin="canOpenPathGroupInFileManager(group)"
                :can-rename="canRenamePathGroup(group)"
                @copy="copyPathGroupPath(group)"
                @open="openPathGroupFolder(group)"
                @open-builtin="openPathGroupInFileManager(group)"
                @rename="openPathGroupRename(group)"
              >
                <div class="session-ai-path-group-head">
                  <button
                    type="button"
                    class="session-ai-path-group-toggle"
                    :aria-expanded="!collapsedPathGroups[group.key]"
                    @click="togglePathGroup(group.key)"
                  >
                    <Folder v-if="collapsedPathGroups[group.key]" class="session-ai-path-group-icon" :size="15" />
                    <FolderOpen v-else class="session-ai-path-group-icon" :size="15" />
                    <span class="session-ai-path-group-text">
                      <TooltipProvider v-if="group.kind === 'path'" :delay-duration="120">
                        <Tooltip>
                          <TooltipTrigger as-child>
                            <span class="session-ai-path-group-title">{{ group.label }}</span>
                          </TooltipTrigger>
                          <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ group.path }}</TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                      <span v-else class="session-ai-path-group-title">{{ group.label }}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="session-ai-path-group-add"
                    :aria-label="`${t('sessions.panel.newSession')} · ${group.label}`"
                    :title="t('sessions.panel.newSession')"
                    @click="openNewSessionForGroup(group)"
                  >
                    <Plus :size="15" />
                  </button>
                </div>
              </AiSessionPathContextMenu>
              <Transition name="session-ai-path-group-collapse">
                <div
                  v-if="!groupSessionsByPath || !collapsedPathGroups[group.key]"
                  class="session-ai-path-group-collapse"
                  :class="{ 'is-grouped': groupSessionsByPath }"
                >
                  <div class="session-ai-path-group-collapse-content">
                    <TransitionGroup name="session-ai-tree" tag="div" class="session-ai-tree-list">
                    <div
                      v-for="{ session, depth, hasChildren } in group.sessions"
                      :key="session.id"
                      class="session-ai-tree-item-shell"
                    >
                    <ContextMenu>
                  <ContextMenuTrigger as-child>
                <div
                  v-if="sessionListLayout === 'list'"
                  class="session-ai-compact-row"
                  :class="{ 'is-grouped': groupSessionsByPath }"
                  :style="sessionTreeStyle(depth)"
                  :data-state="session.status"
                  :data-selected="selectedListSessionId === session.id"
                  :data-unread="session.unread ? 'true' : undefined"
                  role="button"
                  tabindex="0"
                  @click="selectSession(session.id)"
                  @keydown.enter.prevent="selectSession(session.id)"
                  @keydown.space.prevent="selectSession(session.id)"
                  @mouseenter="showSessionListPreview($event, session)"
                  @pointerenter="scheduleSessionHoverMention(session)"
                  @pointermove="showSessionListPreview($event, session)"
                  @mouseleave="scheduleSessionListPreviewClose"
                  @pointerleave="cancelSessionHoverMention(session)"
                  @focusin="showSessionListPreview($event, session)"
                  @focusout="scheduleSessionListPreviewClose"
                >
                  <span class="session-ai-tree-leading">
                    <AiSessionStatusIndicator class="session-ai-tree-semantic-icon" :status="session.status" size="compact" />
                    <button
                      v-if="hasChildren"
                      type="button"
                      class="session-ai-tree-disclosure"
                      :aria-expanded="expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id)"
                      :aria-label="sessionDisclosureLabel(expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id))"
                      @click.stop="toggleSessionExpanded(session.id)"
                      @keydown.stop
                    >
                      <ChevronRight
                        class="session-ai-tree-chevron"
                        :class="{ expanded: expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id) }"
                        :size="14"
                      />
                    </button>
                  </span>
                  <span class="session-ai-compact-title">{{ session.title || displayAiSessionTitle(session, latestPromptIndex(session), t) || session.id }}</span>
                  <AiSessionMarks
                    :pinned="session.pinned === true"
                    :triggered="hasActiveSessionTrigger(props.instance, session.id)"
                    :tags="session.colorTags"
                    :unread="session.unread"
                  />
                </div>
                <article
                  v-else
                  v-ai-session-card-auto-scroll="{ target: '.session-ai-preview-field-assistant', revision: `${session.id}:${latestPromptIndex(session)}` }"
                  class="session-ai-row"
                  :style="sessionTreeStyle(depth)"
                  :data-state="session.status"
                  :data-selected="selectedListSessionId === session.id"
                  :data-unread="session.unread ? 'true' : undefined"
                  :data-app-session-origin="session.creationSource === 'app-session' ? 'true' : undefined"
                  @pointerenter="scheduleSessionHoverMention(session)"
                  @pointerleave="cancelSessionHoverMention(session)"
                >
                <AiSessionCardMarks :agent="session.agent" :creation-source="session.creationSource" />
                <div
                  class="session-ai-select"
                  role="button"
                  tabindex="0"
                  @click="selectSession(session.id)"
                  @keydown.enter.prevent="selectSession(session.id)"
                  @keydown.space.prevent="selectSession(session.id)"
                >
                  <div class="session-ai-state">
                    <span class="session-ai-tree-leading">
                      <AiSessionStatusIndicator class="session-ai-tree-semantic-icon" :status="session.status" />
                      <button
                        v-if="hasChildren"
                        type="button"
                        class="session-ai-tree-disclosure"
                        :aria-expanded="expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id)"
                        :aria-label="sessionDisclosureLabel(expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id))"
                        @click.stop="toggleSessionExpanded(session.id)"
                        @keydown.stop
                      >
                        <ChevronRight
                          class="session-ai-tree-chevron"
                          :class="{ expanded: expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id) }"
                          :size="14"
                        />
                      </button>
                    </span>
                    <span class="session-ai-state-line">
                      <strong>{{ aiSessionAppDisplayName(aiSessionAppTab(instance, session), session.agent, t) }}</strong>
                      <AiSessionMarks
                        :pinned="session.pinned === true"
                        :triggered="hasActiveSessionTrigger(props.instance, session.id)"
                        :tags="session.colorTags"
                        :unread="session.unread"
                      />
                      <span v-if="!groupSessionsByPath" class="session-ai-card-workspace">
                        <span aria-hidden="true">·</span>
                        <TooltipProvider :delay-duration="120">
                          <Tooltip>
                            <TooltipTrigger as-child>
                              <b>{{ aiSessionBasename(session.cwd) || t("sessions.board.unknownFolder") }}</b>
                            </TooltipTrigger>
                            <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ session.cwd || t("sessions.board.unknownPath") }}</TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </span>
                    </span>
                  </div>
                  <div class="session-ai-preview-field session-ai-preview-field-user">
                    <MarkdownContent class="session-ai-question" :content="displayAiSessionTitle(session, latestPromptIndex(session), t)" />
                  </div>
                  <div class="session-ai-preview-field session-ai-preview-field-assistant">
                    <AiSessionStreamingMarkdown
                      class="session-ai-message"
                      :code-tools="markdownCodeTools"
                      :content="displayAiSessionMessage(session, latestPromptIndex(session), t)"
                      :instance-id="instance.id"
                      file-links
                      :is-latest="true"
                      :provider-turn-id="session.activeTurnId"
                      :runtime-cwd="session.cwd"
                      :runtime-path-access="desktopRuntimePathAccess(instance)"
                      :runtime-files-supported="supportsRuntimeFiles"
                      :session-id="session.id"
                      :turn-id="session.latestTurnRef?.id"
                      @open-file="openMarkdownFile(session, $event)"
                    />
                  </div>
                </div>
                <AiSessionToolActivity
                  v-if="!canResolveApproval(session)"
                  class="session-ai-card-activity"
                  :current-tool="session.currentTool"
                  :phase="session.phase"
                  :status="session.status"
                  :summary="session.summary"
                  :tool-calls-since-last-message="session.toolCallsSinceLastMessage"
                />
                <div v-if="canResolveApproval(session)" class="session-ai-card-approval-actions">
                  <button v-if="approvalDecisions(session).includes('allow')" type="button" :disabled="aiSessionActionBusy" :title="t('sessions.actions.allow')" @click.stop="resolveApproval(session, 'allow')">
                    <Check :size="13" />
                    <span>{{ t("sessions.actions.allow") }}</span>
                  </button>
                  <button v-if="approvalDecisions(session).includes('skip')" type="button" :disabled="aiSessionActionBusy" :title="t('sessions.actions.skip')" @click.stop="resolveApproval(session, 'skip')">
                    <Ban :size="13" />
                    <span>{{ t("sessions.actions.skip") }}</span>
                  </button>
                  <button v-if="approvalDecisions(session).includes('deny')" type="button" :disabled="aiSessionActionBusy" :title="t('sessions.actions.deny')" @click.stop="resolveApproval(session, 'deny')">
                    <X :size="13" />
                    <span>{{ t("sessions.actions.deny") }}</span>
                  </button>
                </div>
                </article>
                  </ContextMenuTrigger>
                  <AiSessionCardContextMenu
                    :bound-trigger-count="session.id === selectedSession?.id ? selectedSessionTriggerCount : boundTriggers(session).length"
                    :has-app-session="Boolean(aiSessionAppTab(instance, session))"
                    :can-open-app="Boolean(aiSessionAppTab(instance, session) || session.actions?.openApp)"
                    :can-open-terminal="Boolean(terminalLaunchAppId)"
                    :can-fork="session.actions?.fork === true"
                    :can-rename="session.actions?.rename === true"
                    :is-forking="isForking(instance.id, session.id)"
                    :is-marking-unread="markingUnreadSessionId === session.id"
                    :is-opening-terminal="launchingApp"
                    :is-stopping-app-session="stoppingAppSessionId === session.id"
                    :is-unread="session.unread"
                    :session-id="session.id"
                    :color-target="{ instanceId: instance.id, session }"
                    :session-name="session.title || displayAiSessionTitle(session, undefined, t) || session.id"
                    :session-path="session.cwd"
                    :show-trigger-actions="triggerCapabilities.sessionTriggers"
                    :is-trigger-bound="(configHash) => isTriggerBound(session, configHash)"
                    :is-trigger-busy="(configHash) => triggerBusyKey === triggerActionKey(session, configHash)"
                    :short-hash="shortTriggerHash"
                    :story-target="storyTargetFor(session)"
                    :trigger-templates="availableTriggerTemplates"
                    @close-session="closeSession(session)"
                    @mark-unread="markSessionUnread(session)"
                    @open-app="openSessionApp(session)"
                    @open-terminal="openSessionTerminal(session)"
                    @rename-session="renameSessionTarget = session"
                    @fork-session="forkSession(session, $event)"
                    @story-assigned="onStoryAssigned"
                    @story-assign-failed="onStoryAssignFailed"
                    @toggle-trigger="toggleTrigger(session, $event)"
                  />
                    </ContextMenu>
                    </div>
                    </TransitionGroup>
                  </div>
                </div>
              </Transition>
            </section>
            <div v-if="!sortedSessions.length" class="session-ai-empty session-ai-filter-empty" role="status">
              <span class="session-ai-empty-icon" aria-hidden="true">
                <SearchX v-if="visibleAiSessions.length" :size="19" />
                <MessageSquarePlus v-else :size="19" />
              </span>
              <strong>{{ visibleAiSessions.length ? t("sessions.panel.noMatching") : t("sessions.panel.noConversations") }}</strong>
              <span>{{ visibleAiSessions.length ? t("sessions.panel.tryFilter") : t("sessions.panel.startHint") }}</span>
            </div>
          </div>
          <div v-else class="session-ai-history-list" aria-live="polite">
            <div v-if="historyLoading" class="session-ai-history-state">
              <LoaderCircle class="session-ai-spin" :size="16" />
              <span>{{ t("sessions.panel.loadingHistory") }}</span>
            </div>
            <div v-else-if="historyError" class="session-ai-history-state session-ai-history-error" role="alert">
              <span>{{ historyError }}</span>
              <Button variant="ghost" size="sm" @click="loadHistory">{{ t("sessions.panel.retry") }}</Button>
            </div>
            <p v-else-if="!historyItems.length" class="session-ai-history-state">{{ t("sessions.panel.noHistory") }}</p>
            <template v-else>
              <section v-for="group in displayedHistoryGroups" :key="group.key" class="session-ai-path-group session-ai-history-group">
                <AiSessionPathContextMenu
                  v-if="groupSessionsByPath"
                  :can-copy="group.kind === 'path'"
                  :can-open="group.kind === 'path' && canOpenPathGroupFolder"
                  :can-open-builtin="canOpenPathGroupInFileManager(group)"
                  :can-rename="canRenamePathGroup(group)"
                  @copy="copyPathGroupPath(group)"
                  @open="openPathGroupFolder(group)"
                  @open-builtin="openPathGroupInFileManager(group)"
                  @rename="openPathGroupRename(group)"
                >
                  <div class="session-ai-path-group-head">
                    <button
                      type="button"
                      class="session-ai-path-group-toggle"
                      :aria-expanded="!collapsedHistoryPathGroups[group.key]"
                      @click="toggleHistoryPathGroup(group.key)"
                    >
                      <Folder v-if="collapsedHistoryPathGroups[group.key]" class="session-ai-path-group-icon" :size="15" />
                      <FolderOpen v-else class="session-ai-path-group-icon" :size="15" />
                      <span class="session-ai-path-group-text">
                        <TooltipProvider v-if="group.kind === 'path'" :delay-duration="120">
                          <Tooltip>
                            <TooltipTrigger as-child>
                              <span class="session-ai-path-group-title">{{ group.label }}</span>
                            </TooltipTrigger>
                            <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ group.path }}</TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                        <span v-else class="session-ai-path-group-title">{{ group.label }}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      class="session-ai-path-group-add"
                      :aria-label="`${t('sessions.panel.newSession')} · ${group.label}`"
                      :title="t('sessions.panel.newSession')"
                      @click="openNewSessionForGroup(group)"
                    >
                      <Plus :size="15" />
                    </button>
                  </div>
                </AiSessionPathContextMenu>
                <Transition name="session-ai-path-group-collapse">
                  <div
                    v-if="!groupSessionsByPath || !collapsedHistoryPathGroups[group.key]"
                    class="session-ai-path-group-collapse"
                    :class="{ 'is-grouped': groupSessionsByPath }"
                  >
                    <div class="session-ai-path-group-collapse-content">
                      <TransitionGroup name="session-ai-tree" tag="div" class="session-ai-tree-list">
                      <article
                    v-for="{ item, depth, hasChildren } in group.items"
                    :key="item.id"
                    class="session-ai-history-row session-ai-tree-animated-row"
                    :style="sessionTreeStyle(depth)"
                    :data-selected="selectedHistoryId === item.id"
                  >
                    <div
                      class="session-ai-history-select"
                      role="button"
                      tabindex="0"
                      @click="selectHistoryItem(item)"
                      @keydown.enter.prevent="selectHistoryItem(item)"
                      @keydown.space.prevent="selectHistoryItem(item)"
                    >
                      <span class="session-ai-tree-leading">
                        <MessageSquare class="session-ai-tree-semantic-icon" :size="14" />
                        <button
                          v-if="hasChildren"
                          type="button"
                          class="session-ai-tree-disclosure"
                          :aria-expanded="expandedHistorySessionIds.has(item.id) || forcedExpandedHistorySessionIds.has(item.id)"
                          :aria-label="sessionDisclosureLabel(expandedHistorySessionIds.has(item.id) || forcedExpandedHistorySessionIds.has(item.id))"
                          @click.stop="toggleHistorySessionExpanded(item.id)"
                          @keydown.stop
                        >
                          <ChevronRight
                            class="session-ai-tree-chevron"
                            :class="{ expanded: expandedHistorySessionIds.has(item.id) || forcedExpandedHistorySessionIds.has(item.id) }"
                            :size="14"
                          />
                        </button>
                      </span>
                      <div class="session-ai-history-content">
                        <div class="session-ai-history-row-head">
                          <strong>{{ agentDisplayName(item.agent) }}</strong>
                          <time :datetime="item.lastActiveAt">{{ relativeHistoryTime(item.lastActiveAt) }}</time>
                          <AiSessionMarks :pinned="item.pinned === true" :tags="item.colorTags" />
                        </div>
                        <p>{{ historyItemTitle(item) }}</p>
                        <small :title="item.cwd">{{ item.cwd }}</small>
                      </div>
                    </div>
                      </article>
                      </TransitionGroup>
                    </div>
                  </div>
                </Transition>
              </section>
            </template>
          </div>
        </ScrollArea>
        <Button v-if="!historyMode" variant="ghost" class="session-ai-history-entry" @click="enterHistoryMode">
          <History :size="15" />
          <span>{{ t("sessions.panel.viewHistory") }}</span>
          <ChevronRight :size="14" />
        </Button>
        </aside>
        <button
          v-if="sessionListCompact"
          type="button"
          class="session-ai-drawer-resize-handle"
          :aria-label="t('sessions.panel.resizeList')"
          :title="t('sessions.panel.resizeList')"
          @pointerdown="startSidebarResize"
        />
      </component>
      <button
        v-if="!dockList && !creationOnly && !detailOnly && !sessionListCollapsed && !sessionListCompact"
        type="button"
        class="session-ai-sidebar-resize-handle"
        :aria-label="t('sessions.panel.resizeList')"
        :title="t('sessions.panel.resizeList')"
        @pointerdown="startSidebarResize"
      />
      <TooltipProvider v-if="!dockList && !creationOnly && !detailOnly && !aiSessionListController" :delay-duration="120">
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              variant="outline"
              size="icon"
              class="session-ai-mobile-list-button"
              :data-open="sessionListOverlayOpen ? 'true' : undefined"
              :aria-label="t('sessions.panel.sessionList')"
              @click="sessionListOverlayOpen = true"
            >
              <PanelLeftOpen :size="16" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right" :side-offset="6">{{ t("sessions.panel.sessionList") }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <Button v-if="dockHistoryDetail" variant="ghost" size="sm" class="justify-self-start" @click="selectedHistoryId = ''">
        <ArrowLeft :size="15" />{{ t("sessions.panel.history") }}
      </Button>
      <section v-if="historyMode && (!dockList || dockHistoryDetail)" ref="detailEl" class="session-ai-detail session-ai-history-detail" @click.capture="aiSessionListController?.dismiss()">
        <ScrollArea class="session-ai-detail-scroll">
          <div v-if="!selectedHistoryId" class="session-ai-history-detail-state">
            <History :size="20" />
            <strong>{{ t("sessions.panel.selectHistory") }}</strong>
          </div>
          <div v-else-if="historyDetailLoading" class="session-ai-history-detail-state">
            <LoaderCircle class="session-ai-spin" :size="18" />
            <span>{{ t("sessions.panel.loadingHistoryDetail") }}</span>
          </div>
          <div v-else-if="historyDetailError" class="session-ai-history-detail-state session-ai-history-error" role="alert">
            <span>{{ historyDetailError }}</span>
            <Button v-if="selectedHistoryItem" variant="ghost" size="sm" @click="selectHistoryItem(selectedHistoryItem)">{{ t("sessions.panel.retry") }}</Button>
          </div>
          <section v-else-if="historyDetail" class="session-ai-detail-content">
            <div v-if="!detailOnly && historyCanResume" class="session-ai-detail-fixed-actions session-ai-detail-head-actions">
              <button
                type="button"
                class="session-ai-history-continue"
                :disabled="resumingHistoryId === historyDetail.item.id"
                :aria-busy="resumingHistoryId === historyDetail.item.id"
                @click="continueHistoryConversation"
              >
                <LoaderCircle
                  v-if="resumingHistoryId === historyDetail.item.id"
                  class="session-ai-spin"
                  :size="14"
                  aria-hidden="true"
                />
                <span>{{ resumingHistoryId === historyDetail.item.id ? t("sessions.actions.forking") : t("sessions.panel.continue") }}</span>
              </button>
            </div>
            <header>
              <div>
                <span>{{ agentDisplayName(historyDetail.item.agent) }}</span>
                <strong>{{ historyItemTitle(historyDetail.item) }}</strong>
              </div>
            </header>
            <div v-if="!historyDetail.turns.length" class="session-ai-history-detail-state">
              <span>{{ t("sessions.panel.noHistoryDetail") }}</span>
            </div>
            <AiSessionTimelineView
              v-else
              :instance-id="instance.id"
              :initial-turn-id="historyInitialTurnId"
              :conversation-session-id="historyDetail.item.id"
              file-links
              :stored-turns="historyDetail.turns"
              :reference-action="resourceMentionReferenceAction"
              @open-file="openMarkdownFile(historyDetail.item, $event)"
              @sticky-user-message-change="timelineStickyUserMessage = $event"
            />
          </section>
        </ScrollArea>
        <article
          v-if="historyDetail && timelineStickyUserMessage"
          class="session-ai-timeline-sticky-prompt"
          aria-hidden="true"
        >
          <MarkdownContent :content="timelineStickyUserMessage.text" :code-tools="markdownCodeTools" />
        </article>
        <template v-if="historyDetail && historyCanResume">
          <div class="session-ai-compose-gradient" aria-hidden="true" />
          <AiSessionComposer
            ref="composerEl"
            v-model="historyMessageDraft"
            v-model:attachments="historyMessageAttachments"
            class="session-ai-compose session-ai-history-composer"
            :busy="resumingHistoryId === historyDetail.item.id"
            :can-interrupt="false"
            :provider="historyDetail.item.agent"
            :permission-modes="providerPermissionModes(historyDetail.item.agent)"
            :model-groups="historyModelGroups"
            :builtin-model-groups="historyBuiltinModelGroup ? [historyBuiltinModelGroup] : []"
            :builtin-provider-supported="builtinProviderSupported(historyDetail.item.agent)"
            :builtin-provider-state="codexSubscriptionState"
            :codex-subscription="codexSubscription"
            :model-selection="historyModelDisplay"
            :model-selection-enabled="historyModelSelectionEnabled"
            :reasoning-effort="historyReasoningEffort"
            :reasoning-effort-enabled="historyReasoningEffortEnabled"
            :permission-key="historyAiSessionPermissionKey(instance.id, historyDetail.item.id)"
            :default-permission-mode="instance.config.defaultCodexPermissionMode"
            :max-file-attachment-bytes="instance.config.aiSessionMaxFileAttachmentBytes"
            :mention-open-path="(path) => openMarkdownFile(historyDetail.item, path)"
            :mention-reference-action="resourceMentionReferenceAction"
            :placeholder="t('sessions.panel.continueConversation')"
            @run="sendHistoryMessage"
            @select-model="historyModelSelection = $event"
            @select-reasoning-effort="historyReasoningEffort = $event"
            @open-model-settings="emit('openSettings', instance.id, 'models')"
            @open-subscription-settings="emit('openSettings', instance.id, 'subscriptions')"
          />
        </template>
      </section>
      <section v-else-if="showNewSession" class="session-ai-detail session-ai-new-detail" @click.capture="aiSessionListController?.dismiss()">
        <div class="session-ai-new-start">
          <div
            v-if="!creationEmbedded"
            ref="newSessionHeroEl"
            class="session-ai-new-hero"
            :class="{ 'is-resizing': newSessionHeroResizing }"
          >
            <Transition name="session-ai-new-hero">
              <div v-if="newSessionHeroMode === 'assistant'" key="assistant" class="session-ai-new-hero-item">
                <slot name="new-session-portrait" />
              </div>
              <h1 v-else key="title" class="session-ai-new-hero-item session-ai-new-title">{{ t("sessions.panel.startIdea") }}</h1>
            </Transition>
          </div>
          <div v-if="!aiSessionLaunchableApps.length" class="session-ai-new-dialog session-ai-new-dialog-empty" role="status">
            <strong>{{ t("sessions.panel.noAgentsTitle") }}</strong>
            <span>{{ t("sessions.panel.noAgentsDescription") }}</span>
            <DropdownMenu v-if="creationInstances && creationInstances.length > 1">
              <DropdownMenuTrigger as-child>
                <Button type="button" variant="outline" size="sm"><Server :size="14" />{{ instance.name }}<ChevronDown :size="13" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent class="session-ai-project-menu" align="center" :side-offset="8">
                <DropdownMenuItem v-for="candidate in creationInstances" :key="candidate.id" class="session-ai-project-item" :disabled="creationInstanceDisabled?.(candidate)" @select="emit('update:creationInstance', candidate.id)">
                  <Server /><span>{{ candidate.name }}</span><Check v-if="candidate.id === instance.id" />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button type="button" variant="outline" size="sm" @click="emit('openSettings', instance.id, 'apps')">
              <Boxes :size="14" />{{ t("sessions.panel.openAppManagement") }}
            </Button>
          </div>
          <div v-else class="session-ai-new-dialog" role="group" :aria-label="t('sessions.panel.newSession')">
            <div
              v-show="!creationDock || creationDock.expanded"
              v-horizontal-overflow
              class="session-ai-new-pills"
              @scroll="updateHorizontalOverflowFromEvent"
              @wheel="scrollHorizontalOverflow"
            >
              <DropdownMenu v-if="creationInstances && creationInstances.length > 1">
                <DropdownMenuTrigger as-child>
                  <button type="button" class="session-ai-project-pill session-ai-instance-pill" :disabled="newSessionComposerBusy" :title="instance.name">
                    <Server :size="14" />
                    <strong>{{ instance.name }}</strong>
                    <ChevronDown :size="13" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="session-ai-project-menu" align="start" :side-offset="8">
                  <DropdownMenuItem v-for="candidate in creationInstances" :key="candidate.id" class="session-ai-project-item" :disabled="creationInstanceDisabled?.(candidate)" @select="emit('update:creationInstance', candidate.id)">
                    <Server />
                    <span class="session-ai-project-folder-copy">
                      <strong>{{ candidate.name }}</strong>
                      <small>{{ instanceStatusLabel(candidate.status) }}</small>
                    </span>
                    <Check v-if="candidate.id === instance.id" />
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <span v-else-if="creationInstances && creationInstances.length === 1" class="session-ai-project-pill session-ai-instance-pill session-ai-instance-pill--static" :title="instance.name">
                <Server :size="14" />
                <strong>{{ instance.name }}</strong>
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <button type="button" class="session-ai-project-pill" :disabled="newSessionComposerBusy || creationWorkspaceLocked">
                    <Folder :size="14" />
                    <strong>{{ newSessionProjectLabel }}</strong>
                    <ChevronDown :size="13" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  class="session-ai-project-menu session-ai-project-picker-menu"
                  align="start"
                  :collision-padding="12"
                  :side-offset="8"
                  @open-auto-focus="focusNewSessionFolderSearch"
                >
                  <input
                    ref="newSessionFolderSearchEl"
                    v-model="newSessionFolderQuery"
                    class="session-ai-project-search"
                    :placeholder="t('sessions.panel.searchProjects')"
                    :aria-label="t('sessions.panel.searchProjects')"
                  />
                  <ScrollArea type="auto" :horizontal="false" class="session-ai-project-list">
                    <template v-for="(group, index) in newSessionFolderGroups" :key="group.id">
                      <DropdownMenuSeparator v-if="index > 0" />
                      <DropdownMenuItem v-for="folder in group.folders" :key="folder.id" class="session-ai-project-item session-ai-project-folder-item" @select="newSessionFolderId = folder.id">
                        <Sparkles v-if="folder.origin === 'builtin'" />
                        <Folder v-else />
                        <span class="session-ai-project-folder-copy">
                          <strong>{{ nodeLocalFolderDisplayName(folder, locale) }}</strong>
                          <small>{{ folder.path }}</small>
                        </span>
                        <Check v-if="newSessionFolderId === folder.id" />
                      </DropdownMenuItem>
                    </template>
                    <p v-if="!newSessionFolderGroups.length" class="session-ai-project-empty">{{ t("sessions.panel.noProjects") }}</p>
                  </ScrollArea>
                  <template v-if="instanceCwdFolderAccess(instance) !== 'none'">
                    <DropdownMenuSeparator />
                    <DropdownMenuItem class="session-ai-project-item" @select="openNewProject"><Plus /><span>{{ t("sessions.panel.newProject") }}</span></DropdownMenuItem>
                  </template>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu v-if="newSessionWorkspace?.availability === 'available' && newSessionWorkspace.branches.length && !creationWorkspaceLocked">
                <DropdownMenuTrigger as-child>
                  <button type="button" class="session-ai-project-pill" :disabled="newSessionComposerBusy">
                    <GitBranch :size="14" />
                    <strong>{{ newSessionWorkspaceMode === "worktree"
                      ? t("sessions.panel.worktreeMode")
                      : t(creationMode === "preset" ? "sessions.panel.currentBranchMode" : "sessions.panel.currentFolderMode") }}</strong>
                    <ChevronDown :size="13" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="session-ai-project-menu" align="start" :side-offset="8">
                  <DropdownMenuItem class="session-ai-project-item" @select="selectNewSessionWorkspaceMode('current-folder')">
                    <Folder /><span>{{ t(creationMode === "preset" ? "sessions.panel.currentBranchMode" : "sessions.panel.currentFolderMode") }}</span><Check v-if="newSessionWorkspaceMode === 'current-folder'" />
                  </DropdownMenuItem>
                  <DropdownMenuItem class="session-ai-project-item" :disabled="!canSelectNewSessionWorktreeMode" @select="selectNewSessionWorkspaceMode('worktree')">
                    <GitBranch /><span>{{ t("sessions.panel.worktreeMode") }}</span><Check v-if="newSessionWorkspaceMode === 'worktree'" />
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu v-if="showNewSessionWorkspaceTarget && !creationWorkspaceLocked" @update:open="refreshNewSessionWorkspaceOnOpen">
                <DropdownMenuTrigger as-child>
                  <button type="button" class="session-ai-project-pill" :disabled="newSessionComposerBusy">
                    <LoaderCircle v-if="switchingNewSessionBranch" class="session-ai-loading-spin" :size="14" />
                    <Boxes v-else-if="usesExistingWorktreePicker" :size="14" />
                    <GitBranch v-else :size="14" />
                    <strong>{{ newSessionWorkspaceTargetLabel }}</strong>
                    <ChevronDown :size="13" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="session-ai-project-menu session-ai-project-picker-menu session-ai-project-picker-menu--scroll-only" align="start" :collision-padding="12" :side-offset="8">
                  <template v-if="usesExistingWorktreePicker">
                    <input v-model="newSessionWorktreeQuery" class="session-ai-project-search" :placeholder="t('sessions.panel.searchWorktrees')" :aria-label="t('sessions.panel.searchWorktrees')" />
                    <ScrollArea type="auto" :horizontal="false" class="session-ai-project-list">
                      <DropdownMenuItem v-for="worktree in filteredNewSessionWorktrees" :key="worktree.id" class="session-ai-project-item" :disabled="!worktree.canCreateAiSession" @select="selectNewSessionWorktree(worktree)">
                        <Boxes />
                        <span :title="newSessionWorktreeLabel(worktree)">{{ newSessionWorktreeLabel(worktree) }}</span>
                        <small>{{ newSessionWorktreeMeta(worktree) }}</small>
                        <Check v-if="newSessionWorktreeId === worktree.id" />
                      </DropdownMenuItem>
                      <p v-if="!filteredNewSessionWorktrees.length" class="session-ai-project-empty">{{ t("sessions.panel.noWorktrees") }}</p>
                    </ScrollArea>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem class="session-ai-project-item" @select="openNewSessionWorktreeDialog">
                      <Plus /><span>{{ t("sessions.panel.newWorktree") }}</span>
                    </DropdownMenuItem>
                  </template>
                  <template v-else>
                    <input v-model="newSessionBranchQuery" class="session-ai-project-search" :placeholder="t('sessions.panel.searchBranches')" :aria-label="t('sessions.panel.searchBranches')" />
                    <ScrollArea type="auto" :horizontal="false" class="session-ai-project-list">
                      <DropdownMenuItem
                        v-for="node in visibleNewSessionBranches"
                        :key="node.id"
                        class="session-ai-project-item session-ai-branch-tree-item"
                        :class="{ 'is-folder': node.kind === 'folder' }"
                        :disabled="node.kind === 'branch' && !newSessionBranchSelectable(node.branch)"
                        :style="newSessionBranchTreeLayout(node.depth)"
                        @select="node.kind === 'folder' ? toggleNewSessionBranchFolder($event, node.id) : selectNewSessionBranch(node.branch)"
                      >
                        <template v-if="node.kind === 'folder'">
                          <i class="session-ai-branch-tree-toggle" aria-hidden="true"><ChevronRight :class="{ expanded: node.expanded }" :size="9" /></i>
                          <FolderOpen v-if="node.expanded" /><Folder v-else /><span>{{ node.label }}</span><small>{{ node.count }}</small>
                        </template>
                        <template v-else>
                          <i class="session-ai-branch-tree-toggle" aria-hidden="true" />
                          <GitBranch /><span :title="node.branch.name">{{ node.label }}</span><small v-if="newSessionBranchDetached(node.branch)">{{ t("sessions.panel.detached") }}</small><Check v-if="newSessionBranch === node.branch.name" />
                        </template>
                      </DropdownMenuItem>
                    </ScrollArea>
                  </template>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <button type="button" class="session-ai-app-pill" :disabled="launchingNewSession">
                    <AiAgentIcon :agent="agentIcon(newSessionApp)" :size="14" />
                    <strong>{{ agentDisplayName(newSessionApp) }}</strong>
                    <ChevronDown :size="13" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="session-ai-project-menu" align="start" :side-offset="8">
                  <DropdownMenuItem v-for="app in aiSessionLaunchableApps" :key="app.id" class="session-ai-project-item" @select="chooseNewSessionApp(app.id)">
                    <AiAgentIcon :agent="agentIcon(app.id)" :size="14" />
                    <span>{{ app.label }}</span><Check v-if="newSessionApp === app.id" />
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem class="session-ai-project-item" @select="emit('openSettings', instance.id, 'apps')">
                    <Boxes aria-hidden="true" />
                    <span>{{ t("sessions.panel.manageApps") }}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <AiSessionComposer
              ref="newSessionComposerEl"
              v-model="newSessionDraft"
              v-model:attachments="newSessionAttachments"
              v-model:mention-bindings="newSessionMentionBindings"
              :floating="Boolean(creationDock)"
              :automatic-mention-id="creationMention?.automaticId.value"
              class="session-ai-compose session-ai-new-composer"
              :class="{ 'is-loading': creationComposerBusy }"
              :aria-busy="creationComposerBusy"
              :busy="creationComposerBusy"
              :disabled="creationSubmitDisabled || !newSessionFolder || (newSessionWorkspaceLoading && !newSessionWorkspace)"
              :can-interrupt="false"
              :attachments-disabled="creationMode === 'preset'"
              :submit-hidden="creationMode === 'preset'"
              :provider="newSessionApp"
              :permission-modes="providerPermissionModes(newSessionApp)"
              :model-groups="newSessionModelGroups"
              :builtin-model-groups="newSessionBuiltinModelGroup ? [newSessionBuiltinModelGroup] : []"
              :builtin-provider-supported="builtinProviderSupported(newSessionApp)"
              :builtin-provider-state="codexSubscriptionState"
              :codex-subscription="codexSubscription"
              :model-selection="newSessionModelSelection"
              :reasoning-effort="newSessionReasoningEffort"
              :reasoning-effort-enabled="newSessionReasoningEffortCapability.selectAtCreate"
              :permission-mode="newSessionPermissionMode"
              :default-permission-mode="instance.config.defaultCodexPermissionMode"
              :max-file-attachment-bytes="instance.config.aiSessionMaxFileAttachmentBytes"
              :mention-context="newSessionMentionContext"
              :mention-trigger="mentionTrigger"
              :mention-reference-action="resourceMentionReferenceAction"
              :command-trigger="commandTrigger"
              :placeholder="t('sessions.panel.promptPlaceholder')"
              @update:permission-mode="updateNewSessionPermissionMode"
              @select-model="selectNewSessionModel"
              @open-model-settings="emit('openSettings', instance.id, 'models')"
              @open-subscription-settings="emit('openSettings', instance.id, 'subscriptions')"
              @select-reasoning-effort="selectNewSessionReasoningEffort"
              @run="createNewSession"
            >
              <template v-if="creationDock && !creationDock.expanded" #before-actions>
                <slot name="dock-controls" />
              </template>
              <template v-if="creationDock && !creationDock.expanded" #options>
                <DropdownMenuItem @select="creationDock.expand()">
                  <Folder />{{ t('sessions.panel.chooseProject') }} · {{ agentDisplayName(newSessionApp) }}
                </DropdownMenuItem>
              </template>
            </AiSessionComposer>
          </div>
        </div>
      </section>
      <section
        v-else-if="selectedSession"
        ref="detailEl"
        class="session-ai-detail"
        :class="{ 'is-scrolled': detailScrolled }"
        :data-conversation-width="conversationWidth"
        @click.capture="aiSessionListController?.dismiss()"
        @wheel.capture="handleCompactTurnWheel"
      >
        <ScrollArea class="session-ai-detail-scroll">
          <section class="session-ai-detail-content" :class="{ 'is-following-latest': isFollowingLatest && !isSmoothFollowingLatest }">
          <div ref="detailActionsEl" class="session-ai-detail-fixed-actions session-ai-detail-head-actions">
            <AiSessionTurnNavigator
              v-if="effectiveTimelineViewMode === 'compact'"
              :count="promptCount(selectedSession)"
              :index="promptIndexFor(selectedSession)"
              :items="turnNavigatorItems(selectedSession)"
              :aria-label="t('sessions.composer.navigation')"
              :latest-label="t('sessions.panel.backLatestTurn')"
              :previous-label="t('sessions.actions.previousMessage', { agent: selectedSession.agent })"
              :next-label="t('sessions.actions.nextMessage', { agent: selectedSession.agent })"
              stable-latest
              @open="loadAllSelectedSessionTurns"
              @select="setPromptIndex(selectedSession, $event)"
              @latest="backToLatestPrompt(selectedSession)"
              @previous="previousPrompt(selectedSession)"
              @next="nextPrompt(selectedSession)"
            />
            <template v-if="!detailHeadActionsInMenu">
              <RepositoryEnvironment
                :ai-agent="repositoryAiAgent"
                :connection-status="instance.connectionStatus"
                :cwd-folder-id="selectedSession.cwdFolderId"
                :instance-id="instance.id"
                :session-id="selectedSession.id"
                session-kind="ai-session"
                trigger-appearance="detail"
                @open-workspace="emit('openRepositoryWorkspace', $event)"
              />
              <TooltipProvider :delay-duration="120">
                <Tooltip>
                  <TooltipTrigger as-child>
                    <button type="button" :title="t('sessions.detail.sessionDetails')" :aria-label="t('sessions.detail.sessionDetails')">
                      <CircleHelp :size="15" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent class="session-ai-info-tooltip" align="end" side="bottom" :side-offset="8">
                    <dl>
                      <div><dt>{{ t("sessions.detail.workspace") }}</dt><dd>{{ selectedSession.cwd || t("sessions.detail.unknown") }}</dd></div>
                      <div><dt>{{ t("sessions.detail.session") }}</dt><dd>{{ selectedSession.providerSessionId || selectedSession.id }}</dd></div>
                      <div><dt>{{ t("sessions.detail.appBinding") }}</dt><dd>{{ selectedSession.appSessionId || t("sessions.detail.notBound") }}</dd></div>
                      <div v-if="selectedSession.lineage?.kind === 'fork'"><dt>{{ t("sessions.detail.forkedFrom") }}</dt><dd>{{ parentSessionLabel(selectedSession) }}</dd></div>
                    </dl>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </template>
            <DropdownMenu :modal="false">
              <DropdownMenuTrigger as-child>
                <button type="button" :aria-label="t('sessions.actions.more')">
                  <MoreHorizontal :size="16" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent class="session-ai-detail-actions-menu" align="end" :side-offset="8" @interact-outside="keepCompactActionsMenuOpenForRepository">
                <template v-if="supportsAiSessionTimeline">
                  <ToggleGroup
                    class="session-ai-detail-actions-view-mode"
                    type="single"
                    :model-value="effectiveTimelineViewMode"
                    :aria-label="t('sessions.timeline.viewMode')"
                    @update:model-value="setTimelineViewMode"
                  >
                    <ToggleGroupItem value="compact" size="sm">{{ t("sessions.timeline.compact") }}</ToggleGroupItem>
                    <ToggleGroupItem value="full" size="sm">{{ t("sessions.timeline.full") }}</ToggleGroupItem>
                  </ToggleGroup>
                  <DropdownMenuSeparator />
                </template>
                <TooltipProvider :delay-duration="120">
                  <ToggleGroup
                    class="session-ai-detail-actions-width-mode"
                    type="single"
                    :model-value="conversationWidth"
                    :aria-label="t('sessions.detail.conversationWidth.label')"
                    @update:model-value="setConversationWidth"
                  >
                    <Tooltip>
                      <TooltipTrigger as-child>
                        <ToggleGroupItem
                          value="full"
                          size="sm"
                          :data-selected="conversationWidth === 'full' ? 'true' : undefined"
                          :aria-label="t('sessions.detail.conversationWidth.full')"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3" y="5" width="18" height="14" rx="2" />
                            <path d="M7 12h10" />
                          </svg>
                        </ToggleGroupItem>
                      </TooltipTrigger>
                      <TooltipContent side="top" :side-offset="8">{{ t("sessions.detail.conversationWidth.full") }}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger as-child>
                        <ToggleGroupItem
                          value="bounded"
                          size="sm"
                          :data-selected="conversationWidth === 'bounded' ? 'true' : undefined"
                          :aria-label="t('sessions.detail.conversationWidth.bounded')"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M2.5 5v14M21.5 5v14" />
                            <rect x="7" y="7" width="10" height="10" rx="1.5" />
                          </svg>
                        </ToggleGroupItem>
                      </TooltipTrigger>
                      <TooltipContent side="top" :side-offset="8">{{ t("sessions.detail.conversationWidth.bounded") }}</TooltipContent>
                    </Tooltip>
                  </ToggleGroup>
                </TooltipProvider>
                <DropdownMenuSeparator />
                <RepositoryEnvironment
                  v-if="detailHeadActionsInMenu"
                  :ai-agent="repositoryAiAgent"
                  :connection-status="instance.connectionStatus"
                  :cwd-folder-id="selectedSession.cwdFolderId"
                  :instance-id="instance.id"
                  :session-id="selectedSession.id"
                  session-kind="ai-session"
                  trigger-appearance="menu"
                  @open-workspace="emit('openRepositoryWorkspace', $event)"
                />
                <DropdownMenuSub v-if="detailHeadActionsInMenu">
                  <DropdownMenuSubTrigger class="session-ai-detail-actions-menu-item">
                    <CircleHelp />
                    <span>{{ t("sessions.detail.sessionDetails") }}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent class="session-ai-detail-info-menu">
                    <dl>
                      <div><dt>{{ t("sessions.detail.workspace") }}</dt><dd>{{ selectedSession.cwd || t("sessions.detail.unknown") }}</dd></div>
                      <div><dt>{{ t("sessions.detail.session") }}</dt><dd>{{ selectedSession.providerSessionId || selectedSession.id }}</dd></div>
                      <div><dt>{{ t("sessions.detail.appBinding") }}</dt><dd>{{ selectedSession.appSessionId || t("sessions.detail.notBound") }}</dd></div>
                      <div v-if="selectedSession.lineage?.kind === 'fork'"><dt>{{ t("sessions.detail.forkedFrom") }}</dt><dd>{{ parentSessionLabel(selectedSession) }}</dd></div>
                    </dl>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem
                  v-if="aiSessionAppTab(instance, selectedSession) || selectedSession.actions?.openApp"
                  class="session-ai-detail-actions-menu-item"
                  :disabled="openingAiSessionId === selectedSession.id"
                  @select="openSessionApp(selectedSession)"
                >
                  <ExternalLink />
                  <span>{{ t("sessions.actions.openApp") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="remoteDesktopAvailableForInstance"
                  class="session-ai-detail-actions-menu-item"
                  @select="openSelectedSessionRemoteDesktop"
                >
                  <Monitor />
                  <span>{{ t("instances.remoteDesktop.open") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="terminalLaunchAppId"
                  class="session-ai-detail-actions-menu-item"
                  :disabled="launchingApp"
                  @select="openSessionTerminal(selectedSession)"
                >
                  <SquareTerminal />
                  <span>{{ t("sessions.actions.openTerminal") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="selectedSession.actions?.rename === true"
                  class="session-ai-detail-actions-menu-item"
                  @select="renameSessionTarget = selectedSession"
                >
                  <Pencil />
                  <span>{{ t("sessions.actions.rename") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="!isAiSessionSideChat(selectedSession) && !selectedSession.unread"
                  class="session-ai-detail-actions-menu-item"
                  :disabled="markingUnreadSessionId === selectedSession.id"
                  @select="markSessionUnread(selectedSession)"
                >
                  <Mail />
                  <span>{{ t("sessions.actions.markUnread") }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  v-if="selectedForkTurn"
                  class="session-ai-detail-actions-menu-item"
                  :disabled="isForking(instance.id, selectedSession.id)"
                  @select="forkSession(selectedSession, 'current', selectedForkTurn.id)"
                >
                  <Split />
                  <span>{{ t("sessions.actions.continueFromTurn") }}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem class="session-ai-detail-actions-menu-item danger" :disabled="stoppingAppSessionId === selectedSession.id" @select="closeSession(selectedSession)">
                  <Square />
                  <span>{{ t("sessions.actions.closeSession") }}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <ThctlInstanceConnectionsPopover
              :capabilities="instance.capabilities"
              :instance-id="instance.id"
              :instance-name="instance.name"
            />
          </div>
          <header ref="detailHeaderEl">
            <TooltipProvider :delay-duration="120">
              <div class="session-ai-detail-context">
                  <AiSessionPathContextMenu
                    :can-copy="canCopySelectedSessionFolderPath"
                    :can-open="canOpenSelectedSessionFolder"
                    :can-open-builtin="canOpenSelectedSessionFolderInFileManager"
                    :can-rename="false"
                    @copy="copySelectedSessionFolderPath"
                    @open="openSelectedSessionFolder"
                    @open-builtin="openSelectedSessionFolderInFileManager"
                  >
                    <button v-if="selectedSessionFolderMenuEnabled" type="button" class="session-ai-detail-folder" aria-haspopup="menu" @click="openContextMenuOnClick">
                      <Tooltip>
                        <TooltipTrigger as-child>
                          <span class="session-ai-detail-context-item">
                            <Folder :size="14" aria-hidden="true" />
                            <span>{{ selectedSessionFolderName }}</span>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ selectedSessionFolderPath }}</TooltipContent>
                      </Tooltip>
                    </button>
                    <span v-else class="session-ai-detail-context-path">
                      <Tooltip>
                        <TooltipTrigger as-child>
                          <span class="session-ai-detail-context-item">
                            <Folder :size="14" aria-hidden="true" />
                            <span>{{ selectedSessionFolderName }}</span>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ selectedSessionFolderPath }}</TooltipContent>
                      </Tooltip>
                    </span>
                  </AiSessionPathContextMenu>
                  <span class="session-ai-detail-context-separator" aria-hidden="true">·</span>
                  <ContextMenu>
                    <ContextMenuTrigger as-child :disabled="!instanceActionMenu">
                      <button v-if="instanceActionMenu" type="button" class="session-ai-detail-context-item session-ai-detail-instance" aria-haspopup="menu" @click="openContextMenuOnClick">
                        <Tooltip>
                          <TooltipTrigger as-child>
                            <span class="session-ai-detail-context-item">
                              <InstanceRuntimeIcon :runtime-type="instance.runtime?.type" />
                              <span>{{ selectedSessionInstanceName }}</span>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ selectedSessionNodeName }}</TooltipContent>
                        </Tooltip>
                      </button>
                      <span v-else class="session-ai-detail-context-item">
                        <Tooltip>
                          <TooltipTrigger as-child>
                            <span class="session-ai-detail-context-item">
                              <InstanceRuntimeIcon :runtime-type="instance.runtime?.type" />
                              <span>{{ selectedSessionInstanceName }}</span>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ selectedSessionNodeName }}</TooltipContent>
                        </Tooltip>
                      </span>
                    </ContextMenuTrigger>
                    <InstanceActionMenuContent v-if="instanceActionMenu" v-bind="instanceActionMenu" @command="emit('instanceContextMenuCommand', $event)" />
                  </ContextMenu>
                  <template v-if="selectedSessionAgentIcon">
                    <span class="session-ai-detail-context-separator" aria-hidden="true">·</span>
                    <Tooltip>
                      <TooltipTrigger as-child>
                        <span class="session-ai-detail-agent" :aria-label="agentDisplayName(selectedSession.agent)">
                          <AiAgentIcon :agent="selectedSessionAgentIcon" :size="14" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="top" :side-offset="8">{{ agentDisplayName(selectedSession.agent) }}</TooltipContent>
                    </Tooltip>
                  </template>
                  <span class="session-ai-detail-context-separator" aria-hidden="true">·</span>
                  <span>{{ aiSessionStatusLabel(selectedSession, t) }}</span>
              </div>
            </TooltipProvider>
            <AiSessionPromptTransition
              v-if="effectiveTimelineViewMode === 'compact'"
              class="session-ai-detail-prompt-stage"
              :prompt-key="displayedPromptKey"
              @transitioning-change="setDetailPromptTransitioning"
            >
              <section v-if="displayedPromptSnapshot" ref="detailPromptSectionEl" class="session-ai-detail-block session-ai-detail-block-user">
                <AiSessionCompactPrompt
                  :code-tools="markdownCodeTools"
                  :content="displayedPromptSnapshot.content"
                  :goal-objective="displayedPromptSnapshot.goalObjective"
                  :instance-id="instance.id"
                  :session-id="displayedPromptSnapshot.sessionId"
                  :timestamp="displayedPromptSnapshot.timestamp"
                  :user-messages="displayedPromptSnapshot.userMessages"
                  :open-path="selectedSession.id === displayedPromptSnapshot.sessionId ? (path) => openMarkdownFile(selectedSession, path) : undefined"
                  :reference-action="resourceMentionReferenceAction"
                  :runtime-cwd="selectedSessionRuntimePath"
                  :runtime-files-supported="supportsRuntimeFiles"
                />
              </section>
            </AiSessionPromptTransition>
          </header>
          <AiSessionConversationContent
            :class="{ 'session-ai-timeline-state': effectiveTimelineViewMode === 'full' }"
            :busy="aiSessionActionBusy"
            :can-interrupt="canInterrupt(selectedSession)"
            :can-pause-queue="canPauseAiSessionQueue"
            :can-resolve-approval="canResolveApproval(selectedSession)"
            :approval-decisions="approvalDecisions(selectedSession)"
            :instance-id="instance.id"
            :initial-turn-id="activeInitialTurnId"
            :detail-state="selectedSessionContentState"
            file-links
            :mode="effectiveTimelineViewMode"
            :prompt-count="promptCount(selectedSession)"
            :prompt-index="promptIndexFor(selectedSession)"
            :session="selectedConversationSession || selectedSession"
            :selected-turn-state="selectedTurnTimelineState"
            :turn-bodies-ready="selectedSessionTurnsReady"
            :turn-timelines="conversationTurnTimelines"
            :tool-activity-windows="conversationToolActivityWindows"
            :supports-tool-activity="supportsToolActivity"
            :runtime-path-access="desktopRuntimePathAccess(instance)"
            :runtime-files-supported="supportsRuntimeFiles"
            :reference-action="resourceMentionReferenceAction"
            activity-interactive
            @layout-will-change="beginDetailLayoutAnchor"
            @layout-committed="commitDetailLayoutAnchor"
            @retry-detail="loadSelectedSessionDetail"
            @load-turn-timeline="loadTurnTimeline"
            @load-tool-activity-window="loadToolActivityWindow"
            @edit-queued-message="editQueuedMessage(selectedSession.id, $event)"
            @open-file="openMarkdownFile(selectedSession, $event)"
            @add-to-conversation="addResponseToConversation"
            @steer-queued-message="steerQueuedMessage(selectedSession.id, $event)"
            @retry-queued-message="retryQueuedMessage(selectedSession.id, $event)"
            @remove-queued-message="removeQueuedMessage(selectedSession.id, $event)"
            @reorder-queued-messages="reorderQueuedMessages(selectedSession.id, $event)"
            @set-queue-paused="setSelectedQueuePaused(selectedSession.id, $event)"
            @resolve-approval="resolveSelectedApproval"
            @sticky-user-message-change="timelineStickyUserMessage = $event"
            @transitioning-change="setDetailConversationTransitioning"
            @content-will-reveal="applyDetailSessionStartPositionBeforeReveal"
            @continue-from-turn="forkSession(selectedSession, 'current', $event)"
            @save-as-preset="saveTurnAsPresetAction"
          />
          <AiSessionTriggerList
            v-if="showEndedSessionTriggerList"
            :triggers="selectedSessionTriggers.triggers.value"
          />
          <div
            v-if="selectedSessionRemoteDesktopLink && remoteDesktopAvailableForInstance"
            class="session-remote-desktop-card-group"
            :class="{ 'is-expanded': remoteDesktopInlineExpanded && sessionRemoteDesktopPreviewPresentation === 'expanded' }"
          >
            <SessionRemoteDesktopCard
              :expanded="remoteDesktopInlineExpanded"
              :presentation="sessionRemoteDesktopPreviewPresentation"
              :target="selectedSessionRemoteDesktopLink.target"
              @details="openSelectedSessionRemoteDesktopDetails"
              @preview="openSelectedSessionRemoteDesktopPreview"
              @remove="removeSelectedSessionRemoteDesktop"
            />
            <SessionRemoteDesktopInlinePreview
              v-if="remoteDesktopInlineExpanded && sessionRemoteDesktopPreviewPresentation === 'expanded'"
              :capabilities="instance.capabilities"
              :instance-id="instance.id"
              :session-id="selectedSession.id"
              :target="selectedSessionRemoteDesktopLink.target"
              @open-details="openSelectedSessionRemoteDesktopDetails"
              @selection-change="updateSelectedSessionRemoteDesktopTarget"
            />
          </div>
          <SessionThMiniAppWidget
            v-if="sessionThMiniAppWidget && sessionThMiniAppWidgetSessionId"
            :key="`${instance.id}:${sessionThMiniAppWidgetSessionId}:${sessionThMiniAppWidget.appId}`"
            :app-id="sessionThMiniAppWidget.appId"
            :app-revision="sessionThMiniAppWidget.appRevision"
            :ai-session="selectedSession"
            :instance-id="instance.id"
            :session-id="sessionThMiniAppWidgetSessionId"
            :switching="selectedSessionContentState === 'loading' || detailTransitioning"
            @resize="beginUserDetailLayoutChange"
            @open-tab="emit('openThMiniApp', instance.id, $event, sessionThMiniAppWidgetSessionId)"
          />
          <span ref="detailBottomAnchorEl" class="session-ai-detail-bottom-anchor" aria-hidden="true" />
          </section>
        </ScrollArea>
        <output
          v-if="compactTurnNavigationActive && effectiveTimelineViewMode === 'compact' && promptCount(selectedSession) > 1"
          class="session-ai-compact-turn-overlay"
          aria-live="polite"
          aria-atomic="true"
        >
          {{ promptIndexFor(selectedSession) + 1 }}/{{ promptCount(selectedSession) }}
        </output>
        <article
          v-if="stickyContextVisible"
          class="session-ai-timeline-sticky-prompt"
        >
          <AiSessionStickyContext
            v-if="selectedSessionAgentIcon"
            :agent="selectedSessionAgentIcon"
            :can-copy-folder-path="canCopySelectedSessionFolderPath"
            :can-open-folder="canOpenSelectedSessionFolder"
            :can-open-builtin-folder="canOpenSelectedSessionFolderInFileManager"
            :folder-name="selectedSessionFolderName"
            :folder-path="selectedSessionFolderPath"
            :instance-context-menu-enabled="Boolean(instanceActionMenu)"
            :instance-name="selectedSessionInstanceName"
            :runtime-type="instance.runtime?.type"
            :node-name="selectedSessionNodeName"
            :status-label="aiSessionStatusLabel(selectedSession, t)"
            @copy-folder-path="copySelectedSessionFolderPath"
            @open-folder="openSelectedSessionFolder"
            @open-builtin-folder="openSelectedSessionFolderInFileManager"
          >
            <template v-if="instanceActionMenu" #instance-context-menu>
              <InstanceActionMenuContent v-bind="instanceActionMenu" @command="emit('instanceContextMenuCommand', $event)" />
            </template>
          </AiSessionStickyContext>
          <div class="session-ai-timeline-sticky-message" aria-hidden="true">
            <MarkdownContent v-if="stickyContextMessage" :content="stickyContextMessage" :code-tools="markdownCodeTools" />
          </div>
        </article>
        <Button
          v-if="detailCanScroll && !isFollowingLatest"
          class="session-ai-follow-latest"
          size="icon-sm"
          variant="ghost"
          :aria-label="t('sessions.panel.backLatest')"
          :title="t('sessions.panel.backLatest')"
          @click="followLatest"
        >
          <ChevronDown :size="17" />
        </Button>
        <div class="session-ai-compose-gradient" aria-hidden="true" />
        <div ref="composerStackEl" class="session-ai-compose-stack">
          <AiSessionRunningTurnCapsule
            :prompt-count="promptCount(selectedSession)"
            :prompt-index="promptIndexFor(selectedSession)"
            :session="selectedConversationSession || selectedSession"
            :timeline-mode="effectiveTimelineViewMode"
            @latest="backToLatestPrompt(selectedSession)"
          />
          <AiSessionDecisionPrompt
            v-if="selectedSession?.storyId"
            class="session-ai-compose-decisions"
            :disabled="instance.connectionStatus !== 'online'"
            :node-id="instance.nodeId"
            :session-id="selectedSession.id"
            :story-id="selectedSession.storyId"
          />
          <AiSessionHeightTransition>
            <AiSessionQueue
              v-if="(effectiveTimelineViewMode === 'full' || queuePlacement === 'composer') && selectedConversationSession?.queue.items.length"
              class="session-ai-compose-queue"
              :busy="aiSessionActionBusy"
              :can-pause="canPauseAiSessionQueue"
              :can-interrupt="canInterrupt(selectedSession)"
              :instance-id="instance.id"
              :session-id="selectedConversationSession.id"
              placement="composer"
              :queue="selectedConversationSession.queue"
              @edit-queued-message="editQueuedMessage(selectedSession.id, $event)"
              @remove-queued-message="removeQueuedMessage(selectedSession.id, $event)"
              @reorder-queued-messages="reorderQueuedMessages(selectedSession.id, $event)"
              @retry-queued-message="retryQueuedMessage(selectedSession.id, $event)"
              @set-queue-paused="setSelectedQueuePaused(selectedSession.id, $event)"
              @steer-queued-message="steerQueuedMessage(selectedSession.id, $event)"
            />
          </AiSessionHeightTransition>
          <AiSessionHeightTransition>
            <AiSessionGoalBadge
              v-if="selectedSession.goal"
              class="session-ai-compose-goal"
              :goal="selectedSession.goal"
              :disabled="aiSessionActionBusy || Boolean(goalComposerEdit)"
              tone="detail"
              @command="executeSelectedGoalCommand"
              @edit="editSelectedGoal"
            />
          </AiSessionHeightTransition>
          <AiSessionComposer
            ref="composerEl"
            v-model="messageDraft"
            v-model:attachments="messageAttachments"
            v-model:mention-bindings="messageMentionBindings"
            class="session-ai-compose"
            :class="{ 'is-sending-conversation': sendingConversation }"
            :busy="aiSessionActionBusy"
            :can-interrupt="canInterrupt(selectedSession)"
            :provider="selectedSession.agent"
            :permission-modes="providerPermissionModes(selectedSession.agent)"
            :model-groups="selectedSessionModelGroups"
            :builtin-model-groups="selectedSessionBuiltinModelGroup ? [selectedSessionBuiltinModelGroup] : []"
            :builtin-provider-supported="builtinProviderSupported(selectedSession.agent)"
            :builtin-provider-state="codexSubscriptionState"
            :codex-subscription="codexSubscription"
            :model-selection="selectedSessionModelDisplay"
            :model-selection-pending="modelSelectionPendingSessionId === selectedSession.id"
            :model-selection-enabled="selectedSessionModelSelectionEnabled"
            :reasoning-effort="selectedSession.reasoningEffort || (selectedSession.agent === 'codex' ? AI_SESSION_DEFAULT_REASONING_EFFORT : undefined)"
            :reasoning-effort-enabled="selectedSessionReasoningEffortCapability.updateDuringSession"
            :reasoning-effort-pending="reasoningEffortPending?.sessionId === selectedSession.id"
            :permission-key="aiSessionPermissionKey(instance.id, selectedSession.id)"
            :default-permission-mode="instance.config.defaultCodexPermissionMode"
            :max-file-attachment-bytes="instance.config.aiSessionMaxFileAttachmentBytes"
            :mention-context="mentionContext"
            :input-scope="[instance.id, selectedSession.id]"
            :mention-trigger="mentionTrigger"
            :mention-open-path="(path) => openMarkdownFile(selectedSession, path)"
            :mention-reference-action="resourceMentionReferenceAction"
            :command-trigger="commandTrigger"
            :local-actions="selectedSessionLocalActions"
            :cancel-edit-label="goalComposerEdit ? t('sessions.composer.cancelGoalEdit') : undefined"
            :editing-label="queueComposerEdit ? t('sessions.composer.editingQueuedMessage') : goalComposerEdit ? t('sessions.composer.editingGoal') : undefined"
            :session-busy="selectedSession?.status === 'running' || selectedSession?.status === 'waiting'"
            :submit-label="goalComposerEdit ? t('sessions.composer.saveGoal') : undefined"
            :next-input-suggestion="selectedNextInputSuggestion"
            :next-input-suggestion-error="selectedNextInputSuggestionError"
            :suggestion-key="`${instance.id}:${selectedSession.id}`"
            :session-triggers="selectedSessionTriggers.triggers.value"
            :session-trigger-templates="availableTriggerTemplates"
            :session-triggers-busy="Boolean(sessionTriggerBusy)"
            :session-triggers-can-mutate="triggerCapabilities.sessionTriggers"
            @cancel-edit="cancelComposerEdit"
            @command="executeSelectedSessionCommand"
            @apply-session-trigger-template="applySelectedSessionTriggerTemplate"
            @local-command="executeSelectedSessionLocalCommand"
            @run="runSelectedSessionAction"
            @remove-session-trigger="removeSelectedSessionTrigger"
            @select-model="selectExistingSessionModel"
            @open-model-settings="emit('openSettings', instance.id, 'models')"
            @open-subscription-settings="emit('openSettings', instance.id, 'subscriptions')"
            @open-suggestion-settings="emit('openSettings', instance.id, 'ai')"
            @select-reasoning-effort="selectExistingSessionReasoningEffort"
            @steer="steerMessageDraft"
          />
        </div>
      </section>
    </div>
    </Sheet>
    <Teleport to="body">
      <Transition name="session-ai-list-preview">
        <article
          v-if="sessionListPreviewVisible && sessionListPreviewSession"
          v-ai-session-card-auto-scroll="{ target: '.session-ai-preview-field-assistant', revision: `${sessionListPreviewSession.id}:${latestPromptIndex(sessionListPreviewSession)}` }"
          class="session-ai-row session-ai-list-hover-card"
          :data-state="sessionListPreviewSession.status"
          :data-unread="sessionListPreviewSession.unread ? 'true' : undefined"
          :data-app-session-origin="sessionListPreviewSession.creationSource === 'app-session' ? 'true' : undefined"
          :style="sessionListPreviewStyle"
          :aria-label="displayAiSessionTitle(sessionListPreviewSession, latestPromptIndex(sessionListPreviewSession), t)"
          role="dialog"
          @mouseenter="cancelSessionListPreviewClose"
          @mouseleave="scheduleSessionListPreviewClose"
        >
          <AiSessionCardMarks :agent="sessionListPreviewSession.agent" :creation-source="sessionListPreviewSession.creationSource" />
          <div
            class="session-ai-select"
            role="button"
            tabindex="0"
            @click="selectSession(sessionListPreviewSession.id)"
            @keydown.enter.prevent="selectSession(sessionListPreviewSession.id)"
            @keydown.space.prevent="selectSession(sessionListPreviewSession.id)"
          >
            <div class="session-ai-state">
              <AiSessionStatusIndicator :status="sessionListPreviewSession.status" />
              <span class="session-ai-state-line">
                <strong>{{ aiSessionAppDisplayName(aiSessionAppTab(instance, sessionListPreviewSession), sessionListPreviewSession.agent, t) }}</strong>
                <AiSessionMarks
                  :pinned="sessionListPreviewSession.pinned === true"
                  :triggered="hasActiveSessionTrigger(props.instance, sessionListPreviewSession.id)"
                  :tags="sessionListPreviewSession.colorTags"
                  :unread="sessionListPreviewSession.unread"
                />
                <span class="session-ai-card-workspace">
                  <span aria-hidden="true">·</span>
                  <b>{{ aiSessionBasename(sessionListPreviewSession.cwd) || t("sessions.board.unknownFolder") }}</b>
                </span>
              </span>
            </div>
            <div class="session-ai-preview-field session-ai-preview-field-user">
              <MarkdownContent class="session-ai-question" :content="displayAiSessionTitle(sessionListPreviewSession, latestPromptIndex(sessionListPreviewSession), t)" />
            </div>
            <div class="session-ai-preview-field session-ai-preview-field-assistant">
              <AiSessionStreamingMarkdown
                class="session-ai-message"
                :code-tools="markdownCodeTools"
                :content="displayAiSessionMessage(sessionListPreviewSession, latestPromptIndex(sessionListPreviewSession), t)"
                :instance-id="instance.id"
                file-links
                :is-latest="true"
                :provider-turn-id="sessionListPreviewSession.activeTurnId"
                :runtime-cwd="sessionListPreviewSession.cwd"
                :runtime-path-access="desktopRuntimePathAccess(instance)"
                :runtime-files-supported="supportsRuntimeFiles"
                :session-id="sessionListPreviewSession.id"
                :turn-id="sessionListPreviewSession.latestTurnRef?.id"
                @open-file="openMarkdownFile(sessionListPreviewSession, $event)"
              />
            </div>
          </div>
          <AiSessionToolActivity
            v-if="!canResolveApproval(sessionListPreviewSession)"
            class="session-ai-card-activity"
            :current-tool="sessionListPreviewSession.currentTool"
            :phase="sessionListPreviewSession.phase"
            :status="sessionListPreviewSession.status"
            :summary="sessionListPreviewSession.summary"
            :tool-calls-since-last-message="sessionListPreviewSession.toolCallsSinceLastMessage"
          />
          <div v-if="canResolveApproval(sessionListPreviewSession)" class="session-ai-card-approval-actions">
            <button v-if="approvalDecisions(sessionListPreviewSession).includes('allow')" type="button" :disabled="aiSessionActionBusy" :title="t('sessions.actions.allow')" @click.stop="resolveApproval(sessionListPreviewSession, 'allow')">
              <Check :size="13" />
              <span>{{ t("sessions.actions.allow") }}</span>
            </button>
            <button v-if="approvalDecisions(sessionListPreviewSession).includes('skip')" type="button" :disabled="aiSessionActionBusy" :title="t('sessions.actions.skip')" @click.stop="resolveApproval(sessionListPreviewSession, 'skip')">
              <Ban :size="13" />
              <span>{{ t("sessions.actions.skip") }}</span>
            </button>
            <button v-if="approvalDecisions(sessionListPreviewSession).includes('deny')" type="button" :disabled="aiSessionActionBusy" :title="t('sessions.actions.deny')" @click.stop="resolveApproval(sessionListPreviewSession, 'deny')">
              <X :size="13" />
              <span>{{ t("sessions.actions.deny") }}</span>
            </button>
          </div>
        </article>
      </Transition>
    </Teleport>
    <NodeStorageFolderPickerDialog :picker="newProjectPicker" @confirm="newProjectPicker.confirm" @cancel="newProjectPicker.close" />
    <Dialog :open="Boolean(pathGroupRenameTarget)" @update:open="setPathGroupRenameOpen">
      <DialogContent class="session-ai-path-rename-dialog">
        <DialogHeader>
          <DialogTitle>{{ t("sessions.panel.renameProject") }}</DialogTitle>
          <DialogDescription>{{ t("sessions.panel.renameProjectDescription") }}</DialogDescription>
        </DialogHeader>
        <form class="session-ai-path-rename-form" @submit.prevent="submitPathGroupRename">
          <label for="session-path-group-name">{{ t("sessions.panel.projectName") }}</label>
          <ControlPlaneInput
            id="session-path-group-name"
            v-model="pathGroupRenameDraft"
            :maxlength="160"
            :disabled="renamingPathGroup"
            autofocus
          />
          <code v-if="pathGroupRenameTarget">{{ pathGroupRenameTarget.path }}</code>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="renamingPathGroup" @click="setPathGroupRenameOpen(false)">{{ t("common.actions.cancel") }}</Button>
            <Button type="submit" :disabled="!canSubmitPathGroupRename">{{ t("common.actions.save") }}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <NewWorktreeDialog
      :branches="newSessionWorkspace?.branches || []"
      :default-start-ref="newSessionWorkspace?.currentBranch || 'HEAD'"
      :initial-selection="newSessionWorktreeDialogInitialSelection"
      :open="newSessionWorktreeDialogOpen"
      :busy="newSessionWorktreeCreating"
      @confirm="confirmNewSessionWorktree"
      @update:open="setNewSessionWorktreeDialogOpen"
    />
    <AiSessionForkConfirmDialog
      :open="Boolean(pendingBusyFork)"
      @update:open="(open) => !open && (pendingBusyFork = undefined)"
      @confirm="confirmBusyFork"
    />
    <AiSessionRenameDialog
      :instance-id="instance.id"
      :open="Boolean(renameSessionTarget)"
      :session="renameSessionTarget"
      @update:open="(open) => !open && (renameSessionTarget = undefined)"
    />
    <StoryPresetActionDialog
      :open="presetSaveOpen"
      :stories="presetSaveStories"
      :instances="presetSaveInstances"
      :node-local-folders-by-node-id="presetSaveFoldersByNodeId"
      :initial="presetSaveInitial"
      @update:open="presetSaveOpen = $event"
      @saved="handlePresetSaved"
    />
    <SessionRemoteDesktopFloatingPreview
      v-if="selectedSession && selectedSessionRemoteDesktopLink && remoteDesktopAvailableForInstance"
      :capabilities="instance.capabilities"
      :instance-id="instance.id"
      :session-id="selectedSession.id"
      :target="selectedSessionRemoteDesktopLink.target"
      :visible="remoteDesktopPreviewOpen"
      @close="closeSessionRemoteDesktopPreview"
      @open-details="openSelectedSessionRemoteDesktopDetails"
      @selection-change="updateSelectedSessionRemoteDesktopTarget"
    />
  </div>
</template>

<script setup lang="ts">
import { instanceCwdFolderAccess, instanceProjectFolderSource } from "@task-handoff/protocol/control-plane";
import { aiSessionApprovalDecisions } from "../action-inbox/aiSessionApprovals";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch, type CSSProperties } from "vue";
import { conversationSendPromptKey, createConversationSendMotion } from "../../../components/ai-session/conversationSendMotion";
import { useAiSessionTimelineStore } from "../useAiSessionTimelineStore";
import { useElementBounding, useMediaQuery } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { formatRelativeTime } from "../../../i18n/presentation";
import type { SupportedLocale } from "../../../i18n/locale";
import { translateApiError } from "../../../i18n/apiError";
import { waitForAiSessionProjection } from "../ai-session-projection";
import { workbenchHistoryTarget } from "../workbenchSearch";
import { useAiSessionFork, type AiSessionForkMode } from "../useAiSessionFork";
import { ArrowLeft, Ban, Boxes, Check, ChevronDown, ChevronRight, CircleHelp, ExternalLink, Filter, Folder, FolderOpen, GitBranch, History, LoaderCircle, Mail, MessageSquare, MessageSquarePlus, Monitor, MoreHorizontal, PanelLeftOpen, Pencil, Plus, SearchX, Server, SlidersHorizontal, Sparkles, Split, Square, SquareTerminal, X } from "@lucide/vue";
import { instanceStatusKeys, translateStatus } from "../../../i18n/status";
import { useQueryClient } from "@tanstack/vue-query";
import { ApiError } from "../../../api/client";
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import AiSessionCardContextMenu from "../../../components/ai-session/AiSessionCardContextMenu.vue";
import AiSessionRenameDialog from "../../../components/ai-session/AiSessionRenameDialog.vue";
import AiSessionCardMarks from "../../../components/ai-session/AiSessionCardMarks.vue";
import AiSessionMarks from "../../../components/ai-session/AiSessionMarks.vue";
import AiSessionStatusIndicator from "../../../components/ai-session/AiSessionStatusIndicator.vue";
import ThctlInstanceConnectionsPopover from "./ThctlInstanceConnectionsPopover.vue";
import AiSessionGoalBadge from "../../../components/ai-session/AiSessionGoalBadge.vue";
import AiSessionStickyContext from "../../../components/ai-session/AiSessionStickyContext.vue";
import InstanceRuntimeIcon from "../../../components/InstanceRuntimeIcon.vue";
import AiAgentIcon from "../../../components/AiAgentIcon.vue";
import { isAiAgentId, type AiAgentId } from "../../../components/aiAgentIcon";
import AiSessionForkConfirmDialog from "../../../components/ai-session/AiSessionForkConfirmDialog.vue";
import { aiSessionListKey } from "./aiSessionList";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { checkoutAiSessionWorkspaceBranch, closeAiSession, createAiSession, createNodeLocalFolder, editAiSessionQueuedMessage, getAiSessionHistory, getAiSessionHistoryDetail, getAiSessionWorkspace, interruptAiSession, listNodeFolderPage, listNodeFolderPlaces, listNodeFolderTree, listNodeLocalFolders, markAiSessionRead, markAiSessionUnread, openAiSessionApp, removeAiSessionQueuedMessage, reorderAiSessionQueuedMessages, resolveAiSessionApproval, resumeAiSession, retryAiSessionQueuedMessage, sendAiSessionMessage, setAiSessionQueuePaused, steerAiSessionQueuedMessage, updateAiSessionModelSelection, updateAiSessionReasoningEffort, updateControlledInstance, updateNodeLocalFolder, uploadAiSessionAttachment, useControlPlaneSettingsQuery, useModelsQuery, useStoriesQuery } from "../../../api/queries";
import { createRepositoryWorkspaceWorktree, getRepositoryContext } from "../../../api/repository";
import { controlPlaneQueryKeys } from "../../../api/queryKeys.ts";
import { executeAiSessionCommand } from "../../../api/ai-session-commands";
import { AI_SESSION_DEFAULT_REASONING_EFFORT, isAiSessionEntityModelSelection, isAiSessionSideChat, type AiSessionCommandInput, type AiSessionCreateWorkspaceSelection, type AiSessionGitSelection, type AiSessionHistoryDetail, type AiSessionHistoryItem, type AiSessionMessageAttachmentRef, type AiSessionModelSelection, type AiSessionPermissionMode, type AiSessionReasoningEffort, type AiSessionReference, type AiSessionUserMessageDetail } from "@task-handoff/protocol/ai-sessions";
import { useCodexSubscription } from "../useCodexSubscription";
import {
  aiSessionAncestorIds,
  aiSessionRootNode,
  deriveAiSessionForest,
  filterAiSessionForest,
  flattenAiSessionForest,
} from "@task-handoff/protocol/ai-session-hierarchy";
import type { StorySessionPreset } from "@task-handoff/protocol/stories";
import { normalizeAiSessionModelSelectionCapabilities, normalizeAiSessionReasoningEffortCapabilities, supportsAiSessionHistoryResume } from "@task-handoff/protocol/ai-session-provider-capabilities";
import type { AiSessionWorkspaceSelection, RepositoryAiSessionWorkspace, RepositoryAiSessionWorkspaceBranch, RepositoryWorktree } from "@task-handoff/protocol/repository";
import { directoryAiSessionProviderCapability, supportsDirectoryBrowserTunnel } from "@task-handoff/protocol/control-plane-directory";
import { supportsAiSessionAttachmentOnlyMessages, supportsAiSessionMessageMentions, supportsAiSessionQueuePause, supportsAiSessionWorkspaceCheckout, supportsBrowserTunnel, supportsControlledInstanceRuntimeFiles } from "@task-handoff/protocol/control-plane";
import { supportsControlledInstanceThMiniAppWidgets } from "@task-handoff/protocol/control-plane";
import { isFeatureEnabled } from "../../../lib/featureFlags";
import SessionThMiniAppWidget from "./SessionThMiniAppWidget.vue";
import { useThMiniAppWidgetStore } from "./useThMiniAppWidgetStore.ts";
import type { AiSessionSummary, InstanceBoardItem, InstanceWithAiSessions, NodeLocalFolder } from "../../../api/types";
import { aiSessionStoryTarget, type AiSessionStoryTarget } from "../../../components/ai-session/storyTarget";
import { supportedAiSessionReasoningEfforts } from "../../../components/ai-session/aiSessionReasoningEfforts";
import { sameModelSelectionRef } from "../../../components/ai-session/modelSelectionRef";
import type { LaunchableApp } from "../useInstanceSessions";
import type { InstanceAction } from "../useInstanceActions";
import { hasActiveSessionTrigger } from "../sessionTriggerPresence.ts";
import { useSessionTriggers } from "../useSessionTriggers";
import { useAiSessionTriggers } from "../useAiSessionTriggers";
import { shortTriggerHash } from "../triggerDisplay";
import AiSessionComposer, { type AiSessionComposerAttachment } from "../../../components/ai-session/AiSessionComposer.vue";
import { aiSessionComposerLocalActions, resolveComposerBrowserUrl, type AiSessionComposerLocalActionName, type AiSessionComposerLocalCommand } from "../../../components/ai-session/composerCommandActions";
import AiSessionRunningTurnCapsule from "../../../components/ai-session/AiSessionRunningTurnCapsule.vue";
import AiSessionDecisionPrompt from "../../../components/ai-session/AiSessionDecisionPrompt.vue";
import AiSessionHeightTransition from "../../../components/ai-session/AiSessionHeightTransition.vue";
import AiSessionQueue from "../../../components/ai-session/AiSessionQueue.vue";
import { prepareQueuedMessageEditAttachments, queuedMessageComposerAttachments, uploadAiSessionComposerAttachment } from "../../../components/ai-session/attachmentUpload";
import AiSessionConversationContent from "../../../components/ai-session/AiSessionConversationContent.vue";
import AiSessionTriggerList from "../../../components/ai-session/AiSessionTriggerList.vue";
import AiSessionCompactPrompt from "../../../components/ai-session/AiSessionCompactPrompt.vue";
import { turnGoalObjective } from "../../../components/ai-session/aiSessionUserMessages";
import AiSessionPromptTransition from "../../../components/ai-session/AiSessionPromptTransition.vue";
import AiSessionStreamingMarkdown from "../../../components/ai-session/AiSessionStreamingMarkdown.vue";
import { vAiSessionCardAutoScroll } from "../../../components/ai-session/aiSessionCardAutoScroll";
import AiSessionToolActivity from "../../../components/ai-session/AiSessionToolActivity.vue";
import { useAiSessionTimelinePresentation } from "../useAiSessionTimelinePresentation";
import { useNotificationSessionView } from "../notifications/useNotificationCenter";
import { useAiSessionConversationWidth } from "../useAiSessionConversationWidth";
import { useAiSessionTimelineViewMode } from "../useAiSessionTimelineViewMode";
import { useAiSessionQueuePlacement } from "../useAiSessionQueuePlacement";
import { useAiSessionConversationProjection } from "../useAiSessionConversationProjection";
import { useAiSessionMessageDeltaDemand, useAiSessionTimelineDemand } from "../useAiSessionEventDemand";
import AiSessionTimelineView from "../../../components/ai-session/AiSessionTimelineView.vue";
import { aiSessionMentionNavigationTarget, aiSessionMentionSessionId, browserTabMentionNavigationTarget, terminalMentionAppSessionId, type AiSessionMentionReferenceAction } from "../../../components/ai-session/resourceMentionNavigation";
import StoryPresetActionDialog from "../story/StoryPresetActionDialog.vue";
import { mentionMessageForBindings, type AiSessionMentionBinding, type ComposerMentionCandidate } from "../../../components/ai-session/mentions";
import { useDockMention } from "../ai-board/useDockMention";
import { aiSessionCreationMentionContext, aiSessionMentionInstancesKey, aiSessionSessionMentionContext, desktopRuntimePathAccess } from "../../../components/ai-session/useAiSessionMentions";
import { aiSessionHoverMentionCandidate, composerHoverMentionKey, useComposerHoverMentionController } from "../../../components/ai-session/hoverMention";
import AiSessionTurnNavigator from "../../../components/ai-session/AiSessionTurnNavigator.vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ContextMenu, ContextMenuTrigger, openContextMenuOnClick } from "../../../components/ui/context-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../../components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { showControlPlaneToast, showDelayedControlPlaneLoadingToast } from "../useControlPlaneToasts";
import { nativeNodeFolderSelectionResult, nodeLocalFolderDisplayName, nodePathName, relativeNodePathSegments, type NativeNodeFolderPicker } from "../nodePath";
import { filterInstanceCwdFolders, findInstanceCwdFolderByPath, partitionInstanceCwdFolders, selectableInstanceCwdFolders } from "../shared/instanceCwdFolders";
import { createOrReuseNodeLocalFolder } from "../shared/nodeLocalFolderConflict";
import { LIST_SIDEBAR_MIN_WIDTH } from "../shared/useResizablePane";
import NodeStorageFolderPickerDialog from "../settings/NodeStorageFolderPickerDialog.vue";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import InstanceActionMenuContent from "../shared/InstanceActionMenuContent.vue";
import type { InstanceContextMenuCommand } from "../shared/instanceContextMenu";
import { nodeSupportsLocalFolderNameUpdate } from "../../../api/nodeCapabilities";
import { canOpenDesktopLocalPath, canUseDesktopBrowserContext, openDesktopLocalPath } from "../../../lib/desktopBridge";
import { scrollHorizontalOverflow, updateHorizontalOverflowFromEvent, vHorizontalOverflow } from "../../../lib/horizontalOverflow";
import RepositoryEnvironment from "./RepositoryEnvironment.vue";
import NewWorktreeDialog, { type NewWorktreeSelection } from "./NewWorktreeDialog.vue";
import AiSessionPathContextMenu from "../../../components/ai-session/AiSessionPathContextMenu.vue";
import { selectNextInputSuggestion, selectNextInputSuggestionError } from "../../../components/ai-session/next-input-suggestion";
import { useNodeStorageFolderPicker } from "../settings/useNodeStorageFolderPicker";
import { normalizeAiSessionGroupPath } from "./aiSessionPathGrouping";
import { loadCollapsedAiSessionPathGroups, persistCollapsedAiSessionPathGroups } from "./aiSessionPathGroupCollapse";
import { nextDetailHeadActionsOverflow, type DetailHeadActionsOverflow } from "./sessionDetailHeadActions";
import SessionRemoteDesktopCard from "../../../components/remote-desktop/SessionRemoteDesktopCard.vue";
import SessionRemoteDesktopFloatingPreview from "../../../components/remote-desktop/SessionRemoteDesktopFloatingPreview.vue";
import SessionRemoteDesktopInlinePreview from "../../../components/remote-desktop/SessionRemoteDesktopInlinePreview.vue";
import { requestCloseSessionRemoteDesktop, requestOpenSessionRemoteDesktop } from "./sessionRemoteDesktopEvents";
import {
  removeSessionRemoteDesktopLink,
  rememberSessionRemoteDesktopLink,
  sessionRemoteDesktopLinkFor,
  touchSessionRemoteDesktopLink,
  type SessionRemoteDesktopTarget,
} from "./sessionRemoteDesktopLinks";
import { remoteDesktopAvailable } from "../remoteDesktopCapability";
import { useSessionRemoteDesktopPreviewPresentation } from "./sessionRemoteDesktopPreviewPresentation.ts";
import { loadAiSessionCreationPreferences, persistAiSessionCreationAgent, persistAiSessionCreationPreferences, preferredAiSessionCreationAgent } from "./aiSessionCreationPreferences";
import { aiSessionCreationDraftKey, aiSessionMessageText, aiSessionStoryCreationDraftKey, clearAiSessionDraft, loadAiSessionDraftPayload, persistAiSessionDraftPayload } from "../useAiSessionDraft";
import { clearAiSessionAttachmentDraft, useAiSessionAttachmentDraft } from "../useAiSessionAttachmentDraft";
import { repositoryComposerKey } from "../repositoryComposer";
import {
  aiSessionPermissionKey,
  clearAiSessionPermissionMode,
  historyAiSessionPermissionKey,
  loadAiSessionPermissionMode,
  persistAiSessionPermissionMode,
} from "../useAiSessionPermissionMode";
import { createStreamingScrollFollow, distanceFromBottom, STREAMING_SCROLL_FOLLOW_THRESHOLD, type ScrollViewport } from "../../../lib/streaming-scroll-follow";
import { createLayoutScrollAnchor, createUserLayoutChangeGuard } from "../../../lib/layout-scroll-anchor";
import { createBrowserUuid } from "../../../lib/random-id";
import {
  aiSessionModelSelectionAllowed,
  aiSessionPriority,
  aiSessionStatusGroup as sessionStatusGroup,
  aiSessionTurnDisplayPrompt,
  canInterruptAiSession,
  resolveAiSessionModelSelection,
  deriveAiSessionBuiltinModelGroup,
  deriveAiSessionModelGroups,
  isAiSessionApprovalPending,
} from "@task-handoff/control-plane-client";
import {
  aiSessionAppDisplayName,
  aiSessionAppTab,
  aiSessionAppNavigationTarget,
  aiSessionBasename,
  aiSessionStatusLabel,
  aiSessionTurnMenuItems,
  aiSessionTurns,
  displayAiSessionMessage,
  displayAiSessionResponse,
  displayAiSessionTitle,
  terminalAppIdForLaunchableApps,
  type RepositoryWorkspaceTabTarget,
  type SessionTab,
} from "../useInstanceSessions";

export type AiSessionCreationPresetDraft = {
  instanceId: string;
  prompt: string;
  sessionPreset: StorySessionPreset;
};

type SessionStatusFilter = "all" | "active" | "waiting" | "idle" | "problem";
type AiSessionListLayout = "cards" | "list";
type AiSessionDisplayEntry = {
  session: AiSessionSummary;
  depth: number;
  hasChildren: boolean;
};
type AiSessionPathGroup = {
  kind: "all" | "path" | "story";
  key: string;
  path: string;
  cwdFolderId?: string;
  storyId?: string;
  label: string;
  parentLabel: string;
  sessions: AiSessionDisplayEntry[];
};
type AiSessionHistoryHierarchyItem = AiSessionHistoryItem & { updatedAt: string };
type AiSessionHistoryDisplayEntry = {
  item: AiSessionHistoryItem;
  depth: number;
  hasChildren: boolean;
};
type AiSessionHistoryPathGroup = {
  kind: "all" | "path" | "story";
  key: string;
  path: string;
  cwdFolderId?: string;
  storyId?: string;
  label: string;
  parentLabel: string;
  items: AiSessionHistoryDisplayEntry[];
};

const GROUP_BY_PATH_STORAGE_KEY = "task-handoff.control-plane.ai-sessions-group-by-path";
const GROUP_MODE_STORAGE_KEY = "task-handoff.control-plane.ai-sessions-group-mode";
const SHOW_EMPTY_PATH_GROUPS_STORAGE_KEY = "task-handoff.control-plane.ai-sessions-show-empty-path-groups";
const SORT_BY_STATUS_STORAGE_KEY = "task-handoff.control-plane.ai-sessions-sort-by-status";
const SESSION_LIST_LAYOUT_STORAGE_KEY = "task-handoff.control-plane.ai-sessions-list-layout";
const SIDEBAR_WIDTH_STORAGE_KEY = "task-handoff.control-plane.ai-sessions-sidebar-width";
const SIDEBAR_WIDTH_MAX = 520;

function storedGroupByPath() {
  return window.localStorage?.getItem(GROUP_BY_PATH_STORAGE_KEY) !== "false";
}

function storedGroupMode(): "none" | "path" | "story" {
  const value = window.localStorage?.getItem(GROUP_MODE_STORAGE_KEY);
  if (value === "none" || value === "story" || value === "path") return value;
  return storedGroupByPath() ? "path" : "none";
}

function storedShowEmptyPathGroups() {
  return window.localStorage?.getItem(SHOW_EMPTY_PATH_GROUPS_STORAGE_KEY) === "true";
}

function storedSortByStatus() {
  return window.localStorage?.getItem(SORT_BY_STATUS_STORAGE_KEY) !== "false";
}

function storedSessionListLayout(): AiSessionListLayout {
  return window.localStorage?.getItem(SESSION_LIST_LAYOUT_STORAGE_KEY) === "cards" ? "cards" : "list";
}

function clampSidebarWidth(value: number) {
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(LIST_SIDEBAR_MIN_WIDTH, Math.round(value)));
}

function storedSidebarWidth() {
  const stored = window.localStorage?.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
  const value = stored ? Number(stored) : Number.NaN;
  return Number.isFinite(value) ? clampSidebarWidth(value) : LIST_SIDEBAR_MIN_WIDTH;
}

const props = defineProps<{
  activeActionLabel?: (instance: InstanceBoardItem, action: InstanceAction, idleLabel: string) => string;
  activeSession: SessionTab;
  canExportConfig?: (instance: InstanceBoardItem) => boolean;
  canInteractRemoteDesktop?: boolean;
  chooseProjectFolder?: NativeNodeFolderPicker;
  creationInitialAgent?: string;
  creationInitialCwd?: string;
  creationInitialCwdFolderId?: string;
  creationInitialWorktreeSessionId?: string;
  creationInitialPreset?: StorySessionPreset;
  creationInitialPrompt?: string;
  creationEmbedded?: boolean;
  creationDock?: {
    key: string;
    expanded: boolean;
    expand: () => void;
    mention?: ComposerMentionCandidate;
    begin: () => ((id?: string) => void) | undefined;
  };
  creationMode?: "session" | "preset";
  creationOnly?: boolean;
  creationPinnedFolderIds?: readonly string[];
  creationSubmitDisabled?: boolean;
  creationSubmitting?: boolean;
  creationStoryId?: string;
  creationInstances?: InstanceWithAiSessions[];
  creationInstanceDisabled?: (instance: InstanceWithAiSessions) => boolean;
  creationWorkspaceLocked?: boolean;
  detailOnly?: boolean;
  dockList?: boolean;
  historyStoryId?: string;
  hideNewSessionTitle?: boolean;
  initialHistoryId?: string;
  initialHistoryMode?: boolean;
  instance: InstanceWithAiSessions;
  isClosingAllSessions?: (instance: InstanceBoardItem) => boolean;
  isInstanceActionBusy?: (instance: InstanceBoardItem) => boolean;
  launchableApps?: LaunchableApp[];
  launchingApp?: boolean;
  nodeLocalFolders?: NodeLocalFolder[];
  selectedAiSession: (instance: InstanceBoardItem, sessions?: AiSessionSummary[]) => AiSessionSummary | undefined;
  sideChatAvailable?: boolean;
}>();
const emit = defineEmits<{
  detailPresentationReady: [instanceId: string, sessionId: string];
  creationPresetSubmit: [draft: AiSessionCreationPresetDraft];
  createSideChat: [instanceId: string, parentAiSessionId: string, initialMessage?: string];
  instanceContextMenuCommand: [command: InstanceContextMenuCommand];
  launchApp: [instance: InstanceBoardItem, appId: string, cwdFolderId?: string, options?: Record<string, unknown>];
  openAiSessionApp: [instance: InstanceBoardItem, session?: AiSessionSummary];
  openAppSession: [instanceId: string, sessionId: string];
  openBrowser: [instanceId: string, url?: string];
  openBrowserTarget: [instanceId: string, targetId: string];
  openThMiniApp: [instanceId: string, appId: string, aiSessionId?: string];
  openRepositoryWorkspace: [target: RepositoryWorkspaceTabTarget];
  selectAiSession: [instanceId: string, sessionId: string];
  createDockSession: [defaults: { storyId?: string; cwdFolderId?: string; agent?: string }];
  sessionCreated: [instanceId: string, sessionId: string];
  "update:creationInstance": [instanceId: string];
  openSettings: [instanceId: string, section?: "ai" | "apps" | "models" | "subscriptions"];
  "update:creationSubmitReady": [ready: boolean];
}>();
const { locale, t } = useI18n();
const hoverMentions = useComposerHoverMentionController();
const markdownCodeTools = computed(() => ({
  copiedLabel: t("sessions.markdown.copied"),
  copyLabel: t("sessions.markdown.copy"),
  plainTextLabel: t("sessions.markdown.plainText"),
}));
const instanceStatusLabel = (status: string) => translateStatus(instanceStatusKeys, status, t);

const visibleAiSessions = computed(() => {
  const sessions = props.instance.aiSessions?.sessions || [];
  return props.dockList ? sessions.filter((session) => !isAiSessionSideChat(session)) : sessions;
});
const supportsRuntimeFiles = computed(() => supportsControlledInstanceRuntimeFiles(props.instance.capabilities));
const remoteDesktopAvailableForInstance = computed(() => props.canInteractRemoteDesktop === true && remoteDesktopAvailable(props.instance));
const aiSessionListController = inject(aiSessionListKey, undefined);
const sessionListOverlayOpen = aiSessionListController?.drawerOpen ?? ref(false);
const panelEl = ref<HTMLElement | null>(null);
const panelBounds = useElementBounding(panelEl);
const sidebarWidth = ref(storedSidebarWidth());
const sessionListOverlayBackdropStyle = computed<CSSProperties>(() => ({
  top: `${panelBounds.top.value}px`,
  right: `calc(100vw - ${panelBounds.right.value}px)`,
  bottom: `calc(100vh - ${panelBounds.bottom.value}px)`,
  left: `${panelBounds.left.value}px`,
}));
const sessionListOverlayStyle = computed<CSSProperties>(() => ({
  top: `${panelBounds.top.value}px`,
  right: "auto",
  bottom: `calc(100vh - ${panelBounds.bottom.value}px)`,
  left: `${panelBounds.left.value}px`,
  width: `${Math.min(sidebarWidth.value, Math.max(0, panelBounds.width.value - 40))}px`,
  maxWidth: `calc(100vw - ${panelBounds.left.value + 40}px)`,
  height: "auto",
  padding: "0",
}));
const sessionStatusFilter = ref<SessionStatusFilter>("all");
const groupMode = ref<"none" | "path" | "story">(storedGroupMode());
const groupSessionsByPath = computed({
  get: () => groupMode.value !== "none",
  set: (value: boolean) => { groupMode.value = value ? "path" : "none"; },
});
const showEmptyPathGroups = ref(storedShowEmptyPathGroups());
const sortSessionsByStatus = ref(storedSortByStatus());
const sessionListLayout = ref<AiSessionListLayout>(storedSessionListLayout());
const sessionListPreviewSession = ref<AiSessionSummary>();
const sessionListPreviewVisible = ref(false);
const sessionListPreviewPosition = ref({ left: 12, top: 12 });
const sessionListPreviewStyle = computed(() => ({
  left: `${sessionListPreviewPosition.value.left}px`,
  top: `${sessionListPreviewPosition.value.top}px`,
}));
const SESSION_LIST_PREVIEW_DELAY_MS = 1_000;
const SESSION_LIST_PREVIEW_SKIP_DELAY_MS = 800;
const SESSION_LIST_PREVIEW_CLOSE_DELAY_MS = 120;
const SESSION_LIST_PREVIEW_WIDTH = 340;
const SESSION_LIST_PREVIEW_HEIGHT = 162;
let sessionListPreviewOpenTimer: ReturnType<typeof setTimeout> | undefined;
let sessionListPreviewCloseTimer: ReturnType<typeof setTimeout> | undefined;
let sessionListPreviewClosedAt = 0;
const statusFilterOptions = computed(() => {
  const sessions = visibleAiSessions.value;
  return [
    { key: "all", label: t("sessions.panel.allStatuses"), count: sessions.length },
    { key: "active", label: t("sessions.panel.active"), count: sessions.filter((session) => sessionStatusGroup(session) === "active").length },
    { key: "waiting", label: t("sessions.panel.waiting"), count: sessions.filter((session) => sessionStatusGroup(session) === "waiting").length },
    { key: "idle", label: t("sessions.status.idle"), count: sessions.filter((session) => sessionStatusGroup(session) === "idle").length },
    { key: "problem", label: t("sessions.panel.problem"), count: sessions.filter((session) => sessionStatusGroup(session) === "problem").length },
  ] satisfies Array<{ key: SessionStatusFilter; label: string; count: number }>;
});
const selectedStatusFilter = computed(() => statusFilterOptions.value.find((option) => option.key === sessionStatusFilter.value) || statusFilterOptions.value[0]);
const sessionForest = computed(() => deriveAiSessionForest(visibleAiSessions.value, { orderBy: "last-user-message" }));
const expandedSessionIds = reactive(new Set<string>());
const selectedHierarchySessionId = computed(() => props.selectedAiSession(props.instance, visibleAiSessions.value)?.id);
const sessionForestFilter = computed(() => sessionStatusFilter.value === "all"
  ? undefined
  : filterAiSessionForest(sessionForest.value, (session) => sessionStatusGroup(session) === sessionStatusFilter.value));
const forcedExpandedSessionIds = computed(() => new Set([
  ...(sessionForestFilter.value?.expandedSessionIds || []),
  ...aiSessionAncestorIds(sessionForest.value, selectedHierarchySessionId.value),
]));
const displayedSessionForest = computed(() => sortSessionsByStatus.value ? {
  ...sessionForest.value,
  roots: [...sessionForest.value.roots].sort((left, right) => aiSessionPriority(right.session) - aiSessionPriority(left.session)),
} : sessionForest.value);
const displayedSessionEntries = computed<AiSessionDisplayEntry[]>(() => flattenAiSessionForest(displayedSessionForest.value, {
  expandedSessionIds,
  forcedExpandedSessionIds: forcedExpandedSessionIds.value,
  visibleSessionIds: sessionForestFilter.value?.visibleSessionIds,
}).map(({ node, depth }) => ({
  session: node.session,
  depth,
  hasChildren: node.children.length > 0,
})));
const sortedSessions = computed(() => displayedSessionEntries.value.map((entry) => entry.session));
const storiesQuery = useStoriesQuery(() => props.instance.nodeId);
const storyTitlesById = computed(() => new Map((storiesQuery.data.value?.stories || []).map((story) => [story.id, story.title])));
const presetSaveOpen = ref(false);
const presetSaveInitial = ref<{
  storyId?: string;
  title?: string;
  promptTemplate?: string;
  targetInstanceId?: string;
  sessionPreset?: StorySessionPreset;
}>({});
const presetSaveStories = computed(() => (storiesQuery.data.value?.stories || []).filter((story) => !story.archivedAt));
const presetSaveInstances = computed(() => {
  const seen = new Set([props.instance.id]);
  const entries = [props.instance];
  for (const instance of props.creationInstances || []) {
    if (seen.has(instance.id)) continue;
    seen.add(instance.id);
    entries.push(instance);
  }
  return entries;
});
const presetSaveFoldersByNodeId = computed(() => {
  const foldersByNodeId: Record<string, NodeLocalFolder[]> = {};
  if (props.instance.nodeId) foldersByNodeId[props.instance.nodeId] = props.nodeLocalFolders || [];
  return foldersByNodeId;
});

function derivePresetActionTitle(prompt: string) {
  const line = prompt.split(/\n/).find((entry) => entry.trim())?.trim() || "Preset action";
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}

function saveTurnAsPresetAction(payload: { turnId: string; prompt: string }) {
  const session = selectedConversationSession.value || selectedSession.value;
  if (!session) return;
  const turns = aiSessionTurns(session);
  const turn = turns.find((entry) => entry.id === payload.turnId);
  const prompt = payload.prompt.trim()
    || aiSessionTurnDisplayPrompt(turn)
    || (selectedSession.value && displayAiSessionTitle(session, promptIndexFor(selectedSession.value), t))
    || "";
  const preset: StorySessionPreset = {};
  if (session.agent) preset.agent = session.agent;
  const permission = loadAiSessionPermissionMode(aiSessionPermissionKey(props.instance.id, session.id));
  if (permission) preset.permissionMode = permission;
  if (session.modelSelection && isAiSessionEntityModelSelection(session.modelSelection)) preset.modelSelection = session.modelSelection;
  if (session.reasoningEffort) preset.reasoningEffort = session.reasoningEffort;
  if (session.cwdFolderId) preset.cwdFolderId = session.cwdFolderId;
  presetSaveInitial.value = {
    storyId: session.storyId || props.creationStoryId || "",
    title: derivePresetActionTitle(prompt),
    promptTemplate: prompt,
    targetInstanceId: props.instance.id,
    sessionPreset: Object.keys(preset).length ? preset : undefined,
  };
  presetSaveOpen.value = true;
}

async function handlePresetSaved() {
  showControlPlaneToast(t("sessions.panel.presetSaved"), "success");
  await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.stories(props.instance.nodeId) });
}
const displayedSessionGroups = computed<AiSessionPathGroup[]>(() => groupSessionsByPath.value ? (groupMode.value === "story" ? groupAiSessionsByStory(displayedSessionEntries.value) : groupAiSessionsByPath(displayedSessionEntries.value)) : [{
  kind: "all",
  key: "all",
  path: "",
  label: "",
  parentLabel: "",
  sessions: displayedSessionEntries.value,
}]);
// Keep the detail selection anchored to the authoritative session set. A status
// transition (for example running -> idle) must not make the selected session
// disappear merely because the sidebar filter changed its membership.
const selectedSession = computed(() => props.dockList ? undefined : props.selectedAiSession(props.instance, visibleAiSessions.value));
const selectedSessionTriggers = useSessionTriggers(computed(() => selectedSession.value ? {
  instanceId: props.instance.id,
  sessionId: selectedSession.value.id,
} : undefined));
const selectedSessionTriggerCount = computed(() => selectedSessionTriggers.count.value);
const selectedSessionRemoteDesktopLink = computed(() => {
  const session = selectedSession.value;
  return session ? sessionRemoteDesktopLinkFor(props.instance.id, session.id) : undefined;
});
const { presentation: sessionRemoteDesktopPreviewPresentation } = useSessionRemoteDesktopPreviewPresentation();
const remoteDesktopPreviewRequested = ref(false);
const remoteDesktopPreviewOpen = computed(() => remoteDesktopPreviewRequested.value && sessionRemoteDesktopPreviewPresentation.value === "floating");
const remoteDesktopInlineExpanded = ref(false);
watch([() => props.instance.id, () => selectedSession.value?.id, () => sessionRemoteDesktopPreviewPresentation.value], () => {
  remoteDesktopPreviewRequested.value = false;
  remoteDesktopInlineExpanded.value = false;
});
const promptIndexes = ref<Record<string, { index: number; count: number }>>({});
useAiSessionMessageDeltaDemand(computed(() => ({ instanceIds: [props.instance.id] })));
useAiSessionTimelineDemand(computed(() => selectedSession.value ? {
  instanceId: props.instance.id,
  sessionId: selectedSession.value.id,
} : undefined));
const {
  allTurnsReady: selectedSessionTurnsReady,
  conversation: selectedConversationSession,
  loadAllTurns: loadAllSelectedSessionTurns,
  hasCurrentTurn: hasCurrentSelectedSessionTurn,
  hasRenderableTurn: hasRenderableSelectedSessionTurn,
  loadTurn: loadSelectedSessionTurn,
  refresh: loadSelectedSessionDetail,
  state: selectedSessionDetailState,
  timelineState: selectedSessionTimelineState,
  turnBoundaryReady: selectedSessionTurnBoundaryReady,
  turnIndexKey: selectedSessionTurnIndexKey,
} = useAiSessionConversationProjection({ instanceId: () => props.instance.id, summary: selectedSession, consumer: "instance-panel" });
const thMiniAppWidgetStore = useThMiniAppWidgetStore();
const sessionThMiniAppWidget = computed(() => {
  if (!isFeatureEnabled("thMiniApps") || !supportsControlledInstanceThMiniAppWidgets(props.instance.capabilities)) return undefined;
  const session = selectedConversationSession.value || selectedSession.value;
  if (!session) return undefined;
  return thMiniAppWidgetStore.sessions[`${props.instance.id}\u0000${session.id}`]?.snapshot?.widget;
});
const sessionThMiniAppWidgetSessionId = computed(() => {
  return selectedConversationSession.value?.id || selectedSession.value?.id || "";
});
watch(
  () => [props.instance.id, sessionThMiniAppWidgetSessionId.value] as const,
  ([instanceId, sessionId]) => {
    if (!instanceId || !sessionId || !supportsControlledInstanceThMiniAppWidgets(props.instance.capabilities)) return;
    void thMiniAppWidgetStore.load(instanceId, sessionId);
  },
  { immediate: true },
);
const selectedNextInputSuggestion = computed(() => {
  const session = selectedSession.value;
  if (!session) return undefined;
  const latestTurnId = session.latestTurnRef?.id
    || aiSessionTurns(selectedConversationSession.value || session).at(-1)?.id;
  return selectNextInputSuggestion(session, latestTurnId);
});
const selectedNextInputSuggestionError = computed(() => {
  const session = selectedSession.value;
  if (!session) return undefined;
  const latestTurnId = session.latestTurnRef?.id
    || aiSessionTurns(selectedConversationSession.value || session).at(-1)?.id;
  return selectNextInputSuggestionError(session, latestTurnId);
});
const { setViewMode: persistTimelineViewMode, viewMode: timelineViewMode } = useAiSessionTimelineViewMode();
const { conversationWidth, setConversationWidth } = useAiSessionConversationWidth();
const {
  conversationToolActivityWindows,
  conversationTurnTimelines,
  loadToolActivityWindow,
  loadTurnTimeline,
  selectedTurn: selectedTimelineTurn,
  selectedTurnState: selectedTurnTimelineState,
  supportsToolActivity,
  supportsTimeline: supportsAiSessionTimeline,
} = useAiSessionTimelinePresentation({
  instance: () => props.instance,
  promptIndex: () => selectedSession.value ? promptIndexFor(selectedSession.value) : 0,
  session: selectedConversationSession,
});
const effectiveTimelineViewMode = computed(() => (
  supportsAiSessionTimeline.value
    ? timelineViewMode.value
    : "compact"
));
const showEndedSessionTriggerList = computed(() => {
  const session = selectedSession.value;
  if (!session || session.status !== "idle" || !selectedSessionTriggers.triggers.value.length) return false;
  if (effectiveTimelineViewMode.value === "full") return true;
  return promptIndexFor(session) >= promptCount(session) - 1;
});
const selectedSessionContentState = computed(() => {
  if (effectiveTimelineViewMode.value === "full") return selectedSessionTimelineState.value;
  if (selectedSessionDetailState.value !== "ready") return selectedSessionDetailState.value;
  const summary = selectedSession.value;
  const conversation = selectedConversationSession.value;
  if (!summary || !conversation) return "loading";
  if (!selectedSessionTurnBoundaryReady.value) return "loading";
  const turn = aiSessionTurns(conversation)[promptIndexFor(summary)];
  return !turn || hasRenderableSelectedSessionTurn(turn.id) ? "ready" : "loading";
});
const selectedPromptCandidate = computed<{
  content: string;
  goalObjective?: string;
  sessionId: string;
  turnId: string;
  timestamp: string;
  userMessages: AiSessionUserMessageDetail[];
} | undefined>(() => {
  const summary = selectedSession.value;
  if (!summary || selectedSessionContentState.value === "loading") return undefined;
  const session = selectedConversationSession.value || selectedSession.value;
  if (!session) return undefined;
  const promptIndex = promptIndexFor(summary);
  const turn = aiSessionTurns(session)[promptIndex];
  return {
    content: displayAiSessionTitle(session, promptIndex, t),
    goalObjective: selectedSessionContentState.value === "ready" ? turnGoalObjective(summary, turn) : undefined,
    sessionId: summary.id,
    turnId: turn?.id || "",
    timestamp: turn?.startedAt || session.startedAt,
    userMessages: selectedSessionContentState.value === "ready"
      && turn
      && "userMessages" in turn
      && Array.isArray(turn.userMessages)
      ? turn.userMessages
      : [],
  };
});
const retainedPromptSnapshot = ref<NonNullable<typeof selectedPromptCandidate.value>>();
watch(selectedPromptCandidate, (candidate) => {
  if (candidate) retainedPromptSnapshot.value = candidate;
}, { immediate: true });
const selectedPromptSnapshot = computed(() => {
  const snapshot = retainedPromptSnapshot.value;
  const summary = selectedSession.value;
  if (!snapshot || !summary || snapshot.sessionId !== summary.id || !selectedSessionTurnBoundaryReady.value) return undefined;
  const session = selectedConversationSession.value || summary;
  const turn = aiSessionTurns(session)[promptIndexFor(summary)];
  if (snapshot.turnId && (!turn || snapshot.turnId !== turn.id)) return undefined;
  if (!snapshot.turnId && turn) return undefined;
  return snapshot;
});
// Keep the outgoing prompt block mounted while the incoming session is loading.
// Unmounting it collapses the prompt stage and pulls the whole conversation
// upward until the new prompt arrives; the prompt transition animates the
// eventual replacement from the retained height.
const displayedPromptSnapshot = computed(() => {
  const snapshot = selectedPromptSnapshot.value;
  if (snapshot) return snapshot;
  const summary = selectedSession.value;
  const retained = retainedPromptSnapshot.value;
  if (!summary || !retained || retained.sessionId === summary.id) return undefined;
  return selectedSessionContentState.value === "loading" ? retained : undefined;
});
const displayedPromptKey = computed(() => {
  const snapshot = displayedPromptSnapshot.value;
  if (!snapshot) return "";
  return `${snapshot.sessionId}\u0000${snapshot.turnId || snapshot.timestamp}`;
});
const selectedSessionFolderName = computed(() => {
  const session = selectedSession.value;
  if (!session) return t("sessions.board.unknownFolder");
  const folder = session.cwdFolderId
    ? (props.nodeLocalFolders || []).find((candidate) => candidate.id === session.cwdFolderId)
    : undefined;
  return folder
    ? nodeLocalFolderDisplayName(folder, locale.value as string)
    : aiSessionBasename(session.cwd) || t("sessions.board.unknownFolder");
});
const selectedSessionRuntimePath = computed(() => {
  const session = selectedSession.value;
  if (!session) return "";
  if (session.cwd) return session.cwd;
  return session.cwdFolderId
    ? (props.nodeLocalFolders || []).find((candidate) => candidate.id === session.cwdFolderId)?.path || ""
    : "";
});
const selectedSessionFolderPath = computed(() => selectedSessionRuntimePath.value || t("sessions.board.unknownPath"));
const canCopySelectedSessionFolderPath = computed(() => selectedSessionRuntimePath.value !== "");
const canOpenSelectedSessionFolder = computed(() => Boolean(
  selectedSession.value
  && selectedSessionRuntimePath.value
  && desktopRuntimePathAccess(props.instance) === "desktop-local"
  && canOpenDesktopLocalPath()
));
const canOpenSelectedSessionFolderInFileManager = computed(() => Boolean(selectedSession.value && selectedSessionRuntimePath.value));
const selectedSessionFolderMenuEnabled = computed(() => canCopySelectedSessionFolderPath.value || canOpenSelectedSessionFolder.value || canOpenSelectedSessionFolderInFileManager.value);

async function copyRuntimePathToClipboard(path: string) {
  if (!path || !navigator.clipboard?.writeText) {
    showControlPlaneToast(t("sessions.actions.copyFailed"), "error");
    return;
  }
  try {
    await navigator.clipboard.writeText(path);
    showControlPlaneToast(t("sessions.actions.copied"), "success");
  } catch {
    showControlPlaneToast(t("sessions.actions.copyFailed"), "error");
  }
}

async function openSelectedSessionFolder() {
  if (!canOpenSelectedSessionFolder.value) return;
  const result = await openDesktopLocalPath(selectedSessionRuntimePath.value);
  if (!result.ok) showControlPlaneToast(t("sessions.panel.openInFileManagerFailed"), "error");
}

function openSelectedSessionFolderInFileManager() {
  if (!canOpenSelectedSessionFolderInFileManager.value || !selectedSession.value) return;
  openMarkdownFile(selectedSession.value, selectedSessionRuntimePath.value);
}

async function copySelectedSessionFolderPath() {
  if (!canCopySelectedSessionFolderPath.value) return;
  await copyRuntimePathToClipboard(selectedSessionRuntimePath.value);
}
const instanceActionMenu = computed(() => {
  const { activeActionLabel, canExportConfig, isClosingAllSessions, isInstanceActionBusy } = props;
  if (!activeActionLabel || !canExportConfig || !isClosingAllSessions || !isInstanceActionBusy) return undefined;
  const sessionCount = (props.instance.aiSessions?.sessions || []).filter((session) => session.actions?.close !== false).length;
  return {
    activeActionLabel,
    aiSessionCount: () => sessionCount,
    canExportConfig,
    instance: props.instance,
    isClosingAllSessions,
    isInstanceActionBusy,
  };
});
const selectedSessionInstanceName = computed(() => props.instance.name || props.instance.id);
const selectedSessionNodeName = computed(() => props.instance.node?.name || props.instance.nodeId);
const selectedSessionAgentIcon = computed<AiAgentId | undefined>(() => {
  const agent = selectedSession.value?.agent;
  return isAiAgentId(agent) ? agent : undefined;
});

async function setTimelineViewMode(value: unknown) {
  if (value !== "compact" && value !== "full") return;
  const enteringFullTimeline = value === "full" && timelineViewMode.value !== "full";
  persistTimelineViewMode(value);
  if (value === "compact") return;
  if (!enteringFullTimeline) return;
  await nextTick();
  scrollFollow?.jumpLatest();
  handleDetailScroll();
}

const repositoryAiAgent = computed<"codex" | "claude" | "opencode" | undefined>(() => {
  const agent = selectedSession.value?.agent;
  return agent === "codex" || agent === "claude" || agent === "opencode" ? agent : undefined;
});
const compactAiSessionLayout = useMediaQuery("(max-width: 920px)");
const sessionListCompact = computed(() => !props.dockList && !props.creationOnly && !props.detailOnly && (aiSessionListController?.compact.value ?? compactAiSessionLayout.value));
const sessionListFloating = computed(() => aiSessionListController?.floating.value === true);
const sessionListInDrawer = computed(() => sessionListCompact.value && !sessionListFloating.value);
const sessionListCollapsed = computed(() => !sessionListCompact.value && aiSessionListController?.collapsed.value === true);
const detailHeadActionsOverflow = ref<DetailHeadActionsOverflow>({ collapsed: false, expandedActionsWidth: 0 });
// The head actions live in the same row cell as the session context, so they move into the "..."
// menu whenever the pane can no longer show the context next to them.
const detailHeadActionsInMenu = computed(() => compactAiSessionLayout.value || detailHeadActionsOverflow.value.collapsed);
const supportsSessionListHoverPreview = useMediaQuery("(hover: hover) and (pointer: fine)");
if (aiSessionListController) {
  watch(panelBounds.width, aiSessionListController.updateWidth, { immediate: true });
  onBeforeUnmount(aiSessionListController.resetLayout);
} else {
  watch(compactAiSessionLayout, (compact) => {
    if (!compact) sessionListOverlayOpen.value = false;
  });
}
function keepCompactActionsMenuOpenForRepository(event: Event) {
  const originalEvent = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent;
  const target = originalEvent?.target;
  if (target instanceof Element && target.closest(".repository-environment-popover")) event.preventDefault();
}
const newSessionOpen = ref(false);
const newSessionStoryId = ref(props.creationStoryId || "");
const activeNewSessionStoryId = computed(() => props.creationOnly ? props.creationStoryId : newSessionStoryId.value || undefined);
const initialCreationInstanceId = props.instance.id;
const newSessionHeroEl = ref<HTMLElement>();
const newSessionHeroResizing = ref(false);
const newSessionHeroMode = computed(() => props.hideNewSessionTitle ? "assistant" : "title");
let newSessionHeroResizeTimer: ReturnType<typeof setTimeout> | undefined;
let newSessionHeroResizeRevision = 0;

function finishNewSessionHeroResize() {
  newSessionHeroResizeTimer = undefined;
  newSessionHeroResizing.value = false;
  const hero = newSessionHeroEl.value;
  if (!hero) return;
  hero.style.transition = "none";
  hero.style.height = "";
  void hero.offsetHeight;
  hero.style.transition = "";
}

watch(newSessionHeroMode, async (_mode, previousMode) => {
  const hero = newSessionHeroEl.value;
  if (!hero || !previousMode) return;
  const revision = ++newSessionHeroResizeRevision;
  const from = hero.getBoundingClientRect().height;
  newSessionHeroResizing.value = true;
  await nextTick();
  if (revision !== newSessionHeroResizeRevision || !newSessionHeroEl.value) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    finishNewSessionHeroResize();
    return;
  }
  const to = newSessionHeroEl.value.getBoundingClientRect().height;
  if (Math.abs(to - from) < 1) {
    finishNewSessionHeroResize();
    return;
  }
  const target = newSessionHeroEl.value;
  target.style.transition = "none";
  target.style.height = `${from}px`;
  void target.offsetHeight;
  target.style.transition = "";
  target.style.height = `${to}px`;
  if (newSessionHeroResizeTimer) clearTimeout(newSessionHeroResizeTimer);
  newSessionHeroResizeTimer = setTimeout(() => {
    if (revision === newSessionHeroResizeRevision) finishNewSessionHeroResize();
  }, 240);
});
const selectedForkTurn = computed(() => {
  const session = selectedSession.value;
  if (!session || session.actions?.fork !== true) return undefined;
  const turn = aiSessionTurns(session)[promptIndexFor(session)];
  return turn?.status === "completed" && turn.providerTurnId ? turn : undefined;
});
const showNewSession = computed(() => !props.dockList && (props.creationOnly || newSessionOpen.value || !selectedSession.value));
const selectedListSessionId = computed(() => showNewSession.value ? undefined : selectedHierarchySessionId.value);
const newSessionApp = ref(props.creationMode === "preset" ? props.creationInitialPreset?.agent || "" : "");
const modelsQuery = useModelsQuery();
const newSessionModelSelection = ref<AiSessionModelSelection | undefined>(props.creationMode === "preset" ? props.creationInitialPreset?.modelSelection : undefined);
const { models: codexSubscriptionCatalog, snapshot: codexAccount, capabilities: subscriptionCapabilities, modelsLoading, ready: codexReady, usage: codexUsage } = useCodexSubscription(() => props.instance, "models");
const codexSubscription = computed(() => codexReady.value ? {
  email: codexAccount.value?.account?.email,
  windows: subscriptionCapabilities.value.usage ? codexUsage.value?.windows : undefined,
} : undefined);
const codexSubscriptionState = computed(() => {
  const account = codexAccount.value;
  if (modelsLoading.value) return "loading";
  if (account?.reloadRequired) return "reload";
  if (account?.loginPending) return "pending";
  if (account?.state === "authenticated") return "authenticated";
  return account?.state === "not-authenticated" ? "signed-out" : "unavailable";
});
const modelSelectionPendingSessionId = ref("");
const newSessionReasoningEffort = ref<AiSessionReasoningEffort>(AI_SESSION_DEFAULT_REASONING_EFFORT);
if (props.creationMode === "preset" && props.creationInitialPreset?.reasoningEffort) {
  newSessionReasoningEffort.value = props.creationInitialPreset.reasoningEffort;
}
const reasoningEffortPending = ref<{ sessionId: string; target: AiSessionReasoningEffort }>();
const newSessionModelGroups = computed(() => deriveAiSessionModelGroups({
  entities: modelsQuery.data.value || [],
  assignment: props.instance.modelSelection,
  agent: newSessionApp.value,
  nodeId: props.instance.nodeId,
  mode: "create",
  capability: modelSelectionCapability(newSessionApp.value),
}));
const newSessionBuiltinModelGroup = computed(() => deriveAiSessionBuiltinModelGroup({
  agent: newSessionApp.value,
  models: codexSubscriptionCatalog.value,
  mode: "create",
  providerName: t("sessions.composer.codexSubscription"),
  capability: modelSelectionCapability(newSessionApp.value),
}));
const selectedSessionModelGroups = computed(() => {
  const session = selectedSession.value;
  if (!session) return [];
  return deriveAiSessionModelGroups({
    entities: modelsQuery.data.value || [],
    assignment: props.instance.modelSelection,
    agent: session.agent,
    nodeId: props.instance.nodeId,
    mode: "existing",
    currentSelection: session.modelSelection,
    capability: modelSelectionCapability(session.agent),
  });
});
const selectedSessionBuiltinModelGroup = computed(() => {
  const session = selectedSession.value;
  if (!session) return undefined;
  return deriveAiSessionBuiltinModelGroup({
    agent: session.agent,
    models: codexSubscriptionCatalog.value,
    mode: "existing",
    providerName: t("sessions.composer.codexSubscription"),
    currentSelection: session.modelSelection,
    capability: modelSelectionCapability(session.agent),
  });
});
const selectedSessionModelDisplay = computed(() => {
  const session = selectedSession.value;
  return session?.modelSelection;
});
const selectedSessionModelSelectionEnabled = computed(() => aiSessionModelSelectionAllowed(
  modelSelectionCapability(selectedSession.value?.agent || ""),
  "existing",
));
const newSessionReasoningEffortCapability = computed(() => reasoningEffortCapability(newSessionApp.value));
const selectedSessionReasoningEffortCapability = computed(() => reasoningEffortCapability(selectedSession.value?.agent || ""));
const newSessionFolderId = ref("");
const newSessionDraftKey = computed(() => {
  if (props.dockList) return "";
  if (props.creationDock) return `new-app:${props.creationDock.key}` + (props.creationStoryId ? `:${props.creationStoryId}` : "");
  if (props.creationOnly && props.creationStoryId) return aiSessionStoryCreationDraftKey(props.creationStoryId);
  return aiSessionCreationDraftKey(props.instance.id);
});
const activeNewSessionDraftKey = ref(newSessionDraftKey.value);
const newSessionAttachmentDraftKey = computed(() => props.creationMode === "preset" ? "" : activeNewSessionDraftKey.value);
const initialNewSessionDraft = props.creationMode === "preset"
  ? { value: props.creationInitialPrompt || "", bindings: [] }
  : loadAiSessionDraftPayload(activeNewSessionDraftKey.value);
const newSessionDraft = ref(initialNewSessionDraft.value);
const newSessionMentionBindings = ref(initialNewSessionDraft.bindings);
const newSessionFolderQuery = ref("");
const newSessionFolderSearchEl = ref<HTMLInputElement>();
const newSessionBranchQuery = ref("");
const collapsedNewSessionBranchFolders = ref(new Set<string>());
const newSessionWorkspace = ref<RepositoryAiSessionWorkspace>();
const newSessionWorkspaceMode = ref<"current-folder" | "worktree">(props.creationMode === "preset" ? props.creationInitialPreset?.gitSelection?.mode || "current-folder" : "current-folder");
const newSessionBranch = ref(props.creationMode === "preset" ? props.creationInitialPreset?.gitSelection?.branch || "" : "");
const newSessionWorktreeId = ref("");
const creationInheritedWorktreeId = ref("");
const newSessionWorktreeQuery = ref("");
const newSessionWorktreeDialogOpen = ref(false);
const newSessionManagedWorktreeBranch = ref("");
const newSessionWorktreeBranchName = ref("");
const newSessionWorktreeStartRef = ref("HEAD");
const newSessionCreateNewWorktree = ref(false);
const newSessionWorktreeCreating = ref(false);
const newSessionWorkspaceLoading = ref(false);
const switchingNewSessionBranch = ref(false);
let newSessionWorkspaceRevision = 0;
const launchingNewSession = ref(false);
const newSessionCreateAttempt = ref<{
  clientRequestId: string;
  fingerprint: string;
  uploadedAttachments?: AiSessionMessageAttachmentRef[];
}>();
const savingNewSessionPermission = ref(false);
const choosingNewSessionFolder = ref(false);
const newSessionPermissionMode = ref<AiSessionPermissionMode>(props.creationMode === "preset"
  ? props.creationInitialPreset?.permissionMode || props.instance.config.defaultCodexPermissionMode
  : props.instance.config.defaultCodexPermissionMode);
const newSessionComposerBusy = computed(() => launchingNewSession.value || savingNewSessionPermission.value || choosingNewSessionFolder.value || switchingNewSessionBranch.value || newSessionWorktreeCreating.value);
const creationComposerBusy = computed(() => newSessionComposerBusy.value || Boolean(props.creationSubmitting));
const aiSessionLaunchableApps = computed(() => (props.launchableApps || []).filter((app) => {
  const capability = directoryAiSessionProviderCapability(props.instance.capabilities?.features, app.id);
  // Compatibility for older directory snapshots that do not publish provider
  // capabilities: preserve the historical Codex creation path only.
  return capability ? capability.actions.create === true : app.id === "codex";
}));
const terminalLaunchAppId = computed(() => terminalAppIdForLaunchableApps(props.launchableApps));
const composerBrowserAvailable = computed(() => canUseDesktopBrowserContext()
  && (supportsBrowserTunnel(props.instance.capabilities) || supportsDirectoryBrowserTunnel(props.instance.capabilities)));
const selectedSessionLocalActions = computed<AiSessionComposerLocalActionName[]>(() => aiSessionComposerLocalActions({
  session: selectedSession.value,
  sideChatContext: props.sideChatAvailable === true,
  browserAvailable: composerBrowserAvailable.value,
  terminalAvailable: Boolean(terminalLaunchAppId.value),
}));

function modelSelectionCapability(agent: string) {
  // Controlled-instance capabilities are wrapped in the public `features` document.
  // Passing the outer record makes the directory helper normalize to unsupported,
  // which silently hides the model picker even when the runtime advertises it.
  return normalizeAiSessionModelSelectionCapabilities(directoryAiSessionProviderCapability(props.instance.capabilities?.features, agent));
}

function builtinProviderSupported(agent: string) {
  return agent === "codex" && subscriptionCapabilities.value.status;
}

function reasoningEffortCapability(agent: string) {
  return normalizeAiSessionReasoningEffortCapabilities(directoryAiSessionProviderCapability(props.instance.capabilities?.features, agent));
}

function supportedCreationReasoningEffort(agent: string, effort?: AiSessionReasoningEffort) {
  return effort && supportedAiSessionReasoningEfforts(agent).includes(effort) ? effort : AI_SESSION_DEFAULT_REASONING_EFFORT;
}

function providerPermissionModes(agent: string) {
  return directoryAiSessionProviderCapability(props.instance.capabilities?.features, agent)?.permissionModes || [];
}

watch([newSessionModelGroups, newSessionBuiltinModelGroup, modelsLoading], ([groups, builtin, loading]) => {
  const current = newSessionModelSelection.value;
  if (props.creationMode === "preset" && props.instance.id === initialCreationInstanceId && current
    && Boolean(props.creationInitialPreset?.modelSelection)
    && sameModelSelectionRef(current, props.creationInitialPreset!.modelSelection!)) return;
  newSessionModelSelection.value = resolveAiSessionModelSelection(current, groups, builtin, loading && builtinProviderSupported(newSessionApp.value));
}, { immediate: true });
watch([() => props.instance.id, newSessionApp, newSessionReasoningEffortCapability], ([, agent, capability]) => {
  if (!capability.selectAtCreate) newSessionReasoningEffort.value = undefined;
  else if (props.creationMode !== "preset") {
    newSessionReasoningEffort.value = supportedCreationReasoningEffort(agent, loadAiSessionCreationPreferences(agent).reasoningEffort);
  } else if (agent === "codex" && !newSessionReasoningEffort.value) {
    newSessionReasoningEffort.value = AI_SESSION_DEFAULT_REASONING_EFFORT;
  }
}, { immediate: true });
watch(visibleAiSessions, (sessions) => {
  const pending = reasoningEffortPending.value;
  if (pending && sessions.find((session) => session.id === pending.sessionId)?.reasoningEffort === pending.target) {
    reasoningEffortPending.value = undefined;
  }
});
const createdNewSessionFolders = ref<NodeLocalFolder[]>([]);
const pathGroupRenameTarget = ref<NodeLocalFolder>();
const pathGroupRenameDraft = ref("");
const renamingPathGroup = ref(false);
const canSubmitPathGroupRename = computed(() => Boolean(
  pathGroupRenameTarget.value
  && pathGroupRenameDraft.value.trim()
  && pathGroupRenameDraft.value.trim() !== pathGroupRenameTarget.value.name
  && !renamingPathGroup.value,
));
const INSTANCE_WORKSPACE_FOLDER_ID = "__instance_workspace__";
type NewSessionFolderOption = Pick<NodeLocalFolder, "id" | "name" | "path" | "origin" | "localizedNames"> & { cwdFolderId?: string };
const knownNewSessionFolders = computed(() => [...(props.nodeLocalFolders || []), ...createdNewSessionFolders.value]);
const newSessionFolders = computed<NewSessionFolderOption[]>(() => {
  const folders = knownNewSessionFolders.value;
  if (instanceCwdFolderAccess(props.instance) === "none") {
    const workspacePath = props.instance.runtime?.workspacePath || props.instance.workspace.path || "/workspace";
    return [{
      id: INSTANCE_WORKSPACE_FOLDER_ID,
      name: nodePathName(workspacePath),
      path: workspacePath,
    }] satisfies NewSessionFolderOption[];
  }
  return selectableInstanceCwdFolders(props.instance, folders).map((folder) => ({
    id: folder.id,
    cwdFolderId: folder.id,
    name: nodeLocalFolderDisplayName(folder, locale.value as string),
    localizedNames: folder.localizedNames,
    path: folder.path,
    origin: folder.origin,
  }));
});
const newSessionFolderPathsByInstance = new Map<string, string>();
watch(newSessionFolderId, (folderId) => {
  const folder = newSessionFolders.value.find((candidate) => candidate.id === folderId);
  if (folder) newSessionFolderPathsByInstance.set(props.instance.id, folder.path);
}, { immediate: true, flush: "sync" });
async function registerNewSessionFolder(nodeId: string, input: { name: string; path: string }) {
  const instanceId = props.instance.id;
  const folder = await createOrReuseNodeLocalFolder({
    createFolder: () => createNodeLocalFolder(nodeId, input),
    knownFolders: knownNewSessionFolders.value,
    loadFolders: listNodeLocalFolders,
    nodeId,
    path: input.path,
  });
  if (props.instance.id !== instanceId || props.instance.nodeId !== nodeId) return folder;
  if (!(props.nodeLocalFolders || []).some((candidate) => candidate.id === folder.id)) {
    createdNewSessionFolders.value = [...createdNewSessionFolders.value.filter((candidate) => candidate.id !== folder.id), folder];
  }
  newSessionFolderId.value = folder.id;
  return folder;
}

function registeredPathGroupFolder(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  if (group.kind !== "path") return undefined;
  if (!group.cwdFolderId) return undefined;
  return [...(props.nodeLocalFolders || []), ...createdNewSessionFolders.value]
    .find((folder) => folder.id === group.cwdFolderId);
}

const canOpenPathGroupFolder = computed(() => desktopRuntimePathAccess(props.instance) === "desktop-local" && canOpenDesktopLocalPath());

function pathGroupSession(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  if (group.kind !== "path") return undefined;
  return "sessions" in group ? group.sessions[0]?.session : group.items[0]?.item;
}

function canOpenPathGroupInFileManager(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  return Boolean(group.path && pathGroupSession(group));
}

function canRenamePathGroup(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  if (group.kind !== "path") return false;
  return Boolean(registeredPathGroupFolder(group) && nodeSupportsLocalFolderNameUpdate(props.instance.node));
}

async function copyPathGroupPath(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  if (group.kind !== "path") {
    showControlPlaneToast(t("sessions.actions.copyFailed"), "error");
    return;
  }
  await copyRuntimePathToClipboard(group.path);
}

async function openPathGroupFolder(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  if (group.kind !== "path") return;
  const result = await openDesktopLocalPath(group.path);
  if (!result.ok) showControlPlaneToast(t("sessions.panel.openInFileManagerFailed"), "error");
}

function openPathGroupInFileManager(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  const session = pathGroupSession(group);
  if (!session || !group.path) return;
  openMarkdownFile(session, group.path);
}

function openPathGroupRename(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  const folder = registeredPathGroupFolder(group);
  if (!folder || !nodeSupportsLocalFolderNameUpdate(props.instance.node)) return;
  pathGroupRenameTarget.value = folder;
  pathGroupRenameDraft.value = folder.name;
}

function setPathGroupRenameOpen(open: boolean) {
  if (open || renamingPathGroup.value) return;
  pathGroupRenameTarget.value = undefined;
  pathGroupRenameDraft.value = "";
}

async function submitPathGroupRename() {
  const folder = pathGroupRenameTarget.value;
  const name = pathGroupRenameDraft.value.trim();
  if (!folder || !name || !canSubmitPathGroupRename.value) return;
  renamingPathGroup.value = true;
  let succeeded = false;
  try {
    const updated = await updateNodeLocalFolder(folder.nodeId, folder.id, { name });
    createdNewSessionFolders.value = createdNewSessionFolders.value.map((candidate) => candidate.id === updated.id ? updated : candidate);
    await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodeLocalFolders(folder.nodeId) });
    succeeded = true;
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.renameProjectFailed")), "error");
  } finally {
    renamingPathGroup.value = false;
    if (succeeded) setPathGroupRenameOpen(false);
  }
}
const newProjectPicker = useNodeStorageFolderPicker({
  createFolder: registerNewSessionFolder,
  errorText: (error) => translateApiError(error, t),
  loadFolders: listNodeFolderTree,
  loadPage: listNodeFolderPage,
  loadPlaces: listNodeFolderPlaces,
  refresh: async () => {
    await queryClient.invalidateQueries({ queryKey: ["control-plane-node-local-folders", props.instance.nodeId] });
  },
});
watch(() => props.instance.id, newProjectPicker.close);
const newSessionFolderGroups = computed(() => {
  const matchingFolders = filterInstanceCwdFolders(newSessionFolders.value, newSessionFolderQuery.value, locale.value as string);
  const { pinned, builtin, user } = partitionInstanceCwdFolders(matchingFolders, props.creationPinnedFolderIds);
  return [
    { id: "pinned", folders: pinned },
    { id: "builtin", folders: builtin },
    { id: "user", folders: user },
  ].filter((group) => group.folders.length > 0);
});
const filteredNewSessionBranches = computed(() => {
  const query = newSessionBranchQuery.value.trim().toLowerCase();
  return (newSessionWorkspace.value?.branches || []).filter((branch) => !query || branch.name.toLowerCase().includes(query));
});
const usesExistingWorktreePicker = computed(() => newSessionWorkspaceMode.value === "worktree");
const canSelectNewSessionWorktreeMode = computed(() => Boolean(newSessionWorkspace.value?.snapshotId));
const filteredNewSessionWorktrees = computed(() => {
  const query = newSessionWorktreeQuery.value.trim().toLocaleLowerCase();
  return (newSessionWorkspace.value?.worktrees || []).filter((worktree) => !query || [
    newSessionWorktreeLabel(worktree),
    newSessionWorktreeMeta(worktree),
  ].some((value) => value.toLocaleLowerCase().includes(query)));
});
const showNewSessionWorkspaceTarget = computed(() => {
  const workspace = newSessionWorkspace.value;
  if (workspace?.availability !== "available") return false;
  if (usesExistingWorktreePicker.value) return Boolean(workspace.snapshotId);
  return Boolean(workspace.branches.length && (props.creationMode !== "preset" || newSessionWorkspaceMode.value === "worktree"));
});
type NewSessionBranchTreeFolder = { children: NewSessionBranchTreeNode[]; id: string; kind: "folder"; label: string };
type NewSessionBranchTreeLeaf = { branch: RepositoryAiSessionWorkspaceBranch; id: string; kind: "branch"; label: string };
type NewSessionBranchTreeNode = NewSessionBranchTreeFolder | NewSessionBranchTreeLeaf;
type VisibleNewSessionBranchTreeNode =
  | { count: number; depth: number; expanded: boolean; id: string; kind: "folder"; label: string }
  | { branch: RepositoryAiSessionWorkspaceBranch; depth: number; id: string; kind: "branch"; label: string };
const newSessionBranchTree = computed(() => buildNewSessionBranchTree(filteredNewSessionBranches.value));
const visibleNewSessionBranches = computed(() => flattenNewSessionBranchTree(newSessionBranchTree.value));
const newSessionFolder = computed(() => newSessionFolders.value.find((folder) => folder.id === newSessionFolderId.value));
const creationSubmitReady = computed(() => Boolean(
  !props.creationSubmitDisabled
  && !creationComposerBusy.value
  && newSessionApp.value
  && newSessionFolder.value
  && (newSessionDraft.value.trim() || newSessionAttachments.value.length)
  && (!newSessionWorkspaceLoading.value || newSessionWorkspace.value)
  && (!usesExistingWorktreePicker.value || newSessionManagedWorktreeBranch.value || newSessionCreateNewWorktree.value || newSessionWorktreeId.value),
));
watch(creationSubmitReady, (ready) => emit("update:creationSubmitReady", ready), { immediate: true });
const newSessionProjectLabel = computed(() => newSessionFolder.value?.name || t("sessions.panel.chooseProject"));
function focusNewSessionFolderSearch(event: Event) {
  event.preventDefault();
  void nextTick(() => newSessionFolderSearchEl.value?.focus());
}
const newSessionSelectedBranchLabel = computed(() => {
  const selected = newSessionWorkspace.value?.branches.find((branch) => branch.name === newSessionBranch.value);
  if (!selected) return t("sessions.panel.chooseBranch");
  return newSessionBranchDetached(selected)
    ? `${selected.name} (${t("sessions.panel.detached")})`
    : selected.name;
});
const newSessionWorkspaceTargetLabel = computed(() => {
  if (!usesExistingWorktreePicker.value) return newSessionSelectedBranchLabel.value;
  if (newSessionManagedWorktreeBranch.value) {
    const branch = newSessionWorkspace.value?.branches.find((candidate) => candidate.name === newSessionManagedWorktreeBranch.value);
    return branch && newSessionWorktreeBranchDetached(branch)
      ? `${branch.name} (${t("sessions.panel.detached")})`
      : newSessionManagedWorktreeBranch.value;
  }
  if (newSessionCreateNewWorktree.value) return newSessionWorktreeBranchName.value || t("sessions.panel.newWorktree");
  const selected = newSessionWorkspace.value?.worktrees?.find((worktree) => worktree.id === newSessionWorktreeId.value);
  return selected ? newSessionWorktreeLabel(selected) : t("sessions.panel.chooseWorktree");
});
const newSessionWorktreeDialogInitialSelection = computed<NewWorktreeSelection | undefined>(() => {
  if (newSessionCreateNewWorktree.value) {
    return {
      mode: "new-branch",
      branchName: newSessionWorktreeBranchName.value,
      startRef: newSessionWorktreeStartRef.value || newSessionWorkspace.value?.currentBranch || "HEAD",
    };
  }
  const branchName = newSessionManagedWorktreeBranch.value || newSessionWorkspace.value?.currentBranch;
  return branchName ? { mode: "existing-branch", branchName } : undefined;
});
const queryClient = useQueryClient();
const sidebarEl = ref<HTMLElement>();
const historyMode = ref(Boolean(props.initialHistoryMode));
const dockHistoryDetail = computed(() => props.dockList && historyMode.value && Boolean(selectedHistoryId.value));
const historyInitialTurnId = ref<string>();
const activeInitialTurnId = ref<string>();
const workbenchHistorySelection = inject(workbenchHistoryTarget, undefined);
const historyItems = ref<AiSessionHistoryItem[]>([]);
const historyLoading = ref(false);
const historyError = ref("");
const selectedHistoryId = ref("");
const historyDetail = ref<AiSessionHistoryDetail>();
const historyCanResume = computed(() => {
  const agent = historyDetail.value?.item.agent;
  return agent ? supportsAiSessionHistoryResume(agent, directoryAiSessionProviderCapability(props.instance.capabilities?.features, agent)) : false;
});
const historyDetailLoading = ref(false);
const historyDetailError = ref("");
const resumingHistoryId = ref("");
const historyModelSelection = ref<AiSessionModelSelection>();
const historyReasoningEffort = ref<AiSessionReasoningEffort>();
const historyMessageDraft = ref("");
const historyMessageAttachments = ref<AiSessionComposerAttachment[]>([]);
const historyModelGroups = computed(() => {
  const item = historyDetail.value?.item;
  if (!item || item.creationSource !== "ai-session") return [];
  return deriveAiSessionModelGroups({
    entities: modelsQuery.data.value || [],
    assignment: props.instance.modelSelection,
    agent: item.agent,
    nodeId: props.instance.nodeId,
    mode: "resume",
    currentSelection: item.modelSelection,
    capability: modelSelectionCapability(item.agent),
  });
});
const historyBuiltinModelGroup = computed(() => {
  const item = historyDetail.value?.item;
  if (!item || item.creationSource !== "ai-session") return undefined;
  return deriveAiSessionBuiltinModelGroup({
    agent: item.agent,
    models: codexSubscriptionCatalog.value,
    mode: "resume",
    providerName: t("sessions.composer.codexSubscription"),
    currentSelection: item.modelSelection,
    capability: modelSelectionCapability(item.agent),
  });
});
const historyModelSelectionEnabled = computed(() => aiSessionModelSelectionAllowed(
  modelSelectionCapability(historyDetail.value?.item.agent || ""),
  "resume",
));
const historyReasoningEffortEnabled = computed(() => Boolean(
  historyDetail.value?.item.creationSource === "ai-session"
  && reasoningEffortCapability(historyDetail.value.item.agent).selectAtCreate,
));
// An unsupported resume leaves no catalog to pick from; keep showing the
// resumed session's own model instead of an empty, misleading selection. When
// the catalog does have the model, prefer its current label so a rename is
// reflected without losing the stored stable identity.
const historyModelDisplay = computed(() => {
  const selection = historyModelSelection.value || historyDetail.value?.item.modelSelection;
  if (!selection) return undefined;
  const options = [...historyModelGroups.value.flatMap((group) => group.models), ...(historyBuiltinModelGroup.value?.models ?? [])];
  const option = options.find((model) => sameModelSelectionRef(model, selection));
  return option
    ? { ...selection, modelName: option.modelName, modelUpstreamName: option.modelUpstreamName ?? selection.modelUpstreamName }
    : selection;
});
watch([historyModelGroups, historyBuiltinModelGroup, modelsLoading], ([groups, builtin, loading]) => {
  historyModelSelection.value = resolveAiSessionModelSelection(
    historyModelSelection.value, groups, builtin, loading && builtinProviderSupported(historyDetail.value?.item.agent || ""),
  );
});
let currentListScrollTop = 0;
let historyDetailRevision = 0;
let promptSelectionRevision = 0;
const collapsedPathGroups = reactive<Record<string, boolean>>(
  loadCollapsedAiSessionPathGroups(props.instance.id, "current"),
);
const collapsedHistoryPathGroups = reactive<Record<string, boolean>>(
  loadCollapsedAiSessionPathGroups(props.instance.id, "history"),
);
const messageDraft = ref("");
function addResponseToConversation(content: string) {
  messageDraft.value = [messageDraft.value.trimEnd(), content.trim()].filter(Boolean).join("\n\n");
  void nextTick(() => composerEl.value?.focus?.());
}
const messageMentionBindings = ref<AiSessionMentionBinding[]>([]);
const queueComposerEdit = ref<{
  queueId: string;
  originalMessage: string;
  originalAttachmentIds: string[];
  previousDraft: string;
  previousAttachments: AiSessionComposerAttachment[];
  previousMentionBindings: AiSessionMentionBinding[];
}>();
const goalComposerEdit = ref<{
  sessionId: string;
  originalObjective: string;
  previousDraft: string;
  previousAttachments: AiSessionComposerAttachment[];
  previousMentionBindings: AiSessionMentionBinding[];
}>();
const newSessionAttachments = useAiSessionAttachmentDraft(newSessionAttachmentDraftKey);
let attachmentDraftReady = Promise.resolve();
const messageAttachments = useAiSessionAttachmentDraft(
  computed(() => selectedSession.value?.id || ""),
  { persistWhen: () => !queueComposerEdit.value && !goalComposerEdit.value, onRestore: (ready) => { attachmentDraftReady = ready; } },
);
const controlPlaneSettings = useControlPlaneSettingsQuery();
const mentionTrigger = computed(() => controlPlaneSettings.data.value?.mentionTrigger || "@");
const commandTrigger = computed(() => controlPlaneSettings.data.value?.commandTrigger || "/");
const workbenchMentionInstances = inject(aiSessionMentionInstancesKey, undefined);
const mentionInstances = computed(() => workbenchMentionInstances?.value ?? [props.instance]);
const mentionContext = computed(() => {
  const session = selectedSession.value;
  if (!session?.cwd) return undefined;
  return aiSessionSessionMentionContext({
    instanceId: props.instance.id,
    sessionId: session.id,
    provider: session.agent,
    cwd: session.cwd,
    capabilities: props.instance.capabilities,
    runtimeType: props.instance.runtime?.type,
    runtimePathAccess: desktopRuntimePathAccess(props.instance),
  });
});
const newSessionMentionWorkspaceSelection = computed<AiSessionWorkspaceSelection | undefined>(() => {
  if (newSessionWorkspaceMode.value !== "worktree") return undefined;
  // New worktrees do not have a runtime cwd until create starts.
  if (newSessionCreateNewWorktree.value || newSessionManagedWorktreeBranch.value) return undefined;
  const workspace = newSessionWorkspace.value;
  if (workspace?.availability !== "available" || !workspace.repositoryContextId || !newSessionWorktreeId.value) return undefined;
  return { type: "worktree", repositoryContextId: workspace.repositoryContextId, worktreeId: newSessionWorktreeId.value };
});
const newSessionMentionContext = computed(() => {
  const folder = newSessionFolder.value;
  const workspaceSelection = newSessionMentionWorkspaceSelection.value;
  const cwd = newSessionWorkspaceMode.value === "worktree" && !workspaceSelection ? "" : folder?.path || "";
  return aiSessionCreationMentionContext({
    instanceId: props.instance.id,
    provider: newSessionApp.value,
    cwd,
    capabilities: props.instance.capabilities,
    instances: mentionInstances.value,
    includeAiSessions: props.creationMode !== "preset",
    includeAppResources: Boolean(props.creationDock),
    ...(folder?.cwdFolderId ? { cwdFolderId: folder.cwdFolderId } : {}),
    ...(workspaceSelection ? { workspaceSelection } : {}),
    runtimeType: props.instance.runtime?.type,
    runtimePathAccess: cwd ? desktopRuntimePathAccess(props.instance) : undefined,
  });
});
const creationMention = props.creationDock ? useDockMention({
  value: newSessionDraft,
  bindings: newSessionMentionBindings,
  candidate: () => props.creationDock?.mention,
  context: () => newSessionMentionContext.value,
  trigger: () => mentionTrigger.value,
  editing: () => false,
}) : undefined;
const detailEl = ref<HTMLElement>();
const composerEl = ref<InstanceType<typeof AiSessionComposer>>();
const newSessionComposerEl = ref<InstanceType<typeof AiSessionComposer>>();
const composerStackEl = ref<HTMLElement>();
const detailScrolled = ref(false);
const detailConversationTransitioning = ref(false);
const detailPromptTransitioning = ref(false);
const detailTransitioning = computed(() => detailConversationTransitioning.value || detailPromptTransitioning.value);
const detailHeaderEl = ref<HTMLElement>();
const detailPromptSectionEl = ref<HTMLElement>();
const detailActionsEl = ref<HTMLElement>();
const detailBottomAnchorEl = ref<HTMLElement>();
const timelineStickyUserMessage = ref<{ id: string; text: string }>();
watch([() => props.instance.id, effectiveTimelineViewMode, historyMode, showNewSession, () => Boolean(selectedSession.value)], () => {
  timelineStickyUserMessage.value = undefined;
});
const stickyContextVisible = computed(() => {
  if (effectiveTimelineViewMode.value === "full") return Boolean(timelineStickyUserMessage.value);
  return detailScrolled.value && !detailTransitioning.value;
});
const stickyContextMessage = computed(() => {
  if (effectiveTimelineViewMode.value === "full") return timelineStickyUserMessage.value?.text || "";
  if (selectedSessionContentState.value !== "ready") return "";
  const session = selectedConversationSession.value || selectedSession.value;
  return session ? displayAiSessionTitle(session, promptIndexFor(session), t) : "";
});
let composerResizeObserver: ResizeObserver | undefined;
let detailActionsResizeObserver: ResizeObserver | undefined;
let detailScrollViewport: HTMLElement | undefined;
let detailScrollLayoutRevision = 0;
let detailPresentationFrame = 0;
let detailScrollLayoutPending = false;
let detailStartScrollPending = false;
let detailStickyThreshold = 0;
let promptResizeObserver: ResizeObserver | undefined;
let streamingResizeObserver: ResizeObserver | undefined;
let scrollFollow: ReturnType<typeof createStreamingScrollFollow> | undefined;
const { queuePlacement } = useAiSessionQueuePlacement();
const userDetailLayoutGuard = createUserLayoutChangeGuard({
  onActiveChange: (active) => {
    detailEl.value?.classList.toggle("is-user-layout-changing", active);
    if (!active) scrollFollow?.handleScroll();
  },
});
const detailLayoutAnchor = createLayoutScrollAnchor(
  () => detailScrollViewport,
  () => detailBottomAnchorEl.value,
  () => !userDetailLayoutGuard.isActive() && scrollFollow?.isFollowing() === true && !scrollFollow.isAutoScrolling(),
);
const isFollowingLatest = ref(true);
const isSmoothFollowingLatest = ref(false);
const sendingConversation = ref(false);
const sendMotion = createConversationSendMotion();
const { recoveryRevision } = useAiSessionTimelineStore();
provide(conversationSendPromptKey, {
  motion: sendMotion,
  following: () => isFollowingLatest.value && !isSmoothFollowingLatest.value && !detailTransitioning.value && !userDetailLayoutGuard.isActive(),
});
watch([() => props.instance.id, () => selectedSession.value?.id, effectiveTimelineViewMode, historyMode, showNewSession, () => recoveryRevision.value], () => {
  sendingConversation.value = false;
  sendMotion.cancel();
});
onBeforeUnmount(sendMotion.cancel);
const detailCanScroll = ref(false);
const selectedSessionShowsLatest = computed(() => {
  const session = selectedSession.value;
  if (!session) return false;
  if (effectiveTimelineViewMode.value === "full") return isFollowingLatest.value;
  return promptIndexFor(session) >= latestPromptIndex(session);
});
useNotificationSessionView(() => {
  const session = selectedSession.value;
  if (!session || historyMode.value || showNewSession.value) return;
  return { nodeId: props.instance.nodeId, instanceId: props.instance.id, sessionId: session.id,
    canRead: selectedSessionShowsLatest.value && selectedSessionTurnBoundaryReady.value && selectedSessionContentState.value === "ready" };
});
let markingReadSessionId = "";
watch(() => ({
  id: selectedSession.value?.id,
  unread: selectedSession.value?.unread,
  updatedAt: selectedSession.value?.updatedAt,
  showsLatest: selectedSessionShowsLatest.value,
}), (current) => {
  if (!current.id || !current.unread || !current.showsLatest) return;
  if (markingReadSessionId === current.id) return;
  markingReadSessionId = current.id;
  void markAiSessionRead(props.instance.id, current.id).catch(() => undefined).finally(() => {
    if (markingReadSessionId === current.id) markingReadSessionId = "";
  });
}, { immediate: true });
const compactTurnNavigationActive = ref(false);
let compactTurnWheelDelta = 0;
let compactTurnWheelResetTimer: ReturnType<typeof setTimeout> | undefined;
let sidebarResizeCleanup: (() => void) | undefined;
const aiSessionActionBusy = ref(false);
inject(repositoryComposerKey, undefined)?.receive({
  surface: "panel",
  composer: composerEl,
  target: () => selectedSession.value && { instanceId: props.instance.id, sessionId: selectedSession.value.id, cwd: selectedSession.value.cwd },
  busy: () => aiSessionActionBusy.value || !!queueComposerEdit.value || !!goalComposerEdit.value,
  text: messageDraft,
  attachments: messageAttachments,
  attachmentsReady: () => attachmentDraftReady,
});
const stoppingAppSessionId = ref("");
const markingUnreadSessionId = ref("");
const renameSessionTarget = ref<AiSessionSummary>();
const openingAiSessionId = ref("");
const { isForking, pendingBusyFork, confirmBusyFork, requestFork } = useAiSessionFork();
const sessionTriggerBusy = ref("");
const {
  boundTriggers: boundSessionTriggers,
  isTriggerBound: isSessionTriggerBound,
  toggleTrigger: toggleSessionTrigger,
  triggerActionKey: sessionTriggerActionKey,
  triggerBusyKey,
  triggerCapabilitiesFor,
  triggerTemplatesFor,
} = useAiSessionTriggers();
const triggerCapabilities = computed(() => triggerCapabilitiesFor(props.instance));
const availableTriggerTemplates = computed(() => triggerTemplatesFor(props.instance));

function updateDetailStickyThreshold() {
  if (detailScrolled.value || detailTransitioning.value) return;
  const header = detailHeaderEl.value;
  const detail = detailEl.value;
  const viewport = detailScrollViewport;
  if (!header || !detail || !viewport) {
    detailStickyThreshold = 0;
    return;
  }
  const style = window.getComputedStyle(detail);
  const stickyHeaderHeight = [
    "--session-ai-sticky-prompt-height",
    "--session-ai-sticky-padding-top",
    "--session-ai-sticky-padding-bottom",
    "--session-ai-sticky-border-width",
  ].reduce((height, property) => height + (Number.parseFloat(style.getPropertyValue(property)) || 0), 0);
  const expandedDividerOffset = header.getBoundingClientRect().bottom
    - viewport.getBoundingClientRect().top
    + viewport.scrollTop;
  detailStickyThreshold = Math.max(0, Math.ceil(expandedDividerOffset - stickyHeaderHeight));
}

function applyDetailTransitionState(transitioning: boolean) {
  if (transitioning) {
    detailScrolled.value = false;
    return;
  }
  void nextTick(() => {
    if (detailTransitioning.value || detailScrollLayoutPending) return;
    applyDetailSessionStartPosition();
    detailStickyThreshold = 0;
    updateDetailStickyThreshold();
    handleDetailScroll();
  });
}

function applyDetailSessionStartPositionBeforeReveal(state: "loading" | "ready" | "error") {
  applyPendingDetailSessionStartPosition(true);
  const sessionId = selectedSession.value?.id;
  const instanceId = props.instance.id;
  cancelAnimationFrame(detailPresentationFrame);
  detailPresentationFrame = requestAnimationFrame(() => {
    detailPresentationFrame = 0;
    if (sessionId && sessionId === selectedSession.value?.id && instanceId === props.instance.id && state === selectedSessionContentState.value) {
      emit("detailPresentationReady", instanceId, sessionId);
    }
  });
}

function applyDetailSessionStartPosition() {
  applyPendingDetailSessionStartPosition(false);
}

function applyPendingDetailSessionStartPosition(ignoreTransition: boolean) {
  const viewport = detailScrollViewport;
  if (!viewport || !detailStartScrollPending || detailScrollLayoutPending) return;
  if (selectedSessionContentState.value === "loading") return;
  if (detailTransitioning.value && !ignoreTransition) return;
  detailStartScrollPending = false;
  if (effectiveTimelineViewMode.value === "full") {
    scrollFollow?.jumpLatest();
  } else {
    scrollFollow?.stopFollowing();
    viewport.scrollTop = 0;
  }
  updateDetailCanScroll();
  handleDetailScroll();
}

function setDetailConversationTransitioning(transitioning: boolean) {
  detailConversationTransitioning.value = transitioning;
  applyDetailTransitionState(transitioning);
}

function setDetailPromptTransitioning(transitioning: boolean) {
  detailPromptTransitioning.value = transitioning;
  applyDetailTransitionState(transitioning);
}
const workspaceStyle = computed(
  () =>
    ({
      "--session-ai-sidebar-width": `${sidebarWidth.value}px`,
    }) as CSSProperties,
);

function currentRootSession(sessionId: string) {
  return aiSessionRootNode(sessionForest.value, sessionId)?.session;
}

function groupAiSessionsByPath(entries: AiSessionDisplayEntry[]) {
  const groups = new Map<string, AiSessionPathGroup>();
  for (const entry of entries) {
    const root = currentRootSession(entry.session.id) || entry.session;
    const path = normalizeAiSessionGroupPath(root.cwd);
    const key = `cwd:${path}`;
    const current = groups.get(key);
    groups.set(key, {
      kind: "path",
      key,
      path: aiSessionGroupPath(current?.cwdFolderId || root.cwdFolderId, path),
      cwdFolderId: current?.cwdFolderId || root.cwdFolderId,
      ...aiSessionGroupLabel(current?.cwdFolderId || root.cwdFolderId, path),
      sessions: [...(current?.sessions || []), entry],
    });
  }
  if (showEmptyPathGroups.value) {
    for (const folder of newSessionFolders.value) {
      const path = normalizeAiSessionGroupPath(folder.path);
      if (!path) continue;
      const key = `cwd:${path}`;
      if (groups.has(key)) continue;
      groups.set(key, {
        kind: "path",
        key,
        path: folder.path,
        cwdFolderId: folder.id,
        ...aiSessionGroupLabel(folder.id, folder.path),
        sessions: [],
      });
    }
  }
  return [...groups.values()].sort((left, right) => {
    const latest = (group: AiSessionPathGroup) => Math.max(0, ...group.sessions.map((entry) => (
      entry.depth === 0 ? Date.parse(entry.session.lastUserMessageAt || "") || 0 : 0
    )));
    return latest(right) - latest(left) || left.key.localeCompare(right.key);
  });
}

function storyGroupLabel(storyId: string | undefined) {
  if (!storyId) return t("sessions.panel.unassignedStory");
  return storyTitlesById.value.get(storyId) || `Story ${storyId}`;
}

function groupAiSessionsByStory(entries: AiSessionDisplayEntry[]) {
  const groups = new Map<string, AiSessionPathGroup>();
  for (const entry of entries) {
    const root = currentRootSession(entry.session.id) || entry.session;
    const key = `story:${root.storyId || "unassigned"}`;
    const current = groups.get(key);
    groups.set(key, { kind: "story", key, path: "", storyId: root.storyId, label: storyGroupLabel(root.storyId), parentLabel: "", sessions: [...(current?.sessions || []), entry] });
  }
  return [...groups.values()];
}

function historyRootItem(itemId: string) {
  return aiSessionRootNode(historyForest.value, itemId)?.session;
}

function groupAiSessionHistoryByPath(entries: AiSessionHistoryDisplayEntry[]) {
  const groups = new Map<string, AiSessionHistoryPathGroup>();
  for (const entry of entries) {
    const root = historyRootItem(entry.item.id) || { ...entry.item, updatedAt: entry.item.lastActiveAt };
    const path = normalizeAiSessionGroupPath(root.cwd);
    const key = `cwd:${path}`;
    const current = groups.get(key);
    groups.set(key, {
      kind: "path",
      key,
      path,
      cwdFolderId: root.cwdFolderId,
      ...aiSessionGroupLabel(root.cwdFolderId, path),
      items: [...(current?.items || []), entry],
    });
  }
  return [...groups.values()].sort((left, right) => {
    const latest = (group: AiSessionHistoryPathGroup) => Math.max(0, ...group.items.map((entry) => Date.parse(entry.item.lastActiveAt) || 0));
    return latest(right) - latest(left) || left.key.localeCompare(right.key);
  });
}

function groupAiSessionHistoryByStory(entries: AiSessionHistoryDisplayEntry[]) {
  const groups = new Map<string, AiSessionHistoryPathGroup>();
  for (const entry of entries) {
    const root = historyRootItem(entry.item.id) || { ...entry.item, updatedAt: entry.item.lastActiveAt };
    const key = `story:${root.storyId || "unassigned"}`;
    const current = groups.get(key);
    groups.set(key, { kind: "story", key, path: "", storyId: root.storyId, label: storyGroupLabel(root.storyId), parentLabel: "", items: [...(current?.items || []), entry] });
  }
  return [...groups.values()];
}

const historyHierarchyItems = computed<AiSessionHistoryHierarchyItem[]>(() => historyItems.value.map((item) => ({ ...item, updatedAt: item.lastActiveAt })));
const historyForest = computed(() => deriveAiSessionForest(historyHierarchyItems.value));
const expandedHistorySessionIds = reactive(new Set<string>());
const forcedExpandedHistorySessionIds = computed(() => new Set(aiSessionAncestorIds(historyForest.value, selectedHistoryId.value)));
const displayedHistoryEntries = computed<AiSessionHistoryDisplayEntry[]>(() => flattenAiSessionForest(historyForest.value, {
  expandedSessionIds: expandedHistorySessionIds,
  forcedExpandedSessionIds: forcedExpandedHistorySessionIds.value,
}).map(({ node, depth }) => ({
  item: node.session,
  depth,
  hasChildren: node.children.length > 0,
})));
const displayedHistoryGroups = computed<AiSessionHistoryPathGroup[]>(() => groupSessionsByPath.value ? (groupMode.value === "story" ? groupAiSessionHistoryByStory(displayedHistoryEntries.value) : groupAiSessionHistoryByPath(displayedHistoryEntries.value)) : [{
  kind: "all",
  key: "all",
  path: "",
  label: "",
  parentLabel: "",
  items: displayedHistoryEntries.value,
}]);
const selectedHistoryItem = computed(() => historyItems.value.find((item) => item.id === selectedHistoryId.value));

function aiSessionPath(session: AiSessionSummary) {
  return session.cwd?.trim() || "";
}

function aiSessionGroupLabel(cwdFolderId: string | undefined, fallbackPath: string) {
  const folder = cwdFolderId ? newSessionFolders.value.find((candidate) => candidate.id === cwdFolderId) : undefined;
  return folder
    ? { label: folder.name, parentLabel: folder.path }
    : aiSessionPathLabel(fallbackPath);
}

function aiSessionGroupPath(cwdFolderId: string | undefined, fallbackPath: string) {
  return (cwdFolderId ? newSessionFolders.value.find((candidate) => candidate.id === cwdFolderId)?.path : undefined)
    || fallbackPath;
}

function aiSessionPathLabel(path: string) {
  if (!path) {
    return { label: t("sessions.board.unknownPath"), parentLabel: "" };
  }
  const normalized = path.replace(/[\\/]+$/, "");
  const index = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (index <= 0) {
    return { label: normalized || path, parentLabel: "" };
  }
  return {
    label: normalized.slice(index + 1) || normalized,
    parentLabel: normalized.slice(0, index),
  };
}

watch(groupMode, (value) => {
  window.localStorage?.setItem(GROUP_MODE_STORAGE_KEY, value);
  window.localStorage?.setItem(GROUP_BY_PATH_STORAGE_KEY, String(value !== "none"));
});

watch(showEmptyPathGroups, (value) => {
  window.localStorage?.setItem(SHOW_EMPTY_PATH_GROUPS_STORAGE_KEY, String(value));
});

watch(sortSessionsByStatus, (value) => {
  window.localStorage?.setItem(SORT_BY_STATUS_STORAGE_KEY, String(value));
});

watch(sessionListLayout, (value) => {
  window.localStorage?.setItem(SESSION_LIST_LAYOUT_STORAGE_KEY, value);
  closeSessionListPreview();
});

watch([historyMode, supportsSessionListHoverPreview], closeSessionListPreview);

watch(() => props.instance.id, () => {
  newSessionStoryId.value = props.creationStoryId || "";
  newSessionCreateAttempt.value = undefined;
  historyDetailRevision += 1;
  historyItems.value = [];
  historyError.value = "";
  selectedHistoryId.value = "";
  historyDetail.value = undefined;
  historyModelSelection.value = undefined;
  historyReasoningEffort.value = undefined;
  historyDetailError.value = "";
  historyMessageDraft.value = "";
  historyMessageAttachments.value = [];
  replaceCollapsedPathGroups(collapsedPathGroups, loadCollapsedAiSessionPathGroups(props.instance.id, "current"));
  replaceCollapsedPathGroups(collapsedHistoryPathGroups, loadCollapsedAiSessionPathGroups(props.instance.id, "history"));
  if (historyMode.value) void loadHistory();
});

watch(
  [() => props.instance.id, () => props.instance.config.defaultCodexPermissionMode],
  ([, permissionMode]) => {
    if (props.creationMode === "preset" && props.creationInitialPreset?.permissionMode) return;
    newSessionPermissionMode.value = permissionMode;
  },
  { immediate: true },
);

watch(newSessionDraftKey, (draftKey) => {
  if (props.creationMode === "preset") return;
  activeNewSessionDraftKey.value = draftKey;
  const draft = loadAiSessionDraftPayload(activeNewSessionDraftKey.value);
  newSessionDraft.value = draft.value;
  newSessionMentionBindings.value = draft.bindings;
});

watch([newSessionDraft, newSessionMentionBindings], ([draft, bindings]) => {
  if (props.creationMode === "preset") return;
  const payload = creationMention?.userDraft.value ?? { value: draft, bindings };
  persistAiSessionDraftPayload(activeNewSessionDraftKey.value, payload.value, payload.bindings);
}, { deep: true });

watch(
  [showNewSession, aiSessionLaunchableApps, newSessionFolders],
  ([show]) => {
    if (show) initializeNewSessionDefaults();
  },
  { immediate: true },
);

watch(
  [() => props.instance.id, newSessionFolderId, showNewSession],
  ([instanceId, folderId, show], _previous, onCleanup) => {
    const revision = ++newSessionWorkspaceRevision;
    const initialGitSelection = props.creationMode === "preset" ? props.creationInitialPreset?.gitSelection : undefined;
    const initialWorkspaceSelection = props.creationMode === "preset" ? props.creationInitialPreset?.workspaceSelection : undefined;
    newSessionWorkspaceMode.value = initialWorkspaceSelection || initialGitSelection?.mode === "worktree" ? "worktree" : "current-folder";
    newSessionBranch.value = initialGitSelection?.branch || "";
    newSessionBranchQuery.value = "";
    newSessionWorktreeId.value = initialWorkspaceSelection?.type === "existing-worktree" ? initialWorkspaceSelection.worktreeId : "";
    newSessionWorktreeQuery.value = "";
    newSessionManagedWorktreeBranch.value = initialGitSelection?.mode === "worktree" ? initialGitSelection.branch : "";
    newSessionCreateNewWorktree.value = initialWorkspaceSelection?.type === "new-worktree";
    newSessionWorktreeBranchName.value = initialWorkspaceSelection?.type === "new-worktree" ? initialWorkspaceSelection.branchName : "";
    newSessionWorktreeStartRef.value = initialWorkspaceSelection?.type === "new-worktree" ? initialWorkspaceSelection.startRef : "";
    if (!show || !folderId) {
      newSessionWorkspace.value = undefined;
      newSessionWorkspaceLoading.value = false;
      return;
    }
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    const cwdFolderId = newSessionFolders.value.find((folder) => folder.id === folderId)?.cwdFolderId;
    const queryKey = controlPlaneQueryKeys.aiSessionWorkspace(instanceId, cwdFolderId);
    const cachedWorkspace = queryClient.getQueryData<RepositoryAiSessionWorkspace>(queryKey);
    newSessionWorkspace.value = cachedWorkspace;
    if (cachedWorkspace) {
      applyCreationInitialWorktree(cachedWorkspace);
      syncNewSessionBranchFromWorkspace(cachedWorkspace);
    }
    newSessionWorkspaceLoading.value = true;
    void getAiSessionWorkspace(instanceId, cwdFolderId, abort.signal)
      .then((workspace) => {
        if (revision !== newSessionWorkspaceRevision) return;
        queryClient.setQueryData(queryKey, workspace);
        newSessionWorkspace.value = workspace;
        applyCreationInitialWorktree(workspace);
        syncNewSessionBranchFromWorkspace(workspace);
      })
      .catch(() => {
        if (abort.signal.aborted) return;
        // Compatibility for v0.0.21: instances without pre-session repository inspection keep the original cwd-only flow.
        // Keep a cached workspace visible when only the background refresh failed.
      })
      .finally(() => {
        if (revision === newSessionWorkspaceRevision) newSessionWorkspaceLoading.value = false;
      });
  },
  { immediate: true },
);

/**
 * A Story composer inherits the worktree of the Story session it was opened from.
 * The inherited session's own repository context is the only authority for which
 * worktree hosts it, so the id is resolved on its own and applied once the current
 * folder workspace proves that worktree is selectable here.
 *
 * Applying is one-shot per inherited session: the folder is deliberately not part
 * of the applied key, because a workspace reload caused by the user picking another
 * project must not drag the inherited worktree back in. The composer remounts for
 * every Story session composer, so reopening it inherits again.
 */
let creationInitialWorktreeApplied = "";
function applyCreationInitialWorktree(workspace: RepositoryAiSessionWorkspace) {
  const worktreeId = creationInheritedWorktreeId.value;
  if (!worktreeId) return;
  const appliedKey = `${props.instance.id}\u0000${props.creationInitialWorktreeSessionId}\u0000${worktreeId}`;
  if (creationInitialWorktreeApplied === appliedKey) return;
  const worktree = (workspace.worktrees || []).find((candidate) => candidate.id === worktreeId);
  if (!worktree || worktree.isCurrent || !worktree.canCreateAiSession) return;
  creationInitialWorktreeApplied = appliedKey;
  newSessionWorkspaceMode.value = "worktree";
  newSessionWorktreeId.value = worktreeId;
}

watch(
  [() => props.instance.id, () => props.creationInitialWorktreeSessionId],
  ([instanceId, sessionId], _previous, onCleanup) => {
    creationInheritedWorktreeId.value = "";
    if (!instanceId || !sessionId) return;
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    void getRepositoryContext({ instanceId, sessionKind: "ai-session", sessionId }, { signal: abort.signal })
      .then((context) => {
        if (abort.signal.aborted) return;
        creationInheritedWorktreeId.value = context.currentWorktree?.id || "";
        if (newSessionWorkspace.value) applyCreationInitialWorktree(newSessionWorkspace.value);
      })
      .catch(() => {
        // Inheriting a worktree is best-effort; the folder defaults still apply.
      });
  },
  { immediate: true },
);

function selectDefaultNewSessionBranch(workspace: RepositoryAiSessionWorkspace) {
  const selected = workspace.branches.find((branch) => branch.name === newSessionBranch.value);
  if (selected && newSessionBranchSelectable(selected)) return;
  newSessionBranch.value = workspace.currentBranch
    || workspace.branches.find((branch) => branch.current)?.name
    || workspace.branches.find((branch) => branch.currentFolderSelectable)?.name
    || "";
}

function syncNewSessionBranchFromWorkspace(workspace: RepositoryAiSessionWorkspace) {
  if (usesExistingWorktreePicker.value) {
    const selectedBranch = workspace.branches.find((branch) => branch.name === newSessionManagedWorktreeBranch.value && branch.worktreeSelectable);
    if (selectedBranch) return;
    newSessionManagedWorktreeBranch.value = "";
    const worktrees = workspace.worktrees || [];
    const selected = worktrees.find((worktree) => worktree.id === newSessionWorktreeId.value && worktree.canCreateAiSession);
    if (!selected) {
      newSessionWorktreeId.value = worktrees.find((worktree) => !worktree.isCurrent && worktree.canCreateAiSession)?.id
        || worktrees.find((worktree) => worktree.canCreateAiSession)?.id
        || "";
    }
    return;
  }
  if (newSessionWorkspaceMode.value === "current-folder") {
    newSessionBranch.value = workspace.currentBranch
      || workspace.branches.find((branch) => branch.current)?.name
      || "";
    return;
  }
  selectDefaultNewSessionBranch(workspace);
}

async function refreshNewSessionWorkspaceOnOpen(open: boolean) {
  if (!open || !newSessionFolder.value || switchingNewSessionBranch.value) return;
  const instanceId = props.instance.id;
  const cwdFolderId = newSessionFolder.value.cwdFolderId;
  const revision = ++newSessionWorkspaceRevision;
  newSessionWorkspaceLoading.value = true;
  try {
    const workspace = await getAiSessionWorkspace(instanceId, cwdFolderId);
    if (revision !== newSessionWorkspaceRevision) return;
    queryClient.setQueryData(controlPlaneQueryKeys.aiSessionWorkspace(instanceId, cwdFolderId), workspace);
    newSessionWorkspace.value = workspace;
    syncNewSessionBranchFromWorkspace(workspace);
  } catch {
    // Keep the last authoritative snapshot visible when a background refresh fails.
  } finally {
    if (revision === newSessionWorkspaceRevision) newSessionWorkspaceLoading.value = false;
  }
}

function togglePathGroup(key: string) {
  collapsedPathGroups[key] = !collapsedPathGroups[key];
  persistCollapsedAiSessionPathGroups(props.instance.id, "current", collapsedPathGroups);
}

function toggleHistoryPathGroup(key: string) {
  collapsedHistoryPathGroups[key] = !collapsedHistoryPathGroups[key];
  persistCollapsedAiSessionPathGroups(props.instance.id, "history", collapsedHistoryPathGroups);
}

function replaceCollapsedPathGroups(target: Record<string, boolean>, source: Record<string, boolean>) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, source);
}

function stopSidebarResize() {
  sidebarResizeCleanup?.();
  sidebarResizeCleanup = undefined;
  document.body.classList.remove("session-ai-sidebar-resizing");
}

function startSidebarResize(event: PointerEvent) {
  event.preventDefault();
  event.stopPropagation();
  stopSidebarResize();
  const startX = event.clientX;
  const startWidth = sidebarWidth.value;
  const maximumWidth = sessionListCompact.value
    ? Math.min(SIDEBAR_WIDTH_MAX, Math.max(0, panelBounds.width.value - 40))
    : SIDEBAR_WIDTH_MAX;
  const minimumWidth = LIST_SIDEBAR_MIN_WIDTH;
  if (maximumWidth <= minimumWidth) return;
  document.body.classList.add("session-ai-sidebar-resizing");
  const handlePointerMove = (moveEvent: PointerEvent) => {
    sidebarWidth.value = Math.min(maximumWidth, Math.max(minimumWidth, Math.round(startWidth + moveEvent.clientX - startX)));
  };
  const handlePointerUp = () => {
    window.localStorage?.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth.value));
    stopSidebarResize();
  };
  window.addEventListener("pointermove", handlePointerMove);
  window.addEventListener("pointerup", handlePointerUp, { once: true });
  window.addEventListener("pointercancel", handlePointerUp, { once: true });
  sidebarResizeCleanup = () => {
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerUp);
  };
}

function promptCount(session: AiSessionSummary) {
  const conversation = selectedConversationSession.value?.id === session.id
    ? selectedConversationSession.value
    : session;
  return conversation.turns ? aiSessionTurns(conversation).length : conversation.turnCount ?? 0;
}

function turnNavigatorItems(session: AiSessionSummary) {
  const conversation = selectedConversationSession.value?.id === session.id
    ? selectedConversationSession.value
    : session;
  return aiSessionTurnMenuItems(conversation, promptCount(session), t);
}

function latestPromptIndex(session: AiSessionSummary) {
  return Math.max(0, promptCount(session) - 1);
}

function promptIndexFor(session: AiSessionSummary) {
  const count = promptCount(session);
  if (!count) {
    return 0;
  }
  const saved = promptIndexes.value[session.id];
  if (!saved) {
    return count - 1;
  }
  const wasFollowingLatest = saved.index >= saved.count - 1;
  if (wasFollowingLatest && count !== saved.count) {
    return count - 1;
  }
  return Math.min(Math.max(saved.index, 0), count - 1);
}

async function setPromptIndex(session: AiSessionSummary, index: number) {
  const count = promptCount(session);
  if (!count) {
    return;
  }
  const targetIndex = Math.min(Math.max(index, 0), count - 1);
  const conversation = selectedConversationSession.value?.id === session.id
    ? selectedConversationSession.value
    : undefined;
  const targetTurn = conversation ? aiSessionTurns(conversation)[targetIndex] : undefined;
  if (targetTurn && !hasCurrentSelectedSessionTurn(targetTurn.id)) {
    const requestRevision = ++promptSelectionRevision;
    const loaded = await loadSelectedSessionTurn(targetTurn.id);
    if (!loaded || requestRevision !== promptSelectionRevision || selectedSession.value?.id !== session.id) return;
  } else {
    promptSelectionRevision += 1;
  }
  promptIndexes.value = {
    ...promptIndexes.value,
    [session.id]: { index: targetIndex, count },
  };
}

function previousPrompt(session: AiSessionSummary) {
  void setPromptIndex(session, promptIndexFor(session) - 1);
}

function nextPrompt(session: AiSessionSummary) {
  void setPromptIndex(session, promptIndexFor(session) + 1);
}

function resetCompactTurnWheelDelta() {
  compactTurnWheelDelta = 0;
  if (compactTurnWheelResetTimer) clearTimeout(compactTurnWheelResetTimer);
  compactTurnWheelResetTimer = undefined;
}

function handleCompactTurnModifierDown(event: KeyboardEvent) {
  if (event.key !== "Control") return;
  const session = selectedSession.value;
  compactTurnNavigationActive.value = Boolean(
    session
    && effectiveTimelineViewMode.value === "compact"
    && promptCount(session) > 1,
  );
}

function handleCompactTurnModifierUp(event: KeyboardEvent) {
  if (event.key !== "Control") return;
  compactTurnNavigationActive.value = false;
  resetCompactTurnWheelDelta();
}

function deactivateCompactTurnNavigation() {
  compactTurnNavigationActive.value = false;
  resetCompactTurnWheelDelta();
}

function handleCompactTurnWheel(event: WheelEvent) {
  const session = selectedSession.value;
  if (!event.ctrlKey || !session || effectiveTimelineViewMode.value !== "compact" || promptCount(session) <= 1) {
    return;
  }
  event.preventDefault();
  compactTurnNavigationActive.value = true;
  const deltaScale = event.deltaMode === WheelEvent.DOM_DELTA_LINE
    ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
      ? detailEl.value?.clientHeight || 1
      : 1;
  compactTurnWheelDelta += event.deltaY * deltaScale;
  if (compactTurnWheelResetTimer) clearTimeout(compactTurnWheelResetTimer);
  compactTurnWheelResetTimer = setTimeout(resetCompactTurnWheelDelta, 160);
  if (Math.abs(compactTurnWheelDelta) < 40) return;
  const direction = compactTurnWheelDelta > 0 ? 1 : -1;
  resetCompactTurnWheelDelta();
  void setPromptIndex(session, promptIndexFor(session) + direction);
}

function backToLatestPrompt(session: AiSessionSummary) {
  void setPromptIndex(session, latestPromptIndex(session));
}

function cancelSessionListPreviewClose() {
  if (!sessionListPreviewCloseTimer) return;
  clearTimeout(sessionListPreviewCloseTimer);
  sessionListPreviewCloseTimer = undefined;
}

function closeSessionListPreview() {
  if (sessionListPreviewOpenTimer) clearTimeout(sessionListPreviewOpenTimer);
  if (sessionListPreviewCloseTimer) clearTimeout(sessionListPreviewCloseTimer);
  sessionListPreviewOpenTimer = undefined;
  sessionListPreviewCloseTimer = undefined;
  if (sessionListPreviewVisible.value) sessionListPreviewClosedAt = Date.now();
  sessionListPreviewVisible.value = false;
}

function scheduleSessionListPreviewClose() {
  if (sessionListPreviewOpenTimer) clearTimeout(sessionListPreviewOpenTimer);
  sessionListPreviewOpenTimer = undefined;
  cancelSessionListPreviewClose();
  sessionListPreviewCloseTimer = setTimeout(closeSessionListPreview, SESSION_LIST_PREVIEW_CLOSE_DELAY_MS);
}

function showSessionListPreview(event: Event, session: AiSessionSummary) {
  if (sessionListLayout.value !== "list" || !supportsSessionListHoverPreview.value || historyMode.value) return;
  if (!(event.currentTarget instanceof HTMLElement)) return;
  cancelSessionListPreviewClose();
  if (sessionListPreviewOpenTimer) clearTimeout(sessionListPreviewOpenTimer);
  const bounds = event.currentTarget.getBoundingClientRect();
  const cardWidth = Math.min(SESSION_LIST_PREVIEW_WIDTH, window.innerWidth - 24);
  const preferredLeft = bounds.right + 8;
  const left = preferredLeft + cardWidth <= window.innerWidth - 12
    ? preferredLeft
    : bounds.left - cardWidth - 8;
  sessionListPreviewPosition.value = {
    left: Math.max(12, Math.min(left, window.innerWidth - cardWidth - 12)),
    top: Math.max(12, Math.min(bounds.top, window.innerHeight - SESSION_LIST_PREVIEW_HEIGHT - 12)),
  };
  sessionListPreviewSession.value = session;
  if (sessionListPreviewVisible.value || Date.now() - sessionListPreviewClosedAt <= SESSION_LIST_PREVIEW_SKIP_DELAY_MS) {
    sessionListPreviewVisible.value = true;
    return;
  }
  sessionListPreviewOpenTimer = setTimeout(() => {
    sessionListPreviewVisible.value = true;
    sessionListPreviewOpenTimer = undefined;
  }, SESSION_LIST_PREVIEW_DELAY_MS);
}

function sessionHoverMentionKey(session: AiSessionSummary) {
  return composerHoverMentionKey("instance-session", props.instance.id, session.id);
}

function scheduleSessionHoverMention(session: AiSessionSummary) {
  const candidate = aiSessionHoverMentionCandidate({
    instanceId: props.instance.id,
    instanceName: props.instance.name,
    session,
  });
  if (candidate) hoverMentions?.schedule(sessionHoverMentionKey(session), candidate);
}

function cancelSessionHoverMention(session: AiSessionSummary) {
  hoverMentions?.cancel(sessionHoverMentionKey(session));
}

function selectSession(sessionId: string, instanceId = props.instance.id) {
  newSessionOpen.value = false;
  if (historyMode.value) void leaveHistoryMode();
  sessionListOverlayOpen.value = false;
  closeSessionListPreview();
  emit("selectAiSession", instanceId, sessionId);
  void nextTick(() => { if (!sessionListFloating.value) composerEl.value?.focus(); });
}

function sessionTreeStyle(depth: number): CSSProperties {
  return { "--ai-session-tree-indent": `${depth * 14}px` } as CSSProperties;
}

function sessionDisclosureLabel(expanded: boolean) {
  return t(expanded ? "sessions.panel.collapseSubSessions" : "sessions.panel.expandSubSessions");
}

function toggleSessionExpanded(sessionId: string) {
  if (expandedSessionIds.has(sessionId)) expandedSessionIds.delete(sessionId);
  else expandedSessionIds.add(sessionId);
}

function toggleHistorySessionExpanded(sessionId: string) {
  if (expandedHistorySessionIds.has(sessionId)) expandedHistorySessionIds.delete(sessionId);
  else expandedHistorySessionIds.add(sessionId);
}

function sidebarViewport() {
  return sidebarEl.value?.querySelector<HTMLElement>("[data-reka-scroll-area-viewport]");
}

async function enterHistoryMode() {
  currentListScrollTop = sidebarViewport()?.scrollTop || 0;
  historyMode.value = true;
  await loadHistory();
}

async function leaveHistoryMode() {
  historyDetailRevision += 1;
  historyMode.value = false;
  timelineStickyUserMessage.value = undefined;
  historyInitialTurnId.value = undefined;
  historyMessageDraft.value = "";
  historyMessageAttachments.value = [];
  await nextTick();
  const viewport = sidebarViewport();
  if (viewport) viewport.scrollTop = currentListScrollTop;
}

watch([workbenchHistorySelection, () => props.instance.id, selectedConversationSession, historyItems], async ([target]) => {
  if (props.dockList || props.creationOnly || !target || target.instanceId !== props.instance.id) return;
  const hit = target;
  if (hit.archived) {
    if (!historyMode.value) await enterHistoryMode();
    const item = historyItems.value.find((candidate) => candidate.id === hit.sessionId);
    if (!item) return;
    await selectHistoryItem(item);
    historyInitialTurnId.value = hit.turnId;
    workbenchHistorySelection.value = undefined;
    return;
  }
  if (historyMode.value) await leaveHistoryMode();
  const session = selectedConversationSession.value;
  if (session?.id !== hit.sessionId) return;
  const index = aiSessionTurns(session).findIndex((turn) => turn.id === hit.turnId || turn.providerTurnId === hit.turnId);
  if (index < 0) return;
  activeInitialTurnId.value = hit.turnId;
  await setPromptIndex(session, index);
  workbenchHistorySelection.value = undefined;
}, { flush: "post" });

async function loadHistory() {
  if (historyLoading.value) return;
  historyLoading.value = true;
  historyError.value = "";
  try {
    const items = (await getAiSessionHistory(props.instance.id)).items;
    historyItems.value = props.historyStoryId ? items.filter((item) => item.storyId === props.historyStoryId) : items;
    if (selectedHistoryId.value && !historyItems.value.some((item) => item.id === selectedHistoryId.value)) {
      selectedHistoryId.value = "";
      historyDetail.value = undefined;
      historyDetailError.value = "";
    }
  } catch (error) {
    historyError.value = translateApiError(error, t, t("sessions.panel.historyLoadFailed"));
  } finally {
    historyLoading.value = false;
  }
}

async function enterInitialHistoryMode() {
  await enterHistoryMode();
  const initialId = props.initialHistoryId;
  if (!initialId) return;
  const item = historyItems.value.find((candidate) => candidate.id === initialId);
  if (item) await selectHistoryItem(item);
}

async function selectHistoryItem(item: AiSessionHistoryItem) {
  if (resumingHistoryId.value) return;
  sessionListOverlayOpen.value = false;
  timelineStickyUserMessage.value = undefined;
  if (selectedHistoryId.value !== item.id) {
    historyMessageDraft.value = "";
    historyMessageAttachments.value = [];
  }
  const revision = ++historyDetailRevision;
  selectedHistoryId.value = item.id;
  historyDetail.value = undefined;
  historyModelSelection.value = undefined;
  historyReasoningEffort.value = undefined;
  historyDetailError.value = "";
  historyDetailLoading.value = true;
  try {
    const detail = await getAiSessionHistoryDetail(props.instance.id, item.id);
    if (revision === historyDetailRevision && historyMode.value && selectedHistoryId.value === item.id) {
      historyDetail.value = detail;
      historyModelSelection.value = detail.item.modelSelection;
      historyReasoningEffort.value = detail.item.reasoningEffort
        || (detail.item.agent === "codex" ? AI_SESSION_DEFAULT_REASONING_EFFORT : undefined);
    }
  } catch (error) {
    if (revision === historyDetailRevision && historyMode.value && selectedHistoryId.value === item.id) {
      historyDetailError.value = translateApiError(error, t, t("sessions.panel.historyDetailFailed"));
    }
  } finally {
    if (revision === historyDetailRevision) historyDetailLoading.value = false;
  }
}

function historyItemTitle(item: AiSessionHistoryItem) {
  return item.title?.trim() || item.userPrompt?.trim() || item.lastMessage?.trim() || t("sessions.panel.unnamedConversation");
}

function relativeHistoryTime(value: string) {
  return formatRelativeTime(value, Date.now(), locale.value as SupportedLocale);
}

async function resumeHistorySession(item: AiSessionHistoryItem) {
  const selection = historyModelSelectionEnabled.value ? historyModelSelection.value : undefined;
  const reasoningEffort = historyReasoningEffortEnabled.value ? historyReasoningEffort.value : undefined;
  const result = await resumeAiSession(props.instance.id, item.id, {
    ...(selection ? { modelSelection: selection } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  });
  const findAuthoritativeSession = () => visibleAiSessions.value.find((session) => (
    session.id === result.aiSessionId
    && session.providerSessionId === result.providerSessionId
    && session.creationSource === result.creationSource
    && (result.appSessionId ? session.appSessionId === result.appSessionId : !session.appSessionId)
  ));
  const session = await waitForAiSessionProjection(findAuthoritativeSession);
  if (!session) throw new Error(t("sessions.panel.resumePending"));
  return session;
}

async function continueHistoryConversation() {
  const item = historyDetail.value?.item;
  if (!item || !historyCanResume.value || resumingHistoryId.value) return;
  resumingHistoryId.value = item.id;
  const loadingToast = showDelayedControlPlaneLoadingToast(t("sessions.actions.forking"));
  try {
    const session = await resumeHistorySession(item);
    emit("selectAiSession", props.instance.id, session.id);
    await leaveHistoryMode();
  } catch (error) {
    loadingToast.dismiss();
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.continueFailed")), "error");
  } finally {
    loadingToast.dismiss();
    resumingHistoryId.value = "";
  }
}

async function sendHistoryMessage(permissionMode?: AiSessionPermissionMode) {
  if (!historyCanResume.value) return;
  const item = historyDetail.value?.item;
  const message = historyMessageDraft.value.trim();
  if (!item || resumingHistoryId.value || (!message && !historyMessageAttachments.value.length)) return;
  resumingHistoryId.value = item.id;
  const loadingToast = showDelayedControlPlaneLoadingToast(t("sessions.actions.forking"));
  try {
    const session = await resumeHistorySession(item);
    const attachments = await uploadAttachments(props.instance.id, session.id, historyMessageAttachments.value);
    await sendAiSessionMessage(
      props.instance.id,
      session.id,
      aiSessionMessageText(message, supportsAiSessionAttachmentOnlyMessages(props.instance.capabilities)),
      undefined,
      attachments,
      [],
      permissionMode,
    );
    if (permissionMode) {
      persistAiSessionPermissionMode(aiSessionPermissionKey(props.instance.id, session.id), permissionMode);
      clearAiSessionPermissionMode(historyAiSessionPermissionKey(props.instance.id, item.id));
    }
    historyMessageDraft.value = "";
    historyMessageAttachments.value = [];
    emit("selectAiSession", props.instance.id, session.id);
    await leaveHistoryMode();
  } catch (error) {
    loadingToast.dismiss();
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.continueFailed")), "error");
  } finally {
    loadingToast.dismiss();
    resumingHistoryId.value = "";
  }
}

function beginNewSession(storyId?: string, cwdFolderId?: string, agent?: string) {
  if (props.dockList) {
    emit("createDockSession", { storyId, cwdFolderId, agent });
    return;
  }
  const wasVisible = showNewSession.value;
  newSessionStoryId.value = storyId || "";
  newSessionOpen.value = true;
  if (aiSessionListController) aiSessionListController.dismiss();
  else sessionListOverlayOpen.value = false;
  void nextTick(() => newSessionComposerEl.value?.focus());
  if (!wasVisible) {
    newSessionCreateAttempt.value = undefined;
    initializeNewSessionDefaults();
  }
  if (cwdFolderId) newSessionFolderId.value = cwdFolderId;
  if (agent) selectNewSessionApp(agent);
}

function openNewSession() {
  beginNewSession(props.creationStoryId || selectedSession.value?.storyId);
}


function newSessionFolderIdForPath(sessionPath: string) {
  const access = instanceCwdFolderAccess(props.instance);
  const sourcePath = access === "mapped" && props.instance.source.type === "local-folder" ? props.instance.source.path : "";
  const workspacePath = props.instance.runtime?.workspacePath || props.instance.workspace.path || "/workspace";
  return newSessionFolders.value.find((folder) => {
    if (!folder.cwdFolderId || access === "host") {
      return relativeNodePathSegments(folder.path, sessionPath)?.length === 0;
    }
    if (!sourcePath) {
      return false;
    }
    const relativeSegments = relativeNodePathSegments(sourcePath, folder.path);
    if (!relativeSegments) {
      return false;
    }
    const workspaceRoot = workspacePath.replace(/\/+$/, "") || "/";
    const mappedPath = relativeSegments.length
      ? `${workspaceRoot === "/" ? "" : workspaceRoot}/${relativeSegments.join("/")}`
      : workspaceRoot;
    return relativeNodePathSegments(mappedPath, sessionPath)?.length === 0;
  })?.id;
}

async function openNewSessionForPath(sessionPath: string) {
  const folderId = newSessionFolderIdForPath(sessionPath);
  if (!folderId) {
    showControlPlaneToast(t("sessions.panel.projectUnavailable"), "error");
    return;
  }
  if (historyMode.value) {
    await leaveHistoryMode();
  }
  beginNewSession(props.creationStoryId || selectedSession.value?.storyId, folderId);
}

async function openNewSessionForGroup(group: AiSessionPathGroup | AiSessionHistoryPathGroup) {
  if (group.kind === "story") {
    if (historyMode.value) await leaveHistoryMode();
    const entries: Array<AiSessionSummary | AiSessionHistoryItem> = "sessions" in group
      ? group.sessions.map((entry) => entry.session)
      : group.items.map((entry) => entry.item);
    const latest = entries.reduce<AiSessionSummary | AiSessionHistoryItem | undefined>((candidate, entry) => {
      if (!candidate) return entry;
      const candidateTime = "updatedAt" in candidate ? candidate.updatedAt : candidate.lastActiveAt;
      const entryTime = "updatedAt" in entry ? entry.updatedAt : entry.lastActiveAt;
      return Date.parse(entryTime) > Date.parse(candidateTime) ? entry : candidate;
    }, undefined);
    const folderId = latest?.cwdFolderId && newSessionFolders.value.some((folder) => folder.id === latest.cwdFolderId)
      ? latest.cwdFolderId
      : latest?.cwd ? newSessionFolderIdForPath(latest.cwd) : undefined;
    const agent = aiSessionLaunchableApps.value.find((app) => app.id === latest?.agent)?.id;
    beginNewSession(group.storyId, folderId, agent);
    return;
  }
  if (group.cwdFolderId && newSessionFolders.value.some((folder) => folder.id === group.cwdFolderId)) {
    if (historyMode.value) await leaveHistoryMode();
    beginNewSession(props.creationStoryId || selectedSession.value?.storyId, group.cwdFolderId);
    return;
  }
  await openNewSessionForPath(group.path);
}

function creationInitialFolderId() {
  if (props.creationInitialCwdFolderId && newSessionFolders.value.some((folder) => folder.id === props.creationInitialCwdFolderId)) {
    return props.creationInitialCwdFolderId;
  }
  return props.creationInitialCwd ? newSessionFolderIdForPath(props.creationInitialCwd) : undefined;
}

function initialNewSessionApp() {
  return preferredAiSessionCreationAgent(
    props.creationInitialAgent || "",
    aiSessionLaunchableApps.value.map((app) => app.id),
  );
}

function initializeNewSessionDefaults() {
  if (!aiSessionLaunchableApps.value.some((app) => app.id === newSessionApp.value)) {
    if (props.creationMode === "preset" && props.instance.id === initialCreationInstanceId && newSessionApp.value === props.creationInitialPreset?.agent) return;
    selectNewSessionApp(props.creationMode === "preset" ? aiSessionLaunchableApps.value[0]?.id || "" : initialNewSessionApp());
  }
  if (!newSessionFolders.value.some((folder) => folder.id === newSessionFolderId.value)) {
    const initialFolderId = creationInitialFolderId();
    if (initialFolderId) {
      newSessionFolderId.value = initialFolderId;
      return;
    }
    const access = instanceCwdFolderAccess(props.instance);
    if (access === "none") {
      newSessionFolderId.value = INSTANCE_WORKSPACE_FOLDER_ID;
      return;
    }
    const source = instanceProjectFolderSource(props.instance);
    const selected = newSessionFolders.value.find((folder) => folder.id === source?.localFolderId);
    newSessionFolderId.value = selected?.id || (access === "host" && source?.localFolderId
      ? "" : findInstanceCwdFolderByPath(newSessionFolders.value, source?.path || "")?.id || "");
  }
}

watch(
  [() => props.instance.id, () => props.creationInitialCwd, () => props.creationInitialCwdFolderId, () => props.creationInitialAgent],
  ([instanceId], [previousInstanceId]) => {
    if (!props.creationOnly) return;
    if (props.creationMode !== "preset" && props.creationInitialAgent && props.creationInitialAgent !== newSessionApp.value
      && aiSessionLaunchableApps.value.some((app) => app.id === props.creationInitialAgent)) {
      selectNewSessionApp(props.creationInitialAgent);
    }
    const previousFolderPath = previousInstanceId && previousInstanceId !== instanceId
      ? newSessionFolderPathsByInstance.get(previousInstanceId) || ""
      : "";
    newSessionFolderId.value = "";
    const matchingFolder = findInstanceCwdFolderByPath(newSessionFolders.value, previousFolderPath);
    if (matchingFolder) {
      newSessionFolderId.value = matchingFolder.id;
      return;
    }
    initializeNewSessionDefaults();
  },
  { immediate: true },
);

function newSessionBranchSelectable(branch: RepositoryAiSessionWorkspaceBranch) {
  if (newSessionWorkspaceMode.value === "worktree") return branch.worktreeSelectable;
  return branch.current || (supportsAiSessionWorkspaceCheckout(props.instance.capabilities) && branch.currentFolderSelectable);
}

function newSessionBranchDetached(branch: RepositoryAiSessionWorkspaceBranch) {
  return newSessionWorkspaceMode.value === "worktree" && newSessionWorktreeBranchDetached(branch);
}

function newSessionWorktreeBranchDetached(branch: RepositoryAiSessionWorkspaceBranch) {
  return branch.worktreeCheckout === "detached";
}

function buildNewSessionBranchTree(branches: RepositoryAiSessionWorkspaceBranch[]): NewSessionBranchTreeNode[] {
  // i18n-audit-allow-next-line code-token: internal Git branch tree root identifier
  const root: NewSessionBranchTreeFolder = { children: [], id: "branch", kind: "folder", label: "branch" };
  for (const branch of branches) {
    const parts = branch.name.split("/").filter(Boolean);
    let parent = root;
    for (const [index, part] of parts.entries()) {
      const id = `branch:${parts.slice(0, index + 1).join("/")}`;
      if (index === parts.length - 1) {
        parent.children.push({ branch, id: `${id}:leaf`, kind: "branch", label: part });
        continue;
      }
      let folder = parent.children.find((node): node is NewSessionBranchTreeFolder => node.kind === "folder" && node.label === part);
      if (!folder) {
        folder = { children: [], id, kind: "folder", label: part };
        parent.children.push(folder);
      }
      parent = folder;
    }
  }
  return root.children;
}

function flattenNewSessionBranchTree(
  nodes: NewSessionBranchTreeNode[],
  collapsed = collapsedNewSessionBranchFolders.value,
  forceExpanded = Boolean(newSessionBranchQuery.value.trim()),
  depth = 0,
): VisibleNewSessionBranchTreeNode[] {
  return nodes.flatMap((node) => {
    if (node.kind === "branch") return [{ ...node, depth }];
    const expanded = forceExpanded || !collapsed.has(node.id);
    return [
      { count: countNewSessionBranchLeaves(node), depth, expanded, id: node.id, kind: "folder" as const, label: node.label },
      ...(expanded ? flattenNewSessionBranchTree(node.children, collapsed, forceExpanded, depth + 1) : []),
    ];
  });
}

function countNewSessionBranchLeaves(folder: NewSessionBranchTreeFolder): number {
  return folder.children.reduce((count, node) => count + (node.kind === "branch" ? 1 : countNewSessionBranchLeaves(node)), 0);
}

function toggleNewSessionBranchFolder(event: Event, id: string) {
  event.preventDefault();
  const next = new Set(collapsedNewSessionBranchFolders.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsedNewSessionBranchFolders.value = next;
}

function newSessionBranchTreeLayout(depth: number) {
  return { paddingInlineStart: `${8 + depth * 16}px` };
}

function selectNewSessionBranch(branch: RepositoryAiSessionWorkspaceBranch) {
  if (!newSessionBranchSelectable(branch)) return;
  if (newSessionWorkspaceMode.value === "worktree" || branch.current) {
    newSessionBranch.value = branch.name;
    return;
  }
  void checkoutNewSessionBranch(branch);
}

async function checkoutNewSessionBranch(branch: RepositoryAiSessionWorkspaceBranch) {
  if (switchingNewSessionBranch.value || !newSessionFolder.value) return;
  const instanceId = props.instance.id;
  const cwdFolderId = newSessionFolder.value.cwdFolderId;
  switchingNewSessionBranch.value = true;
  try {
    const workspace = await checkoutAiSessionWorkspaceBranch(instanceId, { branch: branch.name, ...(cwdFolderId ? { cwdFolderId } : {}) });
    ++newSessionWorkspaceRevision;
    queryClient.setQueryData(controlPlaneQueryKeys.aiSessionWorkspace(instanceId, cwdFolderId), workspace);
    newSessionWorkspace.value = workspace;
    syncNewSessionBranchFromWorkspace(workspace);
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.switchBranchFailed")), "error");
  } finally {
    newSessionWorkspaceLoading.value = false;
    switchingNewSessionBranch.value = false;
  }
}

function selectNewSessionWorkspaceMode(mode: "current-folder" | "worktree") {
  newSessionWorkspaceMode.value = mode;
  newSessionCreateNewWorktree.value = false;
  if (mode === "current-folder" && newSessionWorkspace.value) {
    syncNewSessionBranchFromWorkspace(newSessionWorkspace.value);
    return;
  }
  if (usesExistingWorktreePicker.value && newSessionWorkspace.value) {
    syncNewSessionBranchFromWorkspace(newSessionWorkspace.value);
    return;
  }
  const selected = newSessionWorkspace.value?.branches.find((branch) => branch.name === newSessionBranch.value);
  if (selected && newSessionBranchSelectable(selected)) return;
  newSessionBranch.value = newSessionWorkspace.value?.branches.find(newSessionBranchSelectable)?.name || "";
}

function newSessionWorktreeLabel(worktree: RepositoryWorktree) {
  if (worktree.head.state === "branch") return worktree.head.branch || t("sessions.panel.unknownBranch");
  if (worktree.head.state === "unborn") return t("sessions.panel.unbornBranch");
  return t("sessions.panel.detachedWorktree", { commit: worktree.head.oid?.slice(0, 8) || "-" });
}

function newSessionWorktreeMeta(worktree: RepositoryWorktree) {
  const labels = [
    worktree.isCurrent ? t("sessions.panel.currentWorktree") : "",
    worktree.isMain ? t("sessions.panel.mainWorktree") : worktree.managed ? t("sessions.panel.managedWorktree") : t("sessions.panel.externalWorktree"),
    worktree.dirty ? t("sessions.panel.dirtyWorktree") : "",
    worktree.activeAiSessionIds.length + worktree.activeAppSessionIds.length > 0 ? t("sessions.panel.worktreeInUse") : "",
  ].filter(Boolean);
  return labels.join(" · ");
}

function selectNewSessionWorktree(worktree: RepositoryWorktree) {
  if (!worktree.canCreateAiSession) return;
  newSessionWorktreeId.value = worktree.id;
  newSessionManagedWorktreeBranch.value = "";
  newSessionCreateNewWorktree.value = false;
}

function openNewSessionWorktreeDialog() {
  newSessionWorktreeDialogOpen.value = true;
}

function setNewSessionWorktreeDialogOpen(open: boolean) {
  newSessionWorktreeDialogOpen.value = open;
}

async function confirmNewSessionWorktree(selection: NewWorktreeSelection) {
  const workspace = newSessionWorkspace.value;
  if (!workspace?.snapshotId || !newSessionFolder.value || newSessionWorktreeCreating.value) return;
  newSessionWorktreeCreating.value = true;
  try {
    const request = selection.mode === "new-branch"
      ? { mode: "new-branch" as const, branchName: selection.branchName, startRef: selection.startRef, expectedSnapshotId: workspace.snapshotId }
      : { mode: "existing-branch" as const, branchName: selection.branchName, expectedSnapshotId: workspace.snapshotId };
    const cwdFolderId = newSessionFolder.value.cwdFolderId;
    const created = await createRepositoryWorkspaceWorktree({ instanceId: props.instance.id, ...(cwdFolderId ? { cwdFolderId } : {}) }, request);
    const refreshed = await getAiSessionWorkspace(props.instance.id, cwdFolderId);
    queryClient.setQueryData(controlPlaneQueryKeys.aiSessionWorkspace(props.instance.id, cwdFolderId), refreshed);
    newSessionWorkspace.value = refreshed;
    newSessionWorktreeId.value = created.worktreeId;
    newSessionManagedWorktreeBranch.value = "";
    newSessionCreateNewWorktree.value = false;
    newSessionWorktreeDialogOpen.value = false;
  } catch (error) {
    // Compatibility for v0.0.21: it can only create a worktree as part of AI Session creation.
    if (error instanceof ApiError && error.status === 404) {
      newSessionManagedWorktreeBranch.value = selection.mode === "existing-branch" ? selection.branchName : "";
      newSessionWorktreeId.value = "";
      newSessionCreateNewWorktree.value = selection.mode === "new-branch";
      newSessionWorktreeBranchName.value = selection.branchName;
      newSessionWorktreeStartRef.value = selection.mode === "new-branch" ? selection.startRef : "HEAD";
      newSessionWorktreeDialogOpen.value = false;
      return;
    }
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.startFailed")), "error");
  } finally {
    newSessionWorktreeCreating.value = false;
  }
}

function chooseNewSessionApp(agent: string) {
  selectNewSessionApp(agent);
  if (props.creationMode !== "preset") persistAiSessionCreationAgent(agent);
}

function selectNewSessionApp(agent: string) {
  newSessionApp.value = agent;
  if (props.creationMode === "preset") return;
  const preferences = loadAiSessionCreationPreferences(agent);
  newSessionModelSelection.value = preferences.modelSelection;
  newSessionReasoningEffort.value = supportedCreationReasoningEffort(agent, preferences.reasoningEffort);
}

function selectNewSessionModel(modelSelection: AiSessionModelSelection) {
  newSessionModelSelection.value = modelSelection;
  if (props.creationMode !== "preset") {
    persistAiSessionCreationPreferences(newSessionApp.value, { modelSelection });
  }
}

function selectNewSessionReasoningEffort(reasoningEffort: AiSessionReasoningEffort) {
  newSessionReasoningEffort.value = reasoningEffort;
  if (props.creationMode !== "preset") {
    persistAiSessionCreationPreferences(newSessionApp.value, { reasoningEffort });
  }
}

function closeNewSession() {
  if (!newSessionComposerBusy.value) newSessionOpen.value = false;
}

async function updateNewSessionPermissionMode(permissionMode: AiSessionPermissionMode) {
  if (savingNewSessionPermission.value || permissionMode === newSessionPermissionMode.value) return;
  if (props.creationMode === "preset" || newSessionApp.value !== "codex") {
    newSessionPermissionMode.value = permissionMode;
    return;
  }
  const previousPermissionMode = newSessionPermissionMode.value;
  newSessionPermissionMode.value = permissionMode;
  savingNewSessionPermission.value = true;
  try {
    await updateControlledInstance(props.instance.id, { config: { defaultCodexPermissionMode: permissionMode } });
  } catch (error) {
    newSessionPermissionMode.value = previousPermissionMode;
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.defaultPermissionFailed")), "error");
  } finally {
    savingNewSessionPermission.value = false;
  }
}

async function openNewProject() {
  if (!props.chooseProjectFolder) {
    await newProjectPicker.openForNode({ id: props.instance.nodeId, name: props.instance.nodeId });
    return;
  }
  if (choosingNewSessionFolder.value) return;
  choosingNewSessionFolder.value = true;
  try {
    const result = nativeNodeFolderSelectionResult(await props.chooseProjectFolder(), props.instance.nodeId);
    if (result.status === "cancelled") return;
    if (result.status === "invalid-owner") {
      showControlPlaneToast(t("settings.nodeDetail.invalidLocalFolderOwner"), "error");
      return;
    }
    await registerNewSessionFolder(props.instance.nodeId, {
      name: nodePathName(result.path),
      path: result.path,
    });
    await queryClient.invalidateQueries({ queryKey: ["control-plane-node-local-folders", props.instance.nodeId] });
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t), "error");
  } finally {
    choosingNewSessionFolder.value = false;
  }
}


async function createNewSession(permissionMode?: AiSessionPermissionMode) {
  if (creationMention && !creationMention.hasUserText.value && !newSessionAttachments.value.length) return;
  const message = newSessionDraft.value.trim();
  const cwdFolderId = newSessionFolder.value?.cwdFolderId;
  if (!newSessionApp.value || !newSessionFolder.value || (!message && !newSessionAttachments.value.length) || creationComposerBusy.value || (newSessionWorkspaceLoading.value && !newSessionWorkspace.value)) return;
  const gitSelection: AiSessionGitSelection | undefined = newSessionWorkspace.value?.availability !== "available"
    ? undefined
    : newSessionWorkspaceMode.value === "current-folder" && newSessionBranch.value
      ? { mode: "current-folder", branch: newSessionBranch.value }
      : newSessionWorkspaceMode.value === "worktree" && newSessionManagedWorktreeBranch.value
        ? { mode: "worktree", branch: newSessionManagedWorktreeBranch.value }
        : undefined;
  const workspaceSelection: AiSessionCreateWorkspaceSelection | undefined = newSessionWorkspace.value?.availability !== "available" || newSessionWorkspaceMode.value !== "worktree"
    || newSessionManagedWorktreeBranch.value
    ? undefined
    : newSessionCreateNewWorktree.value && newSessionWorkspace.value.snapshotId
        ? {
            type: "new-worktree",
            branchName: newSessionWorktreeBranchName.value,
            startRef: newSessionWorktreeStartRef.value,
            expectedSnapshotId: newSessionWorkspace.value.snapshotId,
          }
        : newSessionWorkspace.value.repositoryContextId && newSessionWorktreeId.value
          ? {
              type: "existing-worktree",
              repositoryContextId: newSessionWorkspace.value.repositoryContextId,
              worktreeId: newSessionWorktreeId.value,
            }
          : undefined;
  if (props.creationMode === "preset") {
    emit("creationPresetSubmit", {
      instanceId: props.instance.id,
      prompt: message,
      sessionPreset: {
        agent: newSessionApp.value,
        ...(cwdFolderId ? { cwdFolderId } : {}),
        ...(gitSelection ? { gitSelection } : {}),
        ...(workspaceSelection ? { workspaceSelection } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(newSessionModelSelection.value && isAiSessionEntityModelSelection(newSessionModelSelection.value)
          ? { modelSelection: newSessionModelSelection.value }
          : {}),
        ...(newSessionReasoningEffortCapability.value.selectAtCreate && newSessionReasoningEffort.value
          ? { reasoningEffort: newSessionReasoningEffort.value }
          : {}),
      },
    });
    return;
  }
  const { references, mentions } = mentionMessageForBindings(newSessionDraft.value, newSessionMentionBindings.value);
  const annotation = mentions.length && supportsAiSessionMessageMentions(props.instance.capabilities) ? { mentions } : {};
  const fingerprint = JSON.stringify({
    instanceId: props.instance.id,
    agent: newSessionApp.value,
    cwdFolderId,
    gitSelection,
    workspaceSelection,
    message: aiSessionMessageText(message, supportsAiSessionAttachmentOnlyMessages(props.instance.capabilities)),
    attachments: newSessionAttachments.value.map((attachment) => ({
      id: attachment.id,
      kind: attachment.kind,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
      source: attachment.source,
    })),
    references,
    ...annotation,
    permissionMode,
    storyId: activeNewSessionStoryId.value,
    modelSelection: newSessionModelSelection.value,
    reasoningEffort: newSessionReasoningEffort.value,
  });
  if (newSessionCreateAttempt.value?.fingerprint !== fingerprint) {
    newSessionCreateAttempt.value = { clientRequestId: createBrowserUuid(), fingerprint };
  }
  const attempt = newSessionCreateAttempt.value;
  const finishDockCreation = props.creationDock?.begin();
  if (props.creationDock && !finishDockCreation) return;
  const draftKey = activeNewSessionDraftKey.value;
  launchingNewSession.value = true;
  try {
    const attachments = attempt.uploadedAttachments
      || await uploadAttachments(props.instance.id, attempt.clientRequestId, newSessionAttachments.value, "create-request");
    attempt.uploadedAttachments = attachments;
    const result = await createAiSession(props.instance.id, {
      agent: newSessionApp.value,
      ...(cwdFolderId ? { cwdFolderId } : {}),
      ...(gitSelection ? { gitSelection } : {}),
      ...(workspaceSelection ? { workspaceSelection } : {}),
      message: aiSessionMessageText(message, supportsAiSessionAttachmentOnlyMessages(props.instance.capabilities)),
      attachments,
      references,
      ...annotation,
      permissionMode,
      ...(activeNewSessionStoryId.value ? { storyId: activeNewSessionStoryId.value } : {}),
      ...(newSessionModelSelection.value ? { modelSelection: newSessionModelSelection.value } : {}),
      ...(newSessionReasoningEffortCapability.value.selectAtCreate && newSessionReasoningEffort.value
        ? { reasoningEffort: newSessionReasoningEffort.value }
        : {}),
      clientRequestId: attempt.clientRequestId,
    });
    if (permissionMode) {
      persistAiSessionPermissionMode(aiSessionPermissionKey(props.instance.id, result.aiSessionId), permissionMode);
    }
    if (!props.creationOnly) emit("selectAiSession", props.instance.id, result.aiSessionId);
    emit("sessionCreated", props.instance.id, result.aiSessionId);
    clearAiSessionDraft(draftKey);
    if (finishDockCreation) {
      void clearAiSessionAttachmentDraft(draftKey);
      finishDockCreation(result.aiSessionId);
    }
    newSessionDraft.value = "";
    newSessionMentionBindings.value = [];
    newSessionAttachments.value = [];
    newSessionCreateAttempt.value = undefined;
    newSessionOpen.value = false;
  } catch (error) {
    finishDockCreation?.();
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.startFailed")), "error");
  } finally {
    launchingNewSession.value = false;
  }
}

function submitCreation() {
  if (!creationSubmitReady.value) return;
  void createNewSession(newSessionPermissionMode.value);
}

defineExpose({ submitCreation, openNewSession });

async function selectExistingSessionModel(modelSelection: AiSessionModelSelection) {
  const session = selectedSession.value;
  if (!session || modelSelectionPendingSessionId.value
    || (session.modelSelection && sameModelSelectionRef(session.modelSelection, modelSelection))) return;
  modelSelectionPendingSessionId.value = session.id;
  try {
    await updateAiSessionModelSelection(props.instance.id, session.id, createBrowserUuid(), modelSelection);
    persistAiSessionCreationPreferences(session.agent, { modelSelection });
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.modelSwitchFailed")), "error");
  } finally {
    if (modelSelectionPendingSessionId.value === session.id) modelSelectionPendingSessionId.value = "";
  }
}

async function selectExistingSessionReasoningEffort(reasoningEffort: AiSessionReasoningEffort) {
  const session = selectedSession.value;
  if (!session || reasoningEffortPending.value || session.reasoningEffort === reasoningEffort) return;
  reasoningEffortPending.value = { sessionId: session.id, target: reasoningEffort };
  try {
    await updateAiSessionReasoningEffort(props.instance.id, session.id, createBrowserUuid(), reasoningEffort);
    persistAiSessionCreationPreferences(session.agent, { reasoningEffort });
  } catch (error) {
    if (reasoningEffortPending.value?.sessionId === session.id) reasoningEffortPending.value = undefined;
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.reasoningEffortFailed")), "error");
  }
}

function canInterrupt(session: AiSessionSummary) {
  return canInterruptAiSession(session);
}

const canPauseAiSessionQueue = computed(() => supportsAiSessionQueuePause(props.instance.capabilities));

function canResolveApproval(session: AiSessionSummary) {
  return isAiSessionApprovalPending(session) && approvalDecisions(session).length > 0;
}

function approvalDecisions(session: AiSessionSummary): Array<"allow" | "deny" | "skip"> {
  return aiSessionApprovalDecisions(session, props.instance.capabilities?.features);
}

function agentIcon(agent: string): AiAgentId | undefined {
  return isAiAgentId(agent) ? agent : undefined;
}

function agentDisplayName(agent: string) {
  return isAiAgentId(agent) ? t(`common.products.${agent}`) : agent;
}

async function refreshBoard() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-ai-sessions"] }),
  ]);
}

async function runSelectedSessionAction(permissionMode?: AiSessionPermissionMode) {
  const session = selectedSession.value;
  if (!session || aiSessionActionBusy.value || (!messageDraft.value.trim() && !messageAttachments.value.length && !canInterrupt(session))) {
    return;
  }
  if (queueComposerEdit.value) {
    await saveQueuedMessageEdit();
    return;
  }
  if (goalComposerEdit.value) {
    await saveGoalComposerEdit();
    return;
  }
  if (messageDraft.value.trim() || messageAttachments.value.length) {
    await sendSelectedSessionMessage(permissionMode);
    return;
  }
  await interruptSelectedSession();
}

async function uploadAttachments(instanceId: string, sessionId: string, attachments: AiSessionComposerAttachment[], scopeType: "session" | "create-request" = "session") {
  return Promise.all(attachments.map(async (attachment) => {
    return uploadAiSessionComposerAttachment(attachment, (onProgress) => {
      if (!attachment.dataUrl) throw new Error(t("sessions.panel.attachmentUnavailable", { name: attachment.name }));
      return uploadAiSessionAttachment({
        instanceId,
        sessionId,
        scopeType,
        kind: attachment.kind,
        name: attachment.name,
        mime: attachment.mime,
        data: attachment.dataUrl,
      }, onProgress);
    });
  }));
}

async function uploadMessageAttachments(instanceId: string, sessionId: string) {
  return uploadAttachments(instanceId, sessionId, messageAttachments.value);
}

function latestConversationTurnVisible(viewport: HTMLElement, sessionId: string) {
  const content = Array.from(viewport.querySelectorAll<HTMLElement>("[data-latest-turn-session]"))
    .find((element) => element.dataset.latestTurnSession === sessionId);
  if (!content?.firstElementChild) return false;
  const view = viewport.getBoundingClientRect();
  const sticky = detailEl.value?.querySelector(".session-ai-timeline-sticky-prompt");
  const top = Math.max(view.top, sticky?.getBoundingClientRect().bottom ?? view.top);
  const bottom = Math.min(view.bottom, composerStackEl.value?.getBoundingClientRect().top ?? view.bottom);
  return Math.max(top, content.firstElementChild.getBoundingClientRect().top)
    < Math.min(bottom, content.getBoundingClientRect().bottom);
}

async function sendSelectedSessionMessage(permissionMode?: AiSessionPermissionMode) {
  const session = selectedSession.value;
  const instanceId = props.instance.id;
  const draft = messageDraft.value;
  const message = draft.trim();
  if (!session || (!message && !messageAttachments.value.length) || aiSessionActionBusy.value) {
    return;
  }
  const inConversation = effectiveTimelineViewMode.value === "full";
  const previousTurn = aiSessionTurns(selectedConversationSession.value || session).at(-1);
  const keepFollowingAfterSend = detailScrollViewport
    ? inConversation
      ? !previousTurn || latestConversationTurnVisible(detailScrollViewport, session.id)
      : distanceFromBottom(detailScrollViewport) <= STREAMING_SCROLL_FOLLOW_THRESHOLD
    : scrollFollow?.isFollowing() !== false;
  const sendScroll = keepFollowingAfterSend ? scrollFollow : undefined;
  if (inConversation && sendScroll) userDetailLayoutGuard.cancel();
  if (inConversation) sendScroll?.jumpLatest();
  else sendScroll?.followLatest();
  sendingConversation.value = inConversation;
  const acknowledge = inConversation && keepFollowingAfterSend
    ? sendMotion.begin(session.id, previousTurn?.id)
    : undefined;
  aiSessionActionBusy.value = true;
  try {
    const { references, mentions } = mentionMessageForBindings(draft, messageMentionBindings.value);
    const capabilities = props.instance.capabilities;
    const attachments = await uploadMessageAttachments(instanceId, session.id);
    const receipt = await sendAiSessionMessage(instanceId, session.id, aiSessionMessageText(message, supportsAiSessionAttachmentOnlyMessages(capabilities)), undefined, attachments, references, permissionMode, supportsAiSessionMessageMentions(capabilities) ? mentions : undefined);
    acknowledge?.(receipt);
    clearAiSessionDraft(session.id);
    if (props.instance.id !== instanceId || selectedSession.value?.id !== session.id || messageDraft.value !== draft) return;
    if (sendingConversation.value) composerEl.value?.animateSendReset();
    messageDraft.value = "";
    messageMentionBindings.value = [];
    messageAttachments.value = [];
    if (sendScroll) {
      await nextTick();
      if (sendScroll === scrollFollow && sendScroll.isFollowing()) {
        if (!inConversation) sendScroll.followLatest();
        sendScroll.notifyContentResize();
      }
    }
  } catch (error) {
    sendMotion.cancel();
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.sendFailed")), "error");
  } finally {
    sendingConversation.value = false;
    aiSessionActionBusy.value = false;
    if (props.instance.id === instanceId && selectedSession.value?.id === session.id) composerEl.value?.focus();
  }
}

async function executeSelectedSessionCommand(input: AiSessionCommandInput) {
  const session = selectedSession.value;
  if (!session || aiSessionActionBusy.value) return;
  if (input.command === "rename" && !input.argument) {
    clearAiSessionDraft(session.id);
    messageDraft.value = "";
    messageMentionBindings.value = [];
    if (session.actions?.rename === true) renameSessionTarget.value = session;
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    const result = await executeAiSessionCommand(props.instance.id, session.id, input);
    clearAiSessionDraft(session.id);
    messageDraft.value = "";
    messageMentionBindings.value = [];
    if (input.command === "goal" && !input.argument) showControlPlaneToast(result.value || t("sessions.panel.noGoal"), "info");
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.commandFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function executeSelectedSessionLocalCommand(input: AiSessionComposerLocalCommand) {
  const session = selectedSession.value;
  if (!session || aiSessionActionBusy.value || !selectedSessionLocalActions.value.includes(input.action)) return;
  const clearComposer = () => {
    clearAiSessionDraft(session.id);
    messageDraft.value = "";
    messageMentionBindings.value = [];
    messageAttachments.value = [];
  };
  if (input.action === "browser") {
    const target = resolveComposerBrowserUrl(input.argument);
    if (!target.ok) {
      showControlPlaneToast(t("sessions.browser.invalidUrl"), "error");
      return;
    }
    clearComposer();
    emit("openBrowser", props.instance.id, target.url);
    return;
  }
  if (input.action === "side") {
    clearComposer();
    emit("createSideChat", props.instance.id, session.id, input.argument?.trim() || undefined);
    return;
  }

  clearComposer();
  if (input.action === "files") {
    emit("openRepositoryWorkspace", {
      initialView: "files",
      ...(session.cwdFolderId ? { cwdFolderId: session.cwdFolderId } : {}),
      sessionId: session.id,
      sessionKind: "ai-session",
    });
    return;
  }
  if (input.action === "diff") {
    emit("openRepositoryWorkspace", {
      initialView: "changes",
      page: "changes-review",
      ...(session.cwdFolderId ? { cwdFolderId: session.cwdFolderId } : {}),
      sessionId: session.id,
      sessionKind: "ai-session",
    });
    return;
  }
  if (input.action === "terminal") {
    openSessionTerminal(session);
    return;
  }
  if (input.action === "fork") {
    await forkSession(session, "current");
    return;
  }
  if (input.action === "resume") {
    await enterHistoryMode();
    return;
  }
  openNewSession();
}

function executeSelectedGoalCommand(argument: "pause" | "resume" | "clear") {
  void executeSelectedSessionCommand({ command: "goal", argument });
}

async function steerMessageDraft() {
  const session = selectedSession.value;
  const message = messageDraft.value.trim();
  if (!session || (!message && !messageAttachments.value.length) || aiSessionActionBusy.value) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    const attachments = await uploadMessageAttachments(props.instance.id, session.id);
    const { references, mentions } = mentionMessageForBindings(messageDraft.value, messageMentionBindings.value);
    await sendAiSessionMessage(props.instance.id, session.id, aiSessionMessageText(message, supportsAiSessionAttachmentOnlyMessages(props.instance.capabilities)), "steer", attachments, references, undefined, supportsAiSessionMessageMentions(props.instance.capabilities) ? mentions : undefined);
    clearAiSessionDraft(session.id);
    messageDraft.value = "";
    messageMentionBindings.value = [];
    messageAttachments.value = [];
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.steerFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function steerQueuedMessage(sessionId: string, queueId: string) {
  await runQueueAction(() => steerAiSessionQueuedMessage(props.instance.id, sessionId, queueId), t("sessions.panel.steerQueuedFailed"));
}

async function retryQueuedMessage(sessionId: string, queueId: string) {
  await runQueueAction(() => retryAiSessionQueuedMessage(props.instance.id, sessionId, queueId), t("sessions.panel.retryQueuedFailed"));
}

async function removeQueuedMessage(sessionId: string, queueId: string) {
  await runQueueAction(() => removeAiSessionQueuedMessage(props.instance.id, sessionId, queueId), t("sessions.panel.removeQueuedFailed"));
}

function editQueuedMessage(sessionId: string, payload: { queueId: string; message: string }) {
  if (selectedSession.value?.id !== sessionId) return;
  const session = selectedConversationSession.value || selectedSession.value;
  const item = session.queue.items.find((entry) => entry.id === payload.queueId);
  if (!item) return;
  const goalEdit = goalComposerEdit.value;
  goalComposerEdit.value = undefined;
  const previous = queueComposerEdit.value;
  queueComposerEdit.value = {
    queueId: payload.queueId,
    originalMessage: payload.message,
    originalAttachmentIds: item.attachments.map((attachment) => attachment.id),
    previousDraft: previous?.previousDraft ?? goalEdit?.previousDraft ?? messageDraft.value,
    previousAttachments: previous?.previousAttachments ?? goalEdit?.previousAttachments ?? messageAttachments.value,
    previousMentionBindings: previous?.previousMentionBindings ?? goalEdit?.previousMentionBindings ?? messageMentionBindings.value,
  };
  messageDraft.value = payload.message;
  messageAttachments.value = queuedMessageComposerAttachments(props.instance.id, sessionId, item);
  messageMentionBindings.value = [];
  void nextTick(() => composerEl.value?.focus());
}

function editSelectedGoal() {
  const session = selectedSession.value;
  if (!session?.goal || aiSessionActionBusy.value) return;
  const queueEdit = queueComposerEdit.value;
  queueComposerEdit.value = undefined;
  const previous = goalComposerEdit.value;
  goalComposerEdit.value = {
    sessionId: session.id,
    originalObjective: session.goal.objective,
    previousDraft: previous?.previousDraft ?? queueEdit?.previousDraft ?? messageDraft.value,
    previousAttachments: previous?.previousAttachments ?? queueEdit?.previousAttachments ?? messageAttachments.value,
    previousMentionBindings: previous?.previousMentionBindings ?? queueEdit?.previousMentionBindings ?? messageMentionBindings.value,
  };
  messageDraft.value = session.goal.objective;
  messageAttachments.value = [];
  messageMentionBindings.value = [];
  void nextTick(() => composerEl.value?.focus());
}

function cancelQueueComposerEdit() {
  const edit = queueComposerEdit.value;
  if (!edit) return;
  queueComposerEdit.value = undefined;
  messageDraft.value = edit.previousDraft;
  messageAttachments.value = edit.previousAttachments;
  messageMentionBindings.value = edit.previousMentionBindings;
}

function cancelGoalComposerEdit() {
  const edit = goalComposerEdit.value;
  if (!edit) return;
  goalComposerEdit.value = undefined;
  messageDraft.value = edit.previousDraft;
  messageAttachments.value = edit.previousAttachments;
  messageMentionBindings.value = edit.previousMentionBindings;
}

function cancelComposerEdit() {
  if (queueComposerEdit.value) cancelQueueComposerEdit();
  else cancelGoalComposerEdit();
}

function reconcileQueueComposerEdit() {
  const edit = queueComposerEdit.value;
  const session = selectedConversationSession.value || selectedSession.value;
  if (!edit || !session) return;
  const item = session.queue.items.find((entry) => entry.id === edit.queueId);
  if (!item || item.status !== "queued") {
    cancelQueueComposerEdit();
  }
}

async function saveQueuedMessageEdit() {
  const session = selectedSession.value;
  const edit = queueComposerEdit.value;
  const message = messageDraft.value.trim();
  if (!session || !edit || (!message && !messageAttachments.value.length) || aiSessionActionBusy.value) return;
  const attachmentIds = messageAttachments.value.map((attachment) => attachment.id);
  if (message === edit.originalMessage.trim() && attachmentIds.length === edit.originalAttachmentIds.length
    && attachmentIds.every((id, index) => id === edit.originalAttachmentIds[index])) {
    cancelQueueComposerEdit();
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    const queueRevision = selectedConversationSession.value?.queue.revision ?? session.queue.revision;
    const attachments = await prepareQueuedMessageEditAttachments(messageAttachments.value, async (attachment) => (
      await uploadAttachments(props.instance.id, session.id, [attachment])
    )[0]!);
    await editAiSessionQueuedMessage(props.instance.id, session.id, edit.queueId, queueRevision, message, attachments);
    cancelQueueComposerEdit();
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.editQueuedFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function saveGoalComposerEdit() {
  const session = selectedSession.value;
  const edit = goalComposerEdit.value;
  const objective = messageDraft.value.trim();
  if (!session || !edit || !objective || aiSessionActionBusy.value) return;
  if (edit.sessionId !== session.id) {
    cancelGoalComposerEdit();
    return;
  }
  if (objective === edit.originalObjective.trim()) {
    cancelGoalComposerEdit();
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await executeAiSessionCommand(props.instance.id, session.id, { command: "goal", argument: `edit ${objective}` });
    cancelGoalComposerEdit();
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.editGoalFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function reorderQueuedMessages(sessionId: string, payload: { expectedRevision: number; queueIds: string[] }) {
  await runQueueAction(() => reorderAiSessionQueuedMessages(props.instance.id, sessionId, payload.expectedRevision, payload.queueIds), t("sessions.panel.reorderQueuedFailed"));
}

async function setSelectedQueuePaused(sessionId: string, paused: boolean) {
  await runQueueAction(() => setAiSessionQueuePaused(props.instance.id, sessionId, paused), t("sessions.panel.setQueuePausedFailed"));
}

async function runQueueAction(action: () => Promise<unknown>, message: string) {
  if (aiSessionActionBusy.value) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await action();
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, message), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function interruptSelectedSession() {
  const session = selectedSession.value;
  if (!session || !canInterrupt(session) || aiSessionActionBusy.value || messageDraft.value.trim() || messageAttachments.value.length) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await interruptAiSession(props.instance.id, session.id);
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.stopFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function resolveSelectedApproval(decision: "allow" | "deny" | "skip") {
  const session = selectedSession.value;
  if (session) {
    await resolveApproval(session, decision);
  }
}

async function resolveApproval(session: AiSessionSummary, decision: "allow" | "deny" | "skip") {
  if (!session || !canResolveApproval(session) || aiSessionActionBusy.value) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await resolveAiSessionApproval(props.instance.id, session.id, decision, session.actions?.approvalRequest?.id);
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.approvalFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function openSessionApp(session: AiSessionSummary) {
  const existing = aiSessionAppTab(props.instance, session);
  if (existing) {
    emit("openAiSessionApp", props.instance, session);
    return;
  }
  if (openingAiSessionId.value || !session.actions?.openApp) return;
  openingAiSessionId.value = session.id;
  try {
    emit("openAiSessionApp", props.instance, session);
    const result = await openAiSessionApp(props.instance.id, session.id, createBrowserUuid());
    emit("openAiSessionApp", props.instance, aiSessionAppNavigationTarget(session, result));
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.openAppFailed")), "error");
    await refreshBoard();
  } finally {
    openingAiSessionId.value = "";
  }
}

function openSessionTerminal(session: AiSessionSummary) {
  const appId = terminalLaunchAppId.value;
  if (!appId || props.launchingApp || !session.cwd) return;
  emit("launchApp", props.instance, appId, undefined, { cwd: session.cwd });
}

function resourceMentionReferenceAction(reference: AiSessionReference): AiSessionMentionReferenceAction | undefined {
  if (reference.kind === "terminal") {
    const appSessionId = terminalMentionAppSessionId(props.instance, reference);
    return {
      available: Boolean(appSessionId),
      ...(appSessionId ? { open: () => emit("openAppSession", props.instance.id, appSessionId) } : {}),
    };
  }
  if (reference.kind === "ai-session") {
    const target = aiSessionMentionNavigationTarget(reference);
    const instance = target && mentionInstances.value.find((instance) => instance.id === target.instanceId);
    if (!target || !instance || !aiSessionMentionSessionId(instance, reference)) return { available: false };
    return { available: true, open: () => selectSession(target.sessionId, target.instanceId) };
  }
  if (reference.kind === "browser-tab") {
    const target = browserTabMentionNavigationTarget(reference);
    return {
      available: Boolean(target),
      ...(target ? { open: () => emit("openBrowserTarget", target.instanceId, target.targetId) } : {}),
    };
  }
  return undefined;
}

function openSelectedSessionRemoteDesktop() {
  const session = selectedSession.value;
  if (!session || !remoteDesktopAvailableForInstance.value) return;
  const link = selectedSessionRemoteDesktopLink.value;
  if (link) touchSessionRemoteDesktopLink(props.instance.id, session.id);
  closeSessionRemoteDesktopPreview();
  requestOpenSessionRemoteDesktop({
    instanceId: props.instance.id,
    sessionId: session.id,
    ...(link ? { target: link.target } : {}),
  });
}

function openSelectedSessionRemoteDesktopPreview() {
  const session = selectedSession.value;
  if (!session || !selectedSessionRemoteDesktopLink.value || !remoteDesktopAvailableForInstance.value) return;
  touchSessionRemoteDesktopLink(props.instance.id, session.id);
  if (sessionRemoteDesktopPreviewPresentation.value === "expanded") {
    remoteDesktopInlineExpanded.value = !remoteDesktopInlineExpanded.value;
    return;
  }
  remoteDesktopPreviewRequested.value = true;
}

function openSelectedSessionRemoteDesktopDetails() {
  const session = selectedSession.value;
  const link = selectedSessionRemoteDesktopLink.value;
  if (!session || !link || !remoteDesktopAvailableForInstance.value) return;
  closeSessionRemoteDesktopPreview();
  requestOpenSessionRemoteDesktop({ instanceId: props.instance.id, sessionId: session.id, target: link.target });
}

function updateSelectedSessionRemoteDesktopTarget(target: SessionRemoteDesktopTarget) {
  const session = selectedSession.value;
  if (!session) return;
  rememberSessionRemoteDesktopLink({ instanceId: props.instance.id, sessionId: session.id, target });
}

function removeSelectedSessionRemoteDesktop() {
  const session = selectedSession.value;
  if (!session) return;
  closeSessionRemoteDesktopPreview();
  removeSessionRemoteDesktopLink(props.instance.id, session.id);
  requestCloseSessionRemoteDesktop({ instanceId: props.instance.id, sessionId: session.id });
}

function closeSessionRemoteDesktopPreview() {
  remoteDesktopPreviewRequested.value = false;
  remoteDesktopInlineExpanded.value = false;
}

async function closeSession(session: AiSessionSummary) {
  if (stoppingAppSessionId.value) return;
  stoppingAppSessionId.value = session.id;
  const loadingToast = showDelayedControlPlaneLoadingToast(t("sessions.actions.closingSession"));
  try {
    await closeAiSession(props.instance.id, session.id, createBrowserUuid());
    removeSessionRemoteDesktopLink(props.instance.id, session.id);
    requestCloseSessionRemoteDesktop({ instanceId: props.instance.id, sessionId: session.id });
  } catch (error) {
    loadingToast.dismiss();
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.closeSessionFailed")), "error");
    await refreshBoard();
  } finally {
    loadingToast.dismiss();
    stoppingAppSessionId.value = "";
  }
}

async function markSessionUnread(session: AiSessionSummary) {
  if (markingUnreadSessionId.value) return;
  markingUnreadSessionId.value = session.id;
  try {
    await markAiSessionUnread(props.instance.id, session.id);
    showControlPlaneToast(t("sessions.actions.markedUnread"), "success");
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.actions.markUnreadFailed")), "error");
  } finally {
    markingUnreadSessionId.value = "";
  }
}

function storyTargetFor(session: AiSessionSummary): AiSessionStoryTarget | undefined {
  return aiSessionStoryTarget(props.instance, session);
}

function onStoryAssigned(_target: AiSessionStoryTarget, moved: boolean) {
  showControlPlaneToast(t(moved ? "sessions.actions.storyMoved" : "sessions.actions.storyAssigned"), "success");
  void refreshBoard();
}

function onStoryAssignFailed(_target: AiSessionStoryTarget, error: unknown) {
  showControlPlaneToast(translateApiError(error, t, t("sessions.actions.storyAssignFailed")), "error");
}

function forkSession(session: AiSessionSummary, mode: AiSessionForkMode, throughTurnId?: string) {
  const instanceId = props.instance.id;
  return requestFork(instanceId, session, mode, (result) => props.instance.id === instanceId
    ? props.instance.aiSessions?.sessions.find(
        (candidate) => candidate.id === result.aiSessionId && candidate.providerSessionId === result.providerSessionId,
      )
    : undefined, (forked) => selectSession(forked.id), throughTurnId);
}

function sessionTriggerTarget(session: AiSessionSummary) {
  return { instance: props.instance, session };
}

function boundTriggers(session: AiSessionSummary) {
  return boundSessionTriggers(sessionTriggerTarget(session));
}

function parentSessionLabel(session: AiSessionSummary) {
  const parentProviderSessionId = session.lineage?.parentProviderSessionId;
  if (!parentProviderSessionId) return t("sessions.detail.unknown");
  const parent = props.instance.aiSessions?.sessions.find((candidate) => candidate.providerSessionId === parentProviderSessionId);
  return parent ? displayAiSessionTitle(parent, 0, t) : parentProviderSessionId;
}

function isTriggerBound(session: AiSessionSummary, configHash: string) {
  return isSessionTriggerBound(sessionTriggerTarget(session), configHash);
}

function triggerActionKey(session: AiSessionSummary, configHash: string) {
  return sessionTriggerActionKey(sessionTriggerTarget(session), configHash);
}

async function toggleTrigger(session: AiSessionSummary, configHash: string) {
  await toggleSessionTrigger(sessionTriggerTarget(session), configHash);
  if (session.id === selectedSession.value?.id) await selectedSessionTriggers.refresh();
}

async function applySelectedSessionTriggerTemplate(templateId: string) {
  if (!selectedSession.value || sessionTriggerBusy.value) return;
  sessionTriggerBusy.value = `apply:${templateId}`;
  try {
    await selectedSessionTriggers.applyTemplate(templateId, {
      target: { type: "ai-session", aiSessionId: selectedSession.value.id },
    });
    showControlPlaneToast(t("triggers.session.applied"), "success");
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("triggers.session.actionFailed")), "error");
  } finally {
    sessionTriggerBusy.value = "";
  }
}

async function removeSelectedSessionTrigger(sessionTriggerId: string) {
  if (sessionTriggerBusy.value) return;
  sessionTriggerBusy.value = `remove:${sessionTriggerId}`;
  try {
    await selectedSessionTriggers.remove(sessionTriggerId);
    showControlPlaneToast(t("triggers.session.removed"), "success");
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("triggers.session.actionFailed")), "error");
  } finally {
    sessionTriggerBusy.value = "";
  }
}

function syncComposerOffset() {
  const detail = detailEl.value;
  const composer = (composerEl.value?.$el instanceof HTMLElement ? composerEl.value.$el : undefined);
  const composerLayout = composerStackEl.value || composer;
  if (!detail || !composerLayout) {
    return;
  }
  detail.style.setProperty("--session-ai-compose-offset", `${Math.ceil(composerLayout.getBoundingClientRect().height)}px`);
  // Session replacement is a layout transaction. The old viewport may still
  // report a resize while Vue swaps its content; treating that resize as live
  // streaming growth can snap compact mode to the old/new bottom.
  if (!detailScrollLayoutPending && !detailTransitioning.value) {
    scrollFollow?.notifyContentResize();
  }
}

function followLatest() {
  scrollFollow?.followLatest();
}

function beginDetailLayoutAnchor() {
  detailLayoutAnchor.begin();
}

function commitDetailLayoutAnchor() {
  detailLayoutAnchor.commit();
  if (!userDetailLayoutGuard.isActive() && !detailScrollLayoutPending && !detailTransitioning.value) {
    scrollFollow?.notifyContentResize();
  }
}

function handleDetailExpansionClick(event: MouseEvent) {
  if (event.button !== 0 || event.defaultPrevented) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const trigger = target.closest<HTMLElement>("summary, button[aria-expanded]");
  const content = detailEl.value?.querySelector<HTMLElement>(".session-ai-detail-content");
  if (!trigger || !content?.contains(trigger) || trigger.matches(":disabled")) return;
  beginUserDetailLayoutChange();
}

function beginUserDetailLayoutChange() {
  userDetailLayoutGuard.cancel();
  scrollFollow?.stopFollowing();
  detailLayoutAnchor.cancel();
  userDetailLayoutGuard.begin();
}

function observeComposerOffset() {
  composerResizeObserver?.disconnect();
  composerResizeObserver = undefined;
  const composer = (composerEl.value?.$el instanceof HTMLElement ? composerEl.value.$el : undefined);
  const composerLayout = composerStackEl.value || composer;
  if (!composerLayout) {
    syncComposerOffset();
    return;
  }
  composerResizeObserver = new ResizeObserver(syncComposerOffset);
  composerResizeObserver.observe(composerLayout);
  syncComposerOffset();
}

function syncDetailActionsWidth() {
  const detail = detailEl.value;
  const actions = detailActionsEl.value;
  if (!detail || !actions) {
    return;
  }
  detail.style.setProperty("--session-ai-fixed-actions-width", `${Math.ceil(actions.getBoundingClientRect().width)}px`);
}

function syncDetailHeadActionsOverflow() {
  if (compactAiSessionLayout.value) return;
  const header = detailHeaderEl.value;
  const actions = detailActionsEl.value;
  if (!header || !actions) return;
  const current = detailHeadActionsOverflow.value;
  const next = nextDetailHeadActionsOverflow(current, {
    availableWidth: header.getBoundingClientRect().width,
    actionsWidth: actions.getBoundingClientRect().width,
  });
  if (next === current || (next.collapsed === current.collapsed && next.expandedActionsWidth === current.expandedActionsWidth)) return;
  detailHeadActionsOverflow.value = next;
}

function observeDetailActionsWidth() {
  detailActionsResizeObserver?.disconnect();
  detailActionsResizeObserver = undefined;
  const actions = detailActionsEl.value;
  if (!actions) {
    syncDetailActionsWidth();
    return;
  }
  detailActionsResizeObserver = new ResizeObserver(() => {
    syncDetailActionsWidth();
    syncDetailHeadActionsOverflow();
  });
  detailActionsResizeObserver.observe(actions);
  syncDetailActionsWidth();
  syncDetailHeadActionsOverflow();
}

function observeDetailScroll() {
  detailScrollViewport?.removeEventListener("scroll", handleDetailScroll);
  detailScrollViewport?.removeEventListener("wheel", pauseDetailScrollFollow);
  detailScrollViewport?.removeEventListener("touchstart", pauseDetailScrollFollow);
  detailScrollViewport?.removeEventListener("click", handleDetailExpansionClick, true);
  streamingResizeObserver?.disconnect();
  streamingResizeObserver = undefined;
  scrollFollow?.dispose();
  scrollFollow = undefined;
  detailScrollViewport = undefined;
  userDetailLayoutGuard.cancel();
  detailLayoutAnchor.cancel();
  const layoutRevision = ++detailScrollLayoutRevision;
  detailScrollLayoutPending = true;
  detailScrolled.value = false;
  detailCanScroll.value = false;
  detailStickyThreshold = 0;
  const viewport = detailEl.value?.querySelector<HTMLElement>(".session-ai-detail-scroll [data-task-handoff-scroll-viewport]");
  if (!viewport) {
    detailScrollLayoutPending = false;
    isFollowingLatest.value = true;
    return;
  }
  detailScrollViewport = viewport;
  isFollowingLatest.value = true;
  isSmoothFollowingLatest.value = false;
  scrollFollow = createStreamingScrollFollow(
    () => detailScrollViewport as (HTMLElement & ScrollViewport) | undefined,
    {
      onAutoScrollingChange: (value) => { isSmoothFollowingLatest.value = value; },
      onFollowingChange: (value) => { isFollowingLatest.value = value; },
    },
  );
  const content = detailEl.value?.querySelector<HTMLElement>(".session-ai-detail-content");
  if (content && typeof ResizeObserver !== "undefined") {
    streamingResizeObserver = new ResizeObserver(() => {
      updateDetailCanScroll();
      if (!userDetailLayoutGuard.isActive() && !detailScrollLayoutPending && !detailTransitioning.value) {
        scrollFollow?.notifyContentResize();
      }
    });
    streamingResizeObserver.observe(content);
  }
  viewport.addEventListener("scroll", handleDetailScroll, { passive: true });
  viewport.addEventListener("wheel", pauseDetailScrollFollow, { passive: true });
  viewport.addEventListener("touchstart", pauseDetailScrollFollow, { passive: true });
  viewport.addEventListener("click", handleDetailExpansionClick, true);
  void nextTick(() => {
    if (layoutRevision !== detailScrollLayoutRevision || detailScrollViewport !== viewport) return;
    updateDetailStickyThreshold();
    detailScrollLayoutPending = false;
    applyDetailSessionStartPosition();
    updateDetailCanScroll();
    handleDetailScroll();
  });
}

function updateDetailCanScroll() {
  const viewport = detailScrollViewport;
  detailCanScroll.value = Boolean(viewport && viewport.scrollHeight > viewport.clientHeight + 1);
}

function pauseDetailScrollFollow(event: WheelEvent | TouchEvent) {
  sendMotion.cancel();
  userDetailLayoutGuard.cancel();
  detailLayoutAnchor.cancel();
  // Wheel events fire before the resulting scroll event. Lock following until
  // the user actually reaches the bottom, so a downward scroll near the bottom
  // cannot be mistaken for passive following and snapped to the end.
  scrollFollow?.pauseFollowing(true);
}

function handleDetailScroll() {
  updateDetailCanScroll();
  if (detailScrollLayoutPending || detailTransitioning.value) {
    return;
  }
  scrollFollow?.handleScroll();
  const scrollTop = detailScrollViewport?.scrollTop || 0;
  if (!detailScrolled.value && detailStickyThreshold <= 0) {
    updateDetailStickyThreshold();
  }
  if (!detailScrolled.value && detailStickyThreshold > 0 && scrollTop > detailStickyThreshold) {
    detailScrolled.value = true;
  } else if (detailScrolled.value && scrollTop <= detailStickyThreshold) {
    detailScrolled.value = false;
  }
}

watch(conversationWidth, async () => {
  const viewport = detailScrollViewport;
  if (!viewport || !detailEl.value?.dataset.conversationWidth) return;
  beginDetailLayoutAnchor();
  await nextTick();
  if (detailScrollViewport !== viewport) return;
  commitDetailLayoutAnchor();
  updateDetailStickyThreshold();
  handleDetailScroll();
});

watch([selectedSession, messageAttachments, messageDraft, historyMessageAttachments, historyMessageDraft, historyDetail], () => {
  void nextTick(observeComposerOffset);
}, { immediate: true });

watch(() => `${props.instance.id}\u0000${selectedSession.value?.id || ""}`, () => {
  // Freeze the previous viewport before the new session is rendered. This is
  // especially important in compact mode, where switching sessions must start
  // at the top instead of inheriting the previous follow state.
  detailStartScrollPending = true;
  detailScrollLayoutPending = true;
  scrollFollow?.stopFollowing();
  detailLayoutAnchor.cancel();
  queueComposerEdit.value = undefined;
  goalComposerEdit.value = undefined;
  const draft = selectedSession.value ? loadAiSessionDraftPayload(selectedSession.value.id) : { value: "", bindings: [] };
  messageDraft.value = draft.value;
  messageMentionBindings.value = draft.bindings;
  void nextTick(() => {
    promptResizeObserver?.disconnect();
    if (typeof ResizeObserver !== "undefined") {
      promptResizeObserver = new ResizeObserver(() => {
        syncDetailHeadActionsOverflow();
        if (!detailScrolled.value && !detailTransitioning.value) {
          updateDetailStickyThreshold();
        }
      });
      if (detailPromptSectionEl.value) promptResizeObserver.observe(detailPromptSectionEl.value);
      if (detailHeaderEl.value) promptResizeObserver.observe(detailHeaderEl.value);
    }
    observeDetailActionsWidth();
    observeDetailScroll();
  });
}, { immediate: true });

watch(
  () => {
    const session = selectedConversationSession.value || selectedSession.value;
    return session ? `${session.id}:${session.queue.revision}:${session.queue.items.map((item) => `${item.id}:${item.status}`).join(",")}` : "";
  },
  reconcileQueueComposerEdit,
  { immediate: true },
);

watch(() => selectedSession.value?.goal, (goal) => {
  if (goalComposerEdit.value && !goal) cancelGoalComposerEdit();
}, { immediate: true });

watch(
  [() => props.instance.id, showNewSession, () => selectedSession.value?.id, historyMode],
  ([, creating, sessionId, showingHistory]) => {
    if (props.creationDock || props.creationMode === "preset" || showingHistory || (!creating && !sessionId)) return;
    void nextTick(() => {
      if (!sessionListFloating.value) (creating ? newSessionComposerEl.value : composerEl.value)?.focus();
    });
  },
  { immediate: true, flush: "post" },
);

watch([() => selectedSession.value?.id, messageDraft, messageMentionBindings], ([sessionId, draft, bindings]) => {
  if (sessionId && !queueComposerEdit.value && !goalComposerEdit.value) {
    persistAiSessionDraftPayload(sessionId, draft, bindings);
  }
}, { deep: true });

onMounted(() => {
  window.addEventListener("keydown", handleCompactTurnModifierDown);
  window.addEventListener("keyup", handleCompactTurnModifierUp);
  window.addEventListener("blur", deactivateCompactTurnNavigation);
  void nextTick(() => {
    observeComposerOffset();
    observeDetailActionsWidth();
    if (!detailScrollViewport) observeDetailScroll();
    if (props.initialHistoryMode) void enterInitialHistoryMode();
  });
});

watch(
  () => selectedTimelineTurn.value ? `${selectedTimelineTurn.value.id}:${selectedTimelineTurn.value.status}:${selectedSessionTurnIndexKey.value}` : "",
  () => {
    if (selectedTimelineTurn.value) void loadSelectedSessionTurn(selectedTimelineTurn.value.id, false, undefined, "selected-turn-watcher");
  },
);
watch(
  [effectiveTimelineViewMode, selectedSessionTurnIndexKey],
  ([mode]) => { if (mode === "full") void loadAllSelectedSessionTurns(); },
  { immediate: true },
);
watch(() => props.instance.id, () => {
  if (aiSessionListController) aiSessionListController.dismiss();
  else sessionListOverlayOpen.value = false;
});
onBeforeUnmount(() => {
  cancelAnimationFrame(detailPresentationFrame);
  window.removeEventListener("keydown", handleCompactTurnModifierDown);
  window.removeEventListener("keyup", handleCompactTurnModifierUp);
  window.removeEventListener("blur", deactivateCompactTurnNavigation);
  deactivateCompactTurnNavigation();
  closeSessionListPreview();
  composerResizeObserver?.disconnect();
  detailActionsResizeObserver?.disconnect();
  promptResizeObserver?.disconnect();
  detailScrollViewport?.removeEventListener("scroll", handleDetailScroll);
  detailScrollViewport?.removeEventListener("wheel", pauseDetailScrollFollow);
  detailScrollViewport?.removeEventListener("touchstart", pauseDetailScrollFollow);
  detailScrollViewport?.removeEventListener("click", handleDetailExpansionClick, true);
  userDetailLayoutGuard.cancel();
  streamingResizeObserver?.disconnect();
  scrollFollow?.dispose();
  stopSidebarResize();
  if (newSessionHeroResizeTimer) clearTimeout(newSessionHeroResizeTimer);
});

function openMarkdownFile(session: Pick<AiSessionSummary, "id" | "cwdFolderId">, filePath: string) {
  emit("openRepositoryWorkspace", {
    initialView: "files",
    filePath,
    ...(session.cwdFolderId ? { cwdFolderId: session.cwdFolderId } : {}),
    sessionId: session.id,
    sessionKind: "ai-session",
  });
}
</script>

<style scoped src="./AiSessionPanel.css"></style>
