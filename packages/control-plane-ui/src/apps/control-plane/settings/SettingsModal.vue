<template>
  <section class="control-settings-page" :aria-label="t('settings.title')">
      <div ref="settingsNavigationElement" class="control-settings-page-actions">
        <div ref="settingsBackElement" class="control-settings-back">
          <Button variant="outline" size="sm" @click="emit('back')">
            <ArrowLeft :size="14" />
            <span>{{ t("common.actions.back") }}</span>
          </Button>
        </div>
        <Tabs v-show="!compactSettingsNavigation" :model-value="currentSettingsSection?.id" @update:model-value="(value) => setSettingsSection(value as SettingsSection)">
          <TabsList class="control-settings-tabs" :aria-label="t('settings.sections')">
            <TabsTrigger v-for="item in settingsSections" :key="item.id" :value="item.id">{{ item.label }}</TabsTrigger>
          </TabsList>
        </Tabs>
        <DropdownMenu v-if="compactSettingsNavigation">
          <DropdownMenuTrigger as-child>
            <Button variant="outline" size="sm" class="control-settings-section-trigger">
              <span>{{ currentSettingsSection?.label }}</span>
              <ChevronDown :size="14" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent class="control-settings-section-menu p-0" align="start" :collision-padding="12" :side-offset="6">
            <ScrollArea
              class="control-settings-section-menu-scroll"
              :horizontal="false"
              :style="{ '--settings-section-count': settingsSections.length }"
            >
              <DropdownMenuRadioGroup class="control-settings-section-menu-list" :model-value="currentSettingsSection?.id" @update:model-value="(value) => setSettingsSection(value as SettingsSection)">
                <DropdownMenuRadioItem v-for="item in settingsSections" :key="item.id" :value="item.id">
                  {{ item.label }}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </ScrollArea>
          </DropdownMenuContent>
        </DropdownMenu>
        <div ref="settingsTabsMeasureElement" class="control-settings-tabs control-settings-tabs-measure" aria-hidden="true">
          <span v-for="item in settingsSections" :key="item.id" class="control-settings-tab-measure">{{ item.label }}</span>
        </div>
      </div>

      <ScrollArea v-if="settingsSection === 'triggers'" class="settings-section-scroll settings-page-scroll" :horizontal="false">
        <div class="settings-section-scroll-content settings-content-page">
          <ControlPlaneTriggersView :instances="instances" />
        </div>
      </ScrollArea>

      <BasicSettingsSection
        v-else-if="settingsSection === 'basic'"
        :applying-server-update="applyingServerUpdate"
        :checking-server-update="checkingServerUpdate"
        :desktop-update-state="desktopUpdates.state.value"
        :desktop-updates-available="desktopUpdates.available"
        :update-center-supported="updateCenterSupported"
        :update-center-disabled="updateCenterDisabled"
        v-model:public-base-url="publicBaseUrl"
        :public-base-url-message="publicBaseUrlMessage"
        v-model:mention-trigger="mentionTrigger"
        :mention-trigger-error="mentionTriggerError"
        v-model:command-trigger="commandTrigger"
        :command-trigger-error="commandTriggerError"
        :saving-trigger-settings="savingTriggerSettings"
        :trigger-settings-at-defaults="triggerSettingsAtDefaults"
        :trigger-settings-dirty="triggerSettingsDirty"
        :trigger-settings-message="triggerSettingsMessage"
        :trigger-settings-message-error="triggerSettingsMessageError"
        :saving-public-base-url="savingPublicBaseUrl"
        :server-current-version="serverCurrentVersion"
        :server-unavailable-reason="serverUnavailableReason"
        :server-update-channel="updateChannel"
        :server-update-check="serverUpdateCheck"
        :server-update-job="serverUpdateJob"
        :server-updates-available="serverUpdatesAvailable"
        :theme-preference="themePreference"
        :color-theme="colorTheme"
        :diagnostic-logs="diagnosticLogs"
        :saving-diagnostic-logs="savingDiagnosticLogs"
        :exporting-diagnostic-logs="exportingDiagnosticLogs"
        @apply-server-update="applyServerUpdate"
        @check-server-update="checkServerUpdate"
        @check-desktop-update="runDesktopUpdateAction(desktopUpdates.check)"
        @open-update-center="emit('open-update-center', $event)"
        @download-desktop-update="runDesktopUpdateAction(desktopUpdates.download)"
        @detect-public-base-url="detectPublicBaseUrl"
        @save-public-base-url="savePublicBaseUrl"
        @reset-triggers="resetTriggerSettings"
        @install-desktop-update="runDesktopUpdateAction(desktopUpdates.install)"
        @open-desktop-release="runDesktopUpdateAction(desktopUpdates.openReleasePage)"
        @save-triggers="saveTriggerSettings"
        @update:server-update-channel="setUpdateChannel"
        @update:desktop-update-channel="setDesktopUpdateChannel"
        @update:desktop-silent-download="setDesktopSilentDownload"
        @update:theme-preference="setThemePreference"
        @update:color-theme="setColorTheme"
        @update:diagnostic-logs="setDiagnosticLogs"
        @export-diagnostic-logs="exportDiagnosticLogs"
      />

      <ChatBridgeSettingsSection
        v-else-if="settingsSection === 'chat'"
        :chat="chatSettings"
        :error-text="errorText"
        :gateway-error="chatGatewayStatus.error.value"
        :is-refreshing="chatBridges.isFetching.value || chatGatewayStatus.isFetching.value"
        :refresh-chat="refreshChat"
      />

      <MobileSessionsSettingsSection v-else-if="settingsSection === 'mobile-sessions'" />


      <UserAccessSettingsSection v-else-if="settingsSection === 'users'" :nodes="nodes.data.value || []" :instances="instances" :read-only="authSession.data.value?.enabled === false" />

      <EmbeddedBrowserSettingsSection v-else-if="settingsSection === 'embedded-browser'" :instances="instances" :manage="canManageSettings || authSession.data.value?.enabled === false" />
      <RemoteDesktopSettingsSection v-else-if="settingsSection === 'remote-desktop'" />

      <CloudConnectivitySettingsSection v-else-if="settingsSection === 'cloud-connectivity'" />

      <ModelSettingsSection v-else-if="settingsSection === 'models'" :instances="instances" @open-instance-settings="(instanceId, section) => emit('openInstanceSettings', instanceId, section)" />

      <InstanceSettingsSection
        v-else-if="settingsSection === 'instances'"
        :instances="instances"
        :nodes="nodes.data.value || []"
        :loading="board.isLoading.value"
        :error-message="board.error.value ? errorText(board.error.value) : ''"
        :unavailable-nodes="instanceDirectoryUnavailableNodes"
        @retry="board.refetch()"
        @open-instance-settings="(instanceId) => emit('openInstanceSettings', instanceId)"
      />

      <Tabs
        v-else-if="currentSettingsSection?.children"
        class="control-settings-group"
        :model-value="settingsSection"
        @update:model-value="(value) => setSettingsSection(value as SettingsSection)"
      >
        <div class="control-settings-group-navigation">
          <TabsList class="control-settings-group-tabs" :aria-label="currentSettingsSection.label">
            <TabsTrigger v-for="item in currentSettingsSection.children" :key="item.id" :value="item.id">{{ item.label }}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent v-for="item in currentSettingsSection.children" :key="item.id" :value="item.id" class="control-settings-group-content">
          <ImageSettingsSection v-if="item.id === 'images'" />
          <EnvironmentTemplatesSettings v-else-if="item.id === 'environment-templates'" :nodes="nodes.data.value || []" />
          <ProjectSettingsSection v-else-if="item.id === 'projects'" :can-manage-secrets="canManageSecrets" />
          <GitCredentialsSettingsSection v-else-if="item.id === 'git-credentials'" />
        </TabsContent>
      </Tabs>

      <div v-else class="node-management-grid">
        <TooltipProvider :delay-duration="120">
          <section class="modal-section settings-panel-surface node-list-panel">
            <div class="section-head">
              <span>{{ t("settings.nodeRegistry.count", { count: nodes.data.value?.length || 0 }) }}</span>
              <div class="section-head-actions">
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button variant="outline" size="sm">
                      <Plus :size="14" />
                      <span>{{ t("settings.nodeRegistry.add") }}</span>
                      <ChevronDown :size="13" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent class="node-add-menu" align="end" :side-offset="6">
                    <DropdownMenuItem class="node-add-menu-item node-onboarding-menu-item" @select="openNodeOnboarding">
                      <Sparkles aria-hidden="true" />
                      <span>
                        <strong>{{ t("settings.nodeOnboarding.title") }}</strong>
                        <small>{{ t("settings.nodeOnboarding.description") }}</small>
                      </span>
                      <Badge class="node-onboarding-menu-badge" variant="secondary">{{ t("settings.nodeOnboarding.recommended") }}</Badge>
                    </DropdownMenuItem>
                    <DropdownMenuItem v-if="isFeatureEnabled('officialAccount') && canManageSettings" class="node-add-menu-item" @select="openCloudNodeOnboarding">
                      <Cloud aria-hidden="true" />
                      <span>
                        <strong>{{ t("settings.nodeRelay.onboardingTitle") }}</strong>
                        <small>{{ t("settings.nodeRelay.onboardingDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem v-if="!hasLocalNode" class="node-add-menu-item" :disabled="syncingLocalNode" @select="addLocalNode">
                      <MonitorCog aria-hidden="true" />
                      <span>
                        <strong>{{ syncingLocalNode ? t("settings.nodeRegistry.addingLocal") : t("settings.nodeRegistry.addLocal") }}</strong>
                        <small>{{ t("settings.nodeRegistry.localDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem class="node-add-menu-item" @select="openRemoteNodeDialog">
                      <Server aria-hidden="true" />
                      <span>
                        <strong>{{ t("settings.nodeRegistry.addRemote") }}</strong>
                        <small>{{ t("settings.nodeRegistry.remoteDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem class="node-add-menu-item" :disabled="creatingJoinInvite" @select="createJoinInvite">
                      <KeyRound aria-hidden="true" />
                      <span>
                        <strong>{{ creatingJoinInvite ? t("settings.nodeRegistry.generatingToken") : t("settings.nodeRegistry.generateToken") }}</strong>
                        <small>{{ t("settings.nodeRegistry.tokenDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem class="node-add-menu-item" :disabled="creatingJoinInvite" @select="openNodeAgentInstallGuide">
                      <Download aria-hidden="true" />
                      <span>
                        <strong>{{ creatingNodeAgentInstall ? t("settings.nodeRegistry.preparingGuide") : t("settings.nodeRegistry.installScript") }}</strong>
                        <small>{{ t("settings.nodeRegistry.installDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button variant="outline" size="sm" :disabled="nodes.isFetching.value" @click="refresh">
                  <RefreshCw :size="14" />
                  <span>{{ nodes.isFetching.value ? t("common.actions.refreshing") : t("common.actions.refresh") }}</span>
                </Button>
              </div>
            </div>
            <div v-if="pendingProxyClaims.isLoading.value" class="pending-proxy-state" role="status">{{ t("settings.nodeDetail.loading") }}</div>
            <div v-else-if="pendingProxyClaims.error.value" class="pending-proxy-state control-plane-error" role="alert">
              <span>{{ translateApiError(pendingProxyClaims.error.value, t) }}</span>
              <Button type="button" size="sm" variant="outline" @click="pendingProxyClaims.refetch()">{{ t("common.actions.retry") }}</Button>
            </div>
            <div v-else-if="pendingProxyClaims.data.value?.length" class="pending-proxy-claims" role="region" :aria-label="t('settings.controlPlaneProxy.pendingClaims')">
              <div class="pending-proxy-heading">
                <AlertTriangle :size="15" aria-hidden="true" />
                <strong>{{ t("settings.controlPlaneProxy.pendingClaims") }}</strong>
              </div>
              <p>{{ t("settings.controlPlaneProxy.pendingClaimsDescription") }}</p>
              <p v-if="pendingClaimError" class="control-plane-error" role="alert">{{ pendingClaimError }}</p>
              <ScrollArea class="pending-proxy-list" :horizontal="false">
                <div class="pending-proxy-list-content">
                  <div v-for="claim in pendingProxyClaims.data.value" :key="claim.id" class="pending-proxy-row">
                    <span>{{ claim.proxyOrigin }} · {{ t(`settings.controlPlaneProxy.claimStatus.${claim.status}`) }}</span>
                    <div>
                      <Button type="button" size="sm" variant="outline" :disabled="Boolean(pendingClaimBusyId)" @click="resumeProxyClaim(claim.claimId)">
                        {{ pendingClaimBusyId === claim.claimId && pendingClaimAction === 'resume' ? t("settings.controlPlaneProxy.resuming") : t("settings.controlPlaneProxy.resume") }}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        :disabled="Boolean(pendingClaimBusyId)"
                        :aria-label="t(pendingClaimBusyId === claim.claimId && pendingClaimAction === 'cancel' ? 'settings.controlPlaneProxy.cancelling' : 'settings.controlPlaneProxy.cancelClaim')"
                        @click="cancelProxyClaim(claim.claimId)"
                      >
                        <RefreshCw v-if="pendingClaimBusyId === claim.claimId && pendingClaimAction === 'cancel'" class="proxy-spin" :size="14" />
                        <Trash2 v-else :size="14" />
                      </Button>
                    </div>
                  </div>
                </div>
              </ScrollArea>
            </div>
            <ScrollArea class="node-list">
              <div class="settings-scroll-content">
                <section v-if="pendingCloudNodeEnrollments.length" class="node-list-section node-list-incomplete" :aria-label="t('settings.nodeRegistry.pendingCloudConnections')">
                  <header class="node-list-section-head">
                    <span>{{ t("settings.nodeRegistry.pendingCloudConnections") }}</span>
                    <small>{{ t("settings.nodeRegistry.count", { count: pendingCloudNodeEnrollments.length }) }}</small>
                  </header>
                  <CloudNodeTrustEntry
                    v-for="trust in pendingCloudNodeEnrollments"
                    :key="trust.nodeHandle"
                    :active="selectedPendingCloudNodeHandle === trust.nodeHandle"
                    :trust="trust"
                    @select="selectPendingCloudNodeEnrollment"
                  />
                </section>
                <div class="node-list-section node-list-registered">
                  <button v-for="target in orderedNodes" :key="target.id" type="button" class="node-list-item" :class="{ active: !selectedPendingCloudNodeHandle && selectedNodeId === target.id }" @click="selectRegistryNode(target.id)">
                    <span class="node-status-dot" :class="nodeStatusClass(target.id)" />
                    <span>
                      <strong>{{ target.name }}</strong>
                      <small>{{ nodeLocationLabel(target) }} · {{ nodeEndpointDisplay(target.endpoint) || target.connectionMode }}</small>
                    </span>
                    <span class="node-list-meta">
                      <Tooltip @update:open="(open) => refreshNodeConnectionDiagnostics(open, target.id)">
                        <TooltipTrigger as-child>
                          <span class="node-diagnostic-badge" :aria-label="nodeBuildTitle(target.id)">
                            <Badge :variant="nodeStatusVariant(target.id)">{{ nodeStatusLabel(target.id) }}</Badge>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent class="node-diagnostic-tooltip" align="end" side="bottom">
                          <div class="node-diagnostic-tooltip-grid">
                            <span><b>{{ t("settings.nodeRegistry.protocol") }}</b><em>{{ nodeProtocolLabel(target.id) }}</em></span>
                            <span><b>{{ t("settings.nodeRegistry.build") }}</b><em>{{ nodeBuildLabel(target.id) }}</em></span>
                            <span><b>{{ t("settings.nodeRegistry.package") }}</b><em>{{ nodePackageLabel(target.id) }}</em></span>
                            <span v-if="nodeBuild(target.id)?.imageRef"><b>{{ t("settings.nodeRegistry.image") }}</b><em>{{ nodeBuild(target.id)?.imageRef }}</em></span>
                            <span v-if="nodeBuild(target.id)?.builtAt"><b>{{ t("settings.nodeRegistry.built") }}</b><em>{{ nodeBuild(target.id)?.builtAt }}</em></span>
                          </div>
                          <NodeConnectionDiagnostics class="node-list-connection-diagnostics" :diagnostics="target.connectionDiagnostics" :event-transport="nodeEventTransport(target.id)" />
                        </TooltipContent>
                      </Tooltip>
                      <small>{{ nodeRuntimeSummary(target.id) }} · {{ nodeInstanceSummary(target.id) }}</small>
                    </span>
                  </button>
                  <p v-if="!orderedNodes.length" class="settings-empty">{{ t("settings.nodeRegistry.empty") }}</p>
                </div>
              </div>
            </ScrollArea>
          </section>

          <CloudNodeTrustDetailPanel
            v-if="selectedPendingCloudNodeEnrollment"
            :key="selectedPendingCloudNodeEnrollment.nodeHandle"
            :display-name="selectedPendingCloudNodeEnrollment.displayName"
            :trust="selectedPendingCloudNodeEnrollment"
            :error="cloudNodeRelay.data.value?.errors.find((item) => item.nodeHandle === selectedPendingCloudNodeEnrollment?.nodeHandle)?.message"
            @refresh="refreshCloudNodeTrust"
            @cancelled="handleCloudNodeJoinCancelled"
          />
          <NodeDetailPanel
            v-else
            :actions="nodeDetailActions"
            :busy="nodeDetailBusy"
            :can-manage-settings="canManageSettings"
            :update-center-supported="updateCenterSupported"
            :resources="nodeDetailResources"
            :selected-node="selectedNode"
            :status="nodeDetailStatus"
            @open-cloud-settings="setSettingsSection('cloud-connectivity')"
            @open-update-center="(event, id) => emit('open-update-center', event, id)"
          />
        </TooltipProvider>
      </div>
      <NodeStorageFolderPickerDialog
        :breadcrumbs="nodeStorageFolderBreadcrumbs"
        :can-confirm="nodeStorageFolderCanConfirm"
        :can-go-up="nodeStorageFolderCanGoUp"
        :current-path="nodeStorageFolderCurrentPath"
        :error="nodeStorageFolderError"
        :loading="nodeStorageFolderLoading"
        :node-name="nodeStorageFolderTarget?.name || ''"
        :open="nodeStorageFolderDialogOpen"
        :places="nodeStorageFolderPlaces"
        :rows="nodeStorageFolderRows"
        :selected-path="nodeStorageFolderSelectedPath"
        :submit-error="nodeStorageFolderSubmitError"
        :submitting="nodeStorageFolderSubmitting"
        @confirm="confirmNodeStorageFolder"
        @navigate="navigateNodeStorageFolder"
        @refresh="refreshNodeStorageFolderRoots"
        @select="selectNodeStorageFolder"
        @up="goUpNodeStorageFolder"
        @update:open="setNodeStorageFolderDialogOpen"
      />
      <NodeOnboardingDialog
        :node-joined-event="nodeJoinedEvent"
        :nodes="nodes.data.value || []"
        :open="nodeOnboardingOpen"
        :public-base-url="nodeAgentInstallControlPlaneUrl"
        :cloud-node-enabled="isFeatureEnabled('officialAccount') && canManageSettings"
        :version="nodeAgentInstallVersion"
        @close="nodeOnboardingOpen = false"
        @created="handleOnboardingCreated"
        @open-cloud-node-wizard="openCloudNodeWizardFromOnboarding"
      />
      <CloudNodeOnboardingDialog
        :control-plane-url="nodeAgentInstallControlPlaneUrl"
        :nodes="nodes.data.value || []"
        :open="cloudNodeOnboardingOpen"
        @close="cloudNodeOnboardingOpen = false"
        @created="handleOnboardingCreated"
        @show-trust="openCloudNodeTrustDetails"
        @open-cloud-settings="openCloudSettingsFromOnboarding"
      />
      <Dialog :open="nodeRenameOpen" @update:open="setNodeRenameOpen">
        <DialogContent class="node-rename-dialog">
          <DialogHeader>
            <DialogTitle>{{ t("settings.nodeRegistry.rename") }}</DialogTitle>
            <DialogDescription>{{ t("settings.nodeRegistry.renameDescription") }}</DialogDescription>
          </DialogHeader>

          <form class="node-rename-form" @submit.prevent="submitNodeRename">
            <label for="node-rename-name">{{ t("settings.fields.name") }}</label>
            <ControlPlaneInput
              id="node-rename-name"
              :model-value="nodeRenameDraft"
              :maxlength="160"
              :aria-invalid="Boolean(nodeRenameError)"
              :aria-describedby="nodeRenameError ? 'node-rename-error' : undefined"
              :disabled="Boolean(renamingNodeId)"
              autofocus
              @update:model-value="updateNodeRenameDraft"
            />
            <p v-if="nodeRenameError" id="node-rename-error" class="control-plane-error" role="alert">{{ nodeRenameError }}</p>

            <DialogFooter>
              <Button type="button" variant="outline" :disabled="Boolean(renamingNodeId)" @click="setNodeRenameOpen(false)">{{ t("common.actions.cancel") }}</Button>
              <Button type="submit" :disabled="!canSubmitNodeRename">
                <span>{{ t("common.actions.save") }}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog :open="remoteNodeDialogOpen" @update:open="setRemoteNodeDialogOpen">
        <DialogContent class="remote-node-dialog">
          <DialogHeader>
            <DialogTitle>{{ t("settings.nodeRegistry.addRemote") }}</DialogTitle>
            <DialogDescription>{{ t("settings.nodeRegistry.remoteDialogDescription") }}</DialogDescription>
          </DialogHeader>

          <form class="remote-node-form" @submit.prevent="submitRemoteNode">
            <ScrollArea class="remote-node-form-scroll" :horizontal="false">
              <div class="remote-node-form-content">
            <Tabs v-model="remoteNodeMode" class="remote-node-tabs">
              <TabsList class="remote-node-mode-tabs">
                <TabsTrigger value="direct">{{ t("settings.controlPlaneProxy.directMode") }}</TabsTrigger>
                <TabsTrigger value="control-plane-proxy">{{ t("settings.controlPlaneProxy.proxyMode") }}</TabsTrigger>
              </TabsList>
              <TabsContent value="direct" class="remote-node-mode-content">
                <label>
                  <span>{{ t("settings.fields.name") }}</span>
                  <ControlPlaneInput v-model="settingsNode.name" :placeholder="t('settings.nodeDetail.hostnameNamePlaceholder')" />
                </label>
                <label>
                  <span>{{ t("settings.fields.endpoint") }}</span>
                  <!-- i18n-audit-allow-next-line code-token: example node endpoint -->
                  <ControlPlaneInput v-model="settingsNode.endpoint" placeholder="http://10.0.0.12:8091" />
                </label>
                <label>
                  <span>{{ t("settings.nodeRegistry.joinToken") }}</span>
                  <ControlPlaneInput v-model="settingsNode.joinToken" :placeholder="t('settings.nodeDetail.pairingTokenPlaceholder')" />
                </label>
              </TabsContent>
              <TabsContent value="control-plane-proxy" class="remote-node-mode-content">
                <div class="proxy-trust-notice">
                  <ShieldAlert :size="18" />
                  <span>{{ t("settings.controlPlaneProxy.trustWarning") }}</span>
                </div>
                <label>
                  <span>{{ t("settings.controlPlaneProxy.proxyOrigin") }}</span>
                  <!-- i18n-audit-allow-next-line code-token: example trusted control-plane origin -->
                  <ControlPlaneInput v-model="proxyNodeDraft.proxyOrigin" :aria-describedby="proxyNodeErrorField === 'origin' ? 'proxy-node-error' : undefined" :aria-invalid="proxyNodeErrorField === 'origin'" placeholder="https://control-plane.example.com" />
                </label>
                <div class="remote-node-field">
                  <label for="proxy-invite-token">{{ t("settings.controlPlaneProxy.inviteToken") }}</label>
                  <div class="proxy-token-input">
                    <ControlPlaneInput
                      id="proxy-invite-token"
                      v-model="proxyNodeDraft.inviteToken"
                      :aria-describedby="proxyNodeErrorField === 'token' ? 'proxy-node-error' : undefined"
                      :aria-invalid="proxyNodeErrorField === 'token'"
                      autocomplete="off"
                      :placeholder="t('settings.controlPlaneProxy.inviteTokenPlaceholder')"
                      :type="showProxyInviteToken ? 'text' : 'password'"
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      :aria-label="t(showProxyInviteToken ? 'settings.controlPlaneProxy.hideToken' : 'settings.controlPlaneProxy.showToken')"
                      :aria-pressed="showProxyInviteToken"
                      @click="showProxyInviteToken = !showProxyInviteToken"
                    >
                      <EyeOff v-if="showProxyInviteToken" :size="15" />
                      <Eye v-else :size="15" />
                    </Button>
                  </div>
                </div>
                <label>
                  <span>{{ t("settings.fields.name") }}</span>
                  <ControlPlaneInput v-model="proxyNodeDraft.name" :placeholder="t('settings.controlPlaneProxy.optionalName')" />
                </label>
                <label class="proxy-trust-confirmation">
                  <Checkbox
                    :aria-describedby="proxyNodeErrorField === 'trust' ? 'proxy-node-error' : undefined"
                    :aria-invalid="proxyNodeErrorField === 'trust'"
                    :model-value="proxyNodeDraft.trusted"
                    @update:model-value="(value) => proxyNodeDraft.trusted = value === true"
                  />
                  <span>{{ t("settings.controlPlaneProxy.trustConfirmation") }}</span>
                </label>
              </TabsContent>
            </Tabs>
            <p v-if="proxyNodeError" id="proxy-node-error" class="control-plane-error" role="alert">{{ proxyNodeError }}</p>
            <p v-if="settingsNodeSuccess" class="settings-success">{{ settingsNodeSuccess }}</p>
              </div>
            </ScrollArea>

            <DialogFooter>
              <Button type="button" variant="outline" @click="setRemoteNodeDialogOpen(false)">{{ t("common.actions.cancel") }}</Button>
              <Button type="submit" :disabled="!canSubmitRemoteNode || creatingRemoteNode">
                <Plus :size="15" />
                <span>{{ creatingRemoteNode ? t("settings.nodeRegistry.creating") : t("settings.nodeRegistry.create") }}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <GeneratedTokenDialog
        v-if="generatedToken"
        :expires-at="generatedToken.expiresAt"
        :title="t(generatedToken.titleKey)"
        :token="generatedToken.token"
        @close="generatedToken = undefined"
      />
      <NodeAgentInstallDialog
        v-if="nodeAgentInstallInvite"
        :expires-at="nodeAgentInstallInvite.expiresAt"
        :initial-control-plane-url="nodeAgentInstallControlPlaneUrl"
        :join-token="nodeAgentInstallInvite.joinToken"
        :open="Boolean(nodeAgentInstallInvite)"
        :version="nodeAgentInstallVersion"
        @close="nodeAgentInstallInvite = undefined"
      />
      <AlertDialog :open="Boolean(pendingClaimForceId)" @update:open="(open) => !open && (pendingClaimForceId = '')">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{{ t("settings.controlPlaneProxy.forceCancelTitle") }}</AlertDialogTitle>
            <AlertDialogDescription>{{ t("settings.controlPlaneProxy.forceCancelConfirm") }}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{{ t("common.actions.cancel") }}</AlertDialogCancel>
            <AlertDialogAction :disabled="pendingClaimAction === 'force-cancel'" @click="forceCancelProxyClaim">
              {{ pendingClaimAction === 'force-cancel' ? t("settings.controlPlaneProxy.forceCancelling") : t("settings.controlPlaneProxy.forceCancel") }}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { AlertTriangle, ArrowLeft, ChevronDown, Cloud, Download, Eye, EyeOff, KeyRound, MonitorCog, Plus, RefreshCw, Server, ShieldAlert, Sparkles, Trash2 } from "@lucide/vue";
import { cancelControlPlaneProxyClaim, claimControlPlaneProxyNode, controlPlaneQueryKeys, downloadControlPlaneDiagnosticLogs, getNodeExternalListener, getNodeModelRelay, resumeControlPlaneProxyClaim, updateControlPlaneSettings, updateNodeExternalListener, updateNodeModelRelay, useAuthSessionQuery, useChatBridgesQuery, useChatGatewayStatusQuery, useControlPlaneSettingsQuery, useCurrentAccessQuery, useInstanceBoardPayloadQuery, useModelsQuery, useCloudNodeRelayQuery, useNodeRuntimesPayloadQuery, useNodesQuery, usePendingControlPlaneProxyClaimsQuery, useServerUpdateCheckQuery } from "../../../api/queries";
import { invalidateControlPlaneDomains } from "../../../api/queryInvalidation";
import type { BuildInfo, ControlPlaneSettings, InstanceBoardItem, Node, NodeAgentEventTransportHealth, NodeAgentExternalListener, NodeAgentModelRelay, NodeAgentModelRelayImagePruning, NodeAgentModelRelayUnknownModelPolicy, UpdateChannel } from "../../../api/types";
import { nodeSupportsModelRelay, nodeSupportsModelRelayImagePruning, nodeSupportsModelRelayUnknownModelPolicy } from "../../../api/nodeCapabilities";
import { Badge } from "../../../components/ui/badge";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import ControlPlaneTriggersView from "../triggers/ControlPlaneTriggersView.vue";
import { modelSupportsApp } from "../instance-settings/instanceSettingsState";
import { isNodeConnectionEnabled } from "../nodeConnectionActions";
import BasicSettingsSection from "./AppearanceSettingsSection.vue";
import ChatBridgeSettingsSection from "./ChatBridgeSettingsSection.vue";
import MobileSessionsSettingsSection from "./MobileSessionsSettingsSection.vue";
import UserAccessSettingsSection from "./UserAccessSettingsSection.vue";
import { useChatBridgeSettings } from "./useChatBridgeSettings";
import { useNodeResourceSettings } from "./useNodeResourceSettings";
import { useNodeSettings } from "./useNodeSettings";
import type { useDesktopUpdates, DesktopUpdateChannel } from "./useDesktopUpdates";
import NodeDetailPanel from "./NodeDetailPanel.vue";
import CloudNodeTrustDetailPanel from "./CloudNodeTrustDetailPanel.vue";
import CloudNodeTrustEntry from "./CloudNodeTrustEntry.vue";
import { resetCloudNodeOnboarding, useCloudNodeOnboardingAttempt } from "./cloudNodeOnboardingAttempt";
import NodeConnectionDiagnostics from "./NodeConnectionDiagnostics.vue";
import NodeOnboardingDialog from "./NodeOnboardingDialog.vue";
import CloudNodeOnboardingDialog from "./CloudNodeOnboardingDialog.vue";
import NodeAgentInstallDialog from "./NodeAgentInstallDialog.vue";
import NodeStorageFolderPickerDialog from "./NodeStorageFolderPickerDialog.vue";
import GeneratedTokenDialog from "./GeneratedTokenDialog.vue";
import EnvironmentTemplatesSettings from "./EnvironmentTemplatesSettings.vue";
import ImageSettingsSection from "./ImageSettingsSection.vue";
import InstanceSettingsSection from "./InstanceSettingsSection.vue";
import RemoteDesktopSettingsSection from "./RemoteDesktopSettingsSection.vue";
import EmbeddedBrowserSettingsSection from "./EmbeddedBrowserSettingsSection.vue";
import CloudConnectivitySettingsSection from "./CloudConnectivitySettingsSection.vue";
import GitCredentialsSettingsSection from "./GitCredentialsSettingsSection.vue";
import ModelSettingsSection from "./ModelSettingsSection.vue";
import ProjectSettingsSection from "./ProjectSettingsSection.vue";
import { nodeEndpointDisplay } from "./nodeEndpointDisplay";
import { getThemePreference, saveColorTheme, saveThemePreference, useColorTheme, type ColorTheme, type ThemePreference } from "../../../utils/theme";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { connectionStatusKeys, translateStatus } from "../../../i18n/status";
import { translateApiError } from "../../../i18n/apiError";
import { normalizeProxyOrigin, proxyClaimForceDeleteAllowed, proxyClaimValidation } from "./controlPlaneProxyUi";
import type { NodeJoinedEvent } from "@task-handoff/protocol/control-plane";
import { buildSettingsSections, findSettingsSectionGroup, type SettingsSection } from "./settingsSections";
import { isFeatureEnabled } from "../../../lib/featureFlags";

type NodeDiagnosticLog = {
  route: string;
  method: string;
  code: string;
  message: string;
  statusCode?: number;
  issues?: Array<{ path: string; message: string }>;
};

const props = defineProps<{
  chooseProjectFolder?: () => Promise<string | { path: string; ownerNodeId?: string } | undefined>;
  desktopUpdates: ReturnType<typeof useDesktopUpdates>;
  updateCenterSupported?: boolean;
  updateCenterDisabled?: boolean;
  nodeUpdateSignal?: { nodeId?: string };
  initialNodeAction?: "rename";
  initialNodeId?: string;
  initialSection?: SettingsSection;
  instances: InstanceBoardItem[];
  nodeJoinedEvent?: NodeJoinedEvent;
}>();

const emit = defineEmits<{
  back: [];
  "open-update-center": [event: Event, targetId?: string];
  openInstanceSettings: [instanceId: string, section?: "general" | "ai" | "browser" | "codex" | "models" | "git-credentials" | "remote-desktop" | "apps" | "th-mini-apps"];
  "section-change": [section: SettingsSection];
}>();

const { t } = useI18n();

const authSession = useAuthSessionQuery();
const currentAccess = useCurrentAccessQuery(computed(() => Boolean(authSession.data.value?.authenticated)));
const canManageUsers = computed(() => currentAccess.data.value?.permissionIds.includes("users:manage") === true);
const canManageSettings = computed(() => currentAccess.data.value?.permissionIds.includes("settings:manage") === true);
const canManageSecrets = computed(() => authSession.data.value?.enabled !== true || currentAccess.data.value?.permissionIds.includes("secrets:manage") === true);
const settingsSections = computed(() => buildSettingsSections(t, {
  manageSecrets: canManageSecrets.value,
  manageSettings: canManageSettings.value,
  manageUsers: canManageUsers.value,
}));

function openCloudSettingsFromOnboarding() {
  nodeOnboardingOpen.value = false;
  cloudNodeOnboardingOpen.value = false;
  setSettingsSection("cloud-connectivity");
}

const settingsSection = ref<SettingsSection>(props.initialSection === "cloud-connectivity" && !isFeatureEnabled("officialAccount") ? "nodes" : props.initialSection || "nodes");
const currentSettingsSection = computed(() => findSettingsSectionGroup(settingsSections.value, settingsSection.value));
const settingsNavigationElement = ref<HTMLElement>();
const settingsBackElement = ref<HTMLElement>();
const settingsTabsMeasureElement = ref<HTMLElement>();
const compactSettingsNavigation = ref(false);
let settingsNavigationResizeObserver: ResizeObserver | undefined;

function syncSettingsNavigationLayout() {
  const navigation = settingsNavigationElement.value;
  const back = settingsBackElement.value;
  const tabs = settingsTabsMeasureElement.value;
  if (!navigation || !back || !tabs) return;

  const gap = Number.parseFloat(getComputedStyle(navigation).columnGap) || 0;
  const availableWidth = navigation.clientWidth - back.offsetWidth - gap;
  compactSettingsNavigation.value = tabs.offsetWidth > availableWidth;
}

onMounted(() => {
  syncSettingsNavigationLayout();
  if (typeof ResizeObserver === "undefined") return;
  settingsNavigationResizeObserver = new ResizeObserver(syncSettingsNavigationLayout);
  if (settingsNavigationElement.value) settingsNavigationResizeObserver.observe(settingsNavigationElement.value);
  if (settingsBackElement.value) settingsNavigationResizeObserver.observe(settingsBackElement.value);
  if (settingsTabsMeasureElement.value) settingsNavigationResizeObserver.observe(settingsTabsMeasureElement.value);
});

onBeforeUnmount(() => {
  settingsNavigationResizeObserver?.disconnect();
  settingsNavigationResizeObserver = undefined;
});

watch(settingsSections, async () => {
  await nextTick();
  syncSettingsNavigationLayout();
});

const queryClient = useQueryClient();
const models = useModelsQuery();
const nodes = useNodesQuery();
const nodeRuntimes = useNodeRuntimesPayloadQuery();
const board = useInstanceBoardPayloadQuery();
const chatBridges = useChatBridgesQuery();
const chatGatewayStatus = useChatGatewayStatusQuery();
const controlPlaneSettings = useControlPlaneSettingsQuery();
const desktopUpdates = props.desktopUpdates;
const updateChannel = computed<UpdateChannel>(() => controlPlaneSettings.data.value?.updateChannel || "stable");
const diagnosticLogs = computed(() => controlPlaneSettings.data.value?.diagnosticLogs === true);

watch([canManageUsers, canManageSettings, canManageSecrets], ([manageUsers, manageSettings, manageSecrets]) => {
  if ((!manageSettings || !isFeatureEnabled("officialAccount")) && settingsSection.value === "cloud-connectivity") setSettingsSection("nodes");
  if (!manageUsers && settingsSection.value === "users") setSettingsSection("nodes");
  if (!manageSecrets && settingsSection.value === "git-credentials") setSettingsSection("nodes");
}, { immediate: true });
const themePreference = ref<ThemePreference>(getThemePreference());
const colorTheme = useColorTheme();
const publicBaseUrl = ref("");
const publicBaseUrlMessage = ref("");
const savingPublicBaseUrl = ref(false);
const savingDiagnosticLogs = ref(false);
const exportingDiagnosticLogs = ref(false);
const mentionTrigger = ref("@");
const mentionTriggerError = computed(() => validMentionTrigger(mentionTrigger.value) ? "" : t("settings.composer.mentionInvalid"));
const commandTrigger = ref("/");
const triggerSettingsMessage = ref("");
const triggerSettingsMessageError = ref(false);
const savingTriggerSettings = ref(false);
const commandTriggerError = computed(() => validCommandTrigger(commandTrigger.value) ? "" : t("settings.composer.commandInvalid"));
const triggerSettingsAtDefaults = computed(() => commandTrigger.value === "/" && mentionTrigger.value === "@");
const triggerSettingsDirty = computed(() => mentionTrigger.value !== (controlPlaneSettings.data.value?.mentionTrigger || "@") || commandTrigger.value !== (controlPlaneSettings.data.value?.commandTrigger || "/"));
const remoteNodeDialogOpen = ref(false);
const nodeOnboardingOpen = ref(false);
const cloudNodeOnboardingOpen = ref(false);
const cloudNodeOnboarding = useCloudNodeOnboardingAttempt();
const cloudNodeRelay = useCloudNodeRelayQuery({
  enabled: () => isFeatureEnabled("officialAccount") && canManageSettings.value,
});
const selectedPendingCloudNodeHandle = ref("");
const pendingCloudNodeEnrollments = computed(() => [...(cloudNodeRelay.data.value?.trust ?? [])]
  .sort((left, right) => right.requestedAt.localeCompare(left.requestedAt)));
const selectedPendingCloudNodeEnrollment = computed(() => pendingCloudNodeEnrollments.value
  .find((trust) => trust.nodeHandle === selectedPendingCloudNodeHandle.value));
watch(pendingCloudNodeEnrollments, (entries) => {
  if (selectedPendingCloudNodeHandle.value && !entries.some((entry) => entry.nodeHandle === selectedPendingCloudNodeHandle.value)) {
    selectedPendingCloudNodeHandle.value = "";
  }
});
watch(() => cloudNodeRelay.data.value?.channels.map((channel) => `${channel.nodeHandle}:${channel.nodeId}`).join("\0"), () => {
  const hasMissingNode = cloudNodeRelay.data.value?.channels.some((channel) => !nodes.data.value?.some((node) => node.id === channel.nodeId));
  if (hasMissingNode) void nodes.refetch();
});
function refreshCloudNodeTrust() {
  void cloudNodeRelay.refetch();
  void nodes.refetch();
  void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.cloudAccountNodes });
}
function selectRegistryNode(nodeId: string) {
  selectedPendingCloudNodeHandle.value = "";
  selectNode(nodeId);
}
function selectPendingCloudNodeEnrollment(nodeHandle: string) {
  selectedPendingCloudNodeHandle.value = nodeHandle;
}
async function openCloudNodeTrustDetails(nodeHandle: string) {
  const result = await cloudNodeRelay.refetch();
  const trust = result.data?.trust.find((item) => item.nodeHandle === nodeHandle);
  if (result.error || !trust) {
    showControlPlaneToast(result.error ? translateApiError(result.error, t) : t("settings.nodeRelay.directoryFailed"), "error");
    return;
  }
  selectPendingCloudNodeEnrollment(trust.nodeHandle);
  cloudNodeOnboardingOpen.value = false;
  refreshCloudNodeTrust();
}
function handleCloudNodeJoinCancelled(nodeHandle: string) {
  resetCloudNodeOnboarding();
  if (selectedPendingCloudNodeHandle.value === nodeHandle) selectedPendingCloudNodeHandle.value = "";
  refreshCloudNodeTrust();
}
const remoteNodeMode = ref<"direct" | "control-plane-proxy">("direct");
const creatingProxyNode = ref(false);
const proxyNodeError = ref("");
const proxyNodeErrorField = ref<"origin" | "token" | "trust" | "form">("form");
const proxyNodeDraft = ref({ proxyOrigin: "", inviteToken: "", name: "", trusted: false });
const showProxyInviteToken = ref(false);
const pendingClaimBusyId = ref("");
const pendingClaimAction = ref<"resume" | "cancel" | "force-cancel">();
const pendingClaimError = ref("");
const pendingClaimForceId = ref("");
const pendingProxyClaims = usePendingControlPlaneProxyClaimsQuery();
const creatingNodeAgentInstall = ref(false);
const nodeAgentInstallInvite = ref<{ joinToken: string; expiresAt: string }>();
const nodeAgentInstallControlPlaneUrl = computed(() => publicBaseUrl.value.trim() || window.location.origin);
const codexModels = computed(() => (models.data.value || []).filter((model) => modelSupportsApp(model, "codex")));
const claudeModels = computed(() => (models.data.value || []).filter((model) => modelSupportsApp(model, "claude")));
const nodeRuntimeItems = computed(() => nodeRuntimes.data.value?.data || []);
const boardItems = computed(() => board.data.value?.data || []);
const instanceDirectoryUnavailableNodes = computed(() => [...new Set((board.data.value?.meta?.nodeErrors || []).map((error) => nodes.data.value?.find((node) => node.id === error.nodeId)?.name || error.nodeId))]);
const nodeDiagnosticsByNodeId = computed(() => {
  const diagnostics: Record<string, NodeDiagnosticLog[]> = {};
  const seen = new Set<string>();
  for (const error of [...(nodeRuntimes.data.value?.meta?.nodeErrors || []), ...(board.data.value?.meta?.nodeErrors || [])]) {
    const issuesKey = JSON.stringify(error.issues || []);
    const key = `${error.nodeId}:${error.method}:${error.route}:${error.code}:${error.message}:${error.statusCode || ""}:${issuesKey}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    (diagnostics[error.nodeId] ||= []).push({
      route: error.route,
      method: error.method,
      code: error.code,
      message: error.message,
      statusCode: error.statusCode,
      issues: error.issues?.map((issue) => ({
        path: issue.path?.join(".") || "",
        message: issue.message,
      })),
    });
  }
  return diagnostics;
});

watch(
  () => props.initialSection,
  (section) => {
    if (section) {
      if (section !== "nodes") closeNodeStorageFolderPicker();
      settingsSection.value = section === "cloud-connectivity" && !isFeatureEnabled("officialAccount") ? "nodes" : section;
    }
  },
);

watch(
  () => controlPlaneSettings.data.value?.publicBaseUrl,
  (value) => {
    publicBaseUrl.value = value || "";
  },
  { immediate: true },
);

watch(
  () => controlPlaneSettings.data.value?.mentionTrigger,
  (value) => {
    mentionTrigger.value = value || "@";
  },
  { immediate: true },
);

watch(
  () => controlPlaneSettings.data.value?.commandTrigger,
  (value) => {
    commandTrigger.value = value || "/";
  },
  { immediate: true },
);

async function refresh() {
  await invalidateControlPlaneDomains(queryClient, ["manual"]);
}

const refreshNodeTopology = () => invalidateControlPlaneDomains(queryClient, ["nodeTopology"]);
const refreshNodeRuntimeState = () => invalidateControlPlaneDomains(queryClient, ["nodeRuntimeState"]);
const refreshNodeFolders = () => invalidateControlPlaneDomains(queryClient, ["nodeFolders"]);

function syncUpdatedNode(updated: Node) {
  queryClient.setQueryData<Node[]>(["control-plane-nodes"], (current) => {
    if (!current) return [updated];
    return current.map((node) => node.id === updated.id ? updated : node);
  });
}

async function syncRenamedNode(renamed: Node) {
  syncUpdatedNode(renamed);
  await Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodes }),
    queryClient.refetchQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
  ]);
}

const chatSettings = useChatBridgeSettings({
  bridges: chatBridges.data,
  errorText,
  gatewayStatus: chatGatewayStatus.data,
  refresh: refreshChat,
  translate: t,
});
const {
  checkingRuntimeId,
  closeNodeStorageFolderPicker,
  confirmNodeStorageFolder,
  goUpNodeStorageFolder,
  creatingNodeLocalFolder,
  deletingNodeLocalFolderId,
  deletingRuntimeId,
  isControlPlaneBuiltinNode,
  isControlPlaneLocalNode,
  nodeLocalFolders,
  nodeStorageFolderCanConfirm,
  nodeStorageFolderBreadcrumbs,
  nodeStorageFolderCanGoUp,
  nodeStorageFolderCurrentPath,
  nodeStorageFolderDialogOpen,
  nodeStorageFolderError,
  nodeStorageFolderLoading,
  nodeStorageFolderPlaces,
  nodeStorageFolderRows,
  nodeStorageFolderSelectedPath,
  nodeStorageFolderSubmitError,
  nodeStorageFolderSubmitting,
  nodeStorageFolderTarget,
  navigateNodeStorageFolder,
  nodeLocationLabel,
  orderedNodes,
  removeNodeLocalFolder,
  renameNodeLocalFolder,
  renamingNodeLocalFolderId,
  removeRuntime,
  runtimeName,
  checkRuntime,
  selectedNode,
  selectedNodeId,
  selectedNodeInstances,
  selectedNodeIsLocal,
  selectedNodeRuntimes,
  selectNode,
  selectNodeStorageFolder,
  setNodeStorageFolderDialogOpen,
  submitNodeLocalFolder,
  refreshNodeStorageFolderRoots,
} = useNodeResourceSettings({
  chooseProjectFolder: props.chooseProjectFolder,
  errorText,
  instances: boardItems,
  nodes: nodes.data,
  refreshFolders: refreshNodeFolders,
  refreshRuntimeState: refreshNodeRuntimeState,
  runtimes: nodeRuntimeItems,
  translate: t,
});
const externalListener = ref<NodeAgentExternalListener>();
const externalListenerBindScope = ref<NodeAgentExternalListener["bindScope"]>("loopback");
const externalListenerPort = ref("8091");
const externalListenerError = ref("");
const loadingExternalListener = ref(false);
const savingExternalListener = ref(false);

async function loadExternalListener() {
  const node = selectedNode.value;
  if (!node || !isNodeConnectionEnabled(node) || !isControlPlaneBuiltinNode(node)) {
    externalListener.value = undefined;
    externalListenerError.value = "";
    return;
  }
  loadingExternalListener.value = true;
  externalListenerError.value = "";
  try {
    const listener = await getNodeExternalListener(node.id);
    externalListener.value = listener;
    externalListenerBindScope.value = listener.bindScope;
    externalListenerPort.value = String(listener.port);
  } catch (error) {
    externalListenerError.value = errorText(error);
  } finally {
    loadingExternalListener.value = false;
  }
}

function updateExternalListenerDraft(field: "bindScope" | "port", value: string) {
  if (field === "bindScope") {
    if (value === "loopback" || value === "all-ipv4") externalListenerBindScope.value = value;
    return;
  }
  externalListenerPort.value = value;
}

async function saveExternalListener() {
  const node = selectedNode.value;
  if (!node || !isControlPlaneBuiltinNode(node) || savingExternalListener.value) return;
  const port = Number(externalListenerPort.value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    externalListenerError.value = t("settings.nodeDetail.invalidListenerPort");
    return;
  }
  const scopeChangedToAll = externalListener.value?.bindScope !== "all-ipv4" && externalListenerBindScope.value === "all-ipv4";
  const portChanged = externalListener.value?.port !== port;
  const warnings = [
    scopeChangedToAll ? t("settings.nodeDetail.listenerExposeWarning") : "",
    portChanged ? t("settings.nodeDetail.listenerEndpointWarning") : "",
  ].filter(Boolean);
  if (warnings.length && !window.confirm(`${warnings.join("\n\n")}\n\n${t("settings.nodeDetail.listenerApplyConfirm")}`)) return;

  savingExternalListener.value = true;
  externalListenerError.value = "";
  try {
    externalListener.value = await updateNodeExternalListener(node.id, { bindScope: externalListenerBindScope.value, port });
    showControlPlaneToast(t("settings.nodeDetail.listenerUpdated"), "success");
  } catch (error) {
    externalListenerError.value = errorText(error);
    showControlPlaneToast(externalListenerError.value, "error");
  } finally {
    savingExternalListener.value = false;
    await loadExternalListener();
  }
}

const modelRelay = ref<NodeAgentModelRelay>();
const imagePruningDraft = ref<NodeAgentModelRelayImagePruning>();
const modelRelayError = ref("");
const loadingModelRelay = ref(false);
const savingModelRelay = ref(false);
const selectedNodeSupportsModelRelay = computed(() => nodeSupportsModelRelay(selectedNode.value));
const selectedNodeSupportsModelRelayUnknownModelPolicy = computed(() => nodeSupportsModelRelayUnknownModelPolicy(selectedNode.value));
const selectedNodeSupportsModelRelayImagePruning = computed(() => nodeSupportsModelRelayImagePruning(selectedNode.value));

async function loadModelRelay() {
  const node = selectedNode.value;
  if (!node || !isNodeConnectionEnabled(node) || !nodeSupportsModelRelay(node)) {
    modelRelay.value = undefined;
    imagePruningDraft.value = undefined;
    modelRelayError.value = "";
    return;
  }
  loadingModelRelay.value = true;
  modelRelayError.value = "";
  try {
    modelRelay.value = await getNodeModelRelay(node.id);
    imagePruningDraft.value = modelRelay.value.imagePruning ? { ...modelRelay.value.imagePruning } : undefined;
  } catch (error) {
    modelRelay.value = undefined;
    imagePruningDraft.value = undefined;
    modelRelayError.value = errorText(error);
  } finally {
    loadingModelRelay.value = false;
  }
}

async function setModelRelayEnabled(enabled: boolean) {
  const node = selectedNode.value;
  if (!node || !nodeSupportsModelRelay(node) || savingModelRelay.value || modelRelay.value?.enabled === enabled) return;
  savingModelRelay.value = true;
  modelRelayError.value = "";
  try {
    // The node-agent response is authoritative; the UI never keeps a local
    // optimistic copy of the switch.
    modelRelay.value = await updateNodeModelRelay(node.id, { enabled });
    showControlPlaneToast(t(enabled ? "settings.nodeDetail.modelRelayEnabledToast" : "settings.nodeDetail.modelRelayDisabledToast"), "success");
  } catch (error) {
    // A blocked disable carries the affected instance ids; resolve them to
    // names so the operator can act without leaving the node settings.
    const details = error && typeof error === "object" ? (error as { details?: unknown }).details : undefined;
    const blocked = details && typeof details === "object" && !Array.isArray(details) ? (details as { instanceIds?: unknown }).instanceIds : undefined;
    const instanceIds = Array.isArray(blocked) ? blocked.filter((id): id is string => typeof id === "string") : [];
    modelRelayError.value = instanceIds.length
      ? `${errorText(error)} ${t("settings.nodeDetail.modelRelayInUseInstances", {
          instances: instanceIds.map((id) => selectedNodeInstances.value.find((instance) => instance.id === id)?.name || id).join(", "),
        })}`
      : errorText(error);
    showControlPlaneToast(modelRelayError.value, "error");
  } finally {
    savingModelRelay.value = false;
    await loadModelRelay();
  }
}

async function setModelRelayUnknownModelPolicy(unknownModelPolicy: NodeAgentModelRelayUnknownModelPolicy) {
  const node = selectedNode.value;
  if (!node || !nodeSupportsModelRelayUnknownModelPolicy(node) || savingModelRelay.value || !modelRelay.value) return;
  if (modelRelay.value.unknownModelPolicy === unknownModelPolicy) return;
  savingModelRelay.value = true;
  modelRelayError.value = "";
  try {
    // Only the policy changes here; the node-agent keeps the authoritative
    // switch state and refuses to honor an unsupported field.
    modelRelay.value = await updateNodeModelRelay(node.id, { enabled: modelRelay.value.enabled, unknownModelPolicy });
  } catch (error) {
    modelRelayError.value = errorText(error);
    showControlPlaneToast(modelRelayError.value, "error");
  } finally {
    savingModelRelay.value = false;
    await loadModelRelay();
  }
}

function setModelRelayImagePruningEnabled(enabled: boolean) {
  if (!imagePruningDraft.value) return;
  imagePruningDraft.value = { ...imagePruningDraft.value, enabled };
}

function updateModelRelayImagePruningNumber(field: "triggerBodyBytes" | "maxInspectBytes" | "keepLatestImages", value: string | number) {
  if (!imagePruningDraft.value) return;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return;
  imagePruningDraft.value = {
    ...imagePruningDraft.value,
    [field]: field === "keepLatestImages"
      ? Math.max(1, Math.floor(numeric))
      : Math.max(1, Math.round(numeric * 1024 * 1024)),
  };
}

function setModelRelayImagePruningOnTooLarge(onTooLarge: NodeAgentModelRelayImagePruning["onTooLarge"]) {
  if (!imagePruningDraft.value) return;
  imagePruningDraft.value = { ...imagePruningDraft.value, onTooLarge };
}

async function saveModelRelayImagePruning() {
  const node = selectedNode.value;
  const relay = modelRelay.value;
  const draft = imagePruningDraft.value;
  if (!node || !relay || !draft || !nodeSupportsModelRelayImagePruning(node) || savingModelRelay.value) return;
  if (draft.maxInspectBytes < draft.triggerBodyBytes) {
    modelRelayError.value = t("settings.nodeDetail.modelRelayImagePruningInvalidLimit");
    showControlPlaneToast(modelRelayError.value, "error");
    return;
  }
  savingModelRelay.value = true;
  modelRelayError.value = "";
  try {
    modelRelay.value = await updateNodeModelRelay(node.id, {
      enabled: relay.enabled,
      ...(nodeSupportsModelRelayUnknownModelPolicy(node) && relay.unknownModelPolicy ? { unknownModelPolicy: relay.unknownModelPolicy } : {}),
      imagePruning: draft,
    });
    imagePruningDraft.value = modelRelay.value.imagePruning ? { ...modelRelay.value.imagePruning } : undefined;
    showControlPlaneToast(t("settings.nodeDetail.modelRelayImagePruningSaved"), "success");
  } catch (error) {
    modelRelayError.value = errorText(error);
    showControlPlaneToast(modelRelayError.value, "error");
  } finally {
    savingModelRelay.value = false;
    await loadModelRelay();
  }
}

watch(
  () => selectedNode.value?.id,
  () => {
    void loadExternalListener();
  },
  { immediate: true },
);
// 代理节点的能力文档可能在初始加载后（本地探测完成）才出现 relay 能力，
// 开关必须跟随能力可用性重新拉取设置，否则会一直停留在禁用态。
watch(
  () => [selectedNode.value?.id, selectedNodeSupportsModelRelay.value] as const,
  () => {
    void loadModelRelay();
  },
  { immediate: true },
);
const hasLocalNode = computed(() => (nodes.data.value || []).some(isControlPlaneLocalNode));
const {
  addLocalNode,
  applyManagedUpdate,
  applyingUpdateNodeId,
  canConnectRemote,
  canCreateNode,
  canSubmitNodeRename,
  checkSettingsNode,
  checkManagedUpdate,
  checkingUpdateNodeId,
  clearNodeFeedback,
  connectSelectedNodeToRemote,
  connectingRemoteNodeId,
  createJoinInvite,
  createPairingInviteForNode,
  createSettingsNode,
  generatedToken,
  creatingJoinInvite,
  creatingPairingInviteNodeId,
  creatingNode,
  deletingNodeId,
  deletingRemoteKeyId,
  deletingControlPlaneConnectionId,
  loadControlPlaneAccess,
  loadManagedUpdateJobs,
  refreshManagedUpdateJobsFromEvent,
  loadNodeImages,
  loadingRemoteKeysNodeId,
  loadingNodeImagesId,
  nodeRenameDraft,
  nodeRenameError,
  nodeRenameOpen,
  openNodeRename,
  removeNode,
  removeRemoteKey,
  removeControlPlaneConnection,
  setNodeConnection,
  renamingNodeId,
  resetNodeRename,
  nodeImageError,
  nodeImages,
  nodeStatusById,
  nodeNameById,
  nodeConnectionAction,
  selectedImageNodeId,
  remoteConnectResultByNodeId,
  controlPlanePairingsByNodeId,
  controlPlaneConnectionsByNodeId,
  remoteKeysErrorByNodeId,
  remoteConnect,
  settingsNode,
  settingsNodeSuccess,
  setNodeRenameOpen,
  submitNodeRename,
  syncingLocalNode,
  updateChecks,
  updateJobs,
  updateNodeRenameDraft,
} = useNodeSettings({
  errorText,
  onNodeRenamed: syncRenamedNode,
  onNodeUpdated: syncUpdatedNode,
  refreshNodeRuntimeState,
  refreshNodeTopology,
  nodes: () => nodes.data.value || [],
  updateEventsSupported: () => props.updateCenterSupported === true,
  updateChannel: () => updateChannel.value,
  translate: t,
});

function openRemoteNodeDialog() {
  clearNodeFeedback();
  proxyNodeError.value = "";
  proxyNodeErrorField.value = "form";
  remoteNodeDialogOpen.value = true;
}

function openNodeOnboarding() {
  nodeOnboardingOpen.value = true;
}

function openCloudNodeOnboarding() {
  cloudNodeOnboardingOpen.value = true;
}

function openCloudNodeWizardFromOnboarding() {
  nodeOnboardingOpen.value = false;
  cloudNodeOnboardingOpen.value = true;
}

function handleOnboardingCreated(node: Node) {
  selectNode(node.id);
}

const canSubmitRemoteNode = computed(() => remoteNodeMode.value === "direct"
  ? canCreateNode.value
  : !proxyClaimValidation(proxyNodeDraft.value));
const creatingRemoteNode = computed(() => creatingNode.value || creatingProxyNode.value);

async function openNodeAgentInstallGuide() {
  if (creatingNodeAgentInstall.value) return;
  creatingNodeAgentInstall.value = true;
  try {
    const invite = await createJoinInvite(false);
    if (invite) nodeAgentInstallInvite.value = invite;
  } finally {
    creatingNodeAgentInstall.value = false;
  }
}

function setRemoteNodeDialogOpen(open: boolean) {
  remoteNodeDialogOpen.value = open;
  if (!open) {
    clearNodeFeedback();
    proxyNodeError.value = "";
    proxyNodeErrorField.value = "form";
    proxyNodeDraft.value = { proxyOrigin: "", inviteToken: "", name: "", trusted: false };
    showProxyInviteToken.value = false;
  }
}

async function submitRemoteNode() {
  if (remoteNodeMode.value === "control-plane-proxy") {
    await submitProxyNode();
    return;
  }
  await createSettingsNode();
  if (settingsNodeSuccess.value) {
    setRemoteNodeDialogOpen(false);
  }
}

function proxyValidationMessage() {
  const issue = proxyClaimValidation(proxyNodeDraft.value);
  proxyNodeErrorField.value = issue || "form";
  return issue ? t(`settings.controlPlaneProxy.validation.${issue}`) : "";
}

async function submitProxyNode() {
  proxyNodeError.value = proxyValidationMessage();
  if (proxyNodeError.value || creatingProxyNode.value) return;
  creatingProxyNode.value = true;
  try {
    const result = await claimControlPlaneProxyNode({
      proxyOrigin: normalizeProxyOrigin(proxyNodeDraft.value.proxyOrigin),
      inviteToken: proxyNodeDraft.value.inviteToken.trim(),
      name: proxyNodeDraft.value.name.trim() || undefined,
    });
    await invalidateControlPlaneDomains(queryClient, ["nodeTopology", "controlPlaneProxy"]);
    selectNode(result.node.id);
    setRemoteNodeDialogOpen(false);
    showControlPlaneToast(t("settings.controlPlaneProxy.nodeAdded", { name: result.node.name }), "success");
  } catch (error) {
    proxyNodeErrorField.value = "form";
    proxyNodeError.value = translateApiError(error, t);
    await pendingProxyClaims.refetch();
  } finally {
    creatingProxyNode.value = false;
  }
}

async function resumeProxyClaim(id: string) {
  if (pendingClaimBusyId.value) return;
  pendingClaimBusyId.value = id;
  pendingClaimAction.value = "resume";
  pendingClaimError.value = "";
  try {
    const result = await resumeControlPlaneProxyClaim(id);
    await invalidateControlPlaneDomains(queryClient, ["nodeTopology", "controlPlaneProxy"]);
    selectNode(result.node.id);
    setRemoteNodeDialogOpen(false);
  } catch (error) {
    pendingClaimError.value = translateApiError(error, t);
  } finally {
    pendingClaimBusyId.value = "";
    pendingClaimAction.value = undefined;
  }
}

async function cancelProxyClaim(id: string) {
  if (pendingClaimBusyId.value) return;
  pendingClaimBusyId.value = id;
  pendingClaimAction.value = "cancel";
  pendingClaimError.value = "";
  try {
    await cancelControlPlaneProxyClaim(id);
    await pendingProxyClaims.refetch();
  } catch (error) {
    if (proxyClaimForceDeleteAllowed(error)) {
      pendingClaimForceId.value = id;
    } else {
      pendingClaimError.value = translateApiError(error, t);
    }
  } finally {
    pendingClaimBusyId.value = "";
    pendingClaimAction.value = undefined;
  }
}

async function forceCancelProxyClaim() {
  const id = pendingClaimForceId.value;
  if (!id || pendingClaimBusyId.value) return;
  pendingClaimBusyId.value = id;
  pendingClaimAction.value = "force-cancel";
  pendingClaimError.value = "";
  try {
    const result = await cancelControlPlaneProxyClaim(id, true);
    await pendingProxyClaims.refetch();
    if (!result.deleted && pendingProxyClaims.data.value?.some((claim) => claim.claimId === id)) {
      pendingClaimError.value = t("settings.controlPlaneProxy.forceCancelFailed");
      return;
    }
    pendingClaimForceId.value = "";
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t), "error");
  } finally {
    pendingClaimBusyId.value = "";
    pendingClaimAction.value = undefined;
  }
}

async function setUpdateChannel(value: string) {
  if (value !== "stable" && value !== "beta" && value !== "alpha") return;
  try {
    const saved = await updateControlPlaneSettings({ updateChannel: value });
    queryClient.setQueryData<ControlPlaneSettings>(["control-plane-settings"], saved);
    for (const key of Object.keys(updateChecks)) delete updateChecks[key];
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
  }
}

async function setDiagnosticLogs(enabled: boolean) {
  if (savingDiagnosticLogs.value || enabled === diagnosticLogs.value) return;
  savingDiagnosticLogs.value = true;
  try {
    const saved = await updateControlPlaneSettings({ diagnosticLogs: enabled });
    queryClient.setQueryData<ControlPlaneSettings>(["control-plane-settings"], saved);
    showControlPlaneToast(t(enabled ? "settings.diagnosticLogs.enabledMessage" : "settings.diagnosticLogs.disabledMessage"), "success");
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
  } finally {
    savingDiagnosticLogs.value = false;
  }
}

async function exportDiagnosticLogs() {
  if (exportingDiagnosticLogs.value) return;
  exportingDiagnosticLogs.value = true;
  try {
    const { blob, filename } = await downloadControlPlaneDiagnosticLogs();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    showControlPlaneToast(t("settings.diagnosticLogs.exported"), "success");
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
  } finally {
    exportingDiagnosticLogs.value = false;
  }
}

const serverUpdateNode = computed(() => (nodes.data.value || []).find((node) => isControlPlaneBuiltinNode(node)));
const serverUpdateNodeId = computed(() => serverUpdateNode.value?.id || "");
const isDesktopApp = Boolean((window as Window & { taskHandoffDesktop?: unknown }).taskHandoffDesktop);
const serverUpdatesAvailable = computed(() => Boolean(serverUpdateNodeId.value && !isDesktopApp));
const serverUnavailableReason = computed(() => isDesktopApp ? t("settings.appearance.desktopReleaseOnly") : t("settings.appearance.builtinServerUnavailable"));
const serverUpdateQueryNodeId = computed(() => serverUpdatesAvailable.value ? serverUpdateNodeId.value : "");
const serverUpdateQuery = useServerUpdateCheckQuery(serverUpdateQueryNodeId, updateChannel);
const serverUpdateCheck = computed(() => serverUpdateQuery.data.value);
const serverCurrentVersion = computed(() => serverUpdateNodeId.value ? nodeBuild(serverUpdateNodeId.value)?.packageVersion : undefined);
const nodeAgentInstallVersion = computed(() => {
  const version = serverCurrentVersion.value?.trim();
  return version && version !== "unknown" ? version : undefined;
});
const serverUpdateJob = computed(() => updateJobs.value.find((job) => job.nodeId === serverUpdateNodeId.value));
const checkingServerUpdate = computed(() => serverUpdateQuery.isFetching.value);
const applyingServerUpdate = computed(() => applyingUpdateNodeId.value === serverUpdateNodeId.value);

watch(() => props.nodeUpdateSignal, (signal) => {
  if (!signal) return;
  const visible = settingsSection.value === "basic" ? serverUpdateNodeId.value : selectedNode.value?.id;
  refreshManagedUpdateJobsFromEvent(signal.nodeId, visible);
});

async function checkServerUpdate() {
  if (serverUpdatesAvailable.value) await serverUpdateQuery.refetch();
}

async function applyServerUpdate() {
  if (serverUpdatesAvailable.value) await applyManagedUpdate(serverUpdateNodeId.value, serverUpdateCheck.value);
}

async function runDesktopUpdateAction(action: () => Promise<void>) {
  try {
    await action();
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
  }
}

async function setDesktopUpdateChannel(value: string) {
  if (value !== "stable" && value !== "beta" && value !== "alpha") return;
  await runDesktopUpdateAction(() => desktopUpdates.setChannel(value as DesktopUpdateChannel));
}

async function setDesktopSilentDownload(enabled: boolean) {
  await runDesktopUpdateAction(() => desktopUpdates.setSilentDownload(enabled));
}

const nodeDetailActions = computed(() => ({
  checkRuntime,
  checkSettingsNode,
  checkManagedUpdate,
  applyManagedUpdate,
  connectSelectedNodeToRemote,
  createPairingInviteForNode,
  loadNodeImages,
  loadControlPlaneAccess,
  loadManagedUpdateJobs,
  openInstanceSettings: (instanceId: string) => emit("openInstanceSettings", instanceId),
  openNodeRename,
  removeNode,
  removeNodeLocalFolder,
  renameNodeLocalFolder,
  removeRemoteKey,
  removeControlPlaneConnection,
  removeRuntime,
  saveExternalListener,
  setNodeConnection,
  setModelRelayEnabled,
  setModelRelayImagePruningEnabled,
  setModelRelayImagePruningOnTooLarge,
  setModelRelayUnknownModelPolicy,
  saveModelRelayImagePruning,
  submitNodeLocalFolder,
  setUpdateChannel,
  updateExternalListenerDraft,
  updateModelRelayImagePruningNumber,
  updateRemoteConnect,
}));

const nodeDetailBusy = computed(() => ({
  connectionAction: nodeConnectionAction(selectedNode.value?.id || ""),
  checkingUpdateNodeId: checkingUpdateNodeId.value,
  applyingUpdateNodeId: applyingUpdateNodeId.value,
  checkingRuntimeId: checkingRuntimeId.value,
  connectingRemoteNodeId: connectingRemoteNodeId.value,
  creatingNodeLocalFolder: creatingNodeLocalFolder.value,
  creatingPairingInviteNodeId: creatingPairingInviteNodeId.value,
  deletingNodeId: deletingNodeId.value,
  deletingNodeLocalFolderId: deletingNodeLocalFolderId.value,
  renamingNodeLocalFolderId: renamingNodeLocalFolderId.value,
  deletingRemoteKeyId: deletingRemoteKeyId.value,
  deletingControlPlaneConnectionId: deletingControlPlaneConnectionId.value,
  deletingRuntimeId: deletingRuntimeId.value,
  loadingNodeImagesId: loadingNodeImagesId.value,
  loadingRemoteKeysNodeId: loadingRemoteKeysNodeId.value,
  loadingExternalListener: loadingExternalListener.value,
  loadingModelRelay: loadingModelRelay.value,
  renamingNodeId: renamingNodeId.value,
  savingExternalListener: savingExternalListener.value,
  savingModelRelay: savingModelRelay.value,
}));

const nodeDetailResources = computed(() => ({
  canConnectRemote: canConnectRemote.value,
  images: nodeImages.value,
  imagesError: nodeImageError.value,
  instances: selectedNodeInstances.value,
  localFoldersError: nodeLocalFolders.error.value && isNodeConnectionEnabled(selectedNode.value) ? errorText(nodeLocalFolders.error.value) : "",
  localFolders: nodeLocalFolders.data.value || [],
  remoteConnect,
  remoteConnectResultByNodeId,
  controlPlanePairings: selectedNode.value ? controlPlanePairingsByNodeId[selectedNode.value.id] || [] : [],
  controlPlaneConnections: selectedNode.value ? controlPlaneConnectionsByNodeId[selectedNode.value.id] || [] : [],
  remoteKeysError: selectedNode.value ? remoteKeysErrorByNodeId[selectedNode.value.id] || "" : "",
  diagnostics: selectedNode.value ? nodeDiagnosticsByNodeId.value[selectedNode.value.id] || [] : [],
  externalListener: externalListener.value,
  externalListenerBindScope: externalListenerBindScope.value,
  externalListenerError: externalListenerError.value,
  externalListenerPort: externalListenerPort.value,
  modelRelay: modelRelay.value,
  imagePruningDraft: imagePruningDraft.value,
  modelRelayError: modelRelayError.value,
  modelRelaySupported: selectedNodeSupportsModelRelay.value,
  modelRelayImagePruningSupported: selectedNodeSupportsModelRelayImagePruning.value,
  modelRelayUnknownModelPolicySupported: selectedNodeSupportsModelRelayUnknownModelPolicy.value,
  runtimes: selectedNodeRuntimes.value,
  selectedImageNodeId: selectedImageNodeId.value,
  selectedNodeIsLocal: selectedNodeIsLocal.value,
  updateChannel: updateChannel.value,
  updateChecks,
  updateJobs: updateJobs.value,
}));

const nodeDetailStatus = {
  build: nodeBuild,
  buildLabel: nodeBuildLabel,
  buildTitle: nodeBuildTitle,
  eventTransport: nodeEventTransport,
  isBuiltinNode: isControlPlaneBuiltinNode,
  locationLabel: nodeLocationLabel,
  nameById: nodeNameById,
  packageLabel: nodePackageLabel,
  protocolLabel: nodeProtocolLabel,
  statusLabel: nodeStatusLabel,
  statusVariant: nodeStatusVariant,
};

watch(
  () => selectedNode.value?.id,
  (nodeId, previousNodeId) => {
    if (previousNodeId && nodeId !== previousNodeId) resetNodeRename();
    if (nodeId) {
      void loadControlPlaneAccess(nodeId);
      void loadManagedUpdateJobs(nodeId);
    }
  },
  { immediate: true },
);

const handledInitialNodeIntent = ref("");
watch(
  () => [props.initialNodeId || "", props.initialNodeAction || "", nodes.data.value] as const,
  ([nodeId, action, nodeItems]) => {
    if (!nodeId) return;
    const intentKey = `${nodeId}:${action}`;
    if (handledInitialNodeIntent.value === intentKey) return;
    const target = (nodeItems || []).find((node) => node.id === nodeId);
    if (!target) return;
    handledInitialNodeIntent.value = intentKey;
    selectRegistryNode(nodeId);
    if (action === "rename") {
      void nextTick(() => {
        if (selectedNode.value?.id === nodeId) openNodeRename(target);
      });
    }
  },
  { immediate: true },
);

async function setSettingsSection(section: SettingsSection) {
  if (section !== "nodes") closeNodeStorageFolderPicker();
  settingsSection.value = section;
  emit("section-change", section);
  clearNodeFeedback();
  publicBaseUrlMessage.value = "";
  if (section === "chat") {
    await refreshChat();
  }
  if (section === "basic" && serverUpdateNodeId.value) {
    await loadManagedUpdateJobs(serverUpdateNodeId.value);
  }
}

function setThemePreference(theme: ThemePreference) {
  themePreference.value = theme;
  saveThemePreference(theme);
}

function setColorTheme(theme: ColorTheme) {
  saveColorTheme(theme);
}

function detectPublicBaseUrl() {
  publicBaseUrl.value = window.location.origin;
  publicBaseUrlMessage.value = t("settings.publicAccess.currentFilled");
}

async function savePublicBaseUrl() {
  if (savingPublicBaseUrl.value) {
    return;
  }
  savingPublicBaseUrl.value = true;
  publicBaseUrlMessage.value = "";
  try {
    const saved = await updateControlPlaneSettings({ publicBaseUrl: publicBaseUrl.value.trim() || undefined });
    publicBaseUrl.value = saved.publicBaseUrl || "";
    publicBaseUrlMessage.value = t("settings.publicAccess.saved");
    await queryClient.invalidateQueries({ queryKey: ["control-plane-settings"] });
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
  } finally {
    savingPublicBaseUrl.value = false;
  }
}

function validMentionTrigger(value: string) {
  return Array.from(value).length === 1 && !/[\p{L}\p{N}\s/\\]/u.test(value);
}

function resetTriggerSettings() {
  commandTrigger.value = "/";
  mentionTrigger.value = "@";
  triggerSettingsMessage.value = t("settings.composer.defaultsReady");
  triggerSettingsMessageError.value = false;
}

async function saveTriggerSettings() {
  if (savingTriggerSettings.value || !triggerSettingsDirty.value || !validMentionTrigger(mentionTrigger.value) || !validCommandTrigger(commandTrigger.value)) return;
  savingTriggerSettings.value = true;
  triggerSettingsMessage.value = "";
  triggerSettingsMessageError.value = false;
  try {
    const saved = await updateControlPlaneSettings({
      commandTrigger: commandTrigger.value,
      mentionTrigger: mentionTrigger.value,
    });
    commandTrigger.value = saved.commandTrigger;
    mentionTrigger.value = saved.mentionTrigger;
    triggerSettingsMessage.value = t("settings.composer.saved");
    queryClient.setQueryData<ControlPlaneSettings>(["control-plane-settings"], saved);
  } catch (error) {
    triggerSettingsMessage.value = errorText(error);
    triggerSettingsMessageError.value = true;
    showControlPlaneToast(triggerSettingsMessage.value, "error");
  } finally {
    savingTriggerSettings.value = false;
  }
}

function validCommandTrigger(value: string) {
  return Array.from(value).length === 1 && !/[\p{L}\p{N}\s\\]/u.test(value) && value !== mentionTrigger.value;
}

async function refreshChat() {
  await invalidateControlPlaneDomains(queryClient, ["chat"]);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function nodeAgent(nodeId: string) {
  const checkedAgent = asRecord(nodeStatusById[nodeId]?.agent);
  if (checkedAgent) {
    return checkedAgent;
  }
  const node = (nodes.data.value || []).find((item) => item.id === nodeId);
  return asRecord(node?.capabilities["agent"]);
}

function nodeBuild(nodeId: string): Partial<BuildInfo> | undefined {
  return asRecord(nodeAgent(nodeId)?.build) as Partial<BuildInfo> | undefined;
}

function nodeProtocolLabel(nodeId: string) {
  const protocolVersion = nodeAgent(nodeId)?.protocolVersion;
  return typeof protocolVersion === "string" && protocolVersion ? protocolVersion : nodeBuild(nodeId)?.protocolVersion || t("common.status.unknown");
}

function nodeBuildLabel(nodeId: string) {
  const build = nodeBuild(nodeId);
  return build?.buildId || build?.gitCommit?.slice(0, 12) || t("common.status.unknown");
}

function nodePackageLabel(nodeId: string) {
  return nodeBuild(nodeId)?.packageVersion || t("common.status.unknown");
}

function nodeEventTransport(nodeId: string): NodeAgentEventTransportHealth | undefined {
  const value = asRecord(nodeAgent(nodeId)?.eventTransport);
  if (!value || !["healthy", "congested", "recovering"].includes(String(value.status))) return undefined;
  return value as NodeAgentEventTransportHealth;
}

function nodeBuildTitle(nodeId: string) {
  const build = nodeBuild(nodeId);
  return [
    `${t("settings.nodeDetail.protocol")}: ${nodeProtocolLabel(nodeId)}`,
    `${t("settings.nodeDetail.build")}: ${nodeBuildLabel(nodeId)}`,
    `${t("settings.nodeDetail.package")}: ${nodePackageLabel(nodeId)}`,
    build?.imageRef ? `${t("settings.nodeDetail.image")}: ${build.imageRef}` : undefined,
    build?.builtAt ? `${t("settings.nodeDetail.built")}: ${build.builtAt}` : undefined,
  ].filter(Boolean).join("\n");
}

function nodeRuntimeSummary(nodeId: string) {
  const count = nodeRuntimeItems.value.filter((runtime) => runtime.nodeId === nodeId).length;
  return t("settings.nodeDetail.runtimeCount", { count });
}

function nodeInstanceSummary(nodeId: string) {
  const instances = boardItems.value.filter((instance) => instance.nodeId === nodeId);
  const node = (nodes.data.value || []).find((item) => item.id === nodeId);
  if (node?.connectionEnabled === false) return t("settings.nodeDetail.instanceNodeDisconnected");
  const running = instances.filter((instance) => instance.status === "running").length;
  return t("settings.nodeDetail.runningCount", { running, total: instances.length });
}

function nodeStatusValue(nodeId: string) {
  const node = (nodes.data.value || []).find((item) => item.id === nodeId);
  if (node?.connectionEnabled === false) return "disconnected";
  if (nodeEventTransport(nodeId)?.status === "congested") return "degraded";
  return nodeStatusById[nodeId]?.status || node?.status || "unknown";
}

function nodeStatusLabel(nodeId: string) {
  if (nodeStatusValue(nodeId) === "disconnected") return t("instances.list.nodeDisconnected");
  return translateStatus(connectionStatusKeys, nodeStatusValue(nodeId), t);
}

function nodeStatusVariant(nodeId: string) {
  return nodeStatusValue(nodeId) === "online" ? "default" : "secondary";
}

function nodeStatusClass(nodeId: string) {
  return `status-${nodeStatusValue(nodeId)}`;
}

function refreshNodeConnectionDiagnostics(open: boolean, nodeId?: string) {
  if (!open) return;
  if (nodeId) void checkSettingsNode(nodeId);
  else void nodes.refetch();
}

function updateRemoteConnect(field: "controlPlaneUrl" | "joinToken" | "controlPlaneName", value: string) {
  remoteConnect[field] = value;
}

function errorText(error: unknown) {
  const fallback = error instanceof Error ? error.message : String(error);
  return translateApiError(error, t, fallback);
}
</script>

<style scoped>
.control-settings-page {
  --settings-content-max-width: 1080px;
  --settings-top-fade-height: 18px;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  align-items: start;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  gap: 0;
  background: var(--control-plane-settings-background,
    radial-gradient(circle at 62% -10%, var(--brand-accent-soft), transparent 28rem),
    var(--surface-inset));
  color: var(--text);
  padding: 18px 18px 0;
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.settings-section-scroll {
  align-self: stretch;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.settings-section-scroll :deep([data-task-handoff-scroll-viewport] > div) {
  min-width: 100%;
  min-height: 100%;
}

.settings-section-scroll-content {
  min-width: 0;
}

.control-settings-page-actions {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  position: relative;
  min-width: 0;
  gap: 10px;
}

.control-settings-back {
  flex: none;
}

.control-settings-group {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  align-self: stretch;
  min-width: 0;
  min-height: 0;
}

.control-settings-group-navigation {
  width: min(100%, var(--settings-content-max-width));
  min-width: 0;
  margin-inline: auto;
  padding-top: var(--settings-top-fade-height);
}

.control-settings-group-tabs {
  width: fit-content;
  max-width: 100%;
  height: 32px;
  min-height: 32px;
  gap: 1px;
  overflow-x: auto;
  scrollbar-width: none;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-inset);
  padding: 2px;
}

.control-settings-group-tabs::-webkit-scrollbar {
  display: none;
}

.control-settings-group-tabs :deep(button) {
  flex: 0 0 auto;
  height: 26px;
  min-height: 26px;
  border-radius: 5px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  padding: 0 10px;
}

.control-settings-group-tabs :deep(button:not([data-state="active"]):hover) {
  background: var(--surface-hover);
  color: var(--text-strong);
}

.control-settings-group-tabs :deep(button[data-state="active"]) {
  background: var(--surface-active);
  color: var(--text-strong);
  box-shadow: none;
}

.control-settings-group-content {
  min-width: 0;
  min-height: 0;
  height: 100%;
  margin: 0;
}

.control-settings-tabs,
.source-toggle {
  display: inline-flex;
  align-items: center;
  width: fit-content;
  height: 32px;
  min-height: 32px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-inset);
  padding: 2px;
}

.control-settings-tabs {
  align-self: start;
  gap: 1px;
}

.control-settings-tabs button,
.control-settings-tab-measure,
.source-toggle button {
  display: inline-flex;
  align-items: center;
  height: 26px;
  min-height: 26px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 12px;
  font-weight: 750;
  padding: 0 10px;
  white-space: nowrap;
}

.control-settings-tabs-measure {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
}

.control-settings-section-trigger {
  display: flex;
  flex: 0 1 320px;
  justify-content: space-between;
  min-width: 0;
}

.control-settings-section-trigger span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.control-settings-section-menu) {
  width: min(320px, var(--reka-dropdown-menu-content-available-width));
  max-height: min(440px, var(--reka-dropdown-menu-content-available-height));
  overflow: hidden;
}

:global(.control-settings-section-menu-scroll) {
  height: min(calc(var(--settings-section-count) * 32px + 8px), calc(var(--reka-dropdown-menu-content-available-height) - 8px));
}

:global(.control-settings-section-menu-list) {
  padding: 4px;
}

.source-toggle button {
  min-height: 26px;
  padding: 0 9px;
}

.control-settings-tabs button:hover,
.control-settings-tabs button:focus-visible,
.control-settings-tabs button[data-state="active"],
.source-toggle button:hover,
.source-toggle button:focus-visible,
.source-toggle button.active {
  background: var(--surface-active);
  color: var(--text-strong);
  outline: none;
}

.node-management-grid {
  display: grid;
  grid-template-columns: minmax(280px, 0.78fr) minmax(0, 1.22fr);
  align-items: start;
  gap: 18px;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  width: calc(100% + var(--settings-scrollbar-outset, 16px));
  margin-right: calc(-1 * var(--settings-scrollbar-outset, 16px));
  padding-top: var(--settings-top-fade-height);
  padding-right: var(--settings-scrollbar-outset, 16px);
}

.node-list-panel,
.node-detail-panel {
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  max-height: 100%;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: transparent;
  padding: 0;
}

.node-detail-panel {
  overflow: visible;
}

.node-list-panel {
  grid-template-rows: auto auto minmax(0, 1fr);
  gap: 10px;
}

.node-list-panel > .section-head > span {
  font-weight: 500;
}

.node-list {
  min-height: 0;
  overflow: hidden;
}

.settings-scroll-content {
  display: grid;
  align-content: start;
  gap: 8px;
  min-height: 100%;
}

.node-list-section {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
}

.node-list-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  border-bottom: 1px solid var(--line);
  background: var(--surface-subtle);
  color: var(--text-strong);
  padding: 9px 12px;
}

.node-list-section-head > span {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  font-weight: 500;
}

.node-list-section-head > small {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.node-list-incomplete {
  border-color: var(--line-strong);
  background: color-mix(in srgb, var(--status-warning-bg) 28%, var(--surface-raised));
}

.node-list-registered > .settings-empty { padding: 12px; }

.node-list-incomplete .cloud-node-trust-entry + .cloud-node-trust-entry {
  border-top: 1px solid var(--line);
}

.node-list-item {
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr);
  gap: 9px;
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 12px;
  text-align: left;
}

.node-list-item + .node-list-item {
  border-top: 1px solid var(--line);
}

.node-list-item:hover,
.node-list-item:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.node-list-item.active {
  background: var(--surface-active);
  box-shadow: inset 3px 0 0 var(--brand-accent);
}

.node-list-item > span:nth-child(2) {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.node-list-item strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-list-item small,
.node-list-item code {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-status-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--text-subtle);
  margin-top: 4px;
  box-shadow: 0 0 0 3px var(--surface-subtle);
}

.node-status-dot.status-online {
  background: var(--status-success);
  box-shadow: 0 0 0 3px var(--brand-accent-soft);
}

.node-status-dot.status-offline,
.node-status-dot.status-failed {
  background: var(--status-danger);
  box-shadow: 0 0 0 3px var(--status-danger-bg);
}

.node-status-dot.status-disconnected {
  background: var(--text-muted);
  box-shadow: 0 0 0 3px var(--surface-subtle);
}

.node-list-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  grid-column: 2;
  min-width: 0;
}

.node-diagnostic-badge {
  display: inline-flex;
  cursor: help;
  outline: none;
}

:global(.node-diagnostic-tooltip) {
  min-width: 230px;
  max-width: min(360px, 80vw);
  border: 1px solid var(--line-strong) !important;
  background: var(--surface-inset) !important;
  color: var(--text) !important;
  box-shadow: var(--shadow-popover);
}

:global(.node-diagnostic-tooltip-grid) {
  display: grid;
  gap: 7px;
}

:global(.node-diagnostic-tooltip-grid span) {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

:global(.node-diagnostic-tooltip-grid b),
:global(.node-diagnostic-tooltip-grid em) {
  overflow: hidden;
  font-size: 11px;
  font-style: normal;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.node-diagnostic-tooltip-grid b) {
  color: var(--text-muted) !important;
  font-weight: 750;
}

:global(.node-diagnostic-tooltip-grid em) {
  color: var(--text-strong) !important;
  font-weight: 650;
}

.node-list-connection-diagnostics {
  margin-top: 9px;
  border-top: 1px solid var(--line-subtle);
  padding-top: 9px;
}

:global(.node-add-menu) {
  width: 280px;
}

:global(.node-add-menu-item) {
  align-items: flex-start !important;
  min-height: 50px;
  padding: 8px 10px !important;
}

:global(.node-add-menu-item > svg) {
  flex: 0 0 auto;
  margin-top: 2px;
}

:global(.node-add-menu-item > span) {
  display: grid;
  flex: 1 1 auto;
  gap: 2px;
  min-width: 0;
}

:global(.node-onboarding-menu-badge) {
  flex: 0 0 auto;
  align-self: center;
  white-space: nowrap;
}

:global(.node-add-menu-item strong),
:global(.node-add-menu-item small) {
  overflow: hidden;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.node-add-menu-item strong) {
  color: inherit;
  font-size: 12px;
  font-weight: 750;
}

:global(.node-add-menu-item small) {
  color: var(--text-muted);
  font-size: 11px;
}

.remote-node-dialog {
  width: min(520px, calc(100vw - 36px));
  max-height: calc(100dvh - 36px);
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
}

:global(.node-rename-dialog.node-rename-dialog) {
  width: min(460px, calc(100vw - 36px)) !important;
}

.node-rename-form {
  display: grid;
  gap: 10px;
}

.node-rename-form > label {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 750;
}

.node-rename-form .control-plane-error {
  margin: 0;
}

.remote-node-form {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  gap: 14px;
  min-height: 0;
}

.remote-node-form-scroll { min-height: 0; }
.remote-node-form-content { display: grid; gap: 14px; padding-right: 10px; }

.remote-node-form label,
.remote-node-field {
  display: grid;
  gap: 7px;
}

.remote-node-form label > span,
.remote-node-field > label {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 750;
}

.remote-node-mode-tabs { width: 100%; }
.remote-node-mode-tabs :deep(button) { flex: 1; }
.remote-node-mode-content { display: grid; gap: 12px; margin-top: 12px; }
.proxy-token-input { position: relative; }
.proxy-token-input .control-plane-input { padding-right: 40px; }
.proxy-token-input button { position: absolute; top: 1px; right: 1px; width: 32px; height: 32px; }
.proxy-trust-notice { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface-inset); font-size: 12px; line-height: 1.5; }
.proxy-trust-notice svg { flex: none; color: var(--warning, var(--text-muted)); }
.proxy-trust-confirmation { grid-template-columns: auto minmax(0, 1fr) !important; align-items: start; color: var(--text); font-size: 12px; line-height: 1.5; }
.pending-proxy-state, .pending-proxy-claims { font-size: 12px; }
.pending-proxy-state { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.pending-proxy-claims { display: grid; gap: 6px; min-height: 0; border: 1px solid var(--status-warning); border-radius: 7px; background: var(--status-warning-bg); padding: 9px; }
.pending-proxy-heading { display: flex; align-items: center; gap: 6px; color: var(--text-strong); }
.pending-proxy-claims > p { margin: 0; color: var(--text-muted); }
.pending-proxy-list { max-height: min(180px, max(88px, calc(100dvh - 480px))); }
.pending-proxy-list-content { min-width: 0; padding-right: 10px; }
.pending-proxy-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 8px; border-top: 1px solid var(--border); }
.pending-proxy-row > span { min-width: 0; overflow-wrap: anywhere; }
.pending-proxy-row > div { display: flex; gap: 6px; }
.proxy-spin { animation: proxy-spin 0.8s linear infinite; }
@keyframes proxy-spin { to { transform: rotate(360deg); } }

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.section-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.section-head > span,
.modal-section label span,
.project-model-picker > span {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 750;
}

.section-head > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.section-head .inline-flex {
  flex: 0 0 auto;
}

.section-head button:not(.inline-flex) {
  border: 0;
  background: transparent;
  color: var(--status-success);
  cursor: pointer;
  font-size: 12px;
  font-weight: 800;
  padding: 0;
}

.section-head button:not(.inline-flex):hover,
.section-head button:not(.inline-flex):focus-visible {
  color: var(--brand-accent);
  outline: none;
}

.local-image-list {
  min-height: 0;
}

.local-image-list {
  max-height: min(470px, calc(100vh - 330px));
}

.runtime-image-panel {
  display: grid;
  gap: 10px;
  border-top: 1px solid var(--line);
  margin-top: 12px;
  padding-top: 12px;
}

.local-image-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-raised);
  padding: 9px;
}

.settings-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 7px;
  min-width: 0;
  max-width: 100%;
}

.local-image-row > div:first-child {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.local-image-row strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.local-image-row span,
.image-meta-line {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.image-meta-line {
  line-height: 1.35;
}


.checkbox-row,
.project-model-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}

.modal-section .checkbox-row label {
  display: inline-flex;
  align-items: center;
  width: fit-content;
  gap: 7px;
  min-height: 32px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--surface-raised);
  color: var(--text-muted);
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  padding: 0 11px;
}

.modal-section .checkbox-row label:hover,
.modal-section .checkbox-row label:focus-within {
  border-color: var(--brand-accent);
  background: var(--surface-hover);
  color: var(--text-strong);
}

.modal-section .checkbox-row label:has([data-state="checked"]) {
  border-color: var(--brand-accent);
  background: var(--surface-active);
  color: var(--text-strong);
}

.project-model-picker label {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--surface-raised);
  color: var(--text-muted);
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  padding: 0 11px 0 34px;
}

.project-model-picker input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
  margin: 0;
}

.project-model-picker label::before {
  position: absolute;
  left: 11px;
  top: 50%;
  display: grid;
  width: 15px;
  height: 15px;
  place-items: center;
  border: 1px solid var(--text-subtle);
  border-radius: 4px;
  background: var(--surface-inset);
  color: transparent;
  content: "";
  font-size: 13px;
  font-weight: 900;
  line-height: 1;
  transform: translateY(-50%);
}

.project-model-picker label:hover,
.project-model-picker label:focus-within {
  border-color: var(--brand-accent);
  background: var(--surface-hover);
  color: var(--text-strong);
}

.project-model-picker label:has(input:focus-visible) {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset);
}

.project-model-picker label:has(input:checked) {
  border-color: var(--brand-accent);
  background: var(--surface-active);
  color: var(--text-strong);
}

.project-model-picker label:has(input:checked)::before {
  border-color: var(--brand-accent);
  background: var(--brand-accent-fill);
  color: var(--surface-inset);
  content: "✓";
}

.project-model-picker {
  margin-top: 5px;
}

.project-model-picker small {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 650;
}

.project-model-picker.create-picker {
  display: flex;
  margin-top: 0;
}

.modal-section label,
.inline-create {
  display: grid;
  gap: 7px;
}

.inline-create {
  gap: 9px;
}

.inline-create label > small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}

.settings-empty,
.settings-success,
.control-plane-error {
  margin: 0;
  font-size: 12px;
  font-weight: 650;
}

.settings-empty {
  color: var(--text-muted);
}

.settings-success {
  color: var(--status-success);
}

.control-plane-error {
  color: var(--status-danger);
}

.modal-section .list-filter {
  display: flex;
  grid-template-columns: none;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-raised);
  color: var(--text-muted);
  padding: 0 9px;
}

.modal-section .list-filter input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text-strong);
  font-size: 13px;
  outline: none;
}

.modal-section .list-filter input::placeholder {
  color: var(--text-subtle);
}

.modal-section .local-image-filter {
  margin-bottom: 0;
}

.modal-section .local-image-filter ~ .control-plane-error,
.modal-section .local-image-filter ~ .settings-success,
.modal-section .local-image-filter ~ .local-image-list {
  margin-top: 2px;
}

@media (max-width: 780px) {
  .node-management-grid {
    grid-template-columns: 1fr;
  }

  .control-settings-page {
    --settings-top-fade-height: 12px;
    padding: 12px 12px 0;
  }

}
</style>
<style src="./SettingsPageLayout.css"></style>
<style src="./SettingsPanelSurface.css"></style>
