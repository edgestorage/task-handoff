<template>
  <section class="story-view">
    <div v-if="error" class="story-error" role="alert">{{ error }}</div>

    <div ref="workspaceEl" class="story-workspace" :class="{ 'story-workspace-collapsed': storySidebarWorkspaceCollapsed, 'story-workspace-overlay-open': storySidebarWorkspaceOverlayOpen, 'story-workspace-animating': sidebarLayoutAnimating }" :data-resizing="resizingSidebar ? 'true' : undefined" :style="{ '--story-sidebar-width': `${sidebarWidth}px`, '--story-sidebar-layout-width': sidebarLayoutWidth }">
      <aside ref="storySidebarEl" class="story-sidebar" :aria-busy="storiesFetching ? 'true' : undefined" :aria-hidden="!storySidebarDisplayVisible ? 'true' : undefined" :aria-label="t('stories.region')" @pointerenter="openSidebarOverlay" @pointerleave="scheduleSidebarOverlayClose">
        <div class="story-sidebar-actions">
          <button type="button" class="story-tree-item story-new-button" @click="openCreate"><Plus :size="15" /><span class="story-tree-item-copy"><strong>{{ t("stories.newStory") }}</strong></span></button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="icon-sm" class="story-view-mode-button" :aria-label="t('stories.listOptions')" :title="t('stories.listOptions')"><MoreHorizontal :size="16" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="story-list-options-menu" align="end" :side-offset="6">
              <DropdownMenuLabel class="story-list-options-label">{{ t("stories.viewMode") }}</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="treeViewMode" @update:model-value="setTreeViewMode($event as TreeViewMode)">
                <DropdownMenuRadioItem class="story-list-options-item option-item" value="compact">{{ t("stories.compactMode") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="story-list-options-item option-item" value="detailed">{{ t("stories.detailedMode") }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuCheckboxItem class="story-list-options-item option-item" :model-value="showNodeNames" @update:model-value="setShowNodeNames(Boolean($event))">{{ t("stories.showNodeNames") }}</DropdownMenuCheckboxItem>
              <DropdownMenuSeparator class="story-list-options-separator" />
              <DropdownMenuLabel class="story-list-options-label">{{ t("stories.sort.title") }}</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="storySortMode" @update:model-value="setStorySortMode($event as StorySortMode)">
                <DropdownMenuRadioItem class="story-list-options-item option-item" value="name">{{ t("stories.sort.name") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="story-list-options-item option-item" value="last-user-message">{{ t("stories.sort.lastAiSession") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="story-list-options-item option-item" value="manual">{{ t("stories.sort.manual") }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <template v-if="localAssistantHidden">
                <DropdownMenuSeparator class="story-list-options-separator" />
                <DropdownMenuItem class="story-list-options-item option-item" @select="showAssistant"><Eye :size="14" />{{ t("stories.assistant.showHidden") }}</DropdownMenuItem>
              </template>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div class="story-sidebar-list">
        <ScrollArea type="hover" :horizontal="false" class="story-sidebar-scroll">
          <div class="story-sidebar-scroll-inner">
            <div v-if="!stories.length && !storiesPending && !localAssistantPlaceholderVisible" class="story-empty">{{ t("stories.empty") }}</div>
            <div v-if="localAssistantPlaceholderVisible" class="story-tree story-tree-assistant-placeholder" :aria-busy="localAssistantState === 'loading' ? 'true' : undefined">
              <div class="story-tree-story-row">
                <span class="story-tree-disclosure-spacer" aria-hidden="true" />
                <div class="story-tree-item story-tree-story story-tree-assistant-unavailable">
                  <span class="story-tree-icon"><LoaderCircle v-if="localAssistantState === 'loading'" class="story-loading-spin" :size="15" aria-hidden="true" /><span v-else class="story-assistant-glyph" aria-hidden="true" /></span>
                  <span class="story-tree-item-copy"><strong>{{ t("stories.assistant.title") }}</strong><small v-if="localAssistantState === 'unavailable'">{{ t("stories.assistant.unavailable") }}</small></span>
                </div>
              </div>
            </div>
            <StoryTreeGroups v-model:open="archiveOpen" :active="activeStories" :archived="archivedStories" v-slot="{ story }">
            <div
              class="story-tree"
              :class="{ 'story-tree-manual': storySortMode === 'manual' && !isAssistantStory(story), 'story-tree-dragging': draggingStoryKey === storySortKey(story), 'story-tree-archived': Boolean(story.archivedAt), 'story-tree-unavailable': !storyIsOnline(story), 'story-tree-sticky-active': stickyStoryKey === storySortKey(story), 'story-tree-assistant': isAssistantStory(story) }"
              :data-story-key="storySortKey(story)"
              :data-drop-position="dropTargetKey === storySortKey(story) ? dropPosition : undefined"
              @click.capture="suppressStoryClickAfterDrag"
              @pointerdown="startStoryPointer($event, story)"
            >
              <div class="story-tree-story-row">
                <button type="button" class="story-tree-disclosure-button" :aria-label="t(isStoryOpen(story) ? 'stories.collapse' : 'stories.expand')" :aria-expanded="isStoryOpen(story)" @click.stop="toggleStoryExpanded(story)">
                  <ChevronRight :size="15" class="story-tree-disclosure" :class="{ expanded: isStoryOpen(story) }" />
                </button>
                <ContextMenu>
                  <ContextMenuTrigger as-child :disabled="!storyIsOnline(story)">
                    <button type="button" class="story-tree-item story-tree-story" :class="{ active: isStorySelected(story) }" :aria-keyshortcuts="storySortMode === 'manual' && !isAssistantStory(story) ? 'Alt+ArrowUp Alt+ArrowDown' : undefined" :disabled="!storyIsOnline(story)" @click="selectStory(story)" @keydown="handleStorySortKeydown($event, story)">
                      <span class="story-tree-icon" :data-attention="storySessionAttention.get(storyKey(story))" :title="storyAttentionLabel(story)">
                        <span v-if="isAssistantStory(story)" class="story-assistant-glyph" aria-hidden="true" />
                        <BookOpen v-else :size="15" aria-hidden="true" />
                        <span v-if="storySessionAttention.has(storyKey(story))" class="sr-only">{{ storyAttentionLabel(story) }}</span>
                      </span>
                      <span class="story-tree-item-copy"><strong>{{ storyDisplayTitle(story) }}</strong></span>
                      <small v-if="isAssistantStory(story) && assistantWorkspaceState !== 'available'" class="story-assistant-state">{{ t(`stories.assistant.workspace.${assistantWorkspaceState}`) }}</small>
                      <small v-if="showStoryNodeNames" class="story-tree-item-hint story-tree-node-name">{{ storyOwnerNodeName(story.ownerNodeId) }}</small>
                    </button>
                  </ContextMenuTrigger>
                  <StoryTreeContextMenu
                    :story="story"
                    :assistant="isAssistantStory(story)"
                    :can-new-session="!Boolean(story.archivedAt) && sessionInstancesForStory(story).length > 0"
                    :can-add-existing="!Boolean(story.archivedAt) && unassignedSessionsFor(story).length > 0"
                    :session-count="allSessionsForStory(story).length"
                    :closing-all-sessions="closingAllStoryKey === storySortKey(story)"
                    @new-session="openNewSession(story)"
                    @add-existing="openAssignSessionFor(story)"
                    @add-action="openCreateActionForStory(story)"
                    @add-automation="openCreateAutomationForStory(story)"
                    @edit="editStoryFromTree(story)"
                    @close-all-sessions="confirmCloseAllStorySessions(story)"
                    @toggle-archive="toggleArchive(story)"
                    @delete="deleteStory(story)"
                    @hide="hideAssistant"
                  />
                </ContextMenu>
                <button v-if="!story.archivedAt" type="button" class="story-tree-add story-tree-story-add" :aria-label="t('stories.newSession')" :title="t('stories.newSession')" :disabled="!storyIsOnline(story) || !sessionInstancesForStory(story).length" @click.stop="openNewSession(story)"><MessageSquarePlus :size="14" /></button>
              </div>
              <Transition name="story-tree-collapse">
                <div v-if="isStoryOpen(story)" class="story-tree-collapse">
                  <div class="story-tree-collapse-inner">
                    <div class="story-tree-children">
                <button
                  v-for="decision in pendingDecisionsFor(story)"
                  :key="decision.id"
                  type="button"
                  class="story-tree-item story-decision-tree-item"
                  :disabled="!storyIsOnline(story)"
                  :title="decision.question"
                  @click="openStoryDecisionSession(story, decision)"
                >
                  <CircleHelp :size="14" />
                  <span class="story-tree-item-copy" :class="{ 'story-tree-item-detail': treeViewMode === 'detailed' }"><strong>{{ decision.question }}</strong><small v-if="treeViewMode === 'detailed'">{{ t("stories.decisions.pending") }}</small></span>
                  <small v-if="treeViewMode === 'compact'" class="story-tree-item-hint" aria-hidden="true">{{ t("stories.decisions.pending") }}</small>
                </button>
                <ContextMenu v-for="document in treeDocumentsFor(story)" :key="document.storyPath">
                  <ContextMenuTrigger as-child :disabled="!storyIsOnline(story)">
                    <button type="button" class="story-tree-item" :class="{ active: isDocumentSelected(story, document.storyPath), 'story-tree-item-detailed': treeViewMode === 'detailed' }" :disabled="!storyIsOnline(story)" @click="selectDocument(story, document.storyPath)">
                      <FileText :size="14" /><span class="story-tree-item-copy" :class="{ 'story-tree-item-detail': treeViewMode === 'detailed' }"><strong>{{ document.title }}</strong><small v-if="treeViewMode === 'detailed'">{{ document.storyPath }}</small></span><small v-if="treeViewMode === 'compact'" class="story-tree-item-hint" aria-hidden="true">{{ document.storyPath }}</small>
                    </button>
                  </ContextMenuTrigger>
                  <DocumentTreeContextMenu :disabled="Boolean(story.archivedAt)" @open="selectDocument(story, document.storyPath)" @download="downloadDocument(story, document.storyPath)" @rename="openDocumentRename(story, document)" @delete="deleteDocument(story, document.storyPath)" />
                </ContextMenu>
                <button v-if="hasMoreTreeDocuments(story)" type="button" class="story-tree-more-documents" @click="showAllTreeDocuments(story)">{{ t("stories.moreDocuments") }}</button>
                <TransitionGroup name="story-session-tree" tag="div" class="story-session-tree-list">
                <div v-for="entry in sessionsFor(story)" :key="entry.session.id" class="story-session-tree-item-shell">
                <ContextMenu>
                  <ContextMenuTrigger as-child :disabled="!sessionIsOnline(story, entry)">
                    <div class="story-tree-item story-session-tree-row" :class="{ active: isSessionSelected(story, entry.session.id), 'story-tree-item-detailed': treeViewMode === 'detailed', 'story-tree-item-unread': entry.session.unread, 'story-tree-item-unavailable': !sessionIsOnline(story, entry) }" :style="storySessionTreeStyle(entry.depth)" :data-state="entry.session.status" :data-unread="entry.session.unread ? 'true' : undefined" role="button" :aria-disabled="!sessionIsOnline(story, entry)" :tabindex="sessionIsOnline(story, entry) ? 0 : -1" @pointerenter="scheduleSessionHoverMention(entry)" @pointerleave="cancelSessionHoverMention(entry)" @click="selectSession(story, entry)" @keydown.enter.prevent="selectSession(story, entry)" @keydown.space.prevent="selectSession(story, entry)">
                      <span class="story-session-leading"><span class="story-session-semantic"><span v-if="entry.session.status === 'running'" class="story-session-status"><AiSessionStatusIndicator :status="entry.session.status" size="large" /></span><span v-else class="story-session-icon"><MessageSquare :size="14" /><AiSessionStatusIndicator class="story-session-icon-status" :status="entry.session.status" size="compact" /></span></span><button v-if="entry.hasChildren" type="button" class="story-session-disclosure" :aria-expanded="isStorySessionExpanded(entry.session.id)" :aria-label="sessionDisclosureLabel(isStorySessionExpanded(entry.session.id))" @click.stop="toggleStorySessionExpanded(entry.session.id)" @keydown.stop><ChevronRight class="story-session-chevron" :class="{ expanded: isStorySessionExpanded(entry.session.id) }" :size="14" /></button></span>
                      <span class="story-tree-item-copy" :class="{ 'story-tree-item-detail': treeViewMode === 'detailed' }">
                        <strong>{{ entry.session.title || entry.session.userPrompt || entry.session.id }}</strong>
                        <small v-if="treeViewMode === 'detailed'">{{ entry.instance.name }} · {{ sessionStatusLabel(entry.session.status, t) }}</small>
                      </span>
                      <small v-if="treeViewMode === 'compact'" class="story-tree-item-hint" aria-hidden="true">{{ entry.instance.name }}</small>
                      <AiSessionMarks
                        :pinned="entry.session.pinned === true"
                        :triggered="hasActiveSessionTrigger(entry.instance, entry.session.id)"
                        :tags="entry.session.colorTags"
                        :unread="entry.session.unread"
                      />
                    </div>
                  </ContextMenuTrigger>
                  <AiSessionCardContextMenu
                    :bound-trigger-count="boundTriggers(entry).length"
                    :has-app-session="Boolean(entry.session.appSessionId)"
                    :can-open-app="Boolean(entry.session.appSessionId || entry.session.actions?.openApp)"
                    :can-open-terminal="Boolean(storyTerminalAppId(entry.instance))"
                    :can-fork="entry.session.actions?.fork === true"
                    :can-rename="entry.session.actions?.rename === true"
                    :is-forking="isForking(entry.instance.id, entry.session.id)"
                    :is-marking-unread="markingUnreadSessionId === entry.session.id"
                    :is-opening-terminal="launchingApp"
                    :is-stopping-app-session="closingSessionKey === entry.session.id"
                    :is-unread="entry.session.unread"
                    :session-id="entry.session.id"
                    :color-target="{ instanceId: entry.instance.id, session: entry.session }"
                    :pin-target="{ instanceId: entry.instance.id, session: entry.session }"
                    :session-name="entry.session.title || entry.session.userPrompt || entry.session.id"
                    :session-path="entry.session.cwd"
                    :story-target="storyTargetFor(entry)"
                    :is-trigger-bound="(configHash) => isTriggerBound(entry, configHash)"
                    :is-trigger-busy="(configHash) => triggerBusyKey === triggerActionKey(entry, configHash)"
                    :show-trigger-actions="triggerCapabilitiesFor(entry.instance).sessionTriggers"
                    :short-hash="shortTriggerHash"
                    :trigger-templates="triggerTemplatesFor(entry.instance)"
                    @close-session="closeSession(entry)"
                    @fork-session="forkStorySession(story, entry, $event)"
                    @mark-unread="markSessionUnread(entry)"
                    @open-app="openStoryAiSessionApp(entry.instance, entry.session)"
                    @open-terminal="openStorySessionTerminal(entry)"
                    @rename-session="renameSessionTarget = entry"
                    @story-assigned="onStoryAssigned"
                    @story-assign-failed="onStoryAssignFailed"
                    @toggle-trigger="toggleTrigger(entry, $event)"
                  />
                </ContextMenu>
                <div
                  v-for="member in agentRunMemberDescendants(entry.session.id)"
                  :key="member.key"
                  class="story-tree-item story-agent-run-member-row"
                  :style="storySessionTreeStyle((entry.depth || 0) + member.depth + 1)"
                  :data-state="member.status"
                >
                  <span class="story-session-leading"><Boxes :size="14" /></span>
                  <span class="story-tree-item-copy" :class="{ 'story-tree-item-detail': treeViewMode === 'detailed' }">
                    <strong>{{ member.agentId }}</strong>
                    <small>{{ t("agents.run.memberDescendant", { runId: member.runId, status: t(`agents.run.status.${member.status}`) }) }}</small>
                  </span>
                  <small v-if="treeViewMode === 'compact'" class="story-tree-item-hint" aria-hidden="true">{{ t(`agents.run.status.${member.status}`) }}</small>
                </div>
                </div>
                </TransitionGroup>
                      <div v-if="!sessionsFor(story).length" class="story-tree-empty">{{ t("stories.noLinkedSessions") }}</div>
                    </div>
                  </div>
                </div>
              </Transition>
            </div>
            </StoryTreeGroups>
            <div v-if="storyLoadingNodeIds.length" class="story-node-load" role="status" aria-live="polite">
              <LoaderCircle class="story-loading-spin" :size="13" />
              <span>{{ t("stories.nodeLoad.loadingNodes", { count: storyLoadingNodeIds.length }) }}</span>
            </div>
            <div v-if="storyPausedNodeIds.length" class="story-node-load" data-state="paused">
              <Pause :size="13" aria-hidden="true" />
              <span>{{ t("stories.nodeLoad.pausedNodes", { count: storyPausedNodeIds.length }) }}</span>
            </div>
            <button
              v-if="storyUnavailableNodeIds.length"
              type="button"
              class="story-node-load story-node-load-retry"
              data-state="warning"
              :aria-label="t('stories.nodeLoad.retryUnavailableNodes')"
              :title="t('stories.nodeLoad.retryUnavailableNodes')"
              :disabled="retryingUnavailableStoryNodes"
              @click="retryUnavailableStoryNodes"
            >
              <LoaderCircle v-if="retryingUnavailableStoryNodes" class="story-loading-spin" :size="13" aria-hidden="true" />
              <CircleAlert v-else :size="13" aria-hidden="true" />
              <span>{{ t("stories.nodeLoad.unavailableNodes", { count: storyUnavailableNodeIds.length }) }}</span>
              <span class="story-node-load-action">{{ retryingUnavailableStoryNodes ? t("common.actions.refreshing") : t("common.actions.retry") }}</span>
              <RefreshCw v-if="!retryingUnavailableStoryNodes" :size="12" aria-hidden="true" />
            </button>
          </div>
        </ScrollArea>
        </div>
        <span class="sr-only" aria-live="polite">{{ storyReorderAnnouncement }}</span>
      </aside>
      <button type="button" class="story-sidebar-resize-handle" :aria-label="t('stories.resizeList')" :title="t('stories.resizeList')" @pointerdown.stop.prevent="startSidebarResize" @pointerenter="openSidebarOverlay" @pointerleave="scheduleSidebarOverlayClose" @focus="openSidebarOverlay" @blur="scheduleSidebarOverlayClose" @click.stop="toggleSidebarFromHandle" @dragstart.prevent />

      <main class="story-content" :class="{ 'story-content-compact': sidebarCompact, 'story-session-pane': (selectedResource?.kind === 'session' || selectedResource?.kind === 'new-session') }" @click.capture="closeSidebarOverlay">
        <template v-if="selectedResource?.kind === 'new-session'">
          <AiSessionPanel v-if="newSessionInstance" class="story-session-creator" :active-session="creationActiveSession" :choose-project-folder="projectFolderChooserFor(newSessionInstance)" creation-only :creation-initial-agent="newSessionInitialAgent" :creation-story-id="selectedResource.story.id" :creation-initial-cwd="newSessionInitialCwd" :creation-initial-cwd-folder-id="newSessionInitialCwdFolderId" :creation-initial-worktree-session-id="newSessionInitialWorktreeSessionId" :creation-instances="newSessionCreationInstances" :creation-instance-disabled="(candidate) => !aiSessionLaunchableAppsForInstance(candidate, t).length" :creation-pinned-folder-ids="newSessionPinnedFolderIds" :creation-workspace-locked="Boolean(assistantBinding)" :hide-new-session-title="isAssistantStory(selectedResource.story)" :instance="newSessionInstance" :launchable-apps="launchableAppsForInstance(newSessionInstance, t)" :launching-app="launchingApp" :node-local-folders="nodeLocalFoldersByNodeId[newSessionInstance.nodeId] || []" :selected-ai-session="noSelectedAiSession" @open-settings="(instanceId, section) => emit('open-settings', instanceId, section)" @select-ai-session="(instanceId, sessionId) => emit('select-ai-session', instanceId, sessionId)" @update:creation-instance="selectCreationInstance" @session-created="finishStorySessionCreation">
            <template v-if="isAssistantStory(selectedResource.story)" #new-session-portrait><ThAssistantPortrait /></template>
          </AiSessionPanel>
          <div v-else class="story-content-state">{{ t("stories.noAvailableInstance") }}</div>
        </template>
        <template v-else-if="selectedResource?.kind === 'session'">
          <InstanceSessionPanel
            class="story-session-creator"
            :active-session="storySessionTab"
            :can-interact-remote-desktop="canInteractRemoteDesktop"
            :choose-project-folder="projectFolderChooserFor(selectedSessionInstance)"
            detail-only
            :instance="selectedSessionInstance"
            :instance-action-menu="storyInstanceActionMenu"
            :launchable-apps="launchableAppsForInstance(selectedSessionInstance, t)"
            :launching-app="launchingApp"
            :node-local-folders="nodeLocalFoldersByNodeId[selectedSessionInstance?.nodeId || ''] || []"
            :selected-ai-session="selectedStorySession"
            :side-chat-available="selectedStorySideChatAvailable"
            @detail-presentation-ready="revealStorySession"
            @create-side-chat="(instanceId, sessionId, message) => emit('create-side-chat', instanceId, sessionId, message)"
            @instance-context-menu-command="$emit('instanceContextMenuCommand', $event)"
            @select-ai-session="(instanceId, sessionId) => $emit('select-ai-session', instanceId, sessionId)"
            @open-app-session="(instanceId, sessionId) => $emit('open-app-session', instanceId, sessionId)"
            @open-browser-target="(instanceId, targetId) => $emit('open-browser-target', instanceId, targetId)"
            @open-browser="(instanceId, url) => emit('open-browser', instanceId, url || '')"
            @launch-app="(target, appId, cwdFolderId, options) => emit('launch-app', target, appId, cwdFolderId, options)"
            @open-ai-session-app="(target, session) => openStoryAiSessionApp(target, session)"
            @open-th-mini-app="openStoryThMiniAppWidgetTab"
            @open-repository-workspace="openStoryRepositoryWorkspace"
            @open-settings="(instanceId, section) => emit('open-settings', instanceId, section)"
            @session-created="finishStorySessionCreation"
          />
        </template>
        <template v-else-if="selectedResource?.kind === 'document'">
          <header class="story-content-header">
            <div class="story-content-title"><h2>{{ selectedResource.document.title }}</h2><small>{{ selectedResource.document.storyPath }}</small></div>
            <div class="story-content-actions"><a class="story-content-download" :href="downloadUrl(selectedResource.story, selectedResource.document.storyPath)" :download="selectedResource.document.storyPath.split('/').pop()"><Download :size="14" /> {{ t("common.actions.download") }}</a><Button variant="outline" size="sm" :disabled="Boolean(selectedResource.story.archivedAt)" @click="openDocumentRename(selectedResource.story, selectedResource.document)">{{ t("common.actions.rename") }}</Button><Button variant="outline" size="sm" :disabled="Boolean(selectedResource.story.archivedAt)" @click="deleteDocument(selectedResource.story, selectedResource.document.storyPath)">{{ t("common.actions.delete") }}</Button></div>
          </header>
          <div v-if="previewLoading" class="story-content-state">{{ t("stories.loadingDocument") }}</div>
          <div v-else-if="previewError" class="story-content-state story-error">{{ previewError }}</div>
          <RepositoryDocumentPreview v-else-if="documentPreviewKind === 'html'" :path="selectedResource.document.storyPath" :content="previewText" />
          <ScrollArea v-else type="auto" :horizontal="false" class="story-document-preview">
            <div class="story-document-preview-content">
              <AiSessionStreamingMarkdown
                v-if="documentPreviewKind === 'markdown'"
                :instance-id="documentInstanceId"
                :session-id="documentPreviewKey"
                :code-tools="markdownCodeTools"
                :content="previewText"
                :file-links="true"
                @open-file="onOpenDocumentLink"
              />
              <pre v-else class="story-document-text">{{ previewText }}</pre>
            </div>
          </ScrollArea>
        </template>
        <div v-else-if="!selectedResource" class="story-content-state">{{ t("stories.selectResource") }}</div>
        <Transition :css="false" @leave="leaveStoryOverview">
          <div v-if="selectedResource?.kind === 'story'" class="story-overview-pane">
          <ScrollArea type="auto" :horizontal="false" class="story-detail-scroll">
            <div ref="storyDetailScrollInnerEl" class="story-detail-scroll-inner">
              <div ref="storyDetailHeadEl" class="story-detail-head">
                <header class="story-content-header">
                  <div class="story-content-title">
                    <h2
                      class="story-title-name-field"
                      :class="{ editing: editingStoryTitle }"
                      :style="editingStoryTitle && storyTitleEditWidth ? { '--story-title-edit-width': `${storyTitleEditWidth}px` } : undefined"
                    >
                      <span v-if="isAssistantStory(selectedResource.story)" class="story-title-name-button-label story-title-name-static">{{ storyDisplayTitle(selectedResource.story) }}</span>
                      <input
                        v-else-if="editingStoryTitle"
                        ref="storyTitleInput"
                        v-model="storyTitleDraft"
                        class="story-title-name-input"
                        :aria-label="t('stories.editName', { name: selectedResource.story.title })"
                        :disabled="savingStoryTitle"
                        @blur="commitStoryTitleEdit"
                        @keydown="handleStoryTitleEditKeydown"
                      />
                      <button
                        v-else
                        type="button"
                        class="story-title-name-button"
                        :aria-label="t('stories.editName', { name: selectedResource.story.title })"
                        :title="t('stories.editNameTitle')"
                        @click="beginStoryTitleEdit(selectedResource.story, $event)"
                      >
                        <span class="story-title-name-button-label">{{ selectedResource.story.title }}</span>
                      </button>
                    </h2>
                    <small>{{ storyOwnerNodeName(selectedResource.story.ownerNodeId) }}</small>
                    <small v-if="isAssistantStory(selectedResource.story) && assistantWorkspaceState !== 'available'" class="story-assistant-workspace-notice" role="status">{{ t(`stories.assistant.workspace.${assistantWorkspaceState}`) }}</small>
                  </div>
                  <Tabs class="story-detail-header-tabs" :model-value="storyDetailSection" @update:model-value="scrollToStorySection($event as StoryDetailSection)">
                    <TabsList class="story-detail-tabs" :aria-label="t('stories.detailSections')">
                      <TabsTrigger value="actions"><span class="story-detail-tab-count">{{ selectedResource.story.actions.length }}</span>{{ t("stories.presetActions") }}</TabsTrigger>
                      <TabsTrigger value="documents"><span class="story-detail-tab-count">{{ selectedResource.story.documents.length }}</span>{{ t("stories.documents") }}</TabsTrigger>
                      <TabsTrigger value="sessions"><span class="story-detail-tab-count">{{ sessionCount(selectedResource.story) }}</span>{{ t("stories.aiSessions") }}</TabsTrigger>
                      <TabsTrigger value="automations"><span class="story-detail-tab-count">{{ storyAutomationEntries.length }}</span>{{ t("stories.automation.title") }}</TabsTrigger>
                      <TabsTrigger v-if="decisionToolSupported" value="decisions">{{ t("stories.decisions.title") }}</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <div class="story-content-actions">
                    <Button variant="outline" size="sm" @click="openEdit"><Pencil :size="14" /> {{ t("common.actions.edit") }}</Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger as-child>
                        <Button variant="outline" size="icon-sm" :aria-label="t('stories.moreActions')" :title="t('stories.moreActions')"><MoreHorizontal :size="16" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem :disabled="Boolean(selectedResource.story.archivedAt)" @select="openNewSession(selectedResource.story)"><MessageSquarePlus :size="14" /> {{ t("stories.newSession") }}</DropdownMenuItem>
                        <DropdownMenuItem :disabled="Boolean(selectedResource.story.archivedAt) || !availableSessions.length" @select="openAssignSession"><Link :size="14" /> {{ t("stories.addExisting") }}</DropdownMenuItem>
                        <DropdownMenuItem :disabled="Boolean(selectedResource.story.archivedAt)" @select="openCreateAction()"><Play :size="14" /> {{ t("stories.addAction") }}</DropdownMenuItem>
                        <DropdownMenuItem :disabled="Boolean(selectedResource.story.archivedAt)" @select="openCreateAutomation()"><CalendarClock :size="14" /> {{ t("stories.automation.add") }}</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem class="story-detail-action-menu-item danger" :disabled="!allSessionsForStory(selectedResource.story).length || Boolean(closingAllStoryKey)" @select="confirmCloseAllStorySessions(selectedResource.story)"><CircleX :size="14" /> {{ t(closingAllStoryKey === storySortKey(selectedResource.story) ? "stories.closingAllSessions" : "stories.closeAllSessions") }}</DropdownMenuItem>
                        <DropdownMenuItem v-if="isAssistantStory(selectedResource.story)" @select="hideAssistant"><EyeOff :size="14" /> {{ t("stories.assistant.hide") }}</DropdownMenuItem>
                        <template v-else>
                          <DropdownMenuItem @select="toggleArchive(selectedResource.story)"><Archive v-if="!selectedResource.story.archivedAt" :size="14" /><RotateCcw v-else :size="14" /> {{ t(selectedResource.story.archivedAt ? "common.actions.restore" : "common.actions.archive") }}</DropdownMenuItem>
                          <DropdownMenuItem class="story-detail-action-menu-item danger" @select="deleteStory(selectedResource.story)"><Trash2 :size="14" /> {{ t("common.actions.delete") }}</DropdownMenuItem>
                        </template>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </header>
                <p v-if="selectedResource.story.description" class="story-description">{{ selectedResource.story.description }}</p>
              </div>
              <section ref="storyActionsSectionEl" class="story-directory story-actions-section">
                <div class="story-directory-header story-actions-header"><div class="story-directory-heading"><h3>{{ t("stories.presetActions") }}</h3><span>{{ selectedResource.story.actions.length }}</span></div><Button variant="ghost" size="icon-sm" :disabled="Boolean(selectedResource.story.archivedAt)" :aria-label="t('stories.addAction')" :title="t('stories.addAction')" @click="openCreateAction"><Plus :size="16" /></Button></div>
                <div v-if="!selectedResource.story.actions.length" class="story-empty story-empty-with-action"><span>{{ t("stories.noPresetActions") }}</span><Button variant="link" size="sm" :disabled="Boolean(selectedResource.story.archivedAt)" @click="openCreateAction">{{ t("stories.addAction") }}</Button></div>
                <div v-for="action in selectedResource.story.actions" :key="action.id" class="story-action-item">
                  <button type="button" class="story-action-run" :disabled="Boolean(selectedResource.story.archivedAt)" @click="$emit('run-action', selectedResource.story, action, storyActionCreationFinished(selectedResource.story))">
                    <span class="story-action-icon"><Play :size="14" /></span>
                    <span class="story-action-copy">
                      <strong>{{ action.title }}</strong>
                      <small>{{ action.promptTemplate }}</small>
                      <span class="story-action-meta">{{ actionTargetName(selectedResource.story, action) }}<template v-if="actionSessionPresetSummary(action)"> · {{ actionSessionPresetSummary(action) }}</template></span>
                    </span>
                  </button>
                  <div class="story-action-controls">
                    <Popover>
                      <PopoverTrigger as-child>
                        <button type="button" class="story-action-automation-count" :aria-label="t('stories.automation.linkedCount', { count: actionAutomations(action.id).length })">
                          <CalendarClock :size="13" />{{ actionAutomations(action.id).length }}
                        </button>
                      </PopoverTrigger>
                      <PopoverContent class="story-action-automation-popover p-0" align="end" :collision-padding="12" :side-offset="6">
                        <header class="story-action-automation-popover-head"><strong>{{ action.title }}</strong><span>{{ t("stories.automation.linkedCount", { count: actionAutomations(action.id).length }) }}</span></header>
                        <ScrollArea v-if="actionAutomations(action.id).length" class="story-action-automation-popover-scroll" :horizontal="false">
                          <div class="story-action-automation-popover-list">
                            <button v-for="entry in actionAutomations(action.id)" :key="entry.automation.id" type="button" class="story-action-automation-link" @click="scrollToAutomation(entry.automation.id)">
                              <span>{{ automationScheduleLabel(entry.automation.schedule) }}</span>
                              <small>{{ t(`stories.automation.status.${entry.effectiveStatus}`) }}</small>
                            </button>
                          </div>
                        </ScrollArea>
                        <p v-else class="story-action-automation-empty">{{ t("stories.automation.empty") }}</p>
                      </PopoverContent>
                    </Popover>
                    <button type="button" class="story-action-edit" :disabled="Boolean(selectedResource.story.archivedAt)" :aria-label="t('stories.editNamed', { name: action.title })" :title="t('stories.editNamed', { name: action.title })" @click.stop="openEditAction(action)"><Pencil :size="13" /></button>
                  </div>
                </div>
              </section>
              <section ref="storyDocumentsSectionEl" class="story-directory story-resource-section">
                <div class="story-directory-header story-resource-header"><div class="story-directory-heading"><h3>{{ t("stories.documents") }}</h3><span>{{ selectedResource.story.documents.length }}</span></div></div>
                <div v-if="!selectedResource.story.documents.length" class="story-empty">{{ t("stories.noDocuments") }}</div>
                <button v-for="document in pagedStoryDocuments" :key="document.storyPath" type="button" class="story-resource-item" :class="{ active: isDocumentSelected(selectedResource.story, document.storyPath) }" @click="selectDocument(selectedResource.story, document.storyPath)">
                  <span class="story-resource-icon"><FileText :size="15" /></span>
                  <span class="story-resource-copy"><strong>{{ document.title }}</strong><small>{{ document.storyPath }}</small></span>
                </button>
                <div v-if="storyDocumentPageCount > 1" class="story-pagination">
                  <span>{{ t("stories.pagination", { page: storyDocumentPage, total: storyDocumentPageCount }) }}</span>
                  <div><Button variant="ghost" size="icon-sm" :disabled="storyDocumentPage <= 1" :aria-label="t('stories.previousPage')" :title="t('stories.previousPage')" @click="storyDocumentPage -= 1"><ChevronLeft :size="14" /></Button><Button variant="ghost" size="icon-sm" :disabled="storyDocumentPage >= storyDocumentPageCount" :aria-label="t('stories.nextPage')" :title="t('stories.nextPage')" @click="storyDocumentPage += 1"><ChevronRight :size="14" /></Button></div>
                </div>
              </section>
              <section ref="storySessionsSectionEl" class="story-directory story-resource-section">
                <div class="story-directory-header story-resource-header">
                  <div class="story-directory-heading"><h3>{{ t("stories.aiSessions") }}</h3><span>{{ storySessionView === "history" ? storyHistoryEntries.length : sessionCount(selectedResource.story) }}</span></div>
                  <Tabs :model-value="storySessionView" @update:model-value="setStorySessionView($event as StorySessionView)">
                    <TabsList class="story-session-tabs" :aria-label="t('stories.aiSessions')">
                      <TabsTrigger value="current">{{ t("stories.currentSessions") }}</TabsTrigger>
                      <TabsTrigger value="history">{{ t("stories.historySessions") }}</TabsTrigger>
                    </TabsList>
                  </Tabs>
                </div>
                <template v-if="storySessionView === 'history'">
                  <div v-if="storyHistoryLoading" class="story-resource-state" role="status">
                    <LoaderCircle class="story-loading-spin" :size="16" />
                    <span>{{ t("stories.loadingHistorySessions") }}</span>
                  </div>
                  <div v-else-if="storyHistoryError" class="story-resource-state story-error" role="alert">
                    <span>{{ storyHistoryError }}</span>
                    <Button variant="ghost" size="sm" @click="loadStoryHistory">{{ t("sessions.panel.retry") }}</Button>
                  </div>
                  <div v-else-if="!storyHistoryEntries.length" class="story-empty">{{ t("stories.noHistorySessions") }}</div>
                  <button v-for="entry in pagedStoryHistoryEntries" :key="`${entry.instance.id}:${entry.item.id}`" type="button" class="story-resource-item" :class="{ 'story-resource-item-unavailable': !storyHistoryEntryIsOnline(entry) }" :disabled="!storyHistoryEntryIsOnline(entry)" @click="openStoryHistoryEntry(entry)">
                    <span class="story-resource-icon"><History :size="15" /></span>
                    <span class="story-resource-copy"><strong>{{ storyHistoryItemTitle(entry.item) }}</strong><small>{{ entry.instance.name }} · {{ actionAgentLabel(entry.item.agent) }} · {{ formatStoryHistoryTime(entry.item.lastActiveAt) }}</small></span>
                    <AiSessionMarks :pinned="entry.item.pinned === true" :tags="entry.item.colorTags" />
                  </button>
                  <div v-if="storyHistoryPageCount > 1" class="story-pagination">
                    <span>{{ t("stories.pagination", { page: storyHistoryPage, total: storyHistoryPageCount }) }}</span>
                    <div><Button variant="ghost" size="icon-sm" :disabled="storyHistoryPage <= 1" :aria-label="t('stories.previousPage')" :title="t('stories.previousPage')" @click="storyHistoryPage -= 1"><ChevronLeft :size="14" /></Button><Button variant="ghost" size="icon-sm" :disabled="storyHistoryPage >= storyHistoryPageCount" :aria-label="t('stories.nextPage')" :title="t('stories.nextPage')" @click="storyHistoryPage += 1"><ChevronRight :size="14" /></Button></div>
                  </div>
                </template>
                <template v-else>
                  <div v-if="!sessionsFor(selectedResource.story).length" class="story-empty">{{ t("stories.noLinkedSessions") }}</div>
                  <div class="story-session-resource-list">
                  <div v-for="entry in pagedStoryCurrentSessions" :key="entry.session.id" class="story-resource-item story-session-resource-row" :class="{ active: isSessionSelected(selectedResource.story, entry.session.id), 'story-resource-item-unavailable': !sessionIsOnline(selectedResource.story, entry) }" :style="storySessionTreeStyle(entry.depth)" role="button" :aria-disabled="!sessionIsOnline(selectedResource.story, entry)" :tabindex="sessionIsOnline(selectedResource.story, entry) ? 0 : -1" @pointerenter="scheduleSessionHoverMention(entry)" @pointerleave="cancelSessionHoverMention(entry)" @click="selectSession(selectedResource.story, entry)" @keydown.enter.prevent="selectSession(selectedResource.story, entry)" @keydown.space.prevent="selectSession(selectedResource.story, entry)">
                    <span class="story-resource-icon story-session-leading"><span class="story-session-semantic"><AiSessionStatusIndicator v-if="entry.session.status === 'running'" :status="entry.session.status" /><span v-else class="story-resource-session-icon"><MessageSquare :size="15" /><AiSessionStatusIndicator class="story-resource-session-status" :status="entry.session.status" size="compact" /></span></span><button v-if="entry.hasChildren" type="button" class="story-session-disclosure story-session-resource-disclosure" :aria-expanded="isStorySessionExpanded(entry.session.id)" :aria-label="sessionDisclosureLabel(isStorySessionExpanded(entry.session.id))" @click.stop="toggleStorySessionExpanded(entry.session.id)" @keydown.stop><ChevronRight class="story-session-chevron" :class="{ expanded: isStorySessionExpanded(entry.session.id) }" :size="16" /></button></span>
                    <span class="story-resource-copy"><strong>{{ entry.session.title || entry.session.userPrompt || entry.session.id }}</strong><small>{{ entry.instance.name }} · {{ sessionStatusLabel(entry.session.status, t) }}</small></span>
                    <AiSessionMarks
                      :pinned="entry.session.pinned === true"
                      :triggered="hasActiveSessionTrigger(entry.instance, entry.session.id)"
                      :tags="entry.session.colorTags"
                      :unread="entry.session.unread"
                    />
                  </div>
                  </div>
                  <div v-if="storyCurrentSessionPageCount > 1" class="story-pagination">
                    <span>{{ t("stories.pagination", { page: storyCurrentSessionPage, total: storyCurrentSessionPageCount }) }}</span>
                    <div><Button variant="ghost" size="icon-sm" :disabled="storyCurrentSessionPage <= 1" :aria-label="t('stories.previousPage')" :title="t('stories.previousPage')" @click="storyCurrentSessionPage -= 1"><ChevronLeft :size="14" /></Button><Button variant="ghost" size="icon-sm" :disabled="storyCurrentSessionPage >= storyCurrentSessionPageCount" :aria-label="t('stories.nextPage')" :title="t('stories.nextPage')" @click="storyCurrentSessionPage += 1"><ChevronRight :size="14" /></Button></div>
                  </div>
                </template>
              </section>
              <section ref="storyAutomationsSectionEl" class="story-directory story-automations-section">
                <StoryActionAutomations
                  ref="storyAutomationsPanel"
                  :story="selectedResource.story"
                  :actions="selectedResource.story.actions"
                  :create-with-action="createAutomationWithAction"
                  :session-mode-supported="supportsNodeStoryAutomationSessionMode(nodeAgentCapabilitiesFromPublicNode(nodeById(selectedResource.story.ownerNodeId)?.capabilities))"
                  :disabled="Boolean(selectedResource.story.archivedAt)"
                  :initial-preset="assistantBinding ? { cwdFolderId: assistantBinding.cwdFolderId } : undefined"
                  :instances="storyInstances"
                  :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
                  :workspace-locked="Boolean(assistantBinding)"
                  @loaded="setStoryAutomationEntries"
                  @open-session="(instanceId, sessionId) => openStorySessionById(selectedResource.story, instanceId, sessionId)"
                />
              </section>
              <section v-if="decisionToolSupported" ref="storyDecisionsSectionEl" class="story-directory story-decisions-section">
                <StoryDecisionPanel :story="selectedResource.story" :disabled="Boolean(selectedResource.story.archivedAt)" :instances="storyInstances" @open-session="(instanceId, sessionId) => openStorySessionById(selectedResource.story, instanceId, sessionId)" />
              </section>
              <section v-else class="story-directory story-decisions-section">
                <div class="story-decisions-unsupported" role="note">{{ t("stories.decisions.unavailable") }}</div>
              </section>
            </div>
          </ScrollArea>
          </div>
        </Transition>
      </main>
    </div>
  </section>

  <Teleport to="body">
    <div v-if="storyPointerDrag" class="story-pointer-overlay" :style="storyPointerOverlayStyle" aria-hidden="true">
      <BookOpen :size="15" />
      <span>{{ storyPointerDrag.title }}</span>
    </div>
  </Teleport>

  <AiSessionRenameDialog
    :instance-id="renameSessionTarget?.instance.id || ''"
    :open="Boolean(renameSessionTarget)"
    :session="renameSessionTarget?.session"
    @update:open="(open) => !open && (renameSessionTarget = undefined)"
  />
  <AiSessionForkConfirmDialog
    :open="Boolean(pendingBusyFork)"
    @update:open="(open) => !open && (pendingBusyFork = undefined)"
    @confirm="confirmBusyFork"
  />
  <StoryDocumentRenameDialog
    :target="documentRenameTarget"
    @close="documentRenameTarget = undefined"
    @renamed="load"
  />

  <Dialog v-model:open="editorOpen">
    <DialogContent class="story-editor-dialog story-details-dialog"><DialogHeader class="story-dialog-header story-details-header"><div>
      <DialogTitle>{{ t(editing ? "stories.editor.editTitle" : "stories.editor.newTitle") }}</DialogTitle>
      <DialogDescription v-if="editing" class="story-node-meta"><NodeIcon :size="14" aria-hidden="true" /><span>{{ t('stories.editor.ownerNode') }}</span><span class="story-node-name">{{ nodeById(draftNodeId)?.name || draftNodeId }}</span></DialogDescription>
      <DialogDescription v-else>{{ t('stories.editor.description') }}</DialogDescription>
    </div><DialogClose as-child><button type="button" class="story-dialog-close" :aria-label="t('stories.close')"><X :size="16" /></button></DialogClose></DialogHeader>
    <ScrollArea class="story-editor-scroll" :horizontal="false" fade-top><div class="story-editor-fields">
      <label>{{ t("stories.editor.title") }}<Input v-model="draftTitle" :disabled="editing && isAssistantStory(selectedResource.story)" :placeholder="t('stories.editor.titlePlaceholder')" /></label>
      <label v-if="!editing">{{ t("stories.editor.ownerNode") }}<ControlPlaneSelect v-model="draftNodeId"><ControlPlaneSelectItem v-for="node in nodes.filter((candidate) => candidate.status === 'online')" :key="node.id" :value="node.id">{{ node.name }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
      <label>{{ t("stories.editor.descriptionLabel") }}<Textarea v-model="draftDescription" :placeholder="t('stories.editor.descriptionPlaceholder')" /></label>
      <fieldset v-if="storyContextVisible && draftStoryContextProjectsSupported" class="story-agent-tool-settings story-context-settings story-context-projects" :disabled="saving || storyContextState !== 'ready'">
        <legend :class="{ 'sr-only': storyContextState === 'ready' }">{{ t('stories.editor.storyContextProjects') }}</legend>
        <div v-if="storyContextState === 'loading'" class="story-agent-tool-state" role="status">{{ t("stories.editor.storyContextLoading") }}</div>
        <div v-else-if="storyContextState === 'unsupported'" class="story-agent-tool-state">{{ t("stories.editor.storyContextUnsupported") }}</div>
        <div v-else-if="storyContextState === 'unavailable'" class="story-agent-tool-state" role="alert">{{ storyContextError || t("stories.editor.storyContextUnavailable") }}</div>
        <StoryProjectField
          v-else-if="storyContextState === 'ready'"
          :key="draftNodeId"
          v-model="draftProjectFolderIds"
          :node-id="draftNodeId"
          :node-name="nodeById(draftNodeId)?.name || draftNodeId"
          :disabled="saving"
        />
      </fieldset>
      <Collapsible v-model:open="editorAdvancedOpen">
      <CollapsibleTrigger as-child><button type="button" class="story-editor-advanced-toggle"><ChevronRight :size="15" aria-hidden="true" /><span>{{ t("stories.editor.advancedSettings") }}</span></button></CollapsibleTrigger>
      <CollapsibleContent class="story-advanced-motion"><div class="story-editor-advanced-settings">
        <label>{{ t("stories.editor.maxIdleAiSessions") }}<Input v-model.number="draftMaxIdleAiSessions" type="number" :min="STORY_MIN_IDLE_AI_SESSIONS" :max="STORY_MAX_IDLE_AI_SESSIONS" /></label>
        <label v-if="documentListLimitSupported">
          {{ t("stories.editor.maxVisibleDocuments") }}
          <Input v-model="draftMaxVisibleDocuments" type="number" min="1" :max="STORY_MAX_DOCUMENTS" step="1" :aria-invalid="invalidDocumentLimit" />
          <span v-if="invalidDocumentLimit" class="story-editor-error" role="alert">{{ t("stories.editor.invalidDocumentLimit", { max: STORY_MAX_DOCUMENTS }) }}</span>
        </label>
        <fieldset v-if="storyContextVisible && draftStoryContextPromptSupported && (storyContextState === 'ready' || !draftStoryContextProjectsSupported)" class="story-agent-tool-settings story-context-settings story-context-prompt-settings" :disabled="saving || storyContextState !== 'ready'">
          <legend :class="{ 'sr-only': storyContextState === 'ready' }">{{ t("stories.editor.storyContextPrompt") }}</legend>
          <div v-if="!draftStoryContextProjectsSupported && storyContextState === 'loading'" class="story-agent-tool-state" role="status">{{ t("stories.editor.storyContextLoading") }}</div>
          <div v-else-if="!draftStoryContextProjectsSupported && storyContextState === 'unsupported'" class="story-agent-tool-state">{{ t("stories.editor.storyContextUnsupported") }}</div>
          <div v-else-if="!draftStoryContextProjectsSupported && storyContextState === 'unavailable'" class="story-agent-tool-state" role="alert">{{ storyContextError || t("stories.editor.storyContextUnavailable") }}</div>
          <label v-if="storyContextState === 'ready'" class="story-context-prompt">{{ t("stories.editor.storyContextPrompt") }}<Textarea v-model="draftStoryContextPrompt" :maxlength="STORY_CONTEXT_APPENDED_PROMPT_MAX_LENGTH" :placeholder="t('stories.editor.storyContextPromptPlaceholder')" /><span class="story-context-budget">{{ draftStoryContextPrompt.length }} / {{ STORY_CONTEXT_APPENDED_PROMPT_MAX_LENGTH }}</span></label>
        </fieldset>
        <fieldset v-if="agentToolSettingsState !== 'hidden'" class="story-agent-tool-settings" :disabled="saving || agentToolSettingsState !== 'ready'">
          <legend>{{ t("stories.editor.agentTools") }}</legend>
          <div v-if="agentToolSettingsState === 'loading'" class="story-agent-tool-state" role="status">{{ t("stories.editor.agentToolsLoading") }}</div>
          <div v-else-if="agentToolSettingsState === 'unsupported'" class="story-agent-tool-state">{{ t("stories.editor.agentToolsUnsupported") }}</div>
          <div v-else-if="agentToolSettingsState === 'unavailable'" class="story-agent-tool-state" role="alert">{{ agentToolSettingsError || t("stories.editor.agentToolsUnavailable") }}</div>
          <template v-else>
            <label class="story-agent-tool-option"><Checkbox :model-value="draftAgentToolPolicy.content" @update:model-value="draftAgentToolPolicy.content = $event === true" /><span>{{ t("stories.editor.agentToolContent") }}</span></label>
            <label v-if="draftDecisionToolSupported" class="story-agent-tool-option"><Checkbox :model-value="draftAgentToolPolicy.decisions" @update:model-value="draftAgentToolPolicy.decisions = $event === true" /><span>{{ t("stories.editor.agentToolDecisions") }}</span></label>
            <label class="story-agent-tool-option"><Checkbox :model-value="draftAgentToolPolicy.actions" @update:model-value="draftAgentToolPolicy.actions = $event === true" /><span>{{ t("stories.editor.agentToolActions") }}</span></label>
            <label class="story-agent-tool-option"><Checkbox :model-value="draftAgentToolPolicy.automations" @update:model-value="draftAgentToolPolicy.automations = $event === true" /><span>{{ t("stories.editor.agentToolAutomations") }}</span></label>
            <label class="story-agent-tool-option"><Checkbox :model-value="draftAgentToolPolicy.aiSessions" @update:model-value="draftAgentToolPolicy.aiSessions = $event === true" /><span>{{ t("stories.editor.agentToolAiSessions") }}</span></label>
          </template>
        </fieldset>
        <fieldset v-if="storyAgentEntriesState !== 'hidden'" class="story-agent-tool-settings" :disabled="saving || storyAgentEntriesState !== 'ready'">
          <legend>{{ t("stories.editor.entryAgents") }}</legend>
          <div v-if="storyAgentEntriesState === 'loading'" class="story-agent-tool-state" role="status">{{ t("stories.editor.entryAgentsLoading") }}</div>
          <div v-else-if="storyAgentEntriesState === 'unsupported'" class="story-agent-tool-state">{{ t("stories.editor.entryAgentsUnsupported") }}</div>
          <div v-else-if="storyAgentEntriesState === 'unavailable'" class="story-agent-tool-state" role="alert">{{ storyAgentEntriesError || t("stories.editor.entryAgentsUnavailable") }}</div>
          <template v-else>
            <p class="story-agent-entry-note">{{ t("stories.editor.entryAgentsScope") }}</p>
            <div v-if="!storyAgentEntryCandidates.length" class="story-agent-tool-state">{{ t("stories.editor.entryAgentsEmpty") }}</div>
            <div v-for="agent in storyAgentEntryCandidates" :key="agent.id" class="story-agent-entry-row">
              <label class="story-agent-tool-option">
                <Checkbox :model-value="draftStoryAgentIds.includes(agent.id)" @update:model-value="toggleStoryAgentEntry(agent.id, $event === true)" />
                <span class="story-agent-entry-copy"><span>{{ agent.name }}</span><small v-if="agent.missing"><CircleAlert :size="13" />{{ t("stories.editor.entryAgentMissing", { id: agent.id }) }}</small></span>
              </label>
              <ControlPlaneSelect
                v-if="draftStoryAgentIds.includes(agent.id) && storyEntryOrchestrationOptions(agent.id).length > 1"
                :model-value="draftStoryAgentEntryOrchestrationId(agent.id)"
                class="story-agent-entry-orchestration"
                :aria-label="t('stories.editor.entryAgentOrchestration', { name: agent.name })"
                @update:model-value="(value: string) => setStoryAgentEntryOrchestration(agent.id, value)"
              >
                <ControlPlaneSelectItem v-for="orchestration in storyEntryOrchestrationOptions(agent.id)" :key="orchestration.id" :value="orchestration.id">
                  {{ orchestration.isDefault ? t("agents.graph.orchestrationDefaultLabel", { name: orchestration.name }) : orchestration.name }}
                </ControlPlaneSelectItem>
              </ControlPlaneSelect>
            </div>
          </template>
        </fieldset>
      </div></CollapsibleContent></Collapsible>
      <div v-if="storyEditorError" class="story-editor-error" role="alert">{{ storyEditorError }}</div>
    </div></ScrollArea><DialogFooter class="story-details-footer"><Button variant="ghost" @click="editorOpen = false">{{ t("common.actions.cancel") }}</Button><Button :disabled="!draftTitle.trim() || !draftNodeId || saving || invalidDocumentLimit" @click="saveStory">{{ saving ? t("stories.editor.saving") : t("common.actions.save") }}</Button></DialogFooter></DialogContent>
  </Dialog>
  <Dialog v-model:open="assignSessionOpen"><DialogContent class="story-editor-dialog"><DialogHeader class="story-dialog-header"><div><DialogTitle>{{ t("stories.assign.title") }}</DialogTitle><DialogDescription>{{ t("stories.assign.description") }}</DialogDescription></div><DialogClose as-child><button type="button" class="story-dialog-close" :aria-label="t('stories.close')"><X :size="16" /></button></DialogClose></DialogHeader><div class="story-editor-fields"><label>{{ t("stories.assign.session") }}<ControlPlaneSelect v-model="assignSessionId"><ControlPlaneSelectItem v-for="entry in availableSessions" :key="`${entry.instance.id}:${entry.session.id}`" :value="`${entry.instance.id}:${entry.session.id}`">{{ entry.session.title || entry.session.userPrompt || entry.session.id }} · {{ entry.instance.name }}</ControlPlaneSelectItem></ControlPlaneSelect></label></div><DialogFooter><Button variant="outline" @click="assignSessionOpen = false">{{ t("common.actions.cancel") }}</Button><Button :disabled="!assignSessionId || assigningSession" @click="assignExistingSession">{{ assigningSession ? t("stories.assign.adding") : t("stories.assign.submit") }}</Button></DialogFooter></DialogContent></Dialog>
  <Dialog :open="actionEditorOpen" @update:open="handleActionEditorOpenChange">
    <DialogContent class="story-editor-dialog story-action-editor-dialog">
      <DialogHeader class="story-dialog-header"><div><DialogTitle>{{ t(editingActionId ? "stories.actionEditor.editTitle" : "stories.actionEditor.newTitle") }}</DialogTitle><DialogDescription>{{ t("stories.actionEditor.description") }}</DialogDescription></div><DialogClose as-child><button type="button" class="story-dialog-close" :aria-label="t('stories.close')"><X :size="16" /></button></DialogClose></DialogHeader>
      <ScrollArea class="story-action-editor-scroll" :horizontal="false">
        <StoryActionEditorContent
          ref="actionCreationPanel"
          v-model:mode="actionDraftMode"
          v-model:target-instance-id="actionDraftTargetInstanceId"
          v-model:title="actionDraftTitle"
          :initial-preset="actionDraftInitialPreset"
          :initial-prompt="actionDraftInitialPrompt"
          :instances="storyInstances"
          :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
          :revision="actionEditorRevision"
          :submitting="actionSaving"
          :workspace-locked="Boolean(assistantBinding)"
          @submit="saveAction"
          @update:submit-ready="actionCreationSubmitReady = $event"
        />
      </ScrollArea>
      <DialogFooter><Button variant="outline" :disabled="actionSaving" @click="actionEditorOpen = false">{{ t("common.actions.cancel") }}</Button><Button :disabled="!actionCreationSubmitReady || actionSaving" @click="submitActionCreation">{{ actionSaving ? t("stories.actionEditor.saving") : t("common.actions.save") }}</Button></DialogFooter>
    </DialogContent>
  </Dialog>

  <Sheet v-model:open="storyHistoryDetailOpen">
    <SheetContent
      side="right"
      :show-close="false"
      class="story-history-drawer"
      :data-header-density="headerDensity"
    >
      <SheetTitle class="sr-only">{{ storyHistoryDetailEntry ? storyHistoryItemTitle(storyHistoryDetailEntry.item) : t("stories.historySessions") }}</SheetTitle>
      <SheetDescription class="sr-only">{{ storyHistoryPanelInstance?.name }}</SheetDescription>
      <div class="story-history-drawer-drag-region" aria-hidden="true" />
      <SheetClose as-child><button type="button" class="story-history-drawer-close" :aria-label="t('stories.close')"><X :size="16" /></button></SheetClose>
      <div class="story-history-panel">
        <AiSessionPanel
          v-if="storyHistoryPanelInstance"
          class="story-history-ai-session-panel"
          :active-session="storyHistoryPanelSession"
          detail-only
          :history-story-id="selectedResource?.story?.id"
          :initial-history-id="storyHistoryDetailEntry?.item.id"
          initial-history-mode
          :instance="storyHistoryPanelInstance"
          :selected-ai-session="storyHistoryPanelSelectedSession"
          @open-browser-target="(instanceId, targetId) => $emit('open-browser-target', instanceId, targetId)"
          @select-ai-session="handleStoryHistorySessionSelected"
        />
      </div>
    </SheetContent>
  </Sheet>
</template>

<script setup lang="ts">
import { instanceCwdFolderAccess } from "@task-handoff/protocol/control-plane";
import { computed, nextTick, onBeforeUnmount, provide, ref, watch, type CSSProperties } from "vue";
import { useI18n } from "vue-i18n";
import { useStorage } from "@vueuse/core";
import { useQueries, useQuery, useQueryClient } from "@tanstack/vue-query";
import { Archive, BookOpen, Boxes, CalendarClock, ChevronLeft, ChevronRight, CircleAlert, CircleHelp, CircleX, Download, Eye, EyeOff, FileText, History, Link, LoaderCircle, MessageSquare, MessageSquarePlus, MoreHorizontal, Pause, Pencil, Play, Plus, RefreshCw, RotateCcw, Trash2, X } from "@lucide/vue";
import { NodeIcon } from "../../../components/nodeIcon";
import ThAssistantPortrait from "../../../components/ThAssistantPortrait.vue";
import StoryProjectField from "./StoryProjectField.vue";
import StoryTreeGroups from "./StoryTreeGroups.vue";
import AiSessionStatusIndicator from "../../../components/ai-session/AiSessionStatusIndicator.vue";
import AiSessionStreamingMarkdown from "../../../components/ai-session/AiSessionStreamingMarkdown.vue";
import RepositoryDocumentPreview from "../instance-detail/RepositoryDocumentPreview.vue";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../components/ui/collapsible";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "../../../components/ui/sheet";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import Input from "../../../components/ui/input/Input.vue";
import Textarea from "../../../components/ui/textarea/Textarea.vue";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import { LIST_SIDEBAR_MIN_WIDTH, useResizablePane } from "../shared/useResizablePane";
import { ContextMenu, ContextMenuTrigger } from "../../../components/ui/context-menu";
import AiSessionCardContextMenu from "../../../components/ai-session/AiSessionCardContextMenu.vue";
import AiSessionMarks from "../../../components/ai-session/AiSessionMarks.vue";
import AiSessionForkConfirmDialog from "../../../components/ai-session/AiSessionForkConfirmDialog.vue";
import AiSessionRenameDialog from "../../../components/ai-session/AiSessionRenameDialog.vue";
import { aiSessionStoryTarget, type AiSessionStoryTarget } from "../../../components/ai-session/storyTarget";
import StoryTreeContextMenu from "./StoryTreeContextMenu.vue";
import { closeAiSessionBatch } from "../closeAiSessionBatch";
import DocumentTreeContextMenu from "./DocumentTreeContextMenu.vue";
import StoryDocumentRenameDialog from "./StoryDocumentRenameDialog.vue";
import StoryActionEditorContent from "./StoryActionEditorContent.vue";
import StoryActionAutomations from "./StoryActionAutomations.vue";
import StoryDecisionPanel from "./StoryDecisionPanel.vue";
import { storyAutomationDayOfMonthLabel } from "./storyAutomationPresentation";
import { closeAiSession, getAiSessionHistory, getStoryRetentionSettings, markAiSessionUnread, storyDecisionsQueryOptions, useAgentRunsQuery } from "../../../api/queries";
import { useStoryCatalog } from "./useStoryCatalog";
import { useStickyGroupHeaders } from "./useStickyGroupHeaders";
import {
  assistantWorkspaceAvailability,
  excludeAssistantStories,
  localAssistantListState,
} from "./localAssistantStory";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { controlPlaneQueryKeys } from "../../../api/queryKeys.ts";
import { showControlPlaneToast, showDelayedControlPlaneLoadingToast } from "../useControlPlaneToasts";
import { translateApiError } from "../../../i18n/apiError";
import { createBrowserUuid } from "../../../lib/random-id";
import { isFeatureEnabled } from "../../../lib/featureFlags";
import type { AiSessionSummary, InstanceBoardItem, InstanceWithAiSessions, Node, NodeLocalFolder } from "../../../api/types";
import { STORY_DEFAULT_MAX_IDLE_AI_SESSIONS, STORY_DEFAULT_MAX_VISIBLE_DOCUMENTS, STORY_MAX_DOCUMENTS, STORY_MAX_IDLE_AI_SESSIONS, STORY_MIN_IDLE_AI_SESSIONS, StoryMaxVisibleDocumentsSchema, type Story, type StoryAction, type StoryAutomationRun, type StoryAutomationSchedule, type StoryAutomationStatus, type StoryAutomationWithActionInput, type StoryDecision, type StorySessionPreset } from "@task-handoff/protocol/stories";
import { DEFAULT_STORY_AGENT_TOOL_POLICY, type StoryAgentToolPolicy } from "@task-handoff/protocol/story-agent-tools";
import {
  nodeAgentCapabilitiesFromPublicNode,
  nodeStoryAgentToolCapabilities,
  nodeStoryContextCapabilities,
  supportsNodeStoryAutomationSessionMode,
  supportsNodeStoryDocumentListLimit,
  supportsNodeStoryContextProjects,
  supportsNodeStoryContextSettings,
  supportsNodeStorySessionPrompting,
} from "@task-handoff/protocol/node-agent-capabilities";
import {
  STORY_CONTEXT_APPENDED_PROMPT_MAX_LENGTH,
  type StoryContextSettings,
} from "@task-handoff/protocol/story-context";
import { isAiSessionSideChat, type AiSessionHistoryItem } from "@task-handoff/protocol/ai-sessions";
import { ASSISTANT_STORY_TITLE, type AssistantStorySnapshot } from "@task-handoff/protocol/assistant-stories";
import type { AgentRun, AgentRunMember } from "@task-handoff/protocol/agent-runs";
import {
  aiSessionAncestorIds,
  deriveAiSessionForest,
  flattenAiSessionForest,
  type AiSessionTreeNode,
} from "@task-handoff/protocol/ai-session-hierarchy";
import AiSessionPanel, { type AiSessionCreationPresetDraft } from "../instance-detail/AiSessionPanel.vue";
import InstanceSessionPanel from "../shared/InstanceSessionPanel.vue";
import { aiSessionHoverMentionCandidate, composerHoverMentionKey, useComposerHoverMentionController } from "../../../components/ai-session/hoverMention";
import type { InstanceActionMenuBindings, InstanceContextMenuCommandEvent } from "../shared/instanceContextMenu";
import type { InstanceAction } from "../useInstanceActions";
import { canUseNativeProjectFolderPicker, type NativeNodeFolderPicker } from "../nodePath";
import { aiSessionLaunchableAppsForInstance, launchableAppsForInstance, sessionStatusLabel, terminalAppIdForLaunchableApps, type RepositoryWorkspaceTabTarget, type SessionTab } from "../useInstanceSessions";
import { storyDocumentListLimit, visibleStoryTreeDocuments } from "@task-handoff/control-plane-client";
import { normalizeManualStoryOrder, reorderStoryKeys, reuseEqualStoryActivityTimes, sortStories, storyDropTargetAt, storySortKey, type StorySortMode } from "./storySort";
import { isStoryOnline, isStorySessionOnline } from "./storyAvailability";
import { useAiSessionTriggers } from "../useAiSessionTriggers";
import { shortTriggerHash } from "../triggerDisplay";
import { hasActiveSessionTrigger } from "../sessionTriggerPresence";
import { useAiSessionFork, type AiSessionForkMode } from "../useAiSessionFork";
import { allNodesVisible, controlPlaneAgentCapabilities, latestStorySessionForCreation, loadStorySessionHistory, nodeIsVisible, orderStorySessionRootsByPin, storyDocumentPreviewKind, storySessionAttentionByKey, storySessionHistoryTitle, storySessionRootsInForest, type NodeVisibilityFilter } from "@task-handoff/control-plane-client";
import { isAiAgentId } from "../../../components/aiAgentIcon";
import type { AgentDefinition } from "@task-handoff/protocol/agent-definitions";
import { defaultAgentOrchestrationId, isDefaultAgentOrchestrationId } from "@task-handoff/protocol/agent-orchestrations";
import type { StoryAgentEntrySet } from "@task-handoff/protocol/story-agent-authorization";
import { storySelectionKey, type StorySelection } from "./storySelection";
import { storyDecisionSessionInstance } from "./storyDecisionSession";
import { storyBrowserRequestKey } from "./storyBrowser";
import { storySideChatAvailable } from "./storySideChat";
import type { WindowChromeDensity } from "../useWorkbenchLayoutPreferences";

const props = withDefaults(defineProps<{
  activeActionLabel: (instance: InstanceBoardItem, action: InstanceAction, idleLabel: string) => string;
  canInteractRemoteDesktop?: boolean;
  canExportConfig?: (instance: InstanceBoardItem) => boolean;
  chooseProjectFolder?: NativeNodeFolderPicker;
  headerDensity?: WindowChromeDensity;
  instances: InstanceWithAiSessions[];
  isClosingAllSessions?: (instance: InstanceBoardItem) => boolean;
  isInstanceActionBusy: (instance: InstanceBoardItem) => boolean;
  launchingApp?: boolean;
  nodes: Node[];
  nodeLocalFoldersByNodeId?: Record<string, NodeLocalFolder[]>;
  nodeFilter?: NodeVisibilityFilter;
  selection?: StorySelection;
}>(), {
  headerDensity: "normal",
  launchingApp: false,
  nodeLocalFoldersByNodeId: () => ({}),
  nodeFilter: allNodesVisible,
});
const { locale, t } = useI18n();
const agentRunsQuery = useAgentRunsQuery(isFeatureEnabled("agentRuns"));
const projectFolderChooserFor = (instance: InstanceWithAiSessions | undefined) => (
  canUseNativeProjectFolderPicker(instance, Boolean(props.chooseProjectFolder)) ? props.chooseProjectFolder : undefined
);
const emit = defineEmits<{
  "update:selection": [selection: StorySelection | undefined];
  instanceContextMenuCommand: [event: InstanceContextMenuCommandEvent];
  "launch-app": [instance: InstanceBoardItem, appId: string, cwdFolderId?: string, options?: Record<string, unknown>];
  "open-browser": [instanceId: string, url: string];
  "open-browser-target": [instanceId: string, targetId: string];
  "open-app-session": [instanceId: string, sessionId: string];
  "create-side-chat": [instanceId: string, sessionId: string, initialMessage?: string];
  "open-session": [instance: InstanceWithAiSessions, session: AiSessionSummary | undefined];
  "select-ai-session": [instanceId: string, sessionId: string];
  "open-repository-workspace": [target: RepositoryWorkspaceTabTarget & { instanceId: string }];
  "open-settings": [instanceId: string, section?: "ai" | "apps" | "models" | "subscriptions"];
  "run-action": [story: Story, action: StoryAction, onCreated: (instanceId: string, sessionId: string) => void];
}>();
provide(storyBrowserRequestKey, (instanceId, url) => emit("open-browser", instanceId, url));
const composerHoverMentions = useComposerHoverMentionController();
type StorySessionRecord = AiSessionSummary & { instanceId: string };
type SessionEntry = { instance: InstanceWithAiSessions; session: AiSessionSummary; depth?: number; hasChildren?: boolean };
type StoryHistoryEntry = { instance: InstanceWithAiSessions; item: AiSessionHistoryItem };
type Resource = { kind: "story"; story: Story } | { kind: "new-session"; story: Story } | { kind: "document"; story: Story; document: Story["documents"][number] } | { kind: "session"; story: Story; entry: SessionEntry };
const EXPANDED_STORY_KEYS_STORAGE_KEY = "task-handoff.control-plane.stories.expanded";
function storedExpandedStoryKeys() { try { const value = JSON.parse(window.localStorage?.getItem(EXPANDED_STORY_KEYS_STORAGE_KEY) || "[]"); return new Set<string>(Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : []); } catch { return new Set<string>(); } }
function persistExpandedStoryKeys(keys: Set<string>) { try { window.localStorage?.setItem(EXPANDED_STORY_KEYS_STORAGE_KEY, JSON.stringify([...keys])); } catch { /* Local storage may be unavailable in restricted browser contexts. */ } }
const STORY_SORT_MODE_STORAGE_KEY = "task-handoff.control-plane.stories.sort-mode";
const STORY_MANUAL_ORDER_STORAGE_KEY = "task-handoff.control-plane.stories.manual-order";
const SHOW_NODE_NAMES_STORAGE_KEY = "task-handoff.control-plane.stories.show-node-names";
const STORY_SIDEBAR_COMPACT_BREAKPOINT = 500;
function storedShowNodeNames() {
  try { return window.localStorage?.getItem(SHOW_NODE_NAMES_STORAGE_KEY) === "true"; } catch { return false; }
}
const showNodeNames = ref(storedShowNodeNames());
function setShowNodeNames(value: boolean) {
  showNodeNames.value = value;
  try { window.localStorage?.setItem(SHOW_NODE_NAMES_STORAGE_KEY, String(value)); } catch { /* Local storage may be unavailable in restricted browser contexts. */ }
}
function storedStorySortMode(): StorySortMode {
  try {
    const value = window.localStorage?.getItem(STORY_SORT_MODE_STORAGE_KEY);
    return value === "last-user-message" || value === "manual" ? value : "name";
  } catch { return "name"; }
}
function storedManualStoryOrder() {
  try {
    const value = JSON.parse(window.localStorage?.getItem(STORY_MANUAL_ORDER_STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
  } catch { return []; }
}
function persistManualStoryOrder() {
  try { window.localStorage?.setItem(STORY_MANUAL_ORDER_STORAGE_KEY, JSON.stringify(manualStoryKeys.value)); } catch { /* Local storage may be unavailable in restricted browser contexts. */ }
}
const storySortMode = ref<StorySortMode>(storedStorySortMode());
const manualStoryKeys = ref(storedManualStoryOrder());
const draggingStoryKey = ref("");
const dropTargetKey = ref("");
const dropPosition = ref<"before" | "after">("before");
const storyReorderAnnouncement = ref("");
const storySidebarEl = ref<HTMLElement>();
const { activeKey: stickyStoryKey } = useStickyGroupHeaders({
  root: () => storySidebarEl.value,
  viewportSelector: ".story-sidebar-scroll [data-task-handoff-scroll-viewport]",
  contentSelector: ".story-sidebar-scroll-inner",
  groupSelector: ".story-tree",
  headerSelector: ".story-tree-story-row",
  keyDataset: "storyKey",
});

type PendingStoryPointer = {
  pointerId: number;
  pointerType: string;
  story: Story;
  element: HTMLElement;
  startX: number;
  startY: number;
  rowLeft: number;
  rowWidth: number;
  rowHeight: number;
};
type StoryPointerDrag = { title: string; x: number; y: number; width: number; height: number };
const storyPointerDrag = ref<StoryPointerDrag>();
const storyPointerOverlayStyle = computed(() => storyPointerDrag.value ? {
  width: `${storyPointerDrag.value.width}px`,
  height: `${storyPointerDrag.value.height}px`,
  transform: `translate3d(${storyPointerDrag.value.x}px, ${storyPointerDrag.value.y}px, 0)`,
} : undefined);
const STORY_POINTER_DRAG_THRESHOLD = 5;
const STORY_TOUCH_DRAG_HOLD_MS = 420;
const STORY_TOUCH_MOVE_TOLERANCE = 8;
let pendingStoryPointer: PendingStoryPointer | undefined;
let storyTouchDragTimer: number | undefined;
let storyDragMoved = false;
let suppressStoryClickUntil = 0;
let storyAutoScrollFrame = 0;
let storyPointerClientY = 0;
let dragStartOrder: string[] = [];
const storyCatalog = useStoryCatalog();
const { boundTriggers, isTriggerBound, toggleTrigger, triggerActionKey, triggerBusyKey, triggerCapabilitiesFor, triggerTemplatesFor } = useAiSessionTriggers();
const thAssistantEnabled = isFeatureEnabled("thAssistant");
const localAssistantQuery = useQuery({
  queryKey: controlPlaneQueryKeys.localAssistantStory,
  queryFn: ({ signal }) => sharedControlPlaneClient.stories.localAssistant(signal),
});
const localAssistantEntry = computed(() => localAssistantQuery.data.value);
const localAssistantSnapshot = computed(() => localAssistantEntry.value?.status === "available" ? localAssistantEntry.value.snapshot : undefined);
const localAssistantState = computed(() => localAssistantListState(localAssistantEntry.value, localAssistantQuery.isPending.value));
const localAssistantStory = computed(() => thAssistantEnabled && localAssistantState.value === "visible" ? localAssistantSnapshot.value?.story : undefined);
const localAssistantHidden = computed(() => thAssistantEnabled && localAssistantState.value === "hidden");
const localAssistantPlaceholderVisible = computed(() => thAssistantEnabled && (localAssistantState.value === "loading" || localAssistantState.value === "unavailable"));
const localAssistantStoryIds = computed(() => new Set(localAssistantSnapshot.value ? [localAssistantSnapshot.value.story.id] : []));
const visibleLocalAssistantStory = computed(() => (
  thAssistantEnabled && localAssistantStory.value && nodeIsVisible(props.nodeFilter, localAssistantStory.value.ownerNodeId)
    ? localAssistantStory.value
    : undefined
));
const assistantWorkspaceState = computed(() => assistantWorkspaceAvailability(
  localAssistantSnapshot.value,
  props.instances,
  props.nodeLocalFoldersByNodeId,
));
const allStories = computed(() => excludeAssistantStories(storyCatalog.stories.value, localAssistantStoryIds.value));
const filteredStories = computed(() => allStories.value.filter((story) => nodeIsVisible(props.nodeFilter, story.ownerNodeId)));
const selectableStories = computed(() => visibleLocalAssistantStory.value ? [visibleLocalAssistantStory.value, ...filteredStories.value] : filteredStories.value);
const showStoryNodeNames = computed(() => showNodeNames.value && props.nodes.filter((node) => nodeIsVisible(props.nodeFilter, node.id)).length > 1);
const storySessionRecords = computed<StorySessionRecord[]>(() => props.instances.flatMap((instance) => (
  (instance.aiSessions.sessions || []).filter((session) => !isAiSessionSideChat(session))
    .map((session) => ({ ...session, instanceId: instance.id }))
)));
const storySessionForest = computed(() => deriveAiSessionForest(storySessionRecords.value, { orderBy: "last-user-message" }));
const storySessionAttention = computed(() => {
  const nodeIds = new Map(props.instances.map((instance) => [instance.id, instance.node?.id]));
  return storySessionAttentionByKey(storySessionForest.value, (instanceId) => nodeIds.get(instanceId));
});
const storyLastUserMessageTimes = computed<ReadonlyMap<string, number>>((previous) => {
  const times = new Map<string, number>();
  const availableStoryKeys = new Set([
    ...allStories.value.map(storySortKey),
    ...(localAssistantStory.value ? [storySortKey(localAssistantStory.value)] : []),
  ]);
  for (const root of storySessionForest.value.roots) {
    const instance = props.instances.find((candidate) => candidate.id === root.session.instanceId);
    const ownerNodeId = instance?.node?.id;
    if (!ownerNodeId) continue;
    if (!root.session.storyId) continue;
    const key = `${ownerNodeId}:${root.session.storyId}`;
    if (!availableStoryKeys.has(key)) continue;
    times.set(key, Math.max(times.get(key) || 0, Date.parse(root.session.lastUserMessageAt || "") || 0));
  }
  return reuseEqualStoryActivityTimes(previous, times);
});
const emptyStoryActivityTimes = new Map<string, number>();
const emptyManualStoryKeys: readonly string[] = [];
function storySortOptions(mode: StorySortMode) {
  return {
    locale: locale.value,
    lastUserMessageTimes: mode === "last-user-message" ? storyLastUserMessageTimes.value : emptyStoryActivityTimes,
    manualKeys: mode === "manual" ? manualStoryKeys.value : emptyManualStoryKeys,
  };
}
const ordinaryStories = computed(() => {
  const mode = storySortMode.value;
  return sortStories(filteredStories.value, mode, storySortOptions(mode));
});
const stories = computed(() => visibleLocalAssistantStory.value ? [visibleLocalAssistantStory.value, ...ordinaryStories.value] : ordinaryStories.value);
const activeStories = computed(() => stories.value.filter((story) => !story.archivedAt));
const archivedStories = computed(() => stories.value.filter((story) => story.archivedAt));
const archivePreference = useStorage("task-handoff.control-plane.stories.archive-open", false);
const archiveRevealed = ref(false);
const archiveOpen = computed({
  get: () => archivePreference.value || archiveRevealed.value,
  set(open: boolean) {
    archiveRevealed.value = false;
    archivePreference.value = open;
  },
});
const visibleTreeStories = computed(() => archiveOpen.value ? stories.value : activeStories.value);
const storiesPending = computed(() => storyCatalog.isPending.value);
const storiesFetching = computed(() => storyCatalog.isFetching.value);
const storyLoadingNodeIds = computed(() => storyCatalog.loadingNodeIds.value);
const storyUnavailableNodeIds = computed(() => storyCatalog.unavailableNodeIds.value);
const storyPausedNodeIds = computed(() => storyCatalog.pausedNodeIds.value);
const retryingStoryNodeIds = ref<Set<string>>(new Set());
const retryingUnavailableStoryNodes = computed(() => storyUnavailableNodeIds.value.some((nodeId) => retryingStoryNodeIds.value.has(nodeId)));
const selectedResource = ref<Resource>(); const expandedStoryKeys = ref(storedExpandedStoryKeys()); const error = ref("");
const expandedDocumentLimits = ref(new Map<string, number>());
const documentRenameTarget = ref<{ storyId: string; nodeId: string; document: Story["documents"][number] }>();
let storyOverviewExit: { finish: () => void; reveal: () => void } | undefined;

function leaveStoryOverview(element: Element, done: () => void) {
  if (selectedResource.value?.kind !== "session") {
    done();
    return;
  }
  const overview = element as HTMLElement;
  overview.inert = true;
  let animation: Animation | undefined;
  const finish = () => {
    if (storyOverviewExit?.finish !== finish) return;
    storyOverviewExit = undefined;
    animation?.cancel();
    done();
  };
  storyOverviewExit = {
    finish,
    reveal() {
      if (animation) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof overview.animate !== "function") {
        finish();
        return;
      }
      animation = overview.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease", fill: "forwards" });
      void animation.finished.then(finish, finish);
    },
  };
}

function revealStorySession(instanceId: string, sessionId: string) {
  const resource = selectedResource.value;
  if (resource?.kind === "session" && resource.entry.instance.id === instanceId && resource.entry.session.id === sessionId) {
    storyOverviewExit?.reveal();
  }
}

watch(() => selectedResource.value?.kind, (kind) => {
  if (kind !== "session") storyOverviewExit?.finish();
});
type StoryDetailSection = "actions" | "documents" | "sessions" | "automations" | "decisions";
type StoryAutomationView = StoryAutomationStatus & { recentRuns: StoryAutomationRun[] };
const storyDetailSection = ref<StoryDetailSection>("actions");
const storyDetailScrollInnerEl = ref<HTMLElement>();
const storyDetailHeadEl = ref<HTMLElement>();
const storyActionsSectionEl = ref<HTMLElement>();
const storyDocumentsSectionEl = ref<HTMLElement>();
const storySessionsSectionEl = ref<HTMLElement>();
const storyAutomationsSectionEl = ref<HTMLElement>();
const storyDecisionsSectionEl = ref<HTMLElement>();
const storyAutomationsPanel = ref<InstanceType<typeof StoryActionAutomations>>();
const storyAutomationEntries = ref<StoryAutomationView[]>([]);
let storyDetailHeadResizeObserver: ResizeObserver | undefined;
const pendingCreatedStorySession = ref<{ story: Story; instanceId: string; sessionId: string; sourceResourceKey: string }>();
type TreeViewMode = "compact" | "detailed";
const TREE_VIEW_MODE_STORAGE_KEY = "task-handoff.control-plane.stories.tree-view-mode";
function storedTreeViewMode(): TreeViewMode {
  try {
    const value = window.localStorage?.getItem(TREE_VIEW_MODE_STORAGE_KEY);
    return value === "detailed" ? "detailed" : "compact";
  } catch { return "compact"; }
}
const treeViewMode = ref<TreeViewMode>(storedTreeViewMode());
function setTreeViewMode(mode: TreeViewMode) {
  treeViewMode.value = mode;
  try { window.localStorage?.setItem(TREE_VIEW_MODE_STORAGE_KEY, mode); } catch { /* Local storage may be unavailable in restricted browser contexts. */ }
}
function setStorySortMode(mode: StorySortMode) {
  if (mode === "manual" && storySortMode.value !== "manual") {
    const currentMode = storySortMode.value;
    const currentOrder = sortStories(allStories.value, currentMode, storySortOptions(currentMode)).map(storySortKey);
    manualStoryKeys.value = normalizeManualStoryOrder(allStories.value, currentOrder);
    persistManualStoryOrder();
  }
  storySortMode.value = mode;
  try { window.localStorage?.setItem(STORY_SORT_MODE_STORAGE_KEY, mode); } catch { /* Local storage may be unavailable in restricted browser contexts. */ }
}
function beginStoryReorder(story: Story) {
  if (isAssistantStory(story)) return;
  manualStoryKeys.value = normalizeManualStoryOrder(allStories.value, manualStoryKeys.value);
  dragStartOrder = [...manualStoryKeys.value];
  draggingStoryKey.value = storySortKey(story);
}

function startStoryPointer(event: PointerEvent, story: Story) {
  if (storySortMode.value !== "manual" || event.button !== 0 || isAssistantStory(story)) return;
  const element = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  const row = element?.querySelector<HTMLElement>(".story-tree-story-row");
  if (!element || !row) return;
  cancelStoryPointerDrag();
  const bounds = row.getBoundingClientRect();
  pendingStoryPointer = {
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    story,
    element,
    startX: event.clientX,
    startY: event.clientY,
    rowLeft: bounds.left,
    rowWidth: bounds.width,
    rowHeight: bounds.height,
  };
  window.addEventListener("pointermove", moveStoryPointer, true);
  window.addEventListener("pointerup", finishStoryPointer, true);
  window.addEventListener("pointercancel", cancelStoryPointerDrag, true);
  window.addEventListener("keydown", cancelStoryPointerDragOnEscape, true);
  window.addEventListener("blur", cancelStoryPointerDrag);
  if (event.pointerType === "touch") {
    storyTouchDragTimer = window.setTimeout(() => {
      const pending = pendingStoryPointer;
      if (!pending || pending.pointerId !== event.pointerId) return;
      activateStoryPointerDrag(pending.startX, pending.startY);
    }, STORY_TOUCH_DRAG_HOLD_MS);
  }
}

function moveStoryPointer(event: PointerEvent) {
  const pending = pendingStoryPointer;
  if (!pending || event.pointerId !== pending.pointerId) return;
  const distance = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
  if (!storyPointerDrag.value && pending.pointerType === "touch") {
    if (distance > STORY_TOUCH_MOVE_TOLERANCE) cleanupStoryPointerDrag(false, false);
    return;
  }
  if (!storyPointerDrag.value && distance < STORY_POINTER_DRAG_THRESHOLD) return;
  event.preventDefault();
  if (!storyPointerDrag.value) activateStoryPointerDrag(event.clientX, event.clientY);
  const drag = storyPointerDrag.value;
  if (!drag) return;
  drag.x = pending.rowLeft + event.clientX - pending.startX;
  drag.y = event.clientY - drag.height / 2;
  storyDragMoved = true;
  storyPointerClientY = event.clientY;
  updateStoryPointerTarget(event.clientY);
  startStoryEdgeScroll();
}

function activateStoryPointerDrag(clientX: number, clientY: number) {
  const pending = pendingStoryPointer;
  if (!pending || storyPointerDrag.value) return;
  clearStoryTouchDragTimer();
  try { pending.element.setPointerCapture?.(pending.pointerId); } catch { /* Window listeners retain pointer ownership. */ }
  beginStoryReorder(pending.story);
  const height = Math.min(40, Math.max(32, pending.rowHeight));
  storyPointerDrag.value = { title: pending.story.title, x: pending.rowLeft + clientX - pending.startX, y: clientY - height / 2, width: pending.rowWidth, height };
  document.body.classList.add("story-pointer-dragging");
}

function storyScrollViewport() {
  return storySidebarEl.value?.querySelector<HTMLElement>(".story-sidebar-scroll [data-task-handoff-scroll-viewport]");
}

function updateStoryPointerTarget(clientY: number) {
  const group = pendingStoryPointer?.element.parentElement;
  if (!group || !draggingStoryKey.value) return;
  const rows = [...group.querySelectorAll<HTMLElement>(":scope > .story-tree-manual")].flatMap((element) => {
    const key = element.dataset.storyKey;
    const row = element.querySelector<HTMLElement>(".story-tree-story-row");
    if (!key || !row) return [];
    const bounds = row.getBoundingClientRect();
    return [{ key, top: bounds.top, height: bounds.height }];
  });
  rows.sort((left, right) => left.top - right.top);
  const target = storyDropTargetAt(rows, draggingStoryKey.value, clientY);
  if (!target) { dropTargetKey.value = ""; return; }
  if (dropTargetKey.value === target.targetKey && dropPosition.value === target.placement) return;
  dropTargetKey.value = target.targetKey;
  dropPosition.value = target.placement;
  manualStoryKeys.value = reorderStoryKeys(manualStoryKeys.value, draggingStoryKey.value, target.targetKey, target.placement);
}

function startStoryEdgeScroll() {
  if (storyAutoScrollFrame) return;
  storyAutoScrollFrame = requestAnimationFrame(scrollStoryDragFrame);
}

function scrollStoryDragFrame() {
  storyAutoScrollFrame = 0;
  if (!storyPointerDrag.value) return;
  const viewport = storyScrollViewport();
  if (!viewport || viewport.scrollHeight <= viewport.clientHeight) return;
  const bounds = viewport.getBoundingClientRect();
  const edge = Math.min(48, bounds.height / 4);
  const topRatio = Math.max(0, Math.min(1, (bounds.top + edge - storyPointerClientY) / edge));
  const bottomRatio = Math.max(0, Math.min(1, (storyPointerClientY - (bounds.bottom - edge)) / edge));
  const delta = Math.round((bottomRatio - topRatio) * 14);
  if (!delta) return;
  const before = viewport.scrollTop;
  viewport.scrollTop = Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, before + delta));
  if (viewport.scrollTop === before) return;
  updateStoryPointerTarget(storyPointerClientY);
  storyAutoScrollFrame = requestAnimationFrame(scrollStoryDragFrame);
}

function finishStoryPointer(event: PointerEvent) {
  if (!pendingStoryPointer || event.pointerId !== pendingStoryPointer.pointerId) return;
  const wasDragging = Boolean(storyPointerDrag.value);
  if (wasDragging && storyDragMoved) {
    updateStoryPointerTarget(event.clientY);
    persistManualStoryOrder();
  }
  cleanupStoryPointerDrag(wasDragging, true);
}

function cancelStoryPointerDragOnEscape(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  cancelStoryPointerDrag();
}

function cancelStoryPointerDrag() {
  cleanupStoryPointerDrag(Boolean(storyPointerDrag.value), false);
}

function cleanupStoryPointerDrag(suppressClick: boolean, committed: boolean) {
  clearStoryTouchDragTimer();
  if (storyAutoScrollFrame) cancelAnimationFrame(storyAutoScrollFrame);
  storyAutoScrollFrame = 0;
  window.removeEventListener("pointermove", moveStoryPointer, true);
  window.removeEventListener("pointerup", finishStoryPointer, true);
  window.removeEventListener("pointercancel", cancelStoryPointerDrag, true);
  window.removeEventListener("keydown", cancelStoryPointerDragOnEscape, true);
  window.removeEventListener("blur", cancelStoryPointerDrag);
  const pending = pendingStoryPointer;
  if (pending?.element.hasPointerCapture?.(pending.pointerId)) pending.element.releasePointerCapture(pending.pointerId);
  if (draggingStoryKey.value && !committed) manualStoryKeys.value = dragStartOrder;
  pendingStoryPointer = undefined;
  storyPointerDrag.value = undefined;
  draggingStoryKey.value = "";
  dropTargetKey.value = "";
  dragStartOrder = [];
  storyDragMoved = false;
  document.body.classList.remove("story-pointer-dragging");
  if (suppressClick) suppressStoryClickUntil = Date.now() + 250;
}

function clearStoryTouchDragTimer() {
  if (storyTouchDragTimer === undefined) return;
  window.clearTimeout(storyTouchDragTimer);
  storyTouchDragTimer = undefined;
}

function suppressStoryClickAfterDrag(event: MouseEvent) {
  if (Date.now() >= suppressStoryClickUntil) return;
  event.preventDefault();
  event.stopPropagation();
}

function handleStorySortKeydown(event: KeyboardEvent, story: Story) {
  if (storySortMode.value !== "manual" || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key) || isAssistantStory(story)) return;
  event.preventDefault();
  const group = story.archivedAt ? archivedStories.value : activeStories.value;
  const index = group.findIndex((candidate) => storySortKey(candidate) === storySortKey(story));
  const target = group[index + (event.key === "ArrowUp" ? -1 : 1)];
  if (!target || isAssistantStory(target)) return;
  manualStoryKeys.value = normalizeManualStoryOrder(allStories.value, manualStoryKeys.value);
  manualStoryKeys.value = reorderStoryKeys(manualStoryKeys.value, storySortKey(story), storySortKey(target), event.key === "ArrowUp" ? "before" : "after");
  persistManualStoryOrder();
  storyReorderAnnouncement.value = t("stories.sort.reordered", { title: story.title });
}
// 列表栏的拖拽/折叠交互与 Agent 视图共用同一份实现。
const {
  paneEl: workspaceEl, paneWidth: sidebarWidth,
  paneEffectiveCollapsed: sidebarEffectiveCollapsed, paneVisible: sidebarVisible,
  paneCompact: sidebarCompact, paneLayoutWidth: sidebarLayoutWidth, paneResizing: resizingSidebar, paneOverlayOpen: sidebarOverlayOpen,
  paneLayoutAnimating: sidebarLayoutAnimating, startResize: startSidebarResize,
  toggleVisibility: toggleSidebarVisibility, toggleCollapsed: toggleSidebarCollapsed, openOverlay: openSidebarOverlay,
  closeOverlay: closeSidebarOverlay, scheduleOverlayClose: scheduleSidebarOverlayClose,
} = useResizablePane({
  widthStorageKey: "task-handoff.control-plane.stories.sidebar-width",
  collapseStorageKey: "task-handoff.control-plane.stories.sidebar-collapse-mode",
  defaultWidth: LIST_SIDEBAR_MIN_WIDTH,
  minWidth: LIST_SIDEBAR_MIN_WIDTH,
  maxWidth: 520,
  compactBreakpoint: STORY_SIDEBAR_COMPACT_BREAKPOINT,
  collapsedWidth: "0px",
});
const forcedSidebarOverlayOpen = ref(false);
const storySidebarWorkspaceCollapsed = computed(() => sidebarEffectiveCollapsed.value || forcedSidebarOverlayOpen.value);
const storySidebarWorkspaceOverlayOpen = computed(() => sidebarOverlayOpen.value || forcedSidebarOverlayOpen.value);
const storySidebarDisplayVisible = computed(() => sidebarVisible.value || forcedSidebarOverlayOpen.value);
const previewText = ref(""); const previewLoading = ref(false); const previewError = ref("");
const editorOpen = ref(false); const editing = ref(false); const editorAdvancedOpen = ref(false); const draftTitle = ref(""); const draftDescription = ref(""); const draftNodeId = ref(""); const draftMaxIdleAiSessions = ref(STORY_DEFAULT_MAX_IDLE_AI_SESSIONS); const saving = ref(false);
const draftAgentToolPolicy = ref<StoryAgentToolPolicy>({ ...DEFAULT_STORY_AGENT_TOOL_POLICY });
const savedAgentToolPolicy = ref<StoryAgentToolPolicy>({ ...DEFAULT_STORY_AGENT_TOOL_POLICY });
type StorySettingsState = "hidden" | "loading" | "ready" | "unsupported" | "unavailable";
const agentToolSettingsState = ref<StorySettingsState>("hidden");
const decisionToolSupported = computed(() => {
  const story = selectedResource.value?.story;
  return Boolean(story && nodeSupportsStoryDecisions(story.ownerNodeId));
});
/** 编辑器内的 决策 选项跟随草稿所属节点：新建时是所选节点，编辑时是 Story 所属节点。 */
const draftMaxVisibleDocuments = ref<string | number>(STORY_DEFAULT_MAX_VISIBLE_DOCUMENTS);
const documentListLimitSupported = computed(() => supportsNodeStoryDocumentListLimit(
  nodeAgentCapabilitiesFromPublicNode(nodeById(draftNodeId.value)?.capabilities),
));
const parsedDocumentLimit = computed(() => StoryMaxVisibleDocumentsSchema.safeParse(Number(draftMaxVisibleDocuments.value)).data);
const invalidDocumentLimit = computed(() => documentListLimitSupported.value && parsedDocumentLimit.value === undefined);
const draftDecisionToolSupported = computed(() => nodeSupportsStoryDecisions(draftNodeId.value));
const agentToolSettingsError = ref("");
const storyAgentEntriesState = ref<StorySettingsState>("hidden");
const storyAgentEntriesError = ref("");
const storyAgentEntryRevision = ref("");
const storyContextState = ref<StorySettingsState>("hidden");
const storyContextError = ref("");
const storyContextRevision = ref(0);
const storyContextRevisionLoaded = ref(false);
const draftProjectFolderIds = ref<string[]>([]);
const savedProjectFolderIds = ref<string[]>([]);
const draftStoryContextPrompt = ref("");
const savedStoryContextPrompt = ref("");
const storyContextLoadedKey = ref("");
const storyAgentDefinitions = ref<AgentDefinition[]>([]);
/** Story 入口是 (Agent, 编排) 对；缺省编排由 Agent 派生，UI 只在需要消歧时展示编排选择。 */
type StoryAgentEntryDraft = { agentId: string; orchestrationId: string };
const draftStoryAgentEntries = ref<StoryAgentEntryDraft[]>([]);
const savedStoryAgentEntries = ref<StoryAgentEntryDraft[]>([]);
const missingStoryAgentIds = ref<string[]>([]);
const storyAgentOrchestrations = ref<Array<{ id: string; name: string; agentIds: string[]; isDefault: boolean }>>([]);
const draftStoryAgentIds = computed(() => draftStoryAgentEntries.value.map((entry) => entry.agentId));
const nodeById = (nodeId: string) => props.nodes.find((node) => node.id === nodeId);
const draftStoryContextCapabilities = computed(() => nodeStoryContextCapabilities(
  nodeAgentCapabilitiesFromPublicNode(nodeById(draftNodeId.value)?.capabilities),
));
const storyContextVisible = computed(() => {
  const capabilities = draftStoryContextCapabilities.value;
  return capabilities.settings && (capabilities.projects || capabilities.sessionPrompting);
});
const draftStoryContextProjectsSupported = computed(() => supportsNodeStoryContextProjects(
  nodeAgentCapabilitiesFromPublicNode(nodeById(draftNodeId.value)?.capabilities),
));
const draftStoryContextPromptSupported = computed(() => supportsNodeStorySessionPrompting(
  nodeAgentCapabilitiesFromPublicNode(nodeById(draftNodeId.value)?.capabilities),
));
const storyContextStoryKey = computed(() => {
  const story = selectedResource.value?.kind === "story" ? selectedResource.value.story : undefined;
  return editing.value && story ? `${story.ownerNodeId}\u0000${story.id}` : "";
});
const storyContextStoryId = computed(() => selectedResource.value?.kind === "story" && editing.value ? selectedResource.value.story.id : "");
const storyContextDirty = computed(() => draftStoryContextPrompt.value !== savedStoryContextPrompt.value
  || JSON.stringify(draftProjectFolderIds.value) !== JSON.stringify(savedProjectFolderIds.value));
const storyContextSettingsQuery = useQuery({
  queryKey: computed(() => controlPlaneQueryKeys.storyContextSettings(draftNodeId.value, storyContextStoryId.value)),
  enabled: computed(() => Boolean(editorOpen.value
    && editing.value
    && storyContextStoryId.value
    && storyContextVisible.value)),
  queryFn: () => sharedControlPlaneClient.stories.contextSettings(storyContextStoryId.value, draftNodeId.value),
});
const storyAgentEntryCandidates = computed(() => {
  const definitions = new Map(storyAgentDefinitions.value.map((agent) => [agent.id, agent]));
  return [
    ...storyAgentDefinitions.value.map((agent) => ({ id: agent.id, name: agent.name, missing: false })),
    ...missingStoryAgentIds.value
      .filter((agentId) => !definitions.has(agentId))
      .map((agentId) => ({ id: agentId, name: agentId, missing: true })),
  ];
});
const storyEditorError = ref("");
const editingStoryTitle = ref(false); const storyTitleDraft = ref(""); const storyTitleInput = ref<HTMLInputElement>(); const savingStoryTitle = ref(false); const storyTitleEditWidth = ref(0);
const newSessionInstanceId = ref(""); const newSessionInitialAgent = ref(""); const newSessionInitialCwd = ref(""); const newSessionInitialCwdFolderId = ref(""); const newSessionInitialWorktreeSessionId = ref(""); const assignSessionOpen = ref(false); const assignSessionId = ref(""); const assigningSession = ref(false);
const actionEditorOpen = ref(false); const actionEditorRevision = ref(0); const actionCreationPanel = ref<InstanceType<typeof StoryActionEditorContent>>(); const actionCreationSubmitReady = ref(false); const editingActionId = ref<string | null>(null); const actionSaving = ref(false); const actionDraftTitle = ref(""); const actionDraftMode = ref<StorySessionPreset["mode"] | "">(""); const actionDraftTargetInstanceId = ref(""); const actionDraftInitialPrompt = ref(""); const actionDraftInitialPreset = ref<StorySessionPreset>();
const targetInstance = (instanceId: string) => props.instances.find((instance) => instance.id === instanceId);
const foldersForInstance = (instanceId: string) => {
  const nodeId = targetInstance(instanceId)?.nodeId;
  return nodeId ? props.nodeLocalFoldersByNodeId[nodeId] || [] : [];
};
const expandedStorySessionIds = ref(new Set<string>());
const forcedExpandedStorySessionIds = computed(() => new Set(aiSessionAncestorIds(
  storySessionForest.value,
  selectedResource.value?.kind === "session" ? selectedResource.value.entry.session.id : undefined,
)));
const storySessionRootsFor = (story: Story) => storySessionRootsInForest(
  storySessionForest.value,
  story.id,
  instancesForStory(story).map((instance) => instance.id),
);
const orderedStorySessionRootsFor = (story: Story) => orderStorySessionRootsByPin(storySessionRootsFor(story));
const sessionEntriesForRoots = (roots: AiSessionTreeNode<StorySessionRecord>[]): SessionEntry[] => flattenAiSessionForest({
  ...storySessionForest.value,
  roots,
}, {
  expandedSessionIds: expandedStorySessionIds.value,
  forcedExpandedSessionIds: forcedExpandedStorySessionIds.value,
}).map(({ node, depth }) => ({
  instance: targetInstance(node.session.instanceId)!,
  session: node.session,
  depth,
  hasChildren: node.children.length > 0,
})).filter((entry) => Boolean(entry.instance));
const sessionsFor = (story: Story): SessionEntry[] => sessionEntriesForRoots(orderedStorySessionRootsFor(story));
type AgentRunMemberDescendant = Pick<AgentRunMember, "agentId" | "memberId" | "status"> & { key: string; runId: string; depth: number };
function agentRunMemberDescendants(sessionId: string): AgentRunMemberDescendant[] {
  const runs = agentRunsQuery.data.value?.runs ?? [];
  return runs.flatMap(({ nodeId, run }) => run.provenance.source !== "control-plane" && run.provenance.initiatingAiSessionId === sessionId
    ? agentRunDescendants(nodeId, run)
    : []);
}
function agentRunDescendants(nodeId: string, run: AgentRun): AgentRunMemberDescendant[] {
  const members = run.members ?? [];
  const byParent = new Map<string, AgentRunMember[]>();
  const byId = new Map(members.map((member) => [member.memberId, member]));
  for (const member of members) {
    if (!member.parentMemberId) continue;
    byParent.set(member.parentMemberId, [...(byParent.get(member.parentMemberId) ?? []), member]);
  }
  const rows: AgentRunMemberDescendant[] = [];
  const visited = new Set<string>();
  const visit = (member: AgentRunMember, depth: number) => {
    if (visited.has(member.memberId)) return;
    visited.add(member.memberId);
    rows.push({
      key: `${nodeId}:${run.runId}:${member.memberId}`,
      runId: run.runId,
      memberId: member.memberId,
      agentId: member.agentId,
      status: member.status,
      depth,
    });
    for (const child of byParent.get(member.memberId) ?? []) visit(child, depth + 1);
  };
  for (const member of members) {
    if (!member.parentMemberId || !byId.has(member.parentMemberId)) visit(member, 0);
  }
  for (const member of members) visit(member, 0);
  return rows;
}
const allSessionsForStory = (story: Story): SessionEntry[] => storySessionRecords.value
  .filter((session) => !isAiSessionSideChat(session) && session.storyId === story.id && session.actions?.close !== false && targetInstance(session.instanceId)?.node?.id === story.ownerNodeId)
  .map((session) => ({ instance: targetInstance(session.instanceId)!, session, depth: 0, hasChildren: false }))
  .filter((entry) => Boolean(entry.instance));
const unassignedSessionsFor = (story: Story) => storySessionForest.value.roots.flatMap((root) => {
  const instance = targetInstance(root.session.instanceId);
  return !root.session.storyId && instance?.node?.id === story.ownerNodeId ? [{ instance, session: root.session }] : [];
});
const STORY_DETAIL_PAGE_SIZE = 10;
const storyDocumentPage = ref(1);
const storyCurrentSessionPage = ref(1);
const storyHistoryPage = ref(1);
const storyHistoryEntries = ref<StoryHistoryEntry[]>([]);
const storyDetail = computed(() => selectedResource.value?.kind === "story" ? selectedResource.value.story : undefined);
const storyDetailDocuments = computed(() => storyDetail.value?.documents || []);
const storyCurrentSessions = computed(() => storyDetail.value ? sessionsFor(storyDetail.value) : []);
const storyCurrentSessionRoots = computed(() => storyDetail.value ? orderedStorySessionRootsFor(storyDetail.value) : []);
const pageCount = (length: number) => Math.max(1, Math.ceil(length / STORY_DETAIL_PAGE_SIZE));
const pageItems = <T,>(items: T[], page: number) => items.slice((page - 1) * STORY_DETAIL_PAGE_SIZE, page * STORY_DETAIL_PAGE_SIZE);
const storyDocumentPageCount = computed(() => pageCount(storyDetailDocuments.value.length));
const storyCurrentSessionPageCount = computed(() => pageCount(storyCurrentSessionRoots.value.length));
const storyHistoryPageCount = computed(() => pageCount(storyHistoryEntries.value.length));
const pagedStoryDocuments = computed(() => pageItems(storyDetailDocuments.value, storyDocumentPage.value));
const pagedStoryCurrentSessions = computed(() => sessionEntriesForRoots(pageItems(storyCurrentSessionRoots.value, storyCurrentSessionPage.value)));
const pagedStoryHistoryEntries = computed(() => pageItems(storyHistoryEntries.value, storyHistoryPage.value));
type StorySessionView = "current" | "history";
const storySessionView = ref<StorySessionView>("current");
const storyHistoryLoading = ref(false);
const storyHistoryError = ref("");
const storyHistoryDetailOpen = ref(false);
const storyHistoryDetailEntry = ref<StoryHistoryEntry>();
let storyHistoryRequestRevision = 0;
function storyHistoryItemTitle(item: AiSessionHistoryItem) {
  return storySessionHistoryTitle(item) || t("sessions.panel.unnamedConversation");
}
function formatStoryHistoryTime(value: string) {
  return new Date(value).toLocaleString(locale.value);
}
async function loadStoryHistory() {
  const story = selectedResource.value?.story;
  if (!story) return;
  const instances = instancesForStory(story);
  const revision = ++storyHistoryRequestRevision;
  storyHistoryLoading.value = true;
  storyHistoryError.value = "";
  try {
    const { entries, failedCount } = await loadStorySessionHistory(story.id, instances, getAiSessionHistory);
    if (revision !== storyHistoryRequestRevision) return;
    storyHistoryEntries.value = entries;
    if (!entries.length && failedCount) storyHistoryError.value = t("stories.historySessionsFailed");
  } catch (cause) {
    if (revision !== storyHistoryRequestRevision) return;
    storyHistoryError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (revision === storyHistoryRequestRevision) storyHistoryLoading.value = false;
  }
}
function setStorySessionView(view: StorySessionView) {
  storySessionView.value = view;
  if (view === "history" && !storyHistoryEntries.value.length && !storyHistoryLoading.value) void loadStoryHistory();
}
function openStoryHistoryEntry(entry: StoryHistoryEntry) {
  if (!storyHistoryEntryIsOnline(entry)) return;
  storyHistoryDetailEntry.value = entry;
  storyHistoryDetailOpen.value = true;
}
function handleStoryHistorySessionSelected(instanceId: string, sessionId: string) {
  const story = selectedResource.value?.story;
  const instance = props.instances.find((candidate) => candidate.id === instanceId);
  const session = instance?.aiSessions.sessions.find((candidate) => candidate.id === sessionId && !isAiSessionSideChat(candidate));
  if (!story || !instance || !session) return;
  storyHistoryDetailOpen.value = false;
  selectedResource.value = { kind: "session", story, entry: { instance, session } };
}
const storyHistoryPanelInstance = computed(() => {
  const instanceId = storyHistoryDetailEntry.value?.instance.id;
  return instanceId ? props.instances.find((instance) => instance.id === instanceId) : undefined;
});
const storyHistoryPanelSession = computed<SessionTab>(() => ({
  key: "ai",
  label: t("navigation.ai"),
  status: "running",
  kind: "ai",
  aiSessions: storyHistoryPanelInstance.value?.aiSessions.sessions.filter((session) => !isAiSessionSideChat(session)) || [],
}));
const storyHistoryPanelSelectedSession = () => undefined as AiSessionSummary | undefined;
const queryClient = useQueryClient();
function applyLocalAssistantSnapshot(snapshot: AssistantStorySnapshot) {
  queryClient.setQueryData(controlPlaneQueryKeys.localAssistantStory, { status: "available", snapshot });
}
async function hideAssistant() {
  const snapshot = localAssistantSnapshot.value;
  if (!snapshot) return;
  try {
    const updated = await sharedControlPlaneClient.stories.hideLocalAssistant({ expectedRevision: snapshot.assistant.revision });
    applyLocalAssistantSnapshot(updated);
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t, t("stories.errors.assistantUpdateFailed")), "error");
  }
}
async function showAssistant() {
  const snapshot = localAssistantSnapshot.value;
  if (!snapshot) return;
  try {
    const updated = await sharedControlPlaneClient.stories.showLocalAssistant({ expectedRevision: snapshot.assistant.revision });
    applyLocalAssistantSnapshot(updated);
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t, t("stories.errors.assistantUpdateFailed")), "error");
  }
}
const closingSessionKey = ref("");
const { isForking, pendingBusyFork, confirmBusyFork, requestFork } = useAiSessionFork();
const markingUnreadSessionId = ref("");
const renameSessionTarget = ref<SessionEntry>();
const closingAllStoryKey = ref("");
function storyTargetFor(entry: SessionEntry): AiSessionStoryTarget | undefined {
  return aiSessionStoryTarget(entry.instance, entry.session, props.nodes.find((node) => node.id === entry.instance.nodeId)?.name);
}
function storyTerminalAppId(instance: InstanceWithAiSessions) {
  return terminalAppIdForLaunchableApps(launchableAppsForInstance(instance, t));
}
function openStorySessionTerminal(entry: SessionEntry) {
  const appId = storyTerminalAppId(entry.instance);
  if (!appId || props.launchingApp || !entry.session.cwd) return;
  emit("launch-app", entry.instance, appId, undefined, { cwd: entry.session.cwd });
}
function storyOwnerNodeName(nodeId: string) { return props.nodes.find((node) => node.id === nodeId)?.name || nodeId; }
function actionTargetName(story: Story, action: StoryAction) { const id = action.targetInstanceId; const instance = id && instancesForStory(story).find((item) => item.id === id); return instance?.name || id || t("stories.defaultTarget"); }
function actionAgentLabel(agent: string) {
  return isAiAgentId(agent) ? t(`common.products.${agent}`) : agent;
}
function actionSessionPresetSummary(action: StoryAction) {
  const preset = action.sessionPreset;
  if (!preset) return "";
  const parts: string[] = [];
  if (preset.agent) parts.push(actionAgentLabel(preset.agent));
  if (preset.modelSelection?.modelName) parts.push(preset.modelSelection.modelName);
  if (preset.reasoningEffort) parts.push(t(`stories.actionEditor.reasoning.${preset.reasoningEffort}`));
  if (preset.mode) parts.push(t(`stories.actionEditor.${preset.mode === "auto" ? "auto" : preset.mode}`));
  if (preset.permissionMode) parts.push(t(`stories.actionEditor.${preset.permissionMode === "auto-review" ? "autoReview" : preset.permissionMode === "full-access" ? "fullAccess" : "ask"}`));
  if (preset.cwdFolderId) {
    const folder = foldersForInstance(action.targetInstanceId || "").find((item) => item.id === preset.cwdFolderId);
    parts.push(folder?.name || t("stories.folderFallback"));
  }
  if (preset.gitSelection) parts.push(t(preset.gitSelection.mode === "worktree" ? "stories.actionEditor.worktree" : "stories.actionEditor.currentFolder"));
  return parts.join(" · ");
}
async function refreshStorySessions() { await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }); }
function forkStorySession(story: Story, entry: SessionEntry, mode: AiSessionForkMode) {
  const sourceResourceKey = resourceKey(selectedResource.value);
  return requestFork(entry.instance.id, entry.session, mode, (result) => {
    const instance = targetInstance(entry.instance.id);
    const session = instance?.aiSessions.sessions.find((candidate) => !isAiSessionSideChat(candidate) && candidate.id === result.aiSessionId
      && candidate.providerSessionId === result.providerSessionId && candidate.storyId === story.id);
    return instance && session ? { instance, session } : undefined;
  }, (forked) => {
    if (resourceKey(selectedResource.value) === sourceResourceKey) selectSession(story, forked);
  });
}
async function closeSession(entry: SessionEntry) {
  if (closingSessionKey.value) return;
  closingSessionKey.value = entry.session.id;
  const loadingToast = showDelayedControlPlaneLoadingToast(t("sessions.actions.closingSession"));
  try {
    await closeAiSession(entry.instance.id, entry.session.id, createBrowserUuid());
    showControlPlaneToast(t("sessions.actions.closeSession"), "success");
    await refreshStorySessions();
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t, t("sessions.panel.closeSessionFailed")), "error");
  } finally {
    loadingToast.dismiss();
    closingSessionKey.value = "";
  }
}
async function markSessionUnread(entry: SessionEntry) {
  if (markingUnreadSessionId.value) return;
  markingUnreadSessionId.value = entry.session.id;
  try {
    await markAiSessionUnread(entry.instance.id, entry.session.id);
    showControlPlaneToast(t("sessions.actions.markedUnread"), "success");
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t, t("sessions.actions.markUnreadFailed")), "error");
  } finally {
    markingUnreadSessionId.value = "";
  }
}
function confirmCloseAllStorySessions(story: Story) {
  const entries = allSessionsForStory(story);
  if (!entries.length || closingAllStoryKey.value) return;
  if (!window.confirm(t("stories.closeAllSessionsConfirm", { count: entries.length, title: storyDisplayTitle(story) }))) return;
  void closeAllStorySessions(story, entries);
}
async function closeAllStorySessions(story: Story, entries: SessionEntry[]) {
  closingAllStoryKey.value = storySortKey(story);
  const loadingToast = showDelayedControlPlaneLoadingToast(t("stories.closingAllSessions"));
  try {
    const { failed, total } = await closeAiSessionBatch(entries.map((entry) => ({ instanceId: entry.instance.id, sessionId: entry.session.id })));
    if (failed) showControlPlaneToast(t("stories.closeAllSessionsPartial", { failed, total }), "error");
    else showControlPlaneToast(t("stories.closeAllSessionsSuccess", { count: total }), "success");
    await refreshStorySessions();
  } finally {
    loadingToast.dismiss();
    closingAllStoryKey.value = "";
  }
}
async function onStoryAssigned(_target: AiSessionStoryTarget, moved: boolean) {
  showControlPlaneToast(t(moved ? "sessions.actions.storyMoved" : "sessions.actions.storyAssigned"), "success");
  await refreshStorySessions();
}
function onStoryAssignFailed(_target: AiSessionStoryTarget, error: unknown) {
  showControlPlaneToast(translateApiError(error, t, t("sessions.actions.storyAssignFailed")), "error");
}
// A Story opens its newest session, not the newest session the Story tree still lists:
// sessions closed from the tree keep their place there but must not seed creation defaults.
const latestSessionFor = (story: Story) => {
  const session = latestStorySessionForCreation(
    storySessionForest.value,
    story.id,
    instancesForStory(story).map((instance) => instance.id),
  );
  const instance = session ? targetInstance(session.instanceId) : undefined;
  return instance && session ? { instance, session } : undefined;
};
const isAssistantStory = (story: Story) => Boolean(
  localAssistantSnapshot.value
  && story.id === localAssistantSnapshot.value.story.id
  && story.ownerNodeId === localAssistantSnapshot.value.story.ownerNodeId,
);
const storyDisplayTitle = (story: Story) => isAssistantStory(story) ? t("stories.assistant.title") : story.title;
const assistantBinding = computed(() => {
  const story = selectedResource.value?.story;
  return story && isAssistantStory(story) ? localAssistantSnapshot.value?.assistant : undefined;
});
const instancesForStory = (story: Story) => props.instances.filter((instance) => instance.node?.id === story.ownerNodeId);
const assistantTargetInstance = computed(() => {
  const snapshot = localAssistantSnapshot.value;
  return snapshot
    ? props.instances.find((instance) => instance.id === snapshot.assistant.targetInstanceId && instance.node?.id === snapshot.story.ownerNodeId)
    : undefined;
});
const sessionInstancesForStory = (story: Story) => isAssistantStory(story)
  ? (assistantTargetInstance.value ? [assistantTargetInstance.value] : [])
  : instancesForStory(story);
const storyIsOnline = (story: Story) => isStoryOnline(story, props.nodes);
const sessionIsOnline = (story: Story, entry: SessionEntry) => isStorySessionOnline(story, props.nodes, entry.instance);
const storyHistoryEntryIsOnline = (entry: StoryHistoryEntry) => {
  const story = selectedResource.value?.story;
  return Boolean(story && isStorySessionOnline(story, props.nodes, entry.instance));
};
const documentResource = computed(() => selectedResource.value?.kind === "document" ? selectedResource.value : undefined);
const documentInstanceId = computed(() => { const resource = documentResource.value; return resource ? instancesForStory(resource.story)[0]?.id ?? "" : ""; });
const documentPreviewKey = computed(() => { const resource = documentResource.value; return resource ? `${resource.story.ownerNodeId}:${resource.story.id}:${resource.document.storyPath}` : ""; });
const documentPreviewKind = computed(() => storyDocumentPreviewKind(documentResource.value?.document.storyPath ?? ""));
const markdownCodeTools = computed(() => ({ copiedLabel: t("sessions.markdown.copied"), copyLabel: t("sessions.markdown.copy"), plainTextLabel: t("sessions.markdown.plainText") }));
function onOpenDocumentLink(href: string) {
  const resource = selectedResource.value;
  if (resource?.kind !== "document") return;
  const clean = href.split("#")[0]?.split("?")[0]?.replace(/^\.?\//, "").trim();
  if (!clean) return;
  const target = resource.story.documents.find((candidate) => candidate.storyPath === clean || candidate.storyPath.endsWith(`/${clean}`));
  if (target) selectDocument(resource.story, target.storyPath);
}
const storyInstances = computed(() => {
  const story = selectedResource.value?.story;
  if (!story) return [];
  return isAssistantStory(story) ? (assistantTargetInstance.value ? [assistantTargetInstance.value] : []) : instancesForStory(story);
});
const newSessionCreationInstances = computed(() => {
  const story = selectedResource.value?.story;
  return story ? sessionInstancesForStory(story) : [];
});
const newSessionInstance = computed(() => storyInstances.value.find((instance) => instance.id === newSessionInstanceId.value));
const newSessionStoryContext = computed(() => {
  const resource = selectedResource.value;
  if (resource?.kind !== "new-session" || resource.story.ownerNodeId !== newSessionInstance.value?.nodeId) return;
  if (assistantBinding.value || instanceCwdFolderAccess(newSessionInstance.value) === "none") return;
  const ownerNode = nodeById(resource.story.ownerNodeId);
  if (!supportsNodeStoryContextProjects(nodeAgentCapabilitiesFromPublicNode(ownerNode?.capabilities))) return;
  return resource.story;
});
const newSessionStoryContextQuery = useQuery({
  queryKey: computed(() => controlPlaneQueryKeys.storyContextSettings(newSessionStoryContext.value?.ownerNodeId || "", newSessionStoryContext.value?.id || "")),
  enabled: computed(() => Boolean(newSessionStoryContext.value)),
  queryFn: ({ queryKey: [, , nodeId, storyId], signal }) => sharedControlPlaneClient.stories.contextSettings(storyId, nodeId, signal),
});
const newSessionPinnedFolderIds = computed(() => newSessionStoryContextQuery.data.value?.projectFolderIds);
const creationActiveSession = computed<SessionTab>(() => ({ key: "ai", label: t("navigation.ai"), status: "running", kind: "ai", aiSessions: newSessionInstance.value?.aiSessions.sessions.filter((session) => !isAiSessionSideChat(session)) || [] }));
const selectedSessionInstance = computed<InstanceWithAiSessions | undefined>(() => {
  const resource = selectedResource.value;
  if (resource?.kind !== "session") return undefined;
  return props.instances.find((instance) => instance.id === resource.entry.instance.id) || resource.entry.instance;
});
const storySessionTab = computed<SessionTab>(() => {
  return { key: "ai", label: t("navigation.ai"), status: "running", kind: "ai", aiSessions: selectedSessionInstance.value?.aiSessions.sessions.filter((session) => !isAiSessionSideChat(session)) || [] };
});
const storyInstanceActionMenu = computed<InstanceActionMenuBindings>(() => ({
  activeActionLabel: props.activeActionLabel,
  canExportConfig: props.canExportConfig,
  isClosingAllSessions: props.isClosingAllSessions,
  isInstanceActionBusy: props.isInstanceActionBusy,
}));
const noSelectedAiSession = () => undefined as AiSessionSummary | undefined;
const selectedStorySession = (_instance: InstanceBoardItem, sessions?: AiSessionSummary[]) => {
  const resource = selectedResource.value;
  if (resource?.kind !== "session") return undefined;
  const entryId = resource.entry.session.id;
  return sessions?.find((session) => session.id === entryId) || resource.entry.session;
};
const selectedStorySideChatAvailable = computed(() => {
  const resource = selectedResource.value;
  return resource?.kind === "session"
    ? storySideChatAvailable(selectedSessionInstance.value, resource.entry.session.id)
    : false;
});
const availableSessions = computed(() => {
  const story = selectedResource.value?.story;
  if (!story) return [];
  const entries = unassignedSessionsFor(story);
  const binding = assistantBinding.value;
  return binding
    ? entries.filter((entry) => entry.instance.id === binding.targetInstanceId && entry.session.cwdFolderId === binding.cwdFolderId)
    : entries;
});
const sessionCount = (story: Story) => storySessionRootsFor(story).length;
const storyKey = (story: Story) => `${story.ownerNodeId}:${story.id}`;
const storyAttentionLabels = {
  approval: "sessions.status.waitingApproval",
  failed: "sessions.status.failed",
  running: "sessions.status.running",
  unread: "sessions.actions.unread",
} as const;
function storyAttentionLabel(story: Story) {
  const attention = storySessionAttention.value.get(storyKey(story));
  return attention ? t(storyAttentionLabels[attention]) : undefined;
}
const isSelectedStory = (story: Story) => selectedResource.value?.story.id === story.id && selectedResource.value?.story.ownerNodeId === story.ownerNodeId;
const isStoryOpen = (story: Story) => expandedStoryKeys.value.has(storyKey(story));
const isStorySelected = (story: Story) => (selectedResource.value?.kind === "story" || selectedResource.value?.kind === "new-session") && isSelectedStory(story);
const isDocumentSelected = (story: Story, path: string) => selectedResource.value?.kind === "document" && isSelectedStory(story) && selectedResource.value.document.storyPath === path;
const isSessionSelected = (story: Story, id: string) => selectedResource.value?.kind === "session" && isSelectedStory(story) && selectedResource.value.entry.session.id === id;
const treeDocumentsFor = (story: Story) => visibleStoryTreeDocuments(story, expandedDocumentLimits.value.get(storyKey(story)));
const hasMoreTreeDocuments = (story: Story) => treeDocumentsFor(story).length < story.documents.length;
function showAllTreeDocuments(story: Story) { expandedDocumentLimits.value.set(storyKey(story), storyDocumentListLimit(story)); }
function setStoryExpanded(story: Story, expanded: boolean) { const next = new Set(expandedStoryKeys.value); const key = storyKey(story); if (expanded) next.add(key); else next.delete(key); expandedStoryKeys.value = next; persistExpandedStoryKeys(next); }
function toggleStoryExpanded(story: Story) { setStoryExpanded(story, !isStoryOpen(story)); }
function selectStory(story: Story) { if (storyIsOnline(story)) selectedResource.value = { kind: "story", story }; }
function nodeSupportsStoryDecisions(nodeId: string) {
  const node = props.nodes.find((candidate) => candidate.id === nodeId);
  return Boolean(node && nodeStoryAgentToolCapabilities(nodeAgentCapabilitiesFromPublicNode(node.capabilities)).decisions);
}
// 左树只对已展开且声明了 decisions 能力的 Story 拉取决策，并与详情面板共用同一查询键。
const decisionTreeStories = computed(() => visibleTreeStories.value.filter((story) => isStoryOpen(story) && nodeSupportsStoryDecisions(story.ownerNodeId)));
const decisionTreeQueries = useQueries({
  queries: () => decisionTreeStories.value.map((story) => storyDecisionsQueryOptions(story.id, story.ownerNodeId)),
});
const pendingDecisionsByStoryKey = computed(() => {
  const map: Record<string, StoryDecision[]> = {};
  decisionTreeStories.value.forEach((story, index) => {
    const decisions = decisionTreeQueries.value[index]?.data?.decisions || [];
    const pending = decisions.filter((decision) => decision.status === "pending");
    if (pending.length) map[storySortKey(story)] = pending;
  });
  return map;
});
function pendingDecisionsFor(story: Story) { return pendingDecisionsByStoryKey.value[storySortKey(story)] || []; }
async function openStoryDecision(story: Story) {
  selectStory(story);
  await nextTick();
  await scrollToStorySection("decisions");
}
function selectDocument(story: Story, path: string) { if (!storyIsOnline(story)) return; const document = story.documents.find((item) => item.storyPath === path); if (document) { setStoryExpanded(story, true); if (!treeDocumentsFor(story).includes(document)) showAllTreeDocuments(story); selectedResource.value = { kind: "document", story, document }; } }
function sessionHoverMentionKey(entry: SessionEntry) {
  return composerHoverMentionKey("story-session", entry.instance.id, entry.session.id);
}

function scheduleSessionHoverMention(entry: SessionEntry) {
  const candidate = aiSessionHoverMentionCandidate({
    instanceId: entry.instance.id,
    instanceName: entry.instance.name,
    session: entry.session,
  });
  if (candidate) composerHoverMentions?.schedule(sessionHoverMentionKey(entry), candidate);
}

function cancelSessionHoverMention(entry: SessionEntry) {
  composerHoverMentions?.cancel(sessionHoverMentionKey(entry));
}

function selectSession(story: Story, entry: SessionEntry) { if (!sessionIsOnline(story, entry)) return; setStoryExpanded(story, true); selectedResource.value = { kind: "session", story, entry }; }
function storyTreeRowElement(story: Story) {
  const viewport = storyScrollViewport();
  if (!viewport) return undefined;
  const key = storySortKey(story);
  const tree = [...viewport.querySelectorAll<HTMLElement>(".story-tree")].find((element) => element.dataset.storyKey === key);
  return tree?.querySelector<HTMLElement>(".story-tree-story-row") || undefined;
}
// 新建 Story 后侧栏可能重新排序或落在可视区之外，选中后一并滚动到可见位置。
async function focusStoryInSidebar(story: Story) {
  const target = selectableStories.value.find((candidate) => candidate.id === story.id && candidate.ownerNodeId === story.ownerNodeId);
  if (!target || !storyIsOnline(target)) return false;
  selectStory(target);
  await nextTick();
  storyTreeRowElement(target)?.scrollIntoView({ behavior: storyScrollBehavior(), block: "nearest" });
  return true;
}
function storySessionTreeStyle(depth = 0): CSSProperties { return { "--story-session-tree-indent": `${depth * 14}px` } as CSSProperties; }
function isStorySessionExpanded(sessionId: string) { return expandedStorySessionIds.value.has(sessionId) || forcedExpandedStorySessionIds.value.has(sessionId); }
function sessionDisclosureLabel(expanded: boolean) { return t(expanded ? "sessions.panel.collapseSubSessions" : "sessions.panel.expandSubSessions"); }
function toggleStorySessionExpanded(sessionId: string) {
  const next = new Set(expandedStorySessionIds.value);
  if (next.has(sessionId)) next.delete(sessionId); else next.add(sessionId);
  expandedStorySessionIds.value = next;
}
function openStorySessionById(story: Story, instanceId: string, sessionId: string) { const instance = props.instances.find((candidate) => candidate.id === instanceId); const session = instance?.aiSessions.sessions.find((candidate) => candidate.id === sessionId && !isAiSessionSideChat(candidate)); if (instance && session) selectSession(story, { instance, session }); }
// 决策条目直接进入发起它的会话；会话还没进入快照或实例离线时，退回 Story 的决策列表，避免点击成为死路。
function openStoryDecisionSession(story: Story, decision: StoryDecision) {
  const instance = storyDecisionSessionInstance(props.instances, decision);
  const session = instance?.aiSessions.sessions.find((candidate) => candidate.id === decision.sessionId && !isAiSessionSideChat(candidate));
  if (instance && session && isStorySessionOnline(story, props.nodes, instance)) {
    selectSession(story, { instance, session });
    return;
  }
  void openStoryDecision(story);
}
function setStoryAutomationEntries(entries: StoryAutomationView[]) { storyAutomationEntries.value = entries; }
function actionAutomations(actionId: string) { return storyAutomationEntries.value.filter((entry) => entry.automation.actionId === actionId); }
function automationScheduleLabel(schedule: StoryAutomationSchedule) {
  if (schedule.scheduleKind === "interval") return t("stories.automation.everyMinutes", { count: schedule.intervalMs / 60_000 });
  if (schedule.scheduleKind === "daily") return t("stories.automation.dailyAt", { time: schedule.timeOfDay, timezone: schedule.timezone });
  if (schedule.scheduleKind === "weekly") {
    const days = schedule.weekdays.map((day) => new Intl.DateTimeFormat(locale.value, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 7, 2 + day)))).join(", ");
    return t("stories.automation.weeklyAt", { days, time: schedule.timeOfDay, timezone: schedule.timezone });
  }
  return t("stories.automation.monthlyAt", { day: storyAutomationDayOfMonthLabel(schedule.dayOfMonth, t), time: schedule.timeOfDay, timezone: schedule.timezone });
}
function syncStoryDetailHeadOffset() {
  if (!storyDetailScrollInnerEl.value || !storyDetailHeadEl.value) return;
  storyDetailScrollInnerEl.value.style.setProperty("--story-detail-head-height", `${storyDetailHeadEl.value.offsetHeight}px`);
}
watch(storyDetailHeadEl, (head) => {
  storyDetailHeadResizeObserver?.disconnect();
  if (!head || typeof ResizeObserver === "undefined") return;
  const update = () => syncStoryDetailHeadOffset();
  storyDetailHeadResizeObserver = new ResizeObserver(update);
  storyDetailHeadResizeObserver.observe(head);
  update();
}, { immediate: true });
function storySectionElement(section: StoryDetailSection) {
  return { actions: storyActionsSectionEl.value, documents: storyDocumentsSectionEl.value, sessions: storySessionsSectionEl.value, automations: storyAutomationsSectionEl.value, decisions: storyDecisionsSectionEl.value }[section];
}
function storyScrollBehavior(): ScrollBehavior { return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"; }
async function scrollToStorySection(section: StoryDetailSection) {
  storyDetailSection.value = section;
  await nextTick();
  storySectionElement(section)?.scrollIntoView({ behavior: storyScrollBehavior(), block: "start" });
}
async function scrollToAutomation(automationId: string) {
  await scrollToStorySection("automations");
  await nextTick();
  const row = storyAutomationsSectionEl.value?.querySelector<HTMLElement>(`[data-automation-id="${automationId}"]`);
  row?.scrollIntoView({ behavior: storyScrollBehavior(), block: "center" });
  row?.focus({ preventScroll: true });
}
function resourceKey(resource: Resource | undefined) {
  if (!resource) return "";
  const parentKey = storyKey(resource.story);
  if (resource.kind === "document") return `${resource.kind}:${parentKey}:${resource.document.storyPath}`;
  if (resource.kind === "session") return `${resource.kind}:${parentKey}:${resource.entry.instance.id}:${resource.entry.session.id}`;
  return `${resource.kind}:${parentKey}`;
}
function selectionForResource(resource: Resource | undefined): StorySelection | undefined {
  if (!resource) return undefined;
  const story = { ownerNodeId: resource.story.ownerNodeId, storyId: resource.story.id };
  if (resource.kind === "document") return { kind: "document", ...story, storyPath: resource.document.storyPath };
  if (resource.kind === "session") return { kind: "session", ...story, instanceId: resource.entry.instance.id, sessionId: resource.entry.session.id };
  return { kind: "story", ...story };
}
function resolveSelection(selection: StorySelection | undefined): Resource | undefined {
  if (!selection) return undefined;
  const story = selectableStories.value.find((candidate) => candidate.id === selection.storyId && candidate.ownerNodeId === selection.ownerNodeId);
  if (!story) return undefined;
  if (selection.kind === "document") {
    const document = story.documents.find((candidate) => candidate.storyPath === selection.storyPath);
    return document ? { kind: "document", story, document } : { kind: "story", story };
  }
  if (selection.kind === "session") {
    const entry = allSessionsForStory(story).find((candidate) => candidate.instance.id === selection.instanceId && candidate.session.id === selection.sessionId);
    return entry ? { kind: "session", story, entry } : { kind: "story", story };
  }
  return { kind: "story", story };
}
function refreshResource(resource: Resource): Resource | undefined {
  const story = selectableStories.value.find((candidate) => candidate.id === resource.story.id && candidate.ownerNodeId === resource.story.ownerNodeId);
  if (!story) return undefined;
  if (resource.kind === "new-session") return { kind: "new-session", story };
  return resolveSelection(selectionForResource(resource));
}
watch(() => resourceKey(selectedResource.value), cancelStoryTitleEdit);
function restoreStorySelection(resource: Resource, sessionBlock: ScrollLogicalPosition = "nearest") {
  // 外部入口（审批中心跳转、恢复的深链）选中会话或文档时展开左树，让目标在树里可见。
  if (resource.kind !== "story") setStoryExpanded(resource.story, true);
  selectedResource.value = resource;
  if (resource.story.archivedAt) {
    archiveRevealed.value = true;
    if (resource.kind !== "session") void nextTick(() => storyTreeRowElement(resource.story)?.scrollIntoView({ behavior: storyScrollBehavior(), block: "nearest" }));
  }
  if (resource.kind === "session") void nextTick(() => {
    if (resourceKey(selectedResource.value) !== resourceKey(resource)) return;
    storyScrollViewport()?.querySelector<HTMLElement>(".story-session-tree-row.active")?.scrollIntoView({ behavior: storyScrollBehavior(), block: sessionBlock });
  });
}
function focusStorySession(selection: Extract<StorySelection, { kind: "session" }>) {
  const resource = resolveSelection(selection);
  if (resource?.kind !== "session" || !sessionIsOnline(resource.story, resource.entry)) return false;
  restoreStorySelection(resource, "center");
  return true;
}
watch(() => storySelectionKey(props.selection), () => {
  if (storySelectionKey(props.selection) === storySelectionKey(selectionForResource(selectedResource.value))) return;
  const resource = resolveSelection(props.selection);
  if (resource) restoreStorySelection(resource);
  else selectedResource.value = undefined;
}, { immediate: true });
// 用户选择只由用户操作与权威目录变化驱动：目标暂时解析不出来（节点离线、目录尚未返回）时
// 保留 workbench 里的选择，不回写空值，节点恢复后回到原 session。
watch(selectedResource, (resource) => {
  if (!resource?.story.archivedAt) archiveRevealed.value = false;
  const selection = selectionForResource(resource);
  if (!selection) return;
  if (storySelectionKey(selection) !== storySelectionKey(props.selection)) emit("update:selection", selection);
});
function selectPendingCreatedStorySession() {
  const pending = pendingCreatedStorySession.value;
  if (!pending) return;
  if (resourceKey(selectedResource.value) !== pending.sourceResourceKey) {
    pendingCreatedStorySession.value = undefined;
    return;
  }
  const instance = props.instances.find((candidate) => candidate.id === pending.instanceId);
  const session = instance?.aiSessions.sessions.find((candidate) => candidate.id === pending.sessionId && candidate.storyId === pending.story.id && !isAiSessionSideChat(candidate));
  if (!instance || !session) return;
  pendingCreatedStorySession.value = undefined;
  selectSession(pending.story, { instance, session });
}
watch(() => props.instances, selectPendingCreatedStorySession);
function openStoryAiSessionApp(instance: InstanceBoardItem, session?: AiSessionSummary) {
  emit("open-session", instance as InstanceWithAiSessions, session);
}
function openStoryThMiniAppWidgetTab(instanceId: string, appId: string, aiSessionId?: string) {
  const instance = props.instances.find((candidate) => candidate.id === instanceId);
  if (instance) emit("launch-app", instance, appId, undefined, aiSessionId ? { aiSessionId } : undefined);
}
function openStoryRepositoryWorkspace(target: RepositoryWorkspaceTabTarget) {
  if (!selectedSessionInstance.value) return;
  emit("open-repository-workspace", { ...target, instanceId: selectedSessionInstance.value.id });
}
async function load(nodeId?: string) {
  error.value = "";
  try {
    const results = await storyCatalog.refetch(nodeId);
    const failure = results.find((result) => result?.error)?.error;
    if (failure) error.value = failure instanceof Error ? failure.message : String(failure);
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
}
async function retryStoryNodes(nodeIds: readonly string[]) {
  const targets = [...new Set(nodeIds)].filter((nodeId) => !retryingStoryNodeIds.value.has(nodeId));
  if (!targets.length) return;
  const retrying = new Set(retryingStoryNodeIds.value);
  for (const nodeId of targets) retrying.add(nodeId);
  retryingStoryNodeIds.value = retrying;
  error.value = "";
  try {
    const results = (await Promise.all(targets.map((nodeId) => storyCatalog.refetch(nodeId)))).flat();
    const failure = results.find((result) => result?.error)?.error;
    if (failure) error.value = failure instanceof Error ? failure.message : String(failure);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    const remaining = new Set(retryingStoryNodeIds.value);
    for (const nodeId of targets) remaining.delete(nodeId);
    retryingStoryNodeIds.value = remaining;
  }
}
async function retryUnavailableStoryNodes() {
  await retryStoryNodes(storyUnavailableNodeIds.value);
}
watch(documentPreviewKey, async (documentKey, _previousDocumentKey, onCleanup) => {
  previewText.value = "";
  previewError.value = "";
  previewLoading.value = Boolean(documentKey);
  if (!documentKey) return;

  const resource = documentResource.value;
  if (!resource) return;
  const controller = new AbortController();
  let active = true;
  onCleanup(() => {
    active = false;
    controller.abort();
  });

  try {
    const response = await fetch(`/api/stories/${encodeURIComponent(resource.story.id)}/content/file?nodeId=${encodeURIComponent(resource.story.ownerNodeId)}&storyPath=${encodeURIComponent(resource.document.storyPath)}`, {
      signal: controller.signal,
    });
    if (!response.ok) throw new Error((await response.json()).error?.message || "Could not read document.");
    const text = await response.text();
    if (active) previewText.value = text;
  } catch (cause) {
    if (active) previewError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (active) previewLoading.value = false;
  }
}, { immediate: true });
watch(() => selectedResource.value?.kind === "story" ? `${selectedResource.value.story.ownerNodeId}:${selectedResource.value.story.id}` : "", () => {
  storyDetailSection.value = "actions";
  storyAutomationEntries.value = [];
  storySessionView.value = "current";
  storyDocumentPage.value = 1;
  storyCurrentSessionPage.value = 1;
  storyHistoryPage.value = 1;
  storyHistoryEntries.value = [];
  storyHistoryLoading.value = false;
  storyHistoryError.value = "";
  storyHistoryRequestRevision += 1;
});
watch(storyDocumentPageCount, (total) => { storyDocumentPage.value = Math.min(storyDocumentPage.value, total); });
watch(storyCurrentSessionPageCount, (total) => { storyCurrentSessionPage.value = Math.min(storyCurrentSessionPage.value, total); });
watch(storyHistoryPageCount, (total) => { storyHistoryPage.value = Math.min(storyHistoryPage.value, total); });
watch([selectableStories, () => props.nodes, () => props.instances], () => {
  const resource = selectedResource.value;
  if (!resource) {
    const restored = resolveSelection(props.selection);
    if (restored) restoreStorySelection(restored);
    else {
      const firstOnlineStory = stories.value.find(storyIsOnline);
      if (firstOnlineStory) selectStory(firstOnlineStory);
    }
    return;
  }
  const refreshed = refreshResource(resource);
  const firstOnlineStory = stories.value.find(storyIsOnline);
  selectedResource.value = refreshed || (firstOnlineStory ? { kind: "story", story: firstOnlineStory } : undefined);
}, { immediate: true });
function agentToolSettingsStateForNode(ownerNode: Node | undefined, readyState: "ready" | "loading"): StorySettingsState {
  if (ownerNode?.status !== "online") return "unavailable";
  return nodeStoryAgentToolCapabilities(nodeAgentCapabilitiesFromPublicNode(ownerNode.capabilities)).policy ? readyState : "unsupported";
}
function storyAgentEntriesStateForNode(ownerNode: Node | undefined, readyState: "ready" | "loading"): StorySettingsState {
  if (!isFeatureEnabled("agentRuns")) return "hidden";
  if (ownerNode?.status !== "online") return "unavailable";
  return controlPlaneAgentCapabilities(ownerNode.capabilities).storyEntryAuthorization ? readyState : "unsupported";
}
function storyContextStateForNode(ownerNode: Node | undefined, readyState: "ready" | "loading"): StorySettingsState {
  const capabilities = nodeStoryContextCapabilities(nodeAgentCapabilitiesFromPublicNode(ownerNode?.capabilities));
  if (!capabilities.settings || (!capabilities.projects && !capabilities.sessionPrompting)) return "hidden";
  if (ownerNode?.status !== "online") return "unavailable";
  return readyState;
}
function resetStoryContextDraft(ownerNode: Node | undefined, readyState: "ready" | "loading") {
  storyContextState.value = storyContextStateForNode(ownerNode, readyState);
  storyContextError.value = "";
  storyContextRevision.value = 0;
  storyContextRevisionLoaded.value = false;
  draftProjectFolderIds.value = [];
  savedProjectFolderIds.value = [];
  draftStoryContextPrompt.value = "";
  savedStoryContextPrompt.value = "";
  storyContextLoadedKey.value = "";
}
function applyStoryContextSettings(settings: StoryContextSettings) {
  storyContextRevision.value = settings.revision;
  storyContextRevisionLoaded.value = true;
  draftProjectFolderIds.value = [...settings.projectFolderIds];
  savedProjectFolderIds.value = [...settings.projectFolderIds];
  draftStoryContextPrompt.value = settings.appendedPrompt;
  savedStoryContextPrompt.value = settings.appendedPrompt;
  storyContextLoadedKey.value = `${draftNodeId.value}\u0000${settings.storyId}`;
  storyContextState.value = "ready";
  storyContextError.value = "";
}
watch([() => storyContextSettingsQuery.isEnabled.value, () => storyContextSettingsQuery.data.value], ([enabled, settings]) => {
  if (!enabled || !settings) return;
  if (storyContextLoadedKey.value === `${draftNodeId.value}\u0000${settings.storyId}` && storyContextDirty.value) return;
  applyStoryContextSettings(settings);
}, { flush: "sync", immediate: true });
watch(() => storyContextSettingsQuery.isFetching.value, (fetching) => {
  if (!storyContextSettingsQuery.isEnabled.value) return;
  if (fetching) {
    storyContextState.value = "loading";
    storyContextError.value = "";
    return;
  }
  const settings = storyContextSettingsQuery.data.value;
  if (!settings) return;
  if (storyContextLoadedKey.value === `${draftNodeId.value}\u0000${settings.storyId}` && storyContextDirty.value) {
    storyContextState.value = "ready";
    storyContextError.value = "";
    return;
  }
  applyStoryContextSettings(settings);
}, { flush: "sync" });
watch(() => storyContextSettingsQuery.error.value, (error) => {
  if (!error || !storyContextSettingsQuery.isEnabled.value) return;
  const code = (error as { code?: unknown }).code;
  storyContextState.value = code === "STORY_CONTEXT_SETTINGS_UNSUPPORTED" ? "unsupported" : "unavailable";
  storyContextError.value = translateApiError(error, t, t("stories.editor.storyContextUnavailable"));
}, { flush: "sync" });
function openCreate() {
  editing.value = false;
  storyEditorError.value = "";
  agentToolSettingsError.value = "";
  storyAgentEntriesError.value = "";
  editorAdvancedOpen.value = false;
  draftTitle.value = "";
  draftDescription.value = "";
  draftMaxVisibleDocuments.value = STORY_DEFAULT_MAX_VISIBLE_DOCUMENTS;
  draftMaxIdleAiSessions.value = STORY_DEFAULT_MAX_IDLE_AI_SESSIONS;
  draftAgentToolPolicy.value = { ...DEFAULT_STORY_AGENT_TOOL_POLICY };
  savedAgentToolPolicy.value = { ...DEFAULT_STORY_AGENT_TOOL_POLICY };
  storyAgentEntryRevision.value = "";
  storyAgentDefinitions.value = [];
  draftStoryAgentEntries.value = [];
  savedStoryAgentEntries.value = [];
  missingStoryAgentIds.value = [];
  storyAgentOrchestrations.value = [];
  const filteredOnlineNode = props.nodes.find((node) => node.status === "online" && nodeIsVisible(props.nodeFilter, node.id));
  draftNodeId.value = filteredOnlineNode?.id || props.nodes.find((node) => node.status === "online")?.id || "";
  resetStoryContextDraft(props.nodes.find((node) => node.id === draftNodeId.value), "ready");
  editorOpen.value = true;
}
// 创建弹窗没有 Story 可以读取，设置以当前选中节点能力和默认策略为初值，保存时再落到新 Story 上。
watch([draftNodeId, editorOpen, editing], () => {
  if (!editorOpen.value || editing.value) return;
  refreshCreateStoryAgentSettings();
});
function refreshCreateStoryAgentSettings() {
  if (editing.value) return;
  const ownerNode = props.nodes.find((node) => node.id === draftNodeId.value);
  agentToolSettingsError.value = "";
  storyAgentEntriesError.value = "";
  storyAgentEntryRevision.value = "";
  storyAgentDefinitions.value = [];
  draftStoryAgentEntries.value = [];
  savedStoryAgentEntries.value = [];
  missingStoryAgentIds.value = [];
  storyAgentOrchestrations.value = [];
  agentToolSettingsState.value = agentToolSettingsStateForNode(ownerNode, "ready");
  storyAgentEntriesState.value = storyAgentEntriesStateForNode(ownerNode, "loading");
  resetStoryContextDraft(ownerNode, "ready");
  if (storyAgentEntriesState.value === "loading" && ownerNode) void loadCreateStoryAgentEntries(ownerNode.id);
}
async function loadCreateStoryAgentEntries(nodeId: string) {
  try {
    const definitionAggregate = await sharedControlPlaneClient.agents.list(nodeId);
    if (editing.value || !editorOpen.value || draftNodeId.value !== nodeId) return;
    storyAgentDefinitions.value = definitionAggregate.agents
      .filter((entry) => entry.nodeId === nodeId)
      .map((entry) => entry.agent);
    storyAgentEntriesState.value = "ready";
  } catch (cause) {
    if (editing.value || !editorOpen.value || draftNodeId.value !== nodeId) return;
    storyAgentEntriesState.value = "unavailable";
    storyAgentEntriesError.value = translateApiError(cause, t, t("stories.editor.entryAgentsUnavailable"));
  }
}
async function openEdit() {
  const story = selectedResource.value?.story;
  if (!story) return;
  editing.value = true;
  storyEditorError.value = "";
  agentToolSettingsError.value = "";
  storyAgentEntriesError.value = "";
  editorAdvancedOpen.value = false;
  draftTitle.value = storyDisplayTitle(story);
  draftDescription.value = story.description || "";
  draftNodeId.value = story.ownerNodeId;
  draftMaxVisibleDocuments.value = storyDocumentListLimit(story);
  draftMaxIdleAiSessions.value = STORY_DEFAULT_MAX_IDLE_AI_SESSIONS;
  draftAgentToolPolicy.value = { ...DEFAULT_STORY_AGENT_TOOL_POLICY };
  savedAgentToolPolicy.value = { ...DEFAULT_STORY_AGENT_TOOL_POLICY };
  storyAgentEntryRevision.value = "";
  storyAgentDefinitions.value = [];
  draftStoryAgentEntries.value = [];
  savedStoryAgentEntries.value = [];
  missingStoryAgentIds.value = [];
  storyAgentOrchestrations.value = [];
  const ownerNode = props.nodes.find((node) => node.id === story.ownerNodeId);
  agentToolSettingsState.value = agentToolSettingsStateForNode(ownerNode, "loading");
  storyAgentEntriesState.value = storyAgentEntriesStateForNode(ownerNode, "loading");
  resetStoryContextDraft(ownerNode, "loading");
  try {
    const settings = await getStoryRetentionSettings(story.id, story.ownerNodeId);
    draftMaxIdleAiSessions.value = settings.maxIdleAiSessions;
    editorOpen.value = true;
  } catch (cause) {
    error.value = translateApiError(cause, t, t("stories.errors.retentionLoadFailed"));
    return;
  }
  if (agentToolSettingsState.value === "loading") {
    try {
      const settings = await sharedControlPlaneClient.stories.agentToolSettings(story.id, story.ownerNodeId);
      draftAgentToolPolicy.value = { ...settings.policy };
      savedAgentToolPolicy.value = { ...settings.policy };
      agentToolSettingsState.value = "ready";
    } catch (cause) {
      agentToolSettingsState.value = "unavailable";
      agentToolSettingsError.value = translateApiError(cause, t, t("stories.editor.agentToolsUnavailable"));
    }
  }
  if (storyAgentEntriesState.value === "loading") {
    try {
      const [entrySet, definitionAggregate, orchestrationAggregate] = await Promise.all([
        sharedControlPlaneClient.agents.storyEntries(story.id, story.ownerNodeId),
        sharedControlPlaneClient.agents.list(story.ownerNodeId),
        controlPlaneAgentCapabilities(nodeById(story.ownerNodeId)?.capabilities).orchestrations
          ? sharedControlPlaneClient.agents.listOrchestrations(story.ownerNodeId)
          : Promise.resolve({ orchestrations: [], unavailableNodeIds: [] }),
      ]);
      storyAgentEntryRevision.value = entrySet.revision;
      storyAgentDefinitions.value = definitionAggregate.agents
        .filter((entry) => entry.nodeId === story.ownerNodeId)
        .map((entry) => entry.agent);
      storyAgentOrchestrations.value = orchestrationAggregate.orchestrations
        .filter((entry) => entry.nodeId === story.ownerNodeId)
        .map((entry) => ({
          id: entry.orchestration.id,
          name: entry.orchestration.name,
          agentIds: entry.orchestration.agentIds,
          isDefault: isDefaultAgentOrchestrationId(entry.orchestration.id),
        }))
        .sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.name.localeCompare(right.name));
      const entries = storyAgentEntriesFrom(entrySet);
      draftStoryAgentEntries.value = entries;
      savedStoryAgentEntries.value = entries;
      missingStoryAgentIds.value = entrySet.entries
        .filter((entry) => entry.status === "missing-reference")
        .map((entry) => entry.agentId);
      storyAgentEntriesState.value = "ready";
    } catch (cause) {
      storyAgentEntriesState.value = "unavailable";
      storyAgentEntriesError.value = translateApiError(cause, t, t("stories.editor.entryAgentsUnavailable"));
    }
  }
}
function toggleStoryAgentEntry(agentId: string, selected: boolean) {
  if (selected) {
    if (draftStoryAgentIds.value.includes(agentId)) return;
    draftStoryAgentEntries.value = [...draftStoryAgentEntries.value, { agentId, orchestrationId: defaultAgentOrchestrationId(agentId) }];
    return;
  }
  draftStoryAgentEntries.value = draftStoryAgentEntries.value.filter((entry) => entry.agentId !== agentId);
}

/** 同一 Agent 绑定了多张编排时才需要在这里消歧；默认编排始终存在。 */
function storyEntryOrchestrationOptions(agentId: string) {
  const candidates = storyAgentOrchestrations.value.filter((orchestration) => orchestration.agentIds.includes(agentId));
  if (candidates.some((orchestration) => orchestration.isDefault)) return candidates;
  return [{ id: defaultAgentOrchestrationId(agentId), name: defaultAgentOrchestrationId(agentId), agentIds: [agentId], isDefault: true }, ...candidates];
}

function draftStoryAgentEntryOrchestrationId(agentId: string) {
  return draftStoryAgentEntries.value.find((entry) => entry.agentId === agentId)?.orchestrationId || defaultAgentOrchestrationId(agentId);
}

function setStoryAgentEntryOrchestration(agentId: string, orchestrationId: string) {
  draftStoryAgentEntries.value = draftStoryAgentEntries.value.map((entry) => (
    entry.agentId === agentId ? { ...entry, orchestrationId } : entry
  ));
}

/** 提交时省略默认编排，只把显式的非默认绑定写进 wire；读取时统一归一为带编排的对。 */
function storyAgentEntryInputs() {
  return draftStoryAgentEntries.value.map((entry) => (
    entry.orchestrationId === defaultAgentOrchestrationId(entry.agentId)
      ? { agentId: entry.agentId }
      : { agentId: entry.agentId, orchestrationId: entry.orchestrationId }
  ));
}

function entryPairsFor(entries: StoryAgentEntryDraft[]) {
  return entries.map((entry) => `${entry.agentId}${"\u001f"}${entry.orchestrationId}`).sort();
}

function storyAgentEntriesFrom(entrySet: StoryAgentEntrySet): StoryAgentEntryDraft[] {
  return entrySet.entries.map((entry) => ({ agentId: entry.agentId, orchestrationId: entry.orchestrationId }));
}
async function beginStoryTitleEdit(story: Story, event?: MouseEvent) {
  if (savingStoryTitle.value || isAssistantStory(story)) return;
  storyTitleEditWidth.value = Math.ceil((event?.currentTarget as HTMLElement | undefined)?.getBoundingClientRect().width || 0);
  editingStoryTitle.value = true;
  storyTitleDraft.value = story.title;
  await nextTick();
  const input = storyTitleInput.value;
  if (input) {
    const inputContentWidth = input.scrollWidth + input.offsetWidth - input.clientWidth;
    storyTitleEditWidth.value = Math.max(storyTitleEditWidth.value, Math.ceil(inputContentWidth));
  }
  storyTitleInput.value?.focus();
  storyTitleInput.value?.select();
}
function cancelStoryTitleEdit() {
  editingStoryTitle.value = false;
  storyTitleDraft.value = "";
  storyTitleEditWidth.value = 0;
}
function handleStoryTitleEditKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    void commitStoryTitleEdit();
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancelStoryTitleEdit();
  }
}
async function commitStoryTitleEdit() {
  const story = selectedResource.value?.kind === "story" ? selectedResource.value.story : undefined;
  if (!story || isAssistantStory(story) || !editingStoryTitle.value || savingStoryTitle.value) return;
  const title = storyTitleDraft.value.trim();
  if (!title || title === story.title) {
    cancelStoryTitleEdit();
    return;
  }
  savingStoryTitle.value = true;
  try {
    const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nodeId: story.ownerNodeId, input: { title } }),
    });
    if (!response.ok) throw new Error((await response.json()).error?.message || t("stories.errors.renameFailed"));
    await load(story.ownerNodeId);
    if (isAssistantStory(story)) await localAssistantQuery.refetch();
    const refreshed = stories.value.find((candidate) => candidate.id === story.id && candidate.ownerNodeId === story.ownerNodeId);
    if (refreshed) selectStory(refreshed);
    cancelStoryTitleEdit();
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t, t("stories.errors.renameFailed")), "error");
    await nextTick();
    storyTitleInput.value?.focus();
  } finally {
    savingStoryTitle.value = false;
  }
}
function canStartSelectedStorySession() {
  const story = selectedResource.value?.story;
  return Boolean(story && !story.archivedAt && storyIsOnline(story) && sessionInstancesForStory(story).length);
}

function startSelectedStorySession() {
  const story = selectedResource.value?.story;
  if (story && canStartSelectedStorySession()) openNewSession(story);
}

function toggleSidebarFromTitlebar() {
  toggleSidebarVisibility();
}

function toggleSidebarFromHandle() {
  if (forcedSidebarOverlayOpen.value) {
    closeStorySidebarOverlay();
    return;
  }
  toggleSidebarCollapsed();
}

function toggleStorySidebarOverlay() {
  forcedSidebarOverlayOpen.value = !forcedSidebarOverlayOpen.value;
}

function closeStorySidebarOverlay() {
  forcedSidebarOverlayOpen.value = false;
  closeSidebarOverlay();
}

defineExpose({
  focusStorySession,
  canStartSelectedStorySession,
  startSelectedStorySession,
  toggleSidebarCollapsed: toggleSidebarFromTitlebar,
  sidebarVisible,
  storySidebarDisplayVisible,
  storySidebarOverlayOpen: forcedSidebarOverlayOpen,
  toggleStorySidebarOverlay,
  closeStorySidebarOverlay,
});

function openNewSession(story: Story) {
  if (!storyIsOnline(story)) return;
  const latest = latestSessionFor(story);
  setStoryExpanded(story, true);
  if (isAssistantStory(story) && localAssistantSnapshot.value) {
    const assistant = localAssistantSnapshot.value.assistant;
    const latestMatchesBinding = latest?.instance.id === assistant.targetInstanceId
      && latest.session.cwdFolderId === assistant.cwdFolderId;
    newSessionInstanceId.value = assistant.targetInstanceId;
    newSessionInitialAgent.value = latestMatchesBinding ? latest.session.agent || "" : "";
    newSessionInitialCwd.value = latestMatchesBinding ? latest.session.cwd || "" : "";
    newSessionInitialCwdFolderId.value = assistant.cwdFolderId;
    newSessionInitialWorktreeSessionId.value = "";
  } else {
    newSessionInstanceId.value = latest?.instance.id || instancesForStory(story)[0]?.id || "";
    newSessionInitialAgent.value = latest?.session.agent || "";
    newSessionInitialCwd.value = latest?.session.cwd || "";
    newSessionInitialCwdFolderId.value = latest?.session.cwdFolderId || "";
    newSessionInitialWorktreeSessionId.value = latest?.session.id || "";
  }
  selectedResource.value = { kind: "new-session", story };
}
function selectCreationInstance(instanceId: string) { newSessionInstanceId.value = instanceId; newSessionInitialAgent.value = ""; newSessionInitialCwd.value = ""; newSessionInitialCwdFolderId.value = ""; newSessionInitialWorktreeSessionId.value = ""; }
function openAssignSession() { assignSessionId.value = availableSessions.value[0] ? `${availableSessions.value[0].instance.id}:${availableSessions.value[0].session.id}` : ""; assignSessionOpen.value = true; }
function openAssignSessionFor(story: Story) { if (!story || story.archivedAt) return; selectStory(story); openAssignSession(); }
function editStoryFromTree(story: Story) { if (!story) return; selectStory(story); void openEdit(); }
function openCreateAction(story?: Story) {
  const target = story || selectedResource.value?.story;
  if (!target || target.archivedAt) return;
  const assistant = isAssistantStory(target) ? localAssistantSnapshot.value?.assistant : undefined;
  editingActionId.value = null;
  actionDraftTitle.value = "";
  actionDraftMode.value = "";
  actionDraftInitialPrompt.value = "";
  actionDraftInitialPreset.value = assistant ? { cwdFolderId: assistant.cwdFolderId } : undefined;
  actionDraftTargetInstanceId.value = assistant?.targetInstanceId || storyInstances.value[0]?.id || "";
  actionCreationSubmitReady.value = false;
  actionEditorRevision.value += 1;
  actionEditorOpen.value = true;
}
function openCreateActionForStory(story: Story) {
  if (!story || story.archivedAt) return;
  selectStory(story);
  openCreateAction(story);
}
async function openCreateAutomation(story?: Story) {
  const target = story || selectedResource.value?.story;
  if (!target || target.archivedAt) return;
  if (story) selectStory(story);
  await nextTick();
  storyAutomationsPanel.value?.openCreate();
}
function openCreateAutomationForStory(story: Story) {
  void openCreateAutomation(story);
}
function handleActionEditorOpenChange(open: boolean) {
  actionEditorOpen.value = open;
}
function openEditAction(action: StoryAction) {
  const story = selectedResource.value?.story;
  if (!story || story.archivedAt) return;
  const assistant = isAssistantStory(story) ? localAssistantSnapshot.value?.assistant : undefined;
  editingActionId.value = action.id;
  actionDraftTitle.value = action.title;
  actionDraftMode.value = action.sessionPreset?.mode || "";
  actionDraftInitialPrompt.value = action.promptTemplate;
  actionDraftInitialPreset.value = assistant
    ? { ...action.sessionPreset, cwdFolderId: assistant.cwdFolderId, gitSelection: undefined, workspaceSelection: undefined }
    : action.sessionPreset;
  actionDraftTargetInstanceId.value = assistant?.targetInstanceId || action.targetInstanceId || storyInstances.value[0]?.id || "";
  actionCreationSubmitReady.value = false;
  actionEditorRevision.value += 1;
  actionEditorOpen.value = true;
}
function submitActionCreation() { actionCreationPanel.value?.submitCreation(); }
async function saveAction(draft: AiSessionCreationPresetDraft) {
  const story = selectedResource.value?.story;
  if (!story || story.archivedAt || actionSaving.value) return;
  const assistant = isAssistantStory(story) ? localAssistantSnapshot.value?.assistant : undefined;
  const title = actionDraftTitle.value.trim();
  const promptTemplate = draft.prompt.trim();
  if (!title || !promptTemplate) { error.value = t("stories.actionEditor.validationRequired"); return; }
  const actions = [...story.actions];
  const targetInstanceId = assistant?.targetInstanceId || draft.instanceId;
  if (!targetInstanceId) { error.value = t("stories.actionEditor.validationTarget"); return; }
  const sessionPreset: StorySessionPreset = {
    ...draft.sessionPreset,
    ...(assistant ? { cwdFolderId: assistant.cwdFolderId, gitSelection: undefined, workspaceSelection: undefined } : {}),
    ...(actionDraftMode.value ? { mode: actionDraftMode.value } : {}),
  } satisfies StorySessionPreset;
  if (editingActionId.value) {
    const index = actions.findIndex((action) => action.id === editingActionId.value);
    if (index < 0) { error.value = t("stories.actionEditor.notFound"); return; }
    actions[index] = { ...actions[index], title, promptTemplate, targetInstanceId, sessionPreset };
  } else {
    actions.push({ id: createBrowserUuid(), title, promptTemplate, targetInstanceId, sessionPreset });
  }
  actionSaving.value = true;
  try {
    const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ nodeId: story.ownerNodeId, input: { actions } }) });
    if (!response.ok) throw new Error((await response.json()).error?.message || t("stories.actionEditor.saveFailed"));
    actionEditorOpen.value = false;
    await load(story.ownerNodeId);
    const refreshed = stories.value.find((item) => item.id === story.id && item.ownerNodeId === story.ownerNodeId);
    if (refreshed) selectStory(refreshed);
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); } finally { actionSaving.value = false; }
}
async function createAutomationWithAction(payload: { action: StoryAction; config: StoryAutomationWithActionInput["automation"] }) {
  const story = selectedResource.value?.story;
  if (!story || actionSaving.value) return;
  const assistant = isAssistantStory(story) ? localAssistantSnapshot.value?.assistant : undefined;
  actionSaving.value = true;
  error.value = "";
  try {
    if (!assistant && !payload.action.targetInstanceId) throw new Error(t("stories.actionEditor.validationTarget"));
    await sharedControlPlaneClient.stories.createAutomationWithAction(story.id, story.ownerNodeId, {
      action: {
        ...payload.action,
        targetInstanceId: assistant?.targetInstanceId || payload.action.targetInstanceId,
        ...(assistant ? { sessionPreset: { ...payload.action.sessionPreset, cwdFolderId: assistant.cwdFolderId, gitSelection: undefined, workspaceSelection: undefined } } : {}),
      },
      automation: payload.config,
    });
    await load(story.ownerNodeId);
    const refreshed = stories.value.find((item) => item.id === story.id && item.ownerNodeId === story.ownerNodeId);
    if (refreshed) selectStory(refreshed);
  } catch (cause) {
    throw cause;
  } finally {
    actionSaving.value = false;
  }
}
function queueCreatedStorySession(story: Story, instanceId: string, sessionId: string, sourceResourceKey: string) {
  pendingCreatedStorySession.value = { story, instanceId, sessionId, sourceResourceKey };
  selectPendingCreatedStorySession();
}
function finishStorySessionCreation(instanceId: string, sessionId: string) {
  const story = selectedResource.value?.story;
  if (story) queueCreatedStorySession(story, instanceId, sessionId, resourceKey(selectedResource.value));
}
function storyActionCreationFinished(story: Story) {
  const sourceResourceKey = resourceKey(selectedResource.value);
  return (instanceId: string, sessionId: string) => queueCreatedStorySession(story, instanceId, sessionId, sourceResourceKey);
}
async function assignExistingSession() { const story = selectedResource.value?.story; const [instanceId, sessionId] = assignSessionId.value.split(":"); if (!story || !instanceId || !sessionId || assigningSession.value) return; assigningSession.value = true; try { const response = await fetch(`/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/story`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ storyId: story.id }) }); if (!response.ok) throw new Error(t("stories.errors.assignFailed")); assignSessionOpen.value = false; await load(story.ownerNodeId); const refreshed = stories.value.find((item) => item.id === story.id && item.ownerNodeId === story.ownerNodeId); if (refreshed) selectStory(refreshed); } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); } finally { assigningSession.value = false; } }
async function saveStory() {
  if (!draftTitle.value.trim() || !draftNodeId.value || saving.value || invalidDocumentLimit.value) return;
  const documentLimit = documentListLimitSupported.value ? { maxVisibleDocuments: parsedDocumentLimit.value } : {};
  const maxIdleAiSessions = Number(draftMaxIdleAiSessions.value);
  saving.value = true;
  storyEditorError.value = "";
  let createdStory: Story | undefined;
  try {
    const existing = editing.value ? selectedResource.value?.story : undefined;
    if (editing.value && !existing) throw new Error(t("stories.errors.saveFailed"));
    let story = existing;
    if (existing) {
      story = await sharedControlPlaneClient.stories.update(existing.id, draftNodeId.value, {
        title: isAssistantStory(existing) ? ASSISTANT_STORY_TITLE : draftTitle.value.trim(),
        description: draftDescription.value.trim() || null,
        ...documentLimit,
        maxIdleAiSessions,
      });
    } else {
      createdStory = await sharedControlPlaneClient.stories.create(draftNodeId.value, {
        title: draftTitle.value.trim(),
        description: draftDescription.value.trim() || undefined,
        ...documentLimit,
        maxIdleAiSessions,
      });
      story = createdStory;
    }
    if (isAssistantStory(story) && localAssistantSnapshot.value) {
      applyLocalAssistantSnapshot({ ...localAssistantSnapshot.value, story });
    }
    if (storyContextVisible.value && storyContextDirty.value) {
      const expectedRevision = storyContextRevisionLoaded.value
        ? storyContextRevision.value
        : (await sharedControlPlaneClient.stories.contextSettings(story.id, story.ownerNodeId)).revision;
      const settings = await sharedControlPlaneClient.stories.updateContextSettings(story.id, story.ownerNodeId, {
        expectedRevision,
        projectFolderIds: [...draftProjectFolderIds.value],
        appendedPrompt: draftStoryContextPrompt.value,
      });
      applyStoryContextSettings(settings);
      queryClient.setQueryData(controlPlaneQueryKeys.storyContextSettings(story.ownerNodeId, story.id), settings);
      showControlPlaneToast(t("stories.editor.storyContextSaved"), "success");
    }
    const agentToolsChanged = agentToolSettingsState.value === "ready"
      && JSON.stringify(draftAgentToolPolicy.value) !== JSON.stringify(savedAgentToolPolicy.value);
    if (agentToolsChanged) {
      const settings = await sharedControlPlaneClient.stories.updateAgentToolSettings(story.id, story.ownerNodeId, draftAgentToolPolicy.value);
      draftAgentToolPolicy.value = { ...settings.policy };
      savedAgentToolPolicy.value = { ...settings.policy };
      showControlPlaneToast(t("stories.editor.agentToolsSaved"), "success");
    }
    const storyAgentEntriesChanged = storyAgentEntriesState.value === "ready"
      && JSON.stringify(entryPairsFor(draftStoryAgentEntries.value)) !== JSON.stringify(entryPairsFor(savedStoryAgentEntries.value));
    if (storyAgentEntriesChanged) {
      if (!existing) {
        const entrySet = await sharedControlPlaneClient.agents.storyEntries(story.id, story.ownerNodeId);
        storyAgentEntryRevision.value = entrySet.revision;
      }
      const entrySet = await sharedControlPlaneClient.agents.updateStoryEntries(story.id, story.ownerNodeId, {
        expectedRevision: storyAgentEntryRevision.value,
        entries: storyAgentEntryInputs(),
      });
      const entries = storyAgentEntriesFrom(entrySet);
      storyAgentEntryRevision.value = entrySet.revision;
      draftStoryAgentEntries.value = entries;
      savedStoryAgentEntries.value = entries;
      missingStoryAgentIds.value = entrySet.entries.filter((entry) => entry.status === "missing-reference").map((entry) => entry.agentId);
      queryClient.setQueryData(controlPlaneQueryKeys.storyAgentEntries(story.ownerNodeId, story.id), entrySet);
      showControlPlaneToast(t("stories.editor.entryAgentsSaved"), "success");
    }
    editorOpen.value = false;
    await load(story.ownerNodeId);
    if (createdStory) await focusStoryInSidebar(createdStory);
    if (isAssistantStory(story)) await localAssistantQuery.refetch();
  } catch (cause) {
    if (!createdStory) {
      storyEditorError.value = translateApiError(cause, t, t("stories.errors.saveFailed"));
    } else {
      // Story 已经创建，保留弹窗并切换为编辑态，重试保存走更新而不是再创建一份。
      const adopted = await adoptCreatedStory(createdStory);
      if (adopted) storyEditorError.value = t("stories.errors.settingsApplyFailed");
      else {
        editorOpen.value = false;
        error.value = translateApiError(cause, t, t("stories.errors.saveFailed"));
      }
    }
  } finally {
    saving.value = false;
  }
}
async function adoptCreatedStory(story: Story) {
  editing.value = true;
  draftNodeId.value = story.ownerNodeId;
  await load(story.ownerNodeId);
  if (!(await focusStoryInSidebar(story))) return false;
  if (storyAgentEntriesState.value !== "ready") return true;
  try {
    const entrySet = await sharedControlPlaneClient.agents.storyEntries(story.id, story.ownerNodeId);
    storyAgentEntryRevision.value = entrySet.revision;
    savedStoryAgentEntries.value = storyAgentEntriesFrom(entrySet);
    draftStoryAgentEntries.value = [...savedStoryAgentEntries.value];
    missingStoryAgentIds.value = entrySet.entries.filter((entry) => entry.status === "missing-reference").map((entry) => entry.agentId);
  } catch {
    return false;
  }
  return true;
}
async function toggleArchive(story: Story = selectedResource.value?.story) { if (!story || isAssistantStory(story)) return; const action = story.archivedAt ? "restore" : "archive"; const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nodeId: story.ownerNodeId }) }); if (!response.ok) { error.value = t("stories.errors.updateFailed"); return; } await load(story.ownerNodeId); const refreshed = stories.value.find((item) => item.id === story.id && item.ownerNodeId === story.ownerNodeId); if (refreshed) selectStory(refreshed); }
function downloadUrl(story: Story, storyPath: string) { return `/api/stories/${encodeURIComponent(story.id)}/content/file?nodeId=${encodeURIComponent(story.ownerNodeId)}&storyPath=${encodeURIComponent(storyPath)}`; }
function downloadDocument(story: Story, storyPath: string) { const anchor = document.createElement("a"); anchor.href = downloadUrl(story, storyPath); anchor.download = storyPath.split("/").pop() || storyPath; anchor.click(); }
async function deleteStory(story: Story) {
  if (isAssistantStory(story)) return;
  if (!story || !window.confirm(t("stories.confirm.deleteStory", { title: story.title }))) return;
  try {
    const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}?nodeId=${encodeURIComponent(story.ownerNodeId)}`, { method: "DELETE" });
    if (!response.ok) {
      const payload = await response.json().catch(() => undefined) as { error?: unknown } | undefined;
      throw payload?.error || new Error(t("stories.errors.deleteFailed"));
    }
    await load(story.ownerNodeId);
    const resource = selectedResource.value;
    if (resource && resource.story.id === story.id && resource.story.ownerNodeId === story.ownerNodeId) selectedResource.value = undefined;
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t, t("stories.errors.deleteFailed")), "error");
  }
}
function openDocumentRename(story: Story, document: Story["documents"][number]) {
  documentRenameTarget.value = { storyId: story.id, nodeId: story.ownerNodeId, document };
}
async function deleteDocument(story: Story, storyPath: string) { if (!window.confirm(t("stories.confirm.deleteDocument"))) return; const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}/documents/${encodeURIComponent(storyPath)}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ nodeId: story.ownerNodeId }) }); if (!response.ok) { error.value = t("stories.errors.deleteDocumentFailed"); return; } await load(story.ownerNodeId); const refreshed = stories.value.find((item) => item.id === story.id && item.ownerNodeId === story.ownerNodeId); if (refreshed) selectStory(refreshed); }
onBeforeUnmount(() => {
  storyOverviewExit?.finish();
  cancelStoryPointerDrag();
  storyDetailHeadResizeObserver?.disconnect();
  storyDetailHeadResizeObserver = undefined;
});
</script>

<style scoped>
.story-decisions-unsupported { display:flex; min-height:38px; align-items:center; color:var(--text-muted); font-size:12px; padding:11px 12px; }
.story-view { --story-view-padding-block:12px; display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden; background:var(--workspace-bg); padding:var(--story-view-padding-block) 0; color:var(--text); }
.story-content-header h2 { margin:0; color:var(--text-strong); font-size:18px; font-weight:500; }
.story-title-name-field { display:grid; flex:0 1 auto; width:max-content; min-width:0; max-width:100%; vertical-align:top; }
.story-title-name-button,.story-title-name-input { box-sizing:border-box; grid-area:1 / 1; min-width:0; margin:0; font:inherit; font-size:inherit; font-weight:inherit; letter-spacing:0; line-height:1.3; white-space:nowrap; }
.story-title-name-field.editing { width:min(var(--story-title-edit-width,720px),100%); }
.story-title-name-button { display:block; width:fit-content; max-width:100%; border:0; padding:0; overflow:visible; background:transparent; color:inherit; cursor:text; text-align:left; }
.story-title-name-button-label { display:block; box-sizing:border-box; max-width:100%; overflow:hidden; border:1px solid transparent; border-radius:7px; color:inherit; font:inherit; padding:2px 6px 3px; text-overflow:ellipsis; }
.story-title-name-static { cursor:default; }
.story-title-name-button:hover .story-title-name-button-label,.story-title-name-button:focus-visible .story-title-name-button-label { border-color:var(--line); background:var(--surface-hover); box-shadow:inset 0 1px 0 var(--workspace-grid); }
.story-title-name-button:focus-visible { outline:none; }
.story-title-name-input { width:100%; border:1px solid var(--brand-accent); border-radius:7px; background:var(--surface-inset); color:inherit; padding:2px 6px 3px; outline:none; box-shadow:0 0 0 3px var(--brand-accent-soft),inset 0 1px 0 var(--workspace-grid); }
.story-title-name-input:disabled { cursor:progress; opacity:.72; }
.story-description,.story-content-header small { color:var(--text-muted); font-size:12px; }
.story-description { max-width:720px; margin:8px 0 0; line-height:1.5; }
.story-workspace { position:relative; display:grid; grid-template-columns:var(--story-sidebar-layout-width) 2px minmax(0,1fr); gap:0; flex:1 1 auto; min-height:0; margin-top:0; overflow:hidden; transition:none; }
.story-workspace-animating { transition:grid-template-columns 180ms cubic-bezier(.2,0,0,1); }
.story-sidebar { display:grid; min-width:0; min-height:0; grid-template-rows:auto minmax(0,1fr); }
.story-sidebar-actions { display:flex; align-items:center; gap:6px; padding:0 10px 5px; }
.story-new-button { flex:1 1 auto; min-width:0; }
.story-view-mode-button { flex:0 0 32px; width:32px; height:32px; color:var(--text-muted); }
.story-view-mode-button:hover { color:var(--text-strong); }
:global(.story-list-options-menu) { display:grid; width:176px; gap:2px; border:1px solid var(--line-strong); border-radius:8px; background:var(--surface-inset); box-shadow:var(--shadow-popover); padding:5px; }
:global(.story-list-options-label) { color:var(--text-muted); font-size:11px; font-weight:500; line-height:1; padding:7px 8px 5px; }
:global(.story-list-options-separator) { margin:4px; background:var(--line); }
:global(.story-list-options-item) { display:flex; align-items:center; width:100%; min-height:30px; border:0; border-radius:6px; background:transparent; color:var(--control-plane-menu-text); cursor:pointer; font-size:12px; font-weight:400; padding:0 8px 0 28px; text-align:left; }
:global(.story-list-options-item:hover),:global(.story-list-options-item:focus-visible),:global(.story-list-options-item[data-highlighted]) { background:var(--surface-hover); color:var(--control-plane-menu-hover-text); outline:none; }
:global(.story-list-options-item .absolute) { left:8px; width:12px; height:12px; }
:global(.story-list-options-item .absolute svg) { width:9px; height:9px; }
.story-sidebar-list { position:relative; display:grid; min-width:0; min-height:0; overflow:hidden; }
.story-sidebar-scroll { width:100%; height:100%; min-width:0; min-height:0; }
.story-sidebar-scroll-inner { min-width:0; padding:0 10px 12px; }
.story-sidebar-scroll :deep([data-task-handoff-scroll-viewport] > div) { width:100%; min-width:0 !important; }
.story-node-load { display:flex; align-items:center; justify-content:center; gap:7px; padding:12px 10px 2px; color:var(--text-muted); font-size:12px; }
.story-node-load[data-state="warning"] { color:var(--status-warning); }
.story-node-load-retry { box-sizing:border-box; width:100%; border:0; background:transparent; cursor:pointer; font-family:inherit; line-height:1.3; }
.story-node-load-retry:hover { color:color-mix(in srgb,var(--status-warning) 82%,var(--text-strong)); }
.story-node-load-retry:focus-visible { border-radius:6px; outline:2px solid var(--focus-ring); outline-offset:-2px; }
.story-node-load-retry:disabled { cursor:progress; opacity:.78; }
.story-node-load-retry > svg { flex:0 0 auto; }
.story-node-load-action { flex:0 0 auto; white-space:nowrap; text-decoration:underline; text-underline-offset:2px; }
.story-loading-spin { color:var(--text-muted); animation:story-loading-spin 0.9s linear infinite; }
@keyframes story-loading-spin { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .story-loading-spin { animation:none; } }
.story-sidebar-resize-handle { position:relative; z-index:20; align-self:stretch; width:2px; min-width:2px; height:100%; margin-inline-end:12px; border:0; background:transparent; cursor:col-resize; padding:0; touch-action:none; }
.story-sidebar-resize-handle::after { display:block; width:2px; height:100%; margin:0 auto; background:linear-gradient(to bottom,transparent 0,var(--line) 120px,var(--line) calc(100% - 120px),transparent 100%); content:""; opacity:.45; transition:opacity 120ms ease; }
.story-sidebar-resize-handle::before { position:absolute; inset-block:0; left:0; z-index:1; width:2px; background:linear-gradient(to bottom,transparent 0,color-mix(in srgb,var(--line-strong) 82%,var(--brand-accent)) 120px,color-mix(in srgb,var(--line-strong) 82%,var(--brand-accent)) calc(100% - 120px),transparent 100%); content:""; opacity:0; pointer-events:none; transition:opacity 160ms ease; }
.story-sidebar-resize-handle:hover::before,.story-sidebar-resize-handle:focus-visible::before,.story-workspace[data-resizing="true"] .story-sidebar-resize-handle::before { opacity:.9; }
.story-sidebar-resize-handle:focus-visible { outline:2px solid var(--focus-ring); outline-offset:-3px; }
.story-workspace[data-resizing="true"] { user-select:none; cursor:col-resize; }
.story-workspace[data-resizing="true"] { transition:none; }
.story-workspace.story-workspace-collapsed { grid-template-columns:var(--story-sidebar-layout-width) 0px minmax(0,1fr); overflow:visible; }
.story-workspace.story-workspace-collapsed .story-sidebar { position:absolute; z-index:30; inset:calc(-1 * var(--story-view-padding-block)) auto calc(-1 * var(--story-view-padding-block)) 0; width:min(var(--story-sidebar-width),100%); border-right:1px solid var(--line); background:var(--workspace-bg); box-shadow:12px 0 32px rgb(0 0 0 / 20%); opacity:0; pointer-events:none; transform:translateX(-4px); visibility:hidden; padding-top:var(--story-view-padding-block); transition:opacity 140ms ease,transform 180ms cubic-bezier(.2,0,0,1),visibility 0s linear 180ms; }
.story-workspace.story-workspace-collapsed.story-workspace-overlay-open .story-sidebar { opacity:1; pointer-events:auto; transform:translateX(0); visibility:visible; transition-delay:0s; }
.story-workspace.story-workspace-collapsed .story-sidebar-resize-handle { position:absolute; z-index:31; inset:calc(-1 * var(--story-view-padding-block)) auto calc(-1 * var(--story-view-padding-block)) 0; width:11px; min-width:11px; height:auto; margin:0; }
.story-workspace.story-workspace-collapsed .story-sidebar-resize-handle::after { position:absolute; top:50%; bottom:auto; left:4px; width:3px; height:44px; margin:0; border-radius:999px; background:var(--line-strong); box-shadow:none; opacity:0; transform:translateY(-50%); }
.story-workspace.story-workspace-collapsed .story-sidebar-resize-handle::before { display:none; }
.story-workspace.story-workspace-collapsed .story-sidebar-resize-handle:hover::after,.story-workspace.story-workspace-collapsed .story-sidebar-resize-handle:focus-visible::after,.story-workspace.story-workspace-collapsed[data-resizing="true"] .story-sidebar-resize-handle::after { background:color-mix(in srgb,var(--line-strong) 72%,var(--brand-accent)); box-shadow:0 0 0 1px color-mix(in srgb,var(--line-strong) 42%,transparent); opacity:.8; }
.story-content { grid-column:3; }
.story-tree { contain:paint; }
.story-tree + .story-tree { margin-top:2px; }
.story-tree-manual { cursor:grab; touch-action:pan-y; -webkit-touch-callout:none; }
.story-tree-manual:active { cursor:grabbing; }
.story-tree-dragging { opacity:.46; }
.story-tree[data-drop-position="before"] { box-shadow:inset 0 2px 0 var(--brand-accent); }
.story-tree[data-drop-position="after"] { box-shadow:inset 0 -2px 0 var(--brand-accent); }
:global(.story-pointer-overlay) { position:fixed; top:0; left:0; z-index:1000; display:flex; align-items:center; gap:8px; overflow:hidden; border:1px solid var(--line-strong); border-radius:6px; background:var(--surface-raised); box-shadow:var(--shadow-popover); color:var(--text-strong); font-size:13px; font-weight:500; padding:0 10px; pointer-events:none; user-select:none; will-change:transform; }
:global(.story-pointer-overlay span) { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
:global(body.story-pointer-dragging),:global(body.story-pointer-dragging *) { cursor:grabbing !important; user-select:none !important; }
:global(body.story-pointer-dragging iframe),:global(body.story-pointer-dragging webview) { pointer-events:none; }
.story-tree-children { display:grid; gap:2px; margin:2px 0 4px 16px; padding-left:8px; border-left:1px solid var(--line); }
.story-tree-collapse { display:grid; grid-template-rows:1fr; opacity:1; transition:grid-template-rows 180ms ease,opacity 140ms ease; }
.story-tree-collapse-inner { min-height:0; overflow:hidden; }
.story-tree-collapse-enter-from,.story-tree-collapse-leave-to { grid-template-rows:0fr; opacity:0; }
.story-tree-story-row { position:sticky; z-index:2; top:0; --story-tree-row-bg:var(--workspace-bg); background:var(--workspace-bg); }
.story-tree-sticky-active .story-tree-story-row::after { position:absolute; z-index:1; top:100%; right:0; left:0; height:14px; background:linear-gradient(180deg,var(--workspace-bg),rgb(from var(--workspace-bg) r g b / 0)); content:""; pointer-events:none; }
.story-tree-disclosure-spacer { position:absolute; top:50%; left:4px; width:24px; height:24px; transform:translateY(-50%); }
.story-tree-assistant-unavailable { cursor:default; opacity:.68; }
.story-tree-assistant .story-assistant-glyph { color:var(--th-assistant-accent); }
.story-assistant-state { flex:0 0 auto; margin-left:auto; color:var(--status-warning,var(--brand-accent)); font-size:12px; }
.story-tree-story-row:hover,.story-tree-story-row:focus-within { --story-tree-row-bg:var(--sidebar-row-hover-bg,var(--surface-active)); }
.story-tree-story-row:has(.story-tree-story.active) { --story-tree-row-bg:var(--sidebar-row-selected-bg,var(--surface-active)); }
.story-tree-story-row .story-tree-story { background:var(--story-tree-row-bg); }
.story-tree-item { position:relative; display:flex; align-items:center; width:100%; min-width:0; gap:8px; border:0; border-radius:calc(var(--radius) - 4px); background:transparent; color:inherit; cursor:pointer; padding:8px; text-align:left; }
.story-tree-story { padding-right:36px; padding-left:32px; padding-block:10px; }
.story-tree-icon { position:relative; display:grid; width:16px; height:16px; flex:0 0 16px; place-items:center; }
.story-assistant-glyph { display:block; width:16px; height:16px; flex:none; background:currentColor; mask:url("../../../assets/th-assistant-16.svg") center / contain no-repeat; }
.story-tree-icon[data-attention]::after { position:absolute; top:-2px; right:-3px; width:8px; height:8px; border:1px solid var(--story-tree-row-bg); border-radius:50%; background:var(--story-attention-color,var(--status-info)); content:""; }
.story-tree-icon[data-attention="running"]::after { border:1.5px solid var(--status-info); background:var(--story-tree-row-bg); box-shadow:0 0 0 1px var(--story-tree-row-bg); }
.story-tree-icon[data-attention="failed"] { --story-attention-color:var(--status-danger); }
.story-tree-icon[data-attention="approval"] { --story-attention-color:var(--status-warning); }
.story-tree-archived { --story-tree-archived-foreground:color-mix(in srgb,var(--text-muted) 72%,transparent); }
.story-tree-archived .story-tree-item,.story-tree-archived .story-tree-disclosure-button,.story-tree-archived .story-tree-empty { color:var(--story-tree-archived-foreground); }
.story-tree-archived .story-tree-story { padding-right:8px; }
.story-tree-archived .story-tree-item svg { opacity:.72; }
.story-tree-unavailable .story-tree-item,.story-tree-unavailable .story-tree-disclosure-button,.story-tree-item-unavailable,.story-resource-item-unavailable { color:var(--text-muted); opacity:.5; }
.story-tree-item:disabled,.story-tree-item-unavailable,.story-resource-item-unavailable { cursor:not-allowed; }
.story-tree-item:disabled:hover,.story-tree-item.story-tree-item-unavailable:hover,.story-resource-item.story-resource-item-unavailable:hover { background:transparent; }
.story-tree-item:hover { background:var(--sidebar-row-hover-bg,var(--surface-active)); }
.story-tree-item.active,.story-tree-item.active:hover { background:var(--sidebar-row-selected-bg,var(--surface-active)); }
.story-tree-disclosure-button { position:absolute; z-index:1; top:50%; left:4px; display:grid; width:24px; height:24px; place-items:center; border:0; border-radius:4px; background:transparent; color:var(--text-muted); cursor:pointer; padding:0; transform:translateY(-50%); }
.story-tree-disclosure-button:hover,.story-tree-disclosure-button:focus-visible { background:var(--surface-active); color:var(--text-strong); outline:none; }
.story-tree-disclosure { flex:0 0 auto; transition:transform 120ms ease; }
.story-tree-disclosure.expanded { transform:rotate(90deg); }
@media (prefers-reduced-motion: reduce) { .story-tree-collapse,.story-tree-disclosure { transition:none; } }
.story-session-status,.story-session-icon { position:relative; display:grid; width:14px; height:14px; flex:0 0 auto; place-items:center; overflow:visible; }
.story-session-icon-status { position:absolute; top:-2px; right:-5px; }
.story-session-tree-row { padding-left:calc(8px + var(--story-session-tree-indent, 0px)); }
.story-session-resource-row { padding-left:calc(12px + var(--story-session-tree-indent, 0px)); }
.story-session-leading { position:relative; display:grid; width:14px; height:14px; flex:0 0 14px; place-items:center; }
.story-session-semantic,.story-session-disclosure { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); transition:opacity 100ms ease; }
.story-session-semantic { display:grid; place-items:center; }
.story-session-disclosure { z-index:1; display:grid; width:20px; height:20px; place-items:center; border:0; border-radius:4px; background:transparent; color:var(--text-muted); cursor:pointer; padding:0; opacity:0; }
.story-session-chevron { display:block; transform-origin:center; transition:transform 180ms ease; }
.story-session-chevron.expanded { transform:rotate(90deg); }
.story-session-disclosure:hover,.story-session-disclosure:focus-visible { color:var(--text-strong); }
.story-session-disclosure:focus-visible { opacity:1; }
.story-session-tree-row:hover .story-session-disclosure,.story-session-tree-row:focus-within .story-session-disclosure,
.story-session-resource-row:hover .story-session-disclosure,.story-session-resource-row:focus-within .story-session-disclosure { opacity:1; }
.story-session-tree-row:hover .story-session-leading:has(.story-session-disclosure) .story-session-semantic,
.story-session-tree-row:focus-within .story-session-leading:has(.story-session-disclosure) .story-session-semantic,
.story-session-resource-row:hover .story-session-leading:has(.story-session-disclosure) .story-session-semantic,
.story-session-resource-row:focus-within .story-session-leading:has(.story-session-disclosure) .story-session-semantic { opacity:0; }
.story-session-resource-disclosure { width:28px; height:28px; }
.story-session-tree-list { display:grid; gap:2px; min-width:0; }
.story-session-tree-item-shell { min-width:0; max-height:1000px; overflow:hidden; }
.story-agent-run-member-row { padding-left:calc(8px + var(--story-session-tree-indent, 0px)); color:var(--text-muted); cursor:default; }
.story-agent-run-member-row .story-session-leading { color:var(--text-muted); }
.story-agent-run-member-row .story-tree-item-copy strong { font-weight:400; }
.story-session-resource-list { display:contents; }
.story-session-resource-row { max-height:72px; overflow:hidden; }
.story-session-tree-enter-active,.story-session-tree-leave-active { transition:max-height 180ms ease,opacity 140ms ease,transform 180ms ease,padding-block 180ms ease; }
.story-session-tree-enter-from,.story-session-tree-leave-to { max-height:0; padding-block:0; opacity:0; transform:translateY(-4px); }
.story-session-tree-leave-active { pointer-events:none; }
.story-session-tree-move { transition:transform 180ms ease; }
@media (hover:none) {
  .story-session-leading:has(.story-session-disclosure) .story-session-semantic { opacity:0; }
  .story-session-disclosure { opacity:1; }
}
@media (prefers-reduced-motion: reduce) {
  .story-session-chevron,.story-session-tree-enter-active,.story-session-tree-leave-active,.story-session-tree-move,.story-workspace-animating,.story-workspace-collapsed .story-sidebar { transition:none; }
}
.story-tree-item > .story-tree-item-copy { display:flex; align-items:center; min-width:0; flex:1; overflow:hidden; }
.story-tree-item > .story-tree-item-copy strong { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; line-height:1.3; }
.story-tree-item > .story-tree-item-copy.story-tree-item-detail { display:grid; gap:2px; line-height:1.5; overflow:visible; }
.story-tree-item > .story-tree-item-copy.story-tree-item-detail strong,
.story-tree-item > .story-tree-item-copy.story-tree-item-detail small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; line-height:1.5; }
.story-tree-item strong { font-size:13px; font-weight:500; }
.story-tree-item:not(.story-tree-story):not(.story-new-button):not(.story-tree-item-detailed) > .story-tree-item-copy strong { font-weight:400; }
.story-tree-item small,.story-tree-empty { color:var(--text-muted); font-size:12px; }
.story-tree-item:not(.story-tree-story):not(.story-new-button) { height:32px; padding-block:6px; }
.story-tree-item.story-tree-item-detailed:not(.story-tree-story):not(.story-new-button) { height:auto; padding-block:8px; }
.story-tree-more-documents { width:max-content; min-height:32px; border:0; background:transparent; color:var(--brand-accent); cursor:pointer; font-size:12px; font-weight:400; padding:6px 8px; text-align:left; }
.story-tree-more-documents:hover { text-decoration:underline; }
.story-tree-more-documents:focus-visible { border-radius:4px; outline:2px solid var(--focus-ring); outline-offset:-2px; }
.story-decision-tree-item > svg { color:var(--status-warning,var(--brand-accent)); }
.story-decision-tree-item > .story-tree-item-copy strong { font-weight:500; }
.story-tree-item-hint { position:absolute; top:50%; right:8px; z-index:1; max-width:64%; overflow:hidden; padding-left:18px; color:var(--text-muted); font-size:12px; white-space:nowrap; text-overflow:ellipsis; pointer-events:none; opacity:0; transform:translateY(-50%); background:linear-gradient(90deg, transparent, var(--surface-active) 18px); transition:opacity 140ms ease; }
.story-tree-item:hover > .story-tree-item-hint { background:linear-gradient(90deg,transparent,var(--sidebar-row-hover-bg,var(--surface-active)) 18px); opacity:1; }
.story-tree-item.active > .story-tree-item-hint { background:linear-gradient(90deg,transparent,var(--sidebar-row-selected-bg,var(--surface-active)) 18px); }
.story-tree-story > .story-tree-node-name { opacity:1; background:linear-gradient(90deg,transparent,var(--story-tree-row-bg) 18px); }
.story-tree-story-row:hover .story-tree-node-name,.story-tree-story-row:focus-within .story-tree-node-name { opacity:0; }
.story-tree-archived .story-tree-node-name { color:var(--story-tree-archived-foreground); }
.story-tree-item-unread > .story-tree-item-hint { right:18px; padding-right:6px; }
.story-tree-add { display:grid; grid:1fr/1fr; width:18px; height:18px; place-items:center; border:0; border-radius:4px; background:transparent; color:var(--text-muted); cursor:pointer; padding:0; }
.story-tree-story-add { position:absolute; z-index:2; isolation:isolate; top:50%; right:6px; width:24px; height:24px; background:var(--story-tree-row-bg); transform:translateY(-50%); opacity:0; pointer-events:none; transition:opacity 120ms ease; }
.story-tree-story-add::before { position:absolute; z-index:-1; inset:0 100% 0 -18px; background:linear-gradient(90deg,transparent,var(--story-tree-row-bg)); pointer-events:none; content:""; }
.story-tree-story-row:hover .story-tree-story-add,.story-tree-story-row:focus-within .story-tree-story-add { opacity:1; pointer-events:auto; }
.story-tree-add:hover,.story-tree-add:focus-visible { background:var(--surface-active); color:var(--text-strong); outline:none; }
.story-tree-add:disabled { cursor:default; }
.story-tree-story-add:disabled { opacity:0; pointer-events:none; }
.story-tree-story-row:hover .story-tree-story-add:disabled,.story-tree-story-row:focus-within .story-tree-story-add:disabled { opacity:1; color:color-mix(in srgb,var(--text-muted) 40%,var(--story-tree-row-bg)); }
.story-tree-empty { padding:8px; }
.story-content { position:relative; display:flex; min-width:0; min-height:0; flex-direction:column; overflow:hidden; padding:0 20px; isolation:isolate; }
.story-content.story-content-compact { padding:0 6px 0 10px; }
.story-content.story-session-pane { padding:0; }
.story-content.story-session-pane > .story-session-creator { padding:0 5px 0 0; background:transparent; }
.story-content.story-session-pane > .story-session-creator.session-ai-panel { --session-ai-scrollbar-outset:9px; }
.story-content.story-session-pane > .story-session-creator.session-ai-panel:has(.session-ai-new-detail) { padding-right:0; }
.story-content.story-session-pane > .story-session-creator.session-ai-panel :deep(.session-ai-detail:not(.session-ai-new-detail)) { --session-ai-detail-left-inset:8px; padding-left:8px; }
.story-content.story-content-compact.story-session-pane > .story-session-creator.session-ai-panel :deep(.session-ai-detail:not(.session-ai-new-detail)) { --session-ai-detail-left-inset:calc(1px + var(--session-ai-scrollbar-outset, 0px)); padding-left:var(--session-ai-detail-left-inset); }
.story-overview-pane { position:absolute; z-index:1; inset:0; display:flex; flex-direction:column; padding:0 20px; background:var(--workspace-bg); }
.story-content.story-content-compact .story-overview-pane { padding:0 6px 0 10px; }
.story-detail-scroll { flex:1; min-height:0; margin-right:-16px; }
.story-detail-scroll :deep([data-task-handoff-scroll-viewport]) { width:calc(100% - 16px); }
.story-detail-scroll :deep([data-task-handoff-scroll-viewport] > div) { width:100%; min-width:0 !important; }
.story-detail-scroll-inner { --story-detail-head-height:140px; container:story-detail / inline-size; display:grid; gap:12px; width:min(100%,1080px); min-width:0; margin:0 auto; padding:0 0 32px; }
.story-detail-head { position:sticky; top:0; z-index:3; display:grid; gap:12px; min-width:0; background:var(--workspace-bg); }
.story-content-header { display:flex; align-items:center; justify-content:space-between; gap:12px; border-bottom:1px solid var(--line); padding:0 0 12px; flex:0 0 auto; }
.story-content-header > div:first-child:not(.story-content-title) { display:grid; min-width:0; gap:3px; }
.story-content-header .story-content-title { display:flex; flex:1 1 auto; align-items:baseline; gap:10px; min-width:0; }
.story-content-title h2 { min-width:0; }
.story-content-title small { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.story-content-title .story-assistant-workspace-notice { color:var(--status-warning,var(--brand-accent)); }
.story-content-state { display:grid; flex:1; place-items:center; color:var(--text-muted); font-size:13px; padding:24px; }
.story-document-preview { flex:1; min-height:0; color:var(--text); font-size:13px; line-height:1.6; }
.story-document-preview :deep([data-task-handoff-scroll-viewport] > div) { width:100%; min-width:0 !important; }
.story-document-preview-content { min-width:0; padding:16px 0 32px; }
.story-document-text { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; }
.story-content-download { display:inline-flex; align-items:center; gap:6px; color:var(--text-muted); font-size:12px; text-decoration:none; }
.story-content-download:hover { color:var(--text-strong); }
.story-content-actions { display:flex; align-items:center; gap:8px; flex:0 0 auto; }
:global(.story-detail-action-menu-item.danger) { color:var(--status-danger); }
:global(.story-detail-action-menu-item.danger:hover),:global(.story-detail-action-menu-item.danger:focus-visible),:global(.story-detail-action-menu-item.danger[data-highlighted]) { background:var(--status-danger-bg); color:var(--status-danger); }
.story-session-creator { flex:1; min-height:0; }
.story-detail-header-tabs { flex:0 1 auto; margin-left:auto; min-width:0; }
.story-detail-tabs { display:inline-flex; align-items:center; width:fit-content; max-width:100%; height:32px; min-height:32px; border:1px solid var(--line); border-radius:7px; background:var(--surface-inset); padding:2px; }
.story-detail-tabs :deep(button) { min-width:0; height:26px; min-height:26px; border-radius:5px; color:var(--text-muted); font-size:12px; font-weight:500; padding:0 10px; }
.story-detail-tabs :deep(button:not([data-state="active"]):hover),.story-session-tabs :deep(button:not([data-state="active"]):hover) { background:var(--surface-hover); color:var(--text-strong); }
.story-detail-tabs :deep(button[data-state="active"]),.story-session-tabs :deep(button[data-state="active"]) { background:var(--surface-active); color:var(--text-strong); box-shadow:none; }
.story-detail-tab-count { margin-right:4px; color:inherit; font-weight:500; }
.story-directory { scroll-margin-top:calc(var(--story-detail-head-height) + 12px); }
.story-directory { overflow:hidden; border:1px solid var(--line); border-radius:8px; background:var(--surface-raised); }
.story-directory-header { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:38px; border-bottom:1px solid var(--line); padding:0 12px; }
.story-directory-heading { display:flex; align-items:baseline; gap:7px; min-width:0; }
.story-directory-heading h3 { margin:0; color:var(--text-strong); font-size:13px; font-weight:500; }
.story-directory-heading span { color:var(--text-muted); font-size:12px; }
.story-session-tabs { width:auto; height:28px; min-height:28px; border:1px solid var(--line); border-radius:6px; background:var(--surface-inset); padding:2px; }
.story-session-tabs :deep(button) { height:22px; min-height:22px; border-radius:4px; color:var(--text-muted); font-size:12px; font-weight:400; padding:0 8px; }
.story-pagination { display:flex; align-items:center; justify-content:flex-end; gap:10px; min-height:36px; border-top:1px solid var(--line); color:var(--text-muted); font-size:12px; padding:3px 8px 3px 12px; }
.story-pagination > div { display:flex; align-items:center; gap:2px; }
.story-resource-item { display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:10px; width:100%; min-width:0; border:0; background:transparent; color:inherit; cursor:pointer; padding:10px 12px; text-align:left; }
.story-resource-item + .story-resource-item { border-top:1px solid var(--line); }
.story-resource-item:hover, .story-resource-item.active { background:var(--surface-active); }
.story-resource-item-static, .story-resource-item-static:hover { cursor:default; background:var(--surface-raised); }
.story-resource-state { display:flex; align-items:center; gap:8px; min-height:64px; color:var(--text-muted); font-size:12px; padding:12px; }
.story-resource-state.story-error { color:var(--status-danger); }
.story-resource-icon { display:grid; flex:0 0 auto; width:28px; height:28px; place-items:center; color:var(--text-muted); }
.story-resource-session-icon { position:relative; }
.story-resource-session-status { position:absolute; top:2px; right:2px; }
.story-resource-copy { display:grid; gap:3px; min-width:0; }
.story-resource-copy strong { color:var(--text-strong); font-size:13px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.story-resource-copy small { color:var(--text-muted); font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.story-action-item { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:10px; background:transparent; }
.story-action-item + .story-action-item { border-top:1px solid var(--line); }
.story-action-item:hover { background:var(--surface-active); }
.story-action-run { display:flex; align-items:center; gap:10px; min-width:0; border:0; background:transparent; color:inherit; cursor:pointer; padding:10px 0 10px 12px; text-align:left; }
.story-action-run:disabled { cursor:default; }
.story-action-icon { display:flex; flex:0 0 auto; align-items:center; justify-content:center; width:28px; height:28px; color:var(--text-muted); }
.story-action-copy { display:grid; gap:3px; min-width:0; }
.story-action-copy strong { color:var(--text-strong); font-size:13px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.story-action-copy small, .story-action-meta { color:var(--text-muted); font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.story-action-meta { display:block; }
.story-action-controls { display:flex; align-items:center; gap:6px; margin-right:12px; }
.story-action-automation-count,.story-action-edit { display:flex; flex:0 0 auto; align-items:center; justify-content:center; height:32px; border:1px solid var(--line); border-radius:7px; background:var(--surface-raised); color:var(--text-muted); cursor:pointer; padding:0; }
.story-action-automation-count { min-width:38px; gap:5px; font-size:12px; padding:0 8px; }
.story-action-edit { width:32px; }
.story-action-automation-count:hover,.story-action-automation-count:focus-visible,
.story-action-edit:hover,.story-action-edit:focus-visible { background:var(--surface-active); color:var(--text-strong); outline:none; }
.story-action-edit:disabled { cursor:default; opacity:.5; }
:global(.story-action-automation-popover) { display:grid; width:min(320px,var(--reka-popover-content-available-width)); max-height:min(360px,var(--reka-popover-content-available-height)); grid-template-rows:auto minmax(0,1fr); overflow:hidden; padding:0; }
:global(.story-action-automation-popover-head) { display:flex; align-items:center; justify-content:space-between; gap:8px; border-bottom:1px solid var(--line); padding:7px 9px; }
:global(.story-action-automation-popover-head strong) { min-width:0; overflow:hidden; color:var(--text-strong); font-size:12px; font-weight:500; text-overflow:ellipsis; white-space:nowrap; }
:global(.story-action-automation-popover-head span),:global(.story-action-automation-empty) { color:var(--text-muted); font-size:12px; }
:global(.story-action-automation-popover-head span) { flex:0 0 auto; }
:global(.story-action-automation-popover-scroll) { min-height:0; }
:global(.story-action-automation-popover-list) { display:grid; padding:2px; }
:global(.story-action-automation-empty) { margin:0; padding:10px 9px; }
:global(.story-action-automation-link) { display:grid; gap:2px; width:100%; border:0; border-radius:5px; background:transparent; color:var(--text-strong); cursor:pointer; padding:5px 7px; text-align:left; }
:global(.story-action-automation-link:hover),:global(.story-action-automation-link:focus-visible) { background:var(--surface-active); outline:none; }
:global(.story-action-automation-link span),:global(.story-action-automation-link small) { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
:global(.story-action-automation-link span) { font-size:12px; }
:global(.story-action-automation-link small) { color:var(--text-muted); font-size:12px; }
:global(.story-editor-dialog.story-action-editor-dialog) { max-width:840px; }
:global(.story-action-editor-scroll) { min-height:0; }
.story-editor-scroll { min-height:0; }
.story-directory > .story-empty { min-height:64px; padding:22px 12px; }
.story-empty { color:var(--text-muted); font-size:12px; padding:16px; text-align:center; }
.story-empty-with-action { display:flex; align-items:center; justify-content:center; gap:8px; }
.story-error { color:var(--status-danger); font-size:12px; }
.story-editor-fields { display:grid; gap:14px; padding-right:8px; }
.story-editor-fields label { display:grid; gap:6px; color:var(--text-muted); font-size:12px; }
.story-editor-advanced-toggle { display:flex; width:100%; align-items:center; gap:6px; border:0; border-top:1px solid var(--line); border-radius:0; background:transparent; color:var(--text-muted); cursor:pointer; font:inherit; font-size:12px; font-weight:500; padding:9px 0; text-align:left; }
.story-editor-advanced-toggle:hover { color:var(--text-strong); }
.story-editor-advanced-toggle:focus-visible { outline:2px solid var(--focus-ring); outline-offset:-2px; }
.story-editor-advanced-toggle svg { flex:0 0 auto; transition:transform 120ms ease; }
.story-editor-advanced-toggle[aria-expanded="true"] svg { transform:rotate(90deg); }
.story-editor-advanced-settings { display:grid; gap:14px; min-width:0; padding-top:14px; }
.story-advanced-motion { margin-inline:-2px; padding-inline:2px; }
.story-advanced-motion[data-state="open"] { animation:story-expand 180ms ease-out; }
.story-advanced-motion[data-state="closed"] { animation:story-collapse 150ms ease-in; }
@keyframes story-expand { from { height:0; opacity:0; } to { height:var(--reka-collapsible-content-height); opacity:1; } }
@keyframes story-collapse { from { height:var(--reka-collapsible-content-height); opacity:1; } to { height:0; opacity:0; } }
@media (prefers-reduced-motion: reduce) { .story-advanced-motion[data-state] { animation:none; transition:none; } }
@media (prefers-reduced-motion: reduce) { .story-editor-advanced-toggle svg { transition-duration:0ms; } }
.story-agent-tool-settings { display:grid; gap:0; min-width:0; border:0; border-radius:0; padding:0; }
.story-agent-tool-settings legend { padding:0; margin-bottom:4px; color:var(--text-muted); font-size:12px; font-weight:500; }
.story-details-header { padding:18px 20px 14px; }
.story-details-header > div { min-width:0; }
.story-node-meta { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:4px 0 0; font-size:12px; color:var(--text-muted); }
.story-node-name { color:var(--text); overflow-wrap:anywhere; }
.story-details-dialog .story-editor-fields { padding:2px 20px calc(var(--story-footer-height) + 12px); gap:14px; }
.story-details-dialog .story-editor-scroll,.story-details-footer { grid-area:2 / 1; }
.story-details-dialog .story-editor-scroll :deep([data-task-handoff-scroll-viewport]) { scroll-padding-block:18px var(--story-footer-height); }
.story-details-dialog .story-editor-advanced-toggle { border-top:0; width:fit-content; padding:4px 0; }
.story-details-footer { position:relative; align-self:end; z-index:1; display:flex; flex-direction:row; align-items:center; justify-content:flex-end; gap:8px; height:var(--story-footer-height); padding:10px 20px calc(10px + env(safe-area-inset-bottom)); border-top:1px solid var(--line-subtle); background:color-mix(in srgb,var(--surface-raised) 68%,transparent); -webkit-backdrop-filter:blur(14px); backdrop-filter:blur(14px); pointer-events:none; }
.story-details-footer :deep(button) { pointer-events:auto; }
.story-agent-tool-option { display:flex !important; grid-template-columns:none !important; flex-direction:row; align-items:center; min-height:38px; gap:10px !important; color:var(--text-strong) !important; }
.story-agent-tool-option + .story-agent-tool-option { border-top:1px solid var(--line); }
.story-agent-tool-state,.story-editor-error { color:var(--text-muted); font-size:12px; line-height:1.5; padding:10px 0; }
.story-context-settings { gap:8px; padding-bottom:0; }
.story-context-section { display:grid; gap:8px; min-width:0; }
.story-context-prompt textarea { min-height:110px; }
.story-context-budget { justify-self:end; color:var(--text-muted); font-size:12px; font-variant-numeric:tabular-nums; }
.story-agent-entry-note { margin:4px 0 6px; color:var(--text-muted); font-size:12px; line-height:1.5; }
.story-agent-entry-copy { display:grid; min-width:0; gap:2px; font-weight:400; }
.story-agent-entry-copy small { display:flex; align-items:center; min-width:0; gap:5px; color:var(--status-warning); font-size:12px; font-weight:400; overflow-wrap:anywhere; }
.story-agent-entry-row { display:flex; align-items:center; gap:8px; min-width:0; }
.story-agent-entry-row + .story-agent-entry-row { border-top:1px solid var(--line); }
.story-agent-entry-row .story-agent-tool-option { flex:1 1 auto; border-top:0 !important; }
.story-agent-entry-orchestration { width:190px; flex:0 0 auto; margin-right:2px; }
.story-editor-error { color:var(--danger); padding:0; }
:global(.story-editor-dialog) { max-width:460px; grid-template-rows:auto minmax(0,1fr) auto; overflow:hidden; }
:global(.story-editor-dialog.story-details-dialog) { --story-footer-height:calc(52px + env(safe-area-inset-bottom)); grid-template-rows:auto minmax(0,1fr); width:min(500px,calc(100% - 24px)); max-width:none; padding:0; gap:0; }
.story-history-drawer-drag-region { -webkit-app-region:drag; height:var(--control-plane-titlebar-height); flex:0 0 var(--control-plane-titlebar-height); border-bottom:1px solid var(--line); }
.story-history-drawer-close { -webkit-app-region:no-drag; position:absolute; top:calc(var(--control-plane-titlebar-height) + 10px); left:-42px; display:grid; width:32px; height:32px; place-items:center; border:1px solid var(--line); border-radius:6px; background:var(--surface-raised); box-shadow:var(--shadow-soft); color:var(--text-muted); cursor:pointer; padding:0; }
.story-history-drawer-close:hover,.story-history-drawer-close:focus-visible { background:var(--surface-active); color:var(--text-strong); outline:none; }
.story-history-panel { flex:1; min-height:0; overflow:hidden; }
.story-history-panel > * { height:100%; min-height:0; }
.story-history-panel > .story-history-ai-session-panel { --session-ai-scrollbar-outset:0px; }
:global(.story-history-drawer) { -webkit-app-region:no-drag; display:flex; width:min(760px,100vw) !important; max-width:min(760px,100vw) !important; flex-direction:column; gap:0 !important; overflow:visible; background:var(--workspace-bg); padding:0 !important; }
:global(.story-history-drawer[data-header-density="compact-window"]) { --control-plane-titlebar-height:42px; }
:global(.story-history-drawer[data-header-density="compact"]) { --control-plane-titlebar-height:44px; }
:global(.story-history-drawer[data-header-density="normal"]) { --control-plane-titlebar-height:56px; }
.story-dialog-header { flex-direction:row; align-items:flex-start; justify-content:space-between; gap:16px; text-align:left; }
.story-dialog-close { display:grid; flex:0 0 auto; width:30px; height:30px; place-items:center; border:0; border-radius:6px; background:transparent; color:var(--text-muted); cursor:pointer; padding:0; }
.story-dialog-close:hover, .story-dialog-close:focus-visible { background:var(--surface-active); color:var(--text-strong); outline:none; }
@container story-detail (max-width:780px) { .story-content-header { flex-wrap:wrap; padding:0 0 14px; } .story-detail-header-tabs { order:3; width:100%; margin-left:0; } .story-detail-tabs { width:100%; } .story-detail-tabs :deep(button) { flex:1; min-width:0; padding:0 5px; } }
@media (max-width:800px) { .story-content-header { flex-wrap:wrap; padding:0 0 14px; } }
@media (max-width:820px) { .story-history-drawer-close { top:12px; left:max(10px,calc(10px + var(--native-titlebar-controls-left-width))); } }
</style>
