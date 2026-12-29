<template>
  <section class="modal-section settings-panel-surface node-detail-panel">
    <Tabs v-if="selectedNode" v-model="activeTab" class="node-detail-tabs">
          <div class="node-detail-fixed-header">
            <div class="node-detail-header">
              <div class="node-detail-identity">
            <div class="node-detail-title-row">
              <strong :title="selectedNode.name">{{ selectedNode.name }}</strong>
              <Tooltip>
                <RekaTooltipTrigger
                  as="button"
                  type="button"
                  class="node-diagnostic-badge"
                  :aria-label="status.buildTitle(selectedNode.id)"
                >
                  <Badge :variant="status.statusVariant(selectedNode.id)">{{ status.statusLabel(selectedNode.id) }}</Badge>
                </RekaTooltipTrigger>
                <TooltipContent class="node-diagnostic-tooltip" align="start" side="bottom">
                  <div class="node-diagnostic-tooltip-grid">
                    <span><b>{{ t("settings.nodeDetail.protocol") }}</b><em>{{ status.protocolLabel(selectedNode.id) }}</em></span>
                    <span><b>{{ t("settings.nodeDetail.build") }}</b><em>{{ status.buildLabel(selectedNode.id) }}</em></span>
                    <span><b>{{ t("settings.nodeDetail.package") }}</b><em>{{ status.packageLabel(selectedNode.id) }}</em></span>
                    <span v-if="status.build(selectedNode.id)?.imageRef"><b>{{ t("settings.nodeDetail.image") }}</b><em>{{ status.build(selectedNode.id)?.imageRef }}</em></span>
                    <span v-if="status.build(selectedNode.id)?.builtAt"><b>{{ t("settings.nodeDetail.built") }}</b><em>{{ status.build(selectedNode.id)?.builtAt }}</em></span>
                  </div>
                  <NodeConnectionDiagnostics class="node-status-connection-diagnostics" :diagnostics="selectedNode.connectionDiagnostics" :event-transport="status.eventTransport(selectedNode.id)" />
                </TooltipContent>
              </Tooltip>
            </div>
              <Tooltip>
                <RekaTooltipTrigger
                  as="button"
                  type="button"
                  class="node-detail-inline-meta"
                  :aria-label="`${status.locationLabel(selectedNode)} · ${nodeEndpointDisplay(selectedNode.endpoint) || localizedStatus(nodeConnectionModeKeys, selectedNode.connectionMode)}`"
                >
                  <MapPin :size="13" aria-hidden="true" />
                  <span>{{ status.locationLabel(selectedNode) }}</span>
                  <span aria-hidden="true">·</span>
                  <code>{{ nodeEndpointDisplay(selectedNode.endpoint) || localizedStatus(nodeConnectionModeKeys, selectedNode.connectionMode) }}</code>
                </RekaTooltipTrigger>
                <TooltipContent class="node-detail-context-tooltip" align="start" side="bottom" :side-offset="6">
                  <div class="node-diagnostic-tooltip-grid">
                    <span><b>{{ t("settings.fields.location") }}</b><em>{{ status.locationLabel(selectedNode) }}</em></span>
                    <span><b>{{ t("settings.fields.endpoint") }}</b><em>{{ nodeEndpointDisplay(selectedNode.endpoint) || t("settings.nodeDetail.unknown") }}</em></span>
                    <span><b>{{ t("settings.nodeDetail.remote") }}</b><em>{{ localizedStatus(nodeConnectionModeKeys, selectedNode.connectionMode) }}</em></span>
                  </div>
                </TooltipContent>
              </Tooltip>
              </div>
              <div class="node-detail-header-actions">
                <Button variant="outline" size="sm" :aria-busy="headerActionState.connection.busy" :disabled="headerActionState.connection.disabled" @click="actions.setNodeConnection(selectedNode, selectedNode.connectionEnabled === false)">
                  <RefreshCw v-if="headerActionState.connection.busy" class="animate-spin motion-reduce:animate-none" :size="14" />
                  <Plug v-else-if="selectedNode.connectionEnabled === false" :size="14" />
                  <Unplug v-else :size="14" />
                  <span>{{ headerActionState.connection.label }}</span>
                </Button>
                <Button variant="outline" size="sm" :disabled="headerActionState.check.disabled" @click="actions.checkSettingsNode(selectedNode.id)">
                  <RefreshCw :size="14" />
                  <span>{{ headerActionState.check.label }}</span>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button
                      variant="outline"
                      size="icon-sm"
                      :aria-busy="headerActionState.menu.busy"
                      :aria-label="headerActionState.menu.label"
                      :disabled="headerActionState.menu.disabled"
                    >
                      <RefreshCw v-if="headerActionState.menu.busy" class="animate-spin motion-reduce:animate-none" :size="16" />
                      <MoreHorizontal v-else :size="16" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent class="node-detail-action-menu" align="end" :side-offset="6">
                    <DropdownMenuItem class="node-detail-action-item" :disabled="headerActionState.rename.disabled" @select="actions.openNodeRename(selectedNode)">
                      <Pencil />
                      <span>
                        <strong>{{ headerActionState.rename.label }}</strong>
                        <small>{{ t("settings.nodeDetail.renameDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem class="node-detail-action-item" :disabled="headerActionState.pairingInvite.disabled" @select="actions.createPairingInviteForNode(selectedNode.id)">
                      <KeyRound />
                      <span>
                        <strong>{{ headerActionState.pairingInvite.label }}</strong>
                        <small>{{ t("settings.nodeDetail.pairingDescription") }}</small>
                      </span>
                    </DropdownMenuItem>
                    <template v-if="headerActionState.canDelete">
                      <DropdownMenuSeparator />
                      <DropdownMenuItem class="node-detail-action-item danger" :disabled="headerActionState.remove.disabled" @select="actions.removeNode(selectedNode)">
                        <Trash2 />
                        <span>
                          <strong>{{ headerActionState.remove.label }}</strong>
                          <small>{{ t("settings.nodeDetail.removeDescription") }}</small>
                        </span>
                      </DropdownMenuItem>
                    </template>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            <TabsList class="node-detail-tab-list" :aria-label="t('settings.nodeDetail.sections')">
              <TabsTrigger v-for="tab in tabs" :key="tab.value" class="node-detail-tab-trigger" :value="tab.value">
                <component :is="tab.icon" :size="14" />
                <span>{{ tab.label }}</span>
              </TabsTrigger>
            </TabsList>
          </div>

      <ScrollArea class="node-detail-content">
        <div class="node-detail-content-inner">
          <TabsContent class="node-detail-tab-content" value="overview">
            <div v-if="canManageSecrets && supportsNodeNotifications(storageCapabilities)" class="node-detail-section">
              <div class="section-head"><span>{{ t('navigation.notifications.permissions') }}</span></div>
              <div class="node-notification-policy">
                <NotificationPolicy :key="selectedNode.id" :node="selectedNode" :version="notificationPolicyVersion"
                  :legacy="supportsSessionCompletionNotifications(storageCapabilities)" />
              </div>
            </div>
            <div class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.diagnostics") }}</span>
              </div>
              <div class="node-diagnostic-grid">
                <span><b>{{ t("settings.nodeDetail.protocol") }}</b><em>{{ status.protocolLabel(selectedNode.id) }}</em></span>
                <span><b>{{ t("settings.nodeDetail.build") }}</b><em>{{ status.buildLabel(selectedNode.id) }}</em></span>
                <span><b>{{ t("settings.nodeDetail.package") }}</b><em>{{ status.packageLabel(selectedNode.id) }}</em></span>
                <span v-if="status.build(selectedNode.id)?.imageRef"><b>{{ t("settings.nodeDetail.image") }}</b><em>{{ status.build(selectedNode.id)?.imageRef }}</em></span>
                <span v-if="status.build(selectedNode.id)?.builtAt"><b>{{ t("settings.nodeDetail.built") }}</b><em>{{ status.build(selectedNode.id)?.builtAt }}</em></span>
              </div>
            </div>
            <div v-if="resources.diagnostics.length" class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.diagnosticLog", { count: resources.diagnostics.length }) }}</span>
              </div>
              <div class="node-diagnostic-log">
                <div v-for="entry in resources.diagnostics" :key="`${entry.method}-${entry.route}-${entry.code}-${entry.message}`" class="node-diagnostic-log-entry">
                  <div>
                    <Badge variant="secondary">{{ entry.code }}</Badge>
                    <code>{{ entry.method }} {{ entry.route }}</code>
                    <!-- i18n-audit-allow-next-line protocol-name: HTTP status code label -->
                    <small v-if="entry.statusCode">HTTP {{ entry.statusCode }}</small>
                  </div>
                  <p>{{ entry.message }}</p>
                  <ul v-if="entry.issues?.length">
                    <li v-for="issue in entry.issues" :key="`${issue.path}-${issue.message}`">
                      <!-- i18n-audit-allow-next-line code-token: protocol issue path fallback -->
                      <code>{{ issue.path || "payload" }}</code>
                      <span>{{ issue.message }}</span>
                    </li>
                  </ul>
                </div>
              </div>
            </div>
            <div v-if="status.isBuiltinNode(selectedNode)" class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.tcpListener") }}</span>
                <Badge v-if="resources.externalListener" :variant="resources.externalListener.status === 'listening' ? 'default' : 'secondary'">
                  {{ localizedStatus(externalListenerStatusKeys, resources.externalListener.status) }} · {{ localizedStatus(externalListenerSourceKeys, resources.externalListener.source) }}
                </Badge>
              </div>
              <div class="node-detail-section-body">
              <div class="node-listener-form">
                <label>
                  <span>{{ t("settings.nodeDetail.listenOn") }}</span>
                  <ControlPlaneSelect :model-value="resources.externalListenerBindScope" @update:model-value="actions.updateExternalListenerDraft('bindScope', $event)">
                    <ControlPlaneSelectItem value="loopback">{{ t("settings.nodeDetail.loopback") }}</ControlPlaneSelectItem>
                    <ControlPlaneSelectItem value="all-ipv4">{{ t("settings.nodeDetail.allIpv4") }}</ControlPlaneSelectItem>
                  </ControlPlaneSelect>
                </label>
                <label>
                  <span>{{ t("settings.nodeDetail.port") }}</span>
                  <ControlPlaneInput :model-value="resources.externalListenerPort" inputmode="numeric" placeholder="8091" @update:model-value="actions.updateExternalListenerDraft('port', $event)" />
                </label>
                <Button variant="outline" size="sm" :disabled="busy.loadingExternalListener || busy.savingExternalListener" @click="actions.saveExternalListener">
                  <ServerCog :size="14" />
                  <span>{{ busy.savingExternalListener ? t("settings.nodeDetail.applying") : busy.loadingExternalListener ? t("settings.nodeDetail.loading") : t("settings.nodeDetail.apply") }}</span>
                </Button>
              </div>
              <p v-if="resources.externalListenerBindScope === 'all-ipv4'" class="node-listener-warning">
                {{ t("settings.nodeDetail.listenerWarning") }}
              </p>
              <!-- i18n-audit-allow-next-line code-token: listener endpoint template -->
              <code v-if="resources.externalListener" class="node-listener-endpoint">http://&lt;host-ip-or-dns&gt;:{{ resources.externalListener.port }}</code>
              <p v-if="resources.externalListener?.error || resources.externalListenerError" class="control-plane-error">{{ resources.externalListenerError || resources.externalListener?.error }}</p>
              </div>
            </div>
            <div class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.modelRelay") }}</span>
                <Badge v-if="resources.modelRelaySupported && resources.modelRelay" :variant="resources.modelRelay.enabled ? 'default' : 'secondary'">
                  {{ resources.modelRelay.enabled ? t("settings.nodeDetail.modelRelayOn") : t("settings.nodeDetail.modelRelayOff") }}
                </Badge>
              </div>
              <div class="node-detail-section-body">
              <p class="node-relay-description">{{ t("settings.nodeDetail.modelRelayDescription") }}</p>
              <label v-if="resources.modelRelaySupported" class="node-relay-toggle">
                <Checkbox
                  :model-value="resources.modelRelay?.enabled === true"
                  :disabled="busy.loadingModelRelay || busy.savingModelRelay || !resources.modelRelay"
                  @update:model-value="(value) => actions.setModelRelayEnabled(value === true)"
                />
                <span>
                  <strong>{{ t("settings.nodeDetail.modelRelayEnable") }}</strong>
                  <small v-if="resources.modelRelay?.enabled">{{ t("settings.nodeDetail.modelRelayEnabledHint") }}</small>
                  <small v-else-if="resources.modelRelay?.source === 'default'">{{ t("settings.nodeDetail.modelRelayDefaultHint") }}</small>
                  <small v-else>{{ t("settings.nodeDetail.modelRelayDisabledHint") }}</small>
                </span>
              </label>
              <p v-else class="node-relay-description node-relay-upgrade">{{ t("settings.nodeDetail.modelRelayUnsupported") }}</p>
              <div v-if="resources.modelRelaySupported && resources.modelRelayUnknownModelPolicySupported" class="node-relay-policy">
                <label>
                  <span>{{ t("settings.nodeDetail.modelRelayUnknownModelPolicy") }}</span>
                  <ControlPlaneSelect
                    :model-value="resources.modelRelay?.unknownModelPolicy || 'passthrough'"
                    :disabled="busy.loadingModelRelay || busy.savingModelRelay || !resources.modelRelay"
                    @update:model-value="(value) => actions.setModelRelayUnknownModelPolicy(value === 'reject' ? 'reject' : 'passthrough')"
                  >
                    <ControlPlaneSelectItem value="passthrough">{{ t("settings.nodeDetail.modelRelayUnknownModelPassthrough") }}</ControlPlaneSelectItem>
                    <ControlPlaneSelectItem value="reject">{{ t("settings.nodeDetail.modelRelayUnknownModelReject") }}</ControlPlaneSelectItem>
                  </ControlPlaneSelect>
                </label>
                <small>{{ t("settings.nodeDetail.modelRelayUnknownModelPolicyHint") }}</small>
              </div>
              <div v-if="resources.modelRelaySupported" class="node-relay-group">
                <div class="node-relay-group-head">
                  <strong>{{ t("settings.nodeDetail.modelRelayConcurrency") }}</strong>
                </div>
                <template v-if="resources.modelRelayConcurrencySupported && resources.modelRelay?.concurrency">
                  <div class="node-relay-group-grid">
                    <label>
                      <span>{{ t("settings.nodeDetail.modelRelayConcurrencyPerInstance") }}</span>
                      <ControlPlaneInput v-model="perInstanceLimit" type="number" min="1" step="1" inputmode="numeric"
                        :disabled="busy.loadingModelRelay || busy.savingModelRelay" :aria-invalid="!concurrencyDraft" />
                    </label>
                    <label>
                      <span>{{ t("settings.nodeDetail.modelRelayConcurrencyTotal") }}</span>
                      <ControlPlaneInput v-model="nodeLimit" type="number" min="1" step="1" inputmode="numeric"
                        :disabled="busy.loadingModelRelay || busy.savingModelRelay" :aria-invalid="!concurrencyDraft" />
                    </label>
                  </div>
                  <p v-if="!concurrencyDraft" class="node-relay-group-error" role="alert">{{ t("settings.nodeDetail.modelRelayConcurrencyInvalid") }}</p>
                  <div class="node-relay-group-actions">
                    <Button variant="outline" size="sm"
                      :disabled="busy.loadingModelRelay || busy.savingModelRelay || !concurrencyChanged"
                      @click="concurrencyDraft && actions.saveModelRelayConcurrency(concurrencyDraft)">
                      <ServerCog :size="14" />
                      <span>{{ busy.savingModelRelay ? t("settings.nodeDetail.applying") : t("common.actions.save") }}</span>
                    </Button>
                  </div>
                </template>
                <p v-else-if="!resources.modelRelayConcurrencySupported" class="node-relay-description node-relay-upgrade">
                  {{ t("settings.nodeDetail.modelRelayConcurrencyUnsupported") }}
                </p>
              </div>
              <div v-if="resources.modelRelaySupported" class="node-relay-group">
                <div class="node-relay-group-head">
                  <strong>{{ t("settings.nodeDetail.modelRelayImagePruning") }}</strong>
                  <Badge v-if="resources.imagePruningDraft" variant="secondary">
                    {{ resources.imagePruningDraft.enabled ? t("settings.nodeDetail.modelRelayOn") : t("settings.nodeDetail.modelRelayOff") }}
                  </Badge>
                </div>
                <p class="node-relay-description">{{ t("settings.nodeDetail.modelRelayImagePruningDescription") }}</p>
                <template v-if="resources.modelRelayImagePruningSupported && resources.imagePruningDraft">
                  <label class="node-relay-toggle">
                    <Checkbox
                      :model-value="resources.imagePruningDraft.enabled"
                      :disabled="busy.loadingModelRelay || busy.savingModelRelay"
                      @update:model-value="(value) => actions.setModelRelayImagePruningEnabled(value === true)"
                    />
                    <span>
                      <strong>{{ t("settings.nodeDetail.modelRelayImagePruningEnable") }}</strong>
                      <small>{{ t("settings.nodeDetail.modelRelayImagePruningEnabledHint") }}</small>
                    </span>
                  </label>
                  <div class="node-relay-group-grid">
                    <label>
                      <span>{{ t("settings.nodeDetail.modelRelayImagePruningTrigger") }}</span>
                      <ControlPlaneInput
                        :model-value="String(resources.imagePruningDraft.triggerBodyBytes / 1048576)"
                        inputmode="decimal"
                        :disabled="busy.loadingModelRelay || busy.savingModelRelay"
                        @update:model-value="(value) => actions.updateModelRelayImagePruningNumber('triggerBodyBytes', value)"
                      />
                      <small>{{ t("settings.nodeDetail.modelRelayImagePruningTriggerHint") }}</small>
                    </label>
                    <label>
                      <span>{{ t("settings.nodeDetail.modelRelayImagePruningKeep") }}</span>
                      <ControlPlaneInput
                        :model-value="String(resources.imagePruningDraft.keepLatestImages)"
                        inputmode="numeric"
                        :disabled="busy.loadingModelRelay || busy.savingModelRelay"
                        @update:model-value="(value) => actions.updateModelRelayImagePruningNumber('keepLatestImages', value)"
                      />
                      <small>{{ t("settings.nodeDetail.modelRelayImagePruningKeepHint") }}</small>
                    </label>
                    <label>
                      <span>{{ t("settings.nodeDetail.modelRelayImagePruningInspectLimit") }}</span>
                      <ControlPlaneInput
                        :model-value="String(resources.imagePruningDraft.maxInspectBytes / 1048576)"
                        inputmode="decimal"
                        :disabled="busy.loadingModelRelay || busy.savingModelRelay"
                        @update:model-value="(value) => actions.updateModelRelayImagePruningNumber('maxInspectBytes', value)"
                      />
                      <small>{{ t("settings.nodeDetail.modelRelayImagePruningInspectLimitHint") }}</small>
                    </label>
                    <label>
                      <span>{{ t("settings.nodeDetail.modelRelayImagePruningTooLarge") }}</span>
                      <ControlPlaneSelect
                        :model-value="resources.imagePruningDraft.onTooLarge"
                        :disabled="busy.loadingModelRelay || busy.savingModelRelay"
                        @update:model-value="(value) => actions.setModelRelayImagePruningOnTooLarge(value === 'passthrough' ? 'passthrough' : 'reject')"
                      >
                        <ControlPlaneSelectItem value="reject">{{ t("settings.nodeDetail.modelRelayImagePruningReject") }}</ControlPlaneSelectItem>
                        <ControlPlaneSelectItem value="passthrough">{{ t("settings.nodeDetail.modelRelayImagePruningPassthrough") }}</ControlPlaneSelectItem>
                      </ControlPlaneSelect>
                      <small>{{ t("settings.nodeDetail.modelRelayImagePruningTooLargeHint") }}</small>
                    </label>
                  </div>
                  <p v-if="resources.imagePruningDraft.maxInspectBytes < resources.imagePruningDraft.triggerBodyBytes" class="node-relay-group-error">
                    {{ t("settings.nodeDetail.modelRelayImagePruningInvalidLimit") }}
                  </p>
                  <div class="node-relay-group-actions">
                    <Button
                      variant="outline"
                      size="sm"
                      :disabled="busy.loadingModelRelay || busy.savingModelRelay || resources.imagePruningDraft.maxInspectBytes < resources.imagePruningDraft.triggerBodyBytes"
                      @click="actions.saveModelRelayImagePruning"
                    >
                      <ServerCog :size="14" />
                      <span>{{ busy.savingModelRelay ? t("settings.nodeDetail.applying") : t("common.actions.save") }}</span>
                    </Button>
                  </div>
                </template>
                <p v-else-if="!resources.modelRelayImagePruningSupported" class="node-relay-description node-relay-upgrade">
                  {{ t("settings.nodeDetail.modelRelayImagePruningUnsupported") }}
                </p>
              </div>
              <p v-if="resources.modelRelayError" class="control-plane-error">{{ resources.modelRelayError }}</p>
              </div>
            </div>
          </TabsContent>

          <TabsContent class="node-detail-tab-content" value="runtimes">
            <div class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.runtimes") }}</span>
              </div>
              <div class="node-resource-list">
                <div v-for="runtime in resources.runtimes" :key="runtime.id" class="node-resource-row">
                  <div>
                    <strong>{{ runtimeDisplayName(runtime, t) }}</strong>
                    <code>{{ localizedStatus(runtimeTypeKeys, runtime.type) }} · {{ localizedStatus(runtimeAccessStrategyKeys, runtime.accessStrategy) }}</code>
                  </div>
                  <div class="settings-row-actions">
                    <Badge variant="secondary">{{ localizedStatus(nodeRuntimeStatusKeys, runtime.status) }}</Badge>
                    <Button variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false || busy.checkingRuntimeId === runtime.id" @click="actions.checkRuntime(runtime)">
                      <RefreshCw :size="14" />
                      <span>{{ busy.checkingRuntimeId === runtime.id ? t("settings.nodeDetail.checking") : t("settings.nodeDetail.check") }}</span>
                    </Button>
                    <Button v-if="runtime.labels['task-handoff.node-agent.builtin'] !== 'true'" variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false || busy.deletingRuntimeId === runtime.id" @click="actions.removeRuntime(runtime)">
                      <Trash2 :size="14" />
                      <span>{{ busy.deletingRuntimeId === runtime.id ? t("settings.nodeDetail.deleting") : t("settings.nodeDetail.delete") }}</span>
                    </Button>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.runtimes.length" :icon="Box" :message="t('settings.nodeDetail.noRuntimes')" />
              </div>
            </div>

            <div v-if="storageAvailable" class="node-detail-section">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.retainedStorage") }}</span>
                <Button variant="outline" size="sm" :disabled="storageBusy" @click="loadStorage">
                  <RefreshCw :size="14" />{{ t(storageBusy ? 'settings.nodeDetail.checking' : 'settings.nodeDetail.loadStorage') }}
                </Button>
              </div>
              <div v-if="storageItems" class="node-resource-list">
                <div v-for="item in storageItems" :key="item.id" class="node-resource-row">
                  <div><strong>{{ item.name }}</strong><code>{{ localizedDateTime(item.retainedAt) }} · {{ item.id }}</code></div>
                  <div class="settings-row-actions">
                    <Button v-if="!item.deleting" variant="outline" size="sm" :disabled="storageBusy || !storageRestoreAllowed" @click="storageTarget = { item, action: 'restore' }">
                      <RotateCcw :size="14" />{{ t('settings.nodeDetail.restoreStorage') }}
                    </Button>
                    <Button variant="outline" size="sm" :disabled="storageBusy" @click="storageTarget = { item, action: 'cleanup' }">
                      <Trash2 :size="14" />{{ t(item.deleting ? 'settings.nodeDetail.retryCleanup' : 'settings.nodeDetail.cleanupStorage') }}
                    </Button>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!storageItems.length" :icon="Box" :message="t('settings.nodeDetail.noStorage')" />
              </div>
              <p v-if="storageError" role="alert" class="control-plane-error">{{ storageError }}</p>
              <AlertDialog :open="Boolean(storageTarget)" @update:open="(open) => { if (!open && !storageBusy) storageTarget = undefined }">
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{{ t(storageTarget?.action === 'restore' ? 'settings.nodeDetail.restoreStorage' : 'settings.nodeDetail.cleanupStorage') }} · {{ storageTarget?.item.name }}</AlertDialogTitle>
                    <AlertDialogDescription>{{ t(storageTarget?.action === 'restore' ? 'settings.nodeDetail.restoreWarning' : 'settings.nodeDetail.cleanupWarning', { id: storageTarget?.item.id }) }}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel :disabled="storageBusy">{{ t('common.actions.cancel') }}</AlertDialogCancel>
                    <Button :variant="storageTarget?.action === 'restore' ? 'default' : 'destructive'" :disabled="storageBusy" @click="confirmStorage">
                      {{ t(storageTarget?.action === 'restore' ? 'settings.nodeDetail.restoreStorage' : 'settings.nodeDetail.cleanupStorage') }}
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>

            <div class="node-detail-section">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.dockerImages", { name: status.nameById(resources.selectedImageNodeId || selectedNode.id), count: resources.images.length }) }}</span>
                <Button variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false || busy.loadingNodeImagesId === selectedNode.id" @click="actions.loadNodeImages(selectedNode.id)">
                  <Monitor :size="14" />
                  <span>{{ busy.loadingNodeImagesId === selectedNode.id ? t("settings.nodeDetail.loading") : t("settings.nodeDetail.refresh") }}</span>
                </Button>
              </div>
              <div class="node-resource-list">
                <div v-for="image in resources.images" :key="`${selectedNode.id}-${image.reference}-${image.id}`" class="node-resource-row">
                  <div>
                    <strong>{{ image.reference }}</strong>
                    <code>{{ image.id }} · {{ image.size || t("settings.nodeDetail.unknownSize") }} · {{ image.createdSince || t("settings.nodeDetail.unknownAge") }}</code>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.images.length" :icon="Container" :message="t('settings.nodeDetail.noImages')" />
              </div>
              <p v-if="resources.imagesError" class="control-plane-error">{{ resources.imagesError }}</p>
            </div>
          </TabsContent>

          <TabsContent class="node-detail-tab-content" value="updates">
            <div class="node-detail-section">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.managedUpdates") }}</span>
                <div class="update-channel-select">
                  <ControlPlaneSelect :model-value="resources.updateChannel" @update:model-value="actions.setUpdateChannel">
                    <ControlPlaneSelectItem value="stable">{{ t("settings.nodeDetail.stable") }}</ControlPlaneSelectItem>
                    <ControlPlaneSelectItem value="beta">{{ t("settings.nodeDetail.beta") }}</ControlPlaneSelectItem>
                    <ControlPlaneSelectItem value="alpha">{{ t("settings.nodeDetail.alpha") }}</ControlPlaneSelectItem>
                  </ControlPlaneSelect>
                </div>
              </div>
              <p class="section-note">{{ t(status.isBuiltinNode(selectedNode) ? "settings.nodeDetail.serverUpdateDescription" : "settings.nodeDetail.nodeAgentUpdateDescription") }}</p>
              <div class="node-resource-list">
                <div class="node-resource-row">
                  <div>
                    <strong>{{ selectedNode.name }}</strong>
                    <code>{{ updateSummary(status.build(selectedNode.id)?.packageVersion) }}</code>
                  </div>
                  <div class="settings-row-actions">
                    <Button v-if="updateCenterSupported" variant="outline" size="sm" @click="emit('open-update-center', $event, updateCenterNodeKey(selectedNode.id))">
                      <Download :size="14" />{{ t('settings.updateCenter.open') }}
                    </Button>
                    <Button variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false || busy.checkingUpdateNodeId === selectedNode.id" @click="actions.checkManagedUpdate(selectedNode.id)">
                      <RefreshCw :size="14" />
                      <span>{{ busy.checkingUpdateNodeId === selectedNode.id ? t("settings.nodeDetail.checking") : t("settings.nodeDetail.check") }}</span>
                    </Button>
                    <Button variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false || !canApplyUpdate() || busy.applyingUpdateNodeId === selectedNode.id" @click="actions.applyManagedUpdate(selectedNode.id)">
                      <Download :size="14" />
                      <span>{{ busy.applyingUpdateNodeId === selectedNode.id ? t("settings.nodeDetail.queuing") : t("settings.nodeDetail.update") }}</span>
                    </Button>
                  </div>
                </div>
              </div>
              <p v-if="nodeUpdateCheck" class="managed-update-impact">
                {{ t(status.isBuiltinNode(selectedNode) ? "settings.nodeDetail.serverUpdateImpact" : "settings.nodeDetail.nodeAgentUpdateImpact", { name: selectedNode.name, restarting: nodeUpdateCheck.impact.restartInstanceCount, active: nodeUpdateCheck.impact.activeInstanceCount, stopped: nodeUpdateCheck.impact.stoppedInstanceCount }) }}
              </p>
            </div>

            <div class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.controlledInstances", { count: resources.instances.length }) }}</span>
              </div>
              <p class="section-note">{{ t("settings.nodeDetail.instanceConvergenceDescription") }}</p>
              <div class="node-resource-list">
                <div v-for="instance in resources.instances" :key="`update-${instance.id}`" class="node-resource-row">
                  <div>
                    <strong>{{ instance.name }}</strong>
                    <code>{{ runtimeVersionSummary(instance) }}</code>
                    <small v-if="instance.runtimeVersion?.error" class="control-plane-error">{{ instance.runtimeVersion.error.message }}</small>
                  </div>
                  <div class="settings-row-actions">
                    <Badge :variant="instance.runtimeVersion?.phase === 'matched' ? 'default' : 'secondary'">{{ runtimeVersionPhase(instance) }}</Badge>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.instances.length" :icon="Boxes" :message="t('settings.nodeDetail.noControlledInstances')" />
              </div>
            </div>

            <div class="node-detail-section">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.updateJobs", { count: resources.updateJobs.length }) }}</span>
                <Button variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false" @click="actions.loadManagedUpdateJobs(selectedNode.id)">
                  <RefreshCw :size="14" />
                  <span>{{ t("settings.nodeDetail.refresh") }}</span>
                </Button>
              </div>
              <div class="node-resource-list">
                <div v-for="job in resources.updateJobs" :key="job.id" class="node-resource-row">
                  <div>
                    <span class="update-job-title">
                      <Badge variant="outline">{{ t("settings.nodeDetail.nodeRollout") }}</Badge>
                      <strong>{{ selectedNode.name }}</strong>
                    </span>
                    <code>{{ job.fromVersion || t("settings.nodeDetail.unknown") }} → {{ job.toVersion }}<span v-if="job.error"> · {{ job.error.message }}</span></code>
                  </div>
                  <Badge :variant="job.status === 'succeeded' ? 'default' : 'secondary'">{{ localizedStatus(updateJobStatusKeys, job.status) }}</Badge>
                </div>
                <NodeResourceEmptyState v-if="!resources.updateJobs.length" :icon="History" :message="t('settings.nodeDetail.noUpdateJobs')" />
              </div>
            </div>
          </TabsContent>

          <TabsContent class="node-detail-tab-content" value="storage">
            <div class="node-detail-section">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.localFolderCount", { count: resources.localFolders.length }) }}</span>
                <div class="node-folder-add-controls">
                  <Button variant="outline" size="sm" :disabled="busy.creatingNodeLocalFolder" @click="actions.submitNodeLocalFolder">
                    <FolderOpen :size="14" />
                    <span>{{ busy.creatingNodeLocalFolder ? t("settings.nodeDetail.adding") : t("settings.nodeDetail.add") }}</span>
                  </Button>
                </div>
              </div>
              <div class="node-resource-list">
                <div v-for="folder in resources.localFolders" :key="folder.id" class="node-resource-row">
                  <div>
                    <span class="node-resource-title">
                      <strong>{{ nodeLocalFolderDisplayName(folder, locale) }}</strong>
                      <Badge v-if="folder.origin === 'builtin'" variant="secondary">{{ t("settings.nodeDetail.builtinProject") }}</Badge>
                    </span>
                    <code>{{ folder.path }}</code>
                  </div>
                  <div class="node-resource-actions">
                    <!-- Built-in projects are owned and recreated by the node agent, so operator rename/delete stays unavailable. -->
                    <template v-if="folder.origin !== 'builtin'">
                      <Button v-if="canRenameLocalFolders" variant="outline" size="sm" :disabled="Boolean(busy.renamingNodeLocalFolderId || busy.deletingNodeLocalFolderId)" @click="openLocalFolderRename(folder)">
                        <Pencil :size="14" />
                        <span>{{ t("settings.nodeDetail.renameLocalFolder") }}</span>
                      </Button>
                      <Button variant="outline" size="sm" :disabled="busy.deletingNodeLocalFolderId === folder.id || Boolean(busy.renamingNodeLocalFolderId)" @click="actions.removeNodeLocalFolder(folder.id)">
                        <Trash2 :size="14" />
                        <span>{{ busy.deletingNodeLocalFolderId === folder.id ? t("settings.nodeDetail.deleting") : t("settings.nodeDetail.delete") }}</span>
                      </Button>
                    </template>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.localFolders.length" :icon="FolderOpen" :message="t('settings.nodeDetail.noLocalFolders')" />
              </div>
              <p v-if="resources.localFoldersError" class="control-plane-error">{{ resources.localFoldersError }}</p>
            </div>
          </TabsContent>

          <TabsContent class="node-detail-tab-content" value="inventory">
            <div class="node-detail-section">
              <div class="section-head">
                <span>{{ t("settings.nodeDetail.instanceCount", { count: resources.instances.length }) }}</span>
              </div>
              <div class="node-resource-list">
                <div v-for="instance in resources.instances" :key="instance.id" class="node-resource-row">
                  <div>
                    <strong>{{ instance.name }}</strong>
                    <code>{{ instance.source.type }} · {{ instance.image?.name || instance.imageSelection?.imageId }}</code>
                  </div>
                  <div class="node-resource-row-actions">
                    <Badge :variant="instance.connectionStatus === 'online' && instance.node?.connectionEnabled !== false ? 'default' : 'secondary'">{{ instanceStatusBadgeLabel(instance, t) }}</Badge>
                    <Button variant="outline" size="sm" :aria-label="t('settings.nodeDetail.instanceSettings', { name: instance.name })" @click="actions.openInstanceSettings(instance.id)">
                      <Settings :size="14" />
                      <span>{{ t("settings.nodeDetail.settings") }}</span>
                    </Button>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.instances.length" :icon="Boxes" :message="t('settings.nodeDetail.noInstances')" />
              </div>
            </div>
          </TabsContent>

          <TabsContent class="node-detail-tab-content" value="remote">
            <ControlPlaneProxyNodePanel
              v-if="selectedNode.connectionMode === 'control-plane-proxy'"
              :selected-node="selectedNode"
            />
            <div
              v-else-if="selectedNode.connectionMode === 'cloud-relay'"
              class="node-cloud-connection-card"
            >
              <CloudRelayNodePanel :selected-node="selectedNode" embedded />
              <CloudNodeTrustPanel
                v-if="showCloudNodeTrust"
                :can-manage-settings="canManageSettings && nodeSupportsControlPlaneTrust(selectedNode)"
                :selected-node="selectedNode"
                embedded
              />
              <p v-else-if="showCloudNodeTrustPanelPlaceholder" class="node-cloud-connection-note">
                {{ t("settings.nodeDetail.cloudRelayTrustUnsupported") }}
              </p>
            </div>
            <template v-else>
            <div class="node-remote-panel">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.pairedKeys", { count: resources.controlPlanePairings.length }) }}</span>
                <Button variant="outline" size="sm" :disabled="selectedNode.connectionEnabled === false || busy.loadingRemoteKeysNodeId === selectedNode.id" @click="actions.loadControlPlaneAccess(selectedNode.id)">
                  <RefreshCw :size="14" />
                  <span>{{ busy.loadingRemoteKeysNodeId === selectedNode.id ? t("settings.nodeDetail.loading") : t("settings.nodeDetail.refresh") }}</span>
                </Button>
              </div>
              <div class="node-resource-list">
                <div v-for="pairing in resources.controlPlanePairings" :key="pairing.keyId" class="node-resource-row">
                  <div>
                    <strong>{{ pairing.name || pairing.id }}</strong>
                    <code>{{ pairing.keyId }} · {{ t("settings.nodeDetail.pairedAt", { time: localizedDateTime(pairing.pairedAt) }) }}</code>
                  </div>
                  <div class="settings-row-actions">
                    <Badge :variant="pairing.current ? 'default' : 'secondary'">{{ pairing.current ? t("settings.nodeDetail.currentRequester") : t("settings.nodeDetail.paired") }}</Badge>
                    <Button variant="outline" size="sm" :disabled="pairing.current || busy.deletingRemoteKeyId === pairing.keyId" @click="actions.removeRemoteKey(selectedNode.id, pairing.keyId)">
                      <Trash2 :size="14" />
                      <span>{{ busy.deletingRemoteKeyId === pairing.keyId ? t("settings.nodeDetail.deleting") : t("settings.nodeDetail.delete") }}</span>
                    </Button>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.controlPlanePairings.length" :icon="KeyRound" :message="t('settings.nodeDetail.noPairedKeys')" />
              </div>
              <p v-if="resources.remoteKeysError" class="control-plane-error">{{ resources.remoteKeysError }}</p>
            </div>

            <div class="node-remote-panel">
              <div class="section-head has-actions">
                <span>{{ t("settings.nodeDetail.activeConnections", { count: resources.controlPlaneConnections.length }) }}</span>
                <Button variant="outline" size="sm" @click="remoteConnectionDialogOpen = true">
                  <Plus :size="14" />
                  <span>{{ t("settings.nodeDetail.addConnection") }}</span>
                </Button>
              </div>
              <div class="node-resource-list">
                <div v-for="connection in resources.controlPlaneConnections" :key="connection.id" class="node-resource-row">
                  <div>
                    <strong>{{ connection.name || connection.url }}</strong>
                    <code>{{ connection.url }} · {{ t("settings.nodeDetail.connectionPairing", { keyId: connection.pairingKeyId }) }}</code>
                    <small v-if="connection.error" class="control-plane-error">{{ connection.error }}</small>
                  </div>
                  <div class="settings-row-actions">
                    <Tooltip @update:open="refreshConnectionDiagnostics">
                      <RekaTooltipTrigger as="button" type="button" class="node-connection-status-trigger">
                        <Badge :variant="connection.status === 'connected' ? 'default' : 'secondary'">{{ localizedStatus(remoteConnectStatusKeys, connection.status) }}</Badge>
                      </RekaTooltipTrigger>
                      <TooltipContent class="node-connection-diagnostic-tooltip" align="end" side="bottom" :side-offset="6">
                        <NodeConnectionDiagnostics :diagnostics="connection" />
                      </TooltipContent>
                    </Tooltip>
                    <Button variant="outline" size="sm" :disabled="busy.deletingControlPlaneConnectionId === connection.id" @click="actions.removeControlPlaneConnection(selectedNode.id, connection.id)">
                      <Trash2 :size="14" />
                      <span>{{ busy.deletingControlPlaneConnectionId === connection.id ? t("settings.nodeDetail.deleting") : t("settings.nodeDetail.delete") }}</span>
                    </Button>
                  </div>
                </div>
                <NodeResourceEmptyState v-if="!resources.controlPlaneConnections.length" :icon="Network" :message="t('settings.nodeDetail.noActiveConnections')" />
              </div>
              <p v-if="resources.remoteConnectResultByNodeId[selectedNode.id]" class="settings-success">
                {{ t("settings.nodeDetail.remoteResult", { status: localizedStatus(remoteConnectStatusKeys, resources.remoteConnectResultByNodeId[selectedNode.id].status) }) }}
                <span v-if="resources.remoteConnectResultByNodeId[selectedNode.id].error"> · {{ resources.remoteConnectResultByNodeId[selectedNode.id].error }}</span>
              </p>
            </div>
            <div class="node-cloud-connection-card">
              <CloudRelayBindPanel :selected-node="selectedNode" embedded @open-cloud-settings="emit('open-cloud-settings')" />
              <CloudNodeTrustPanel
                v-if="showCloudNodeTrust"
                :can-manage-settings="canManageSettings && nodeSupportsControlPlaneTrust(selectedNode)"
                :selected-node="selectedNode"
                embedded
              />
              <p v-else-if="showCloudNodeTrustPanelPlaceholder" class="node-cloud-connection-note">
                {{ t("settings.nodeDetail.cloudRelayTrustUnsupported") }}
              </p>
            </div>
            <div class="node-remote-panel">
              <div class="node-detail-section-body">
              <ControlPlaneProxyManagementPanel :node-id="selectedNode.id" :node-name="selectedNode.name" />
              </div>
            </div>
            </template>
          </TabsContent>
        </div>
      </ScrollArea>
    </Tabs>
    <p v-else class="settings-empty">{{ t("settings.nodeDetail.selectNode") }}</p>

    <Dialog :open="remoteConnectionDialogOpen" @update:open="setRemoteConnectionDialogOpen">
      <DialogContent class="remote-connection-dialog">
        <DialogHeader>
          <DialogTitle>{{ t("settings.nodeDetail.addConnection") }}</DialogTitle>
          <DialogDescription>{{ t("settings.nodeDetail.connectRemote") }}</DialogDescription>
        </DialogHeader>

        <form class="remote-connection-form" @submit.prevent="submitRemoteConnection">
          <div class="remote-connection-fields">
            <label for="remote-connection-url">
              <span>{{ t("settings.nodeDetail.controlPlaneUrl") }}</span>
              <!-- i18n-audit-allow-next-line code-token: example control-plane URL -->
              <ControlPlaneInput id="remote-connection-url" :model-value="resources.remoteConnect.controlPlaneUrl" placeholder="https://control-plane.example.com" autofocus @update:model-value="actions.updateRemoteConnect('controlPlaneUrl', $event)" />
            </label>
            <label for="remote-connection-token">
              <span>{{ t("settings.nodeDetail.joinToken") }}</span>
              <ControlPlaneInput id="remote-connection-token" :model-value="resources.remoteConnect.joinToken" :placeholder="t('settings.nodeDetail.tokenPlaceholder')" @update:model-value="actions.updateRemoteConnect('joinToken', $event)" />
            </label>
            <label for="remote-connection-name">
              <span>{{ t("settings.nodeDetail.name") }}</span>
              <ControlPlaneInput id="remote-connection-name" :model-value="resources.remoteConnect.controlPlaneName" :placeholder="t('settings.nodeDetail.optional')" @update:model-value="actions.updateRemoteConnect('controlPlaneName', $event)" />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="remoteConnectionSubmitting" @click="setRemoteConnectionDialogOpen(false)">{{ t("common.actions.cancel") }}</Button>
            <Button type="submit" :disabled="!resources.canConnectRemote || remoteConnectionSubmitting">
              <Plus :size="14" />
              <span>{{ remoteConnectionSubmitting ? t("settings.nodeDetail.connecting") : t("settings.nodeDetail.connect") }}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog :open="Boolean(localFolderRenameTarget)" @update:open="setLocalFolderRenameOpen">
      <DialogContent class="node-rename-dialog">
        <DialogHeader>
          <DialogTitle>{{ t("settings.nodeDetail.renameLocalFolder") }}</DialogTitle>
          <DialogDescription>{{ t("settings.nodeDetail.renameLocalFolderDescription") }}</DialogDescription>
        </DialogHeader>
        <form class="node-rename-form" @submit.prevent="submitLocalFolderRename">
          <label for="local-folder-name">{{ t("settings.nodeDetail.name") }}</label>
          <ControlPlaneInput
            id="local-folder-name"
            v-model="localFolderRenameDraft"
            :maxlength="160"
            :disabled="Boolean(busy.renamingNodeLocalFolderId)"
            autofocus
          />
          <code v-if="localFolderRenameTarget">{{ localFolderRenameTarget.path }}</code>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="Boolean(busy.renamingNodeLocalFolderId)" @click="setLocalFolderRenameOpen(false)">{{ t("common.actions.cancel") }}</Button>
            <Button type="submit" :disabled="!canSubmitLocalFolderRename">{{ t("common.actions.save") }}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { Box, Boxes, Container, Download, FolderOpen, Gauge, History, KeyRound, MapPin, Monitor, MoreHorizontal, Network, Pencil, Plug, Plus, RefreshCw, RotateCcw, ServerCog, Settings, Trash2, Unplug } from "@lucide/vue";
import { TooltipTrigger as RekaTooltipTrigger } from "reka-ui";
import { CLOUD_ACCOUNT_NODE_HANDLE_LABEL, NodeAgentModelRelayConcurrencySchema, type NodeAgentModelRelayConcurrency } from "@task-handoff/protocol/control-plane";
import type { BuildInfo, InstanceBoardItem, LocalDockerImage, Node, NodeAgentEventTransportHealth, NodeAgentExternalListener, NodeAgentModelRelay, NodeAgentModelRelayImagePruning, NodeAgentModelRelayUnknownModelPolicy, NodeControlPlaneConnection, NodeControlPlanePairing, NodeLocalFolder, NodeRuntime, UpdateChannel, UpdateCheckResult, UpdateJob } from "../../../api/types";
import { nodeSupportsControlPlaneTrust, nodeSupportsLocalFolderNameUpdate } from "../../../api/nodeCapabilities";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../../components/ui/alert-dialog';
import { nodeAgentCapabilitiesFromPublicNode, supportsNodeRetainedStorage, supportsNodeRuntimeOperation, type RetainedStorageSummary } from '@task-handoff/protocol/control-plane';
import { listNodeRetainedStorage, manageNodeRetainedStorage, useAuthSessionQuery, useCurrentAccessQuery } from '../../../api/queries';
import { showControlPlaneToast } from '../useControlPlaneToasts';
import { Checkbox } from "../../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { Tooltip, TooltipContent } from "../../../components/ui/tooltip";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import { runtimeDisplayName } from "../shared/runtimeDisplay";
import ControlPlaneProxyManagementPanel from "./ControlPlaneProxyManagementPanel.vue";
import ControlPlaneProxyNodePanel from "./ControlPlaneProxyNodePanel.vue";
import CloudRelayNodePanel from "./CloudRelayNodePanel.vue";
import CloudRelayBindPanel from "./CloudRelayBindPanel.vue";
import CloudNodeTrustPanel from "./CloudNodeTrustPanel.vue";
import NodeConnectionDiagnostics from "./NodeConnectionDiagnostics.vue";
import NodeResourceEmptyState from "./NodeResourceEmptyState.vue";
import { nodeLocalFolderDisplayName } from "../nodePath";
import type { NodeConnectionAction } from "../useNodeConnectionActions";
import { nodeEndpointDisplay } from "./nodeEndpointDisplay";
import { nodeDetailActionState } from "./nodeDetailActions";
import { externalListenerSourceKeys, externalListenerStatusKeys, nodeConnectionModeKeys, nodeRuntimeStatusKeys, remoteConnectStatusKeys, runtimeAccessStrategyKeys, runtimeTypeKeys, runtimeVersionStatusKeys, translateStatus, updateJobStatusKeys } from "../../../i18n/status";
import { instanceStatusBadgeLabel } from "../useInstanceStatus";
import { formatDateTime } from "../../../i18n/presentation";
import type { SupportedLocale } from "../../../i18n/locale";

const { locale, t } = useI18n();

type NodeDetailTab = "overview" | "runtimes" | "updates" | "storage" | "inventory" | "remote";

type RemoteConnectDraft = {
  controlPlaneUrl: string;
  joinToken: string;
  controlPlaneName: string;
};

type RemoteConnectResult = {
  status: string;
  error?: string;
  checkedAt: string;
};

type NodeDiagnosticLog = {
  route: string;
  method: string;
  code: string;
  message: string;
  statusCode?: number;
  issues?: Array<{ path: string; message: string }>;
};

type NodeDetailActions = {
  checkRuntime: (runtime: NodeRuntime) => void | Promise<void>;
  checkSettingsNode: (nodeId: string) => void | Promise<void>;
  checkManagedUpdate: (nodeId: string) => void | Promise<void>;
  applyManagedUpdate: (nodeId: string) => void | Promise<void>;
  connectSelectedNodeToRemote: (nodeId: string) => void | Promise<void>;
  createPairingInviteForNode: (nodeId: string) => void | Promise<void>;
  loadNodeImages: (nodeId: string) => void | Promise<void>;
  loadControlPlaneAccess: (nodeId: string) => void | Promise<void>;
  loadManagedUpdateJobs: (nodeId: string) => void | Promise<void>;
  openNodeRename: (node: Node) => void;
  openInstanceSettings: (instanceId: string) => void;
  removeNode: (node: Node) => void | Promise<void>;
  removeNodeLocalFolder: (folderId: string) => void | Promise<void>;
  renameNodeLocalFolder: (folder: NodeLocalFolder, name: string) => boolean | Promise<boolean>;
  removeRemoteKey: (nodeId: string, keyId: string) => void | Promise<void>;
  removeControlPlaneConnection: (nodeId: string, connectionId: string) => void | Promise<void>;
  removeRuntime: (runtime: NodeRuntime) => void | Promise<void>;
  saveExternalListener: () => void | Promise<void>;
  setNodeConnection: (node: Node, enabled: boolean) => void | Promise<void>;
  setModelRelayEnabled: (enabled: boolean) => void | Promise<void>;
  saveModelRelayConcurrency: (concurrency: NodeAgentModelRelayConcurrency) => void | Promise<void>;
  setModelRelayImagePruningEnabled: (enabled: boolean) => void;
  setModelRelayImagePruningOnTooLarge: (policy: NodeAgentModelRelayImagePruning["onTooLarge"]) => void;
  setModelRelayUnknownModelPolicy: (policy: NodeAgentModelRelayUnknownModelPolicy) => void | Promise<void>;
  saveModelRelayImagePruning: () => void | Promise<void>;
  submitNodeLocalFolder: () => void | Promise<void>;
  setUpdateChannel: (value: string) => void;
  updateExternalListenerDraft: (field: "bindScope" | "port", value: string) => void;
  updateModelRelayImagePruningNumber: (field: "triggerBodyBytes" | "keepLatestImages" | "maxInspectBytes", value: string | number) => void;
  updateRemoteConnect: (field: keyof RemoteConnectDraft, value: string) => void;
};

type NodeDetailBusy = {
  connectionAction?: NodeConnectionAction;
  checkingRuntimeId: string;
  checkingUpdateNodeId: string;
  applyingUpdateNodeId: string;
  connectingRemoteNodeId: string;
  creatingNodeLocalFolder: boolean;
  creatingPairingInviteNodeId: string;
  deletingNodeId: string;
  deletingNodeLocalFolderId: string;
  renamingNodeLocalFolderId: string;
  deletingRemoteKeyId: string;
  deletingControlPlaneConnectionId: string;
  deletingRuntimeId: string;
  loadingNodeImagesId: string;
  loadingRemoteKeysNodeId: string;
  loadingExternalListener: boolean;
  loadingModelRelay: boolean;
  renamingNodeId: string;
  savingExternalListener: boolean;
  savingModelRelay: boolean;
};

type NodeDetailResources = {
  canConnectRemote: boolean;
  images: LocalDockerImage[];
  imagesError: string;
  instances: InstanceBoardItem[];
  localFoldersError: string;
  localFolders: NodeLocalFolder[];
  remoteConnect: RemoteConnectDraft;
  remoteConnectResultByNodeId: Record<string, RemoteConnectResult>;
  controlPlanePairings: NodeControlPlanePairing[];
  controlPlaneConnections: NodeControlPlaneConnection[];
  remoteKeysError: string;
  diagnostics: NodeDiagnosticLog[];
  externalListener?: NodeAgentExternalListener;
  externalListenerBindScope: NodeAgentExternalListener["bindScope"];
  externalListenerError: string;
  externalListenerPort: string;
  imagePruningDraft?: NodeAgentModelRelayImagePruning;
  modelRelay?: NodeAgentModelRelay;
  modelRelayError: string;
  modelRelayConcurrencySupported: boolean;
  modelRelayImagePruningSupported: boolean;
  modelRelaySupported: boolean;
  modelRelayUnknownModelPolicySupported: boolean;
  runtimes: NodeRuntime[];
  selectedImageNodeId: string;
  selectedNodeIsLocal: boolean;
  updateChannel: UpdateChannel;
  updateChecks: Record<string, UpdateCheckResult>;
  updateJobs: UpdateJob[];
};

type NodeDetailStatus = {
  build: (nodeId: string) => Partial<BuildInfo> | undefined;
  buildLabel: (nodeId: string) => string;
  buildTitle: (nodeId: string) => string;
  eventTransport: (nodeId: string) => NodeAgentEventTransportHealth | undefined;
  isBuiltinNode: (node: Node) => boolean;
  locationLabel: (node: Node) => string;
  nameById: (nodeId: string) => string;
  packageLabel: (nodeId: string) => string;
  protocolLabel: (nodeId: string) => string;
  statusLabel: (nodeId: string) => string;
  statusVariant: (nodeId: string) => "default" | "secondary";
};

import { updateCenterNodeKey } from "@task-handoff/protocol/update-center";
import { supportsNodeNotifications, supportsSessionCompletionNotifications } from "@task-handoff/protocol/node-agent-capabilities";
import NotificationPolicy from "../notifications/NotificationPolicy.vue";

const props = defineProps<{
  actions: NodeDetailActions;
  busy: NodeDetailBusy;
  canManageSettings: boolean;
  canManageSecrets?: boolean;
  notificationPolicyVersion?: number;
  resources: NodeDetailResources;
  selectedNode?: Node;
  status: NodeDetailStatus;
  updateCenterSupported?: boolean;
}>();
const emit = defineEmits<{ "open-cloud-settings": []; "open-update-center": [event: Event, targetId: string] }>();

const storageAuth = useAuthSessionQuery();
const storageAccess = useCurrentAccessQuery(computed(() => storageAuth.data.value?.authenticated === true));
const perInstanceLimit = ref("");
const nodeLimit = ref("");
watch([
  () => props.selectedNode?.id,
  () => props.resources.modelRelay?.concurrency?.maxConcurrentRequestsPerInstance,
  () => props.resources.modelRelay?.concurrency?.maxConcurrentRequests,
], ([, perInstance, total]) => {
  perInstanceLimit.value = String(perInstance ?? "");
  nodeLimit.value = String(total ?? "");
}, { immediate: true });
const concurrencyDraft = computed(() => NodeAgentModelRelayConcurrencySchema.safeParse({
  maxConcurrentRequestsPerInstance: Number(perInstanceLimit.value),
  maxConcurrentRequests: Number(nodeLimit.value),
}).data);
const concurrencyChanged = computed(() => {
  const current = props.resources.modelRelay?.concurrency;
  const draft = concurrencyDraft.value;
  return current && draft && (draft.maxConcurrentRequests !== current.maxConcurrentRequests
    || draft.maxConcurrentRequestsPerInstance !== current.maxConcurrentRequestsPerInstance);
});

const storageCapabilities = computed(() => nodeAgentCapabilitiesFromPublicNode(props.selectedNode?.capabilities));
const storageAvailable = computed(() => props.selectedNode?.connectionEnabled !== false && supportsNodeRetainedStorage(storageCapabilities.value)
  && (storageAuth.data.value?.enabled === false || storageAccess.data.value?.permissionIds.includes('nodes:manage')));
const storageRestoreAllowed = computed(() => props.resources.runtimes.some((runtime) => runtime.type === 'kubernetes'
  && supportsNodeRuntimeOperation(storageCapabilities.value, runtime, 'create')));
const storageItems = ref<RetainedStorageSummary[]>();
const storageTarget = ref<{ item: RetainedStorageSummary; action: 'restore' | 'cleanup' }>();
const storageBusy = ref(false);
const storageError = ref('');
let storageGeneration = 0;
watch([() => props.selectedNode?.id, storageAvailable], () => {
  storageGeneration++;
  storageItems.value = undefined;
  storageTarget.value = undefined;
  storageError.value = '';
  storageBusy.value = false;
});
async function loadStorage() {
  const nodeId = props.selectedNode?.id;
  if (!nodeId || !storageAvailable.value || storageBusy.value) return;
  const generation = storageGeneration;
  storageBusy.value = true;
  storageError.value = '';
  try {
    const items = await listNodeRetainedStorage(nodeId);
    if (generation === storageGeneration) storageItems.value = items;
  } catch {
    if (generation === storageGeneration) {
      storageItems.value = undefined;
      storageError.value = t('settings.nodeDetail.storageUnavailable');
    }
  } finally {
    if (generation === storageGeneration) storageBusy.value = false;
  }
}
async function confirmStorage() {
  const nodeId = props.selectedNode?.id;
  const target = storageTarget.value;
  if (!target || !nodeId || !storageAvailable.value || storageBusy.value) return;
  const generation = storageGeneration;
  storageBusy.value = true;
  try {
    const result = await manageNodeRetainedStorage(nodeId, target.item.id, target.action);
    showControlPlaneToast('instanceId' in result ? t('settings.nodeDetail.storageRestored', { id: result.instanceId }) : t('settings.nodeDetail.storageCleaned'), 'success');
  } catch {
    showControlPlaneToast(t('settings.nodeDetail.storageFailed'), 'error');
  } finally {
    if (generation === storageGeneration) {
      storageTarget.value = undefined;
      storageBusy.value = false;
      await loadStorage();
    }
  }
}

const cloudNodeTrustAvailable = computed(() => Boolean(props.selectedNode && (
  props.selectedNode.labels[CLOUD_ACCOUNT_NODE_HANDLE_LABEL]
  || props.selectedNode.connectionPath?.kind === "cloud-relay"
)) && nodeSupportsControlPlaneTrust(props.selectedNode));
const showCloudNodeTrust = computed(() => props.canManageSettings && cloudNodeTrustAvailable.value);
const showCloudNodeTrustPanelPlaceholder = computed(() => props.canManageSettings
  && Boolean(props.selectedNode && (
    props.selectedNode.labels[CLOUD_ACCOUNT_NODE_HANDLE_LABEL]
    || props.selectedNode.connectionPath?.kind === "cloud-relay"
  ))
  && !cloudNodeTrustAvailable.value);
const activeTab = ref<NodeDetailTab>("overview");
const remoteConnectionDialogOpen = ref(false);
const localFolderRenameTarget = ref<NodeLocalFolder>();
const localFolderRenameDraft = ref("");
const canRenameLocalFolders = computed(() => nodeSupportsLocalFolderNameUpdate(props.selectedNode));
const canSubmitLocalFolderRename = computed(() => Boolean(
  localFolderRenameTarget.value
  && localFolderRenameDraft.value.trim() !== localFolderRenameTarget.value.name
  && !props.busy.renamingNodeLocalFolderId,
));

function openLocalFolderRename(folder: NodeLocalFolder) {
  localFolderRenameTarget.value = folder;
  localFolderRenameDraft.value = folder.name;
}

function setLocalFolderRenameOpen(open: boolean) {
  if (open || props.busy.renamingNodeLocalFolderId) return;
  localFolderRenameTarget.value = undefined;
  localFolderRenameDraft.value = "";
}

async function submitLocalFolderRename() {
  const folder = localFolderRenameTarget.value;
  const name = localFolderRenameDraft.value.trim();
  if (!folder || !name || !canSubmitLocalFolderRename.value) return;
  if (await props.actions.renameNodeLocalFolder(folder, name)) setLocalFolderRenameOpen(false);
}
const localizedStatus = (keys: Record<string, string>, value: string) => translateStatus(keys, value, t);
const localizedDateTime = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : formatDateTime(parsed, locale.value as SupportedLocale);
};
const headerActionState = computed(() => nodeDetailActionState({
  nodeId: props.selectedNode?.id || "",
  isBuiltinNode: props.selectedNode ? props.status.isBuiltinNode(props.selectedNode) : false,
  connectionEnabled: props.selectedNode?.connectionEnabled !== false,
  connectionAction: props.busy.connectionAction,
  creatingPairingInviteNodeId: props.busy.creatingPairingInviteNodeId,
  deletingNodeId: props.busy.deletingNodeId,
  renamingNodeId: props.busy.renamingNodeId,
}, t));
const tabs = computed(() => [
  { value: "overview", label: t("settings.nodeDetail.overview"), icon: Gauge },
  { value: "storage", label: `${t("settings.nodeDetail.storage")} ${props.resources.localFolders.length}`, icon: FolderOpen },
  { value: "inventory", label: `${t("settings.nodeDetail.inventory")} ${props.resources.instances.length}`, icon: Monitor },
  { value: "runtimes", label: `${t("settings.nodeDetail.runtimes")} ${props.resources.runtimes.length}`, icon: Box },
  { value: "updates", label: t("settings.nodeDetail.updates"), icon: Download },
  { value: "remote", label: t("settings.nodeDetail.remote"), icon: Network },
] satisfies Array<{ value: NodeDetailTab; label: string; icon: Component }>);

const nodeUpdateCheck = computed(() => props.resources.updateChecks[props.selectedNode?.id || ""]);
const remoteConnectionSubmitting = computed(() => props.busy.connectingRemoteNodeId === props.selectedNode?.id);

function setRemoteConnectionDialogOpen(open: boolean) {
  if (!open && remoteConnectionSubmitting.value) return;
  remoteConnectionDialogOpen.value = open;
}

function refreshConnectionDiagnostics(open: boolean) {
  const nodeId = props.selectedNode?.id;
  if (open && nodeId) void props.actions.loadControlPlaneAccess(nodeId);
}

async function submitRemoteConnection() {
  const nodeId = props.selectedNode?.id;
  if (!nodeId || !props.resources.canConnectRemote || remoteConnectionSubmitting.value) return;
  await props.actions.connectSelectedNodeToRemote(nodeId);
  if (!props.resources.remoteConnect.joinToken) remoteConnectionDialogOpen.value = false;
}

function updateSummary(fallback?: string) {
  const check = nodeUpdateCheck.value;
  if (!check) return t("settings.nodeDetail.currentNotChecked", { version: fallback || t("settings.nodeDetail.unknown") });
  if (!check.supported) return check.reason || t("settings.nodeDetail.updateUnsupported");
  if (!check.updateAvailable && check.reason) return check.reason;
  return `${check.currentVersion || fallback || t("settings.nodeDetail.unknown")} → ${check.availableVersion} · ${check.updateAvailable ? t("settings.nodeDetail.updateAvailable") : t("settings.nodeDetail.upToDate")}`;
}

function canApplyUpdate() {
  const check = nodeUpdateCheck.value;
  return Boolean(check?.supported && check.updateAvailable && check.preflightToken);
}

function runtimeVersionSummary(instance: InstanceBoardItem) {
  const state = instance.runtimeVersion;
  if (!state) return t("settings.nodeDetail.runtimeVersionUnavailable");
  return t(state.phase === "failed" && instance.status === "running" ? "settings.nodeDetail.runtimeVersionFailedSummary" : "settings.nodeDetail.runtimeVersionSummary", {
    actual: state.actualVersion || t("settings.nodeDetail.unknown"),
    desired: state.desiredVersion,
    attempt: state.attempt,
  });
}

function runtimeVersionPhase(instance: InstanceBoardItem) {
  const phase = instance.runtimeVersion?.phase;
  return phase ? localizedStatus(runtimeVersionStatusKeys, phase) : t("settings.nodeDetail.unknown");
}

watch(
  () => props.selectedNode?.id,
  () => {
    activeTab.value = "overview";
    remoteConnectionDialogOpen.value = false;
  },
);
</script>

<style scoped>
.node-detail-panel {
  container: node-detail / inline-size;
  min-width: 0;
  --node-detail-body-size: 12px;
  --node-detail-section-title-size: 13px;
  --node-detail-feature-title-size: 14px;
}

.node-detail-content {
  max-height: 100%;
  min-height: 0;
  width: calc(100% + var(--settings-scrollbar-outset, 16px));
  margin-right: calc(-1 * var(--settings-scrollbar-outset, 16px));
}

.node-detail-content > :deep([data-task-handoff-scroll-viewport]) {
  width: calc(100% - var(--settings-scrollbar-outset, 16px));
  -webkit-mask-image: linear-gradient(to bottom, transparent, #000 var(--settings-top-fade-height, 18px));
  mask-image: linear-gradient(to bottom, transparent, #000 var(--settings-top-fade-height, 18px));
}

.node-detail-content :deep([data-reka-scroll-area-viewport] > div) {
  height: 100%;
  min-height: 100%;
}

.node-detail-content-inner {
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  min-height: 100%;
  padding: var(--settings-top-fade-height, 18px) 0 20px;
}

.node-detail-fixed-header {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.node-detail-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.node-detail-identity {
  display: grid;
  min-width: 0;
  gap: 4px;
}

.node-detail-title-row,
.node-detail-header-actions {
  display: flex;
  align-items: center;
  min-width: 0;
}

.node-detail-title-row {
  gap: 8px;
}

.node-detail-title-row > strong {
  flex: 0 1 auto;
}

.node-detail-inline-meta {
  display: flex;
  align-items: center;
  max-width: 100%;
  justify-self: start;
  min-width: 0;
  gap: 5px;
  overflow: hidden;
  border: 0;
  text-align: left;
  background: transparent;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
  padding: 0;
  cursor: help;
  outline: none;
}

.node-detail-inline-meta > svg,
.node-detail-inline-meta > span[aria-hidden="true"] {
  flex: 0 0 auto;
}

.node-detail-inline-meta > span:first-of-type {
  flex: 0 1 auto;
  max-width: min(220px, 40%);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-detail-header .node-detail-inline-meta > code {
  display: block;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-detail-inline-meta:focus-visible {
  outline: 2px solid var(--ring);
  border-radius: 4px;
}

.node-detail-header-actions {
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  white-space: nowrap;
}

:global(.node-detail-action-menu) {
  display: grid;
  width: 280px;
  gap: 2px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-popover);
  padding: 5px;
}

:global(.node-detail-action-item) {
  display: flex;
  align-items: flex-start;
  width: 100%;
  min-height: 50px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--control-plane-menu-text);
  cursor: pointer;
  padding: 8px 10px;
  text-align: left;
}

:global(.node-detail-action-item > svg) {
  margin-top: 2px;
}

:global(.node-detail-action-item > span) {
  display: grid;
  gap: 2px;
  min-width: 0;
}

:global(.node-detail-action-item strong),
:global(.node-detail-action-item small) {
  overflow: hidden;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.node-detail-action-item strong) {
  color: inherit;
  font-size: 12px;
  font-weight: 500;
}

:global(.node-detail-action-item small) {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 400;
}

:global(.node-detail-action-item:hover),
:global(.node-detail-action-item:focus-visible),
:global(.node-detail-action-item[data-highlighted]) {
  background: var(--surface-hover);
  color: var(--control-plane-menu-hover-text);
  outline: none;
}

:global(.node-detail-action-item.danger) {
  color: var(--status-danger);
}

:global(.node-detail-action-item.danger small) {
  color: color-mix(in srgb, var(--status-danger) 72%, var(--text-muted));
}

:global(.node-detail-action-item.danger:hover),
:global(.node-detail-action-item.danger:focus-visible),
:global(.node-detail-action-item.danger[data-highlighted]) {
  background: var(--status-danger-bg);
  color: var(--status-danger);
}

:global(.node-detail-action-item[data-disabled]) {
  cursor: default;
  opacity: 0.52;
}

.node-detail-header strong,
.node-resource-row strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-detail-header strong {
  min-width: 0;
  font-size: 17px;
  font-weight: 600;
}

.node-detail-header code,
.node-resource-title {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}

.node-resource-title strong {
  min-width: 0;
}

.node-resource-row code {
  overflow: hidden;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-diagnostic-badge {
  display: inline-flex;
  flex: 0 0 auto;
  border: 0;
  background: transparent;
  padding: 0;
  color: inherit;
  cursor: help;
  outline: none;
}

.node-diagnostic-badge:focus-visible {
  outline: 2px solid var(--ring);
  border-radius: 5px;
}

.node-listener-form {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(120px, 0.55fr) auto;
  align-items: end;
  gap: 10px;
}

.node-listener-form label {
  display: grid;
  gap: 6px;
}

.node-listener-form label > span {
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  font-weight: 400;
}

.node-listener-warning {
  margin: 10px 0 0;
  color: var(--warning, #b7791f);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
}

.node-listener-endpoint {
  display: block;
  overflow-wrap: anywhere;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
}

.node-relay-description {
  margin: 0;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
}

.node-relay-toggle {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 10px;
}

.node-relay-toggle > span {
  display: grid;
  gap: 2px;
}

.node-relay-toggle strong {
  color: var(--text-strong);
  font-size: var(--node-detail-body-size);
  font-weight: 500;
}

.node-relay-toggle small {
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  font-weight: 400;
  line-height: 1.5;
}

.node-relay-upgrade {
  margin-top: 10px;
}

.node-relay-policy {
  display: grid;
  gap: 6px;
  margin-top: 10px;
  max-width: 420px;
}

.node-relay-policy label {
  display: grid;
  gap: 6px;
}

.node-relay-policy span,
.node-relay-policy small {
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  font-weight: 400;
  line-height: 1.5;
}

.node-relay-group {
  display: grid;
  gap: 8px;
  margin-top: 14px;
  max-width: 640px;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}

.node-relay-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.node-relay-group-head strong {
  color: var(--text-strong);
  font-size: var(--node-detail-body-size);
  font-weight: 500;
}

.node-relay-group-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}

.node-relay-group-grid label {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.node-relay-group-grid span,
.node-relay-group-grid small {
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  font-weight: 400;
  line-height: 1.5;
}

.node-relay-group-error {
  margin: 0;
  color: var(--status-danger);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
}

.node-relay-group-actions {
  display: flex;
  justify-content: flex-end;
}

@container node-detail (max-width: 480px) {
  .node-relay-group-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.node-detail-tabs {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  min-width: 0;
}

.node-detail-tab-list {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1px;
  width: 100%;
  height: auto;
  min-height: 36px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-raised);
  padding: 2px;
}

.node-detail-tab-trigger {
  min-width: 0;
  height: 30px;
  gap: 6px;
  border-radius: 5px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  padding: 0 8px;
}

.node-detail-tab-trigger :deep(.truncate) {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 6px;
}

.node-detail-tab-trigger:not([data-state="active"]):hover {
  background: var(--surface-hover);
  color: var(--text-strong);
}

.node-detail-tab-trigger[data-state="active"] {
  background: var(--surface-active);
  color: var(--text-strong);
  box-shadow: none;
}

.node-detail-tab-content {
  display: grid;
  align-content: start;
  gap: 12px;
  min-height: 0;
  min-width: 0;
  margin-top: 0;
}

.node-detail-tab-content[hidden] {
  display: none;
}

.node-notification-policy {
  padding: 0 12px;
}

.node-detail-section,
.node-remote-panel {
  display: grid;
  gap: 0;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
  padding: 0;
}

.node-detail-section-body {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 12px;
}

.node-cloud-connection-card {
  display: grid;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
}

.node-cloud-connection-note {
  margin: 0;
  border-top: 1px solid var(--line);
  padding: 10px 12px;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  font-weight: 400;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.node-detail-section > .control-plane-error,
.node-detail-section > .settings-empty,
.node-detail-section > .settings-success,
.node-remote-panel > .control-plane-error,
.node-remote-panel > .settings-success {
  margin: 0;
  padding: 10px 12px 12px;
}

.node-resource-list + .control-plane-error,
.node-resource-list + .settings-success {
  border-top: 1px solid var(--line);
}

.node-resource-list {
  display: grid;
  align-content: start;
  gap: 0;
  overflow: hidden;
  min-height: 0;
}

.node-resource-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  min-width: 0;
  padding: 10px 12px;
}

.node-resource-row + .node-resource-row {
  border-top: 1px solid var(--line);
}

.node-resource-row > div:first-child {
  display: grid;
  min-width: 0;
  gap: 3px;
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

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  min-height: 38px;
  border-bottom: 1px solid var(--line);
  padding: 0 12px;
}

.section-head.has-actions {
  padding: 8px 12px;
}

.section-head > span {
  overflow: hidden;
  color: var(--text-strong);
  font-size: var(--node-detail-section-title-size);
  font-weight: 500;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.update-channel-select {
  flex: 0 0 150px;
  width: 150px;
}

.section-note {
  margin: 0;
  border-bottom: 1px solid var(--line);
  padding: 9px 12px 10px;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  font-weight: 400;
  line-height: 1.5;
}

.managed-update-impact {
  margin: 0;
  border-top: 1px solid var(--line);
  padding: 10px 12px 12px;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
}

.update-job-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.update-job-title strong {
  min-width: 0;
}

.remote-connection-form,
.remote-connection-fields,
.remote-connection-fields label {
  display: grid;
  gap: 8px;
}

.remote-connection-fields label > span {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.node-diagnostic-grid {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  overflow: hidden;
}

.node-diagnostic-grid span {
  display: grid;
  min-width: 0;
  gap: 3px;
  padding: 10px 12px;
}

.node-diagnostic-grid span + span {
  border-left: 1px solid var(--line);
}

.node-diagnostic-grid b,
.node-diagnostic-grid em {
  overflow: hidden;
  font-size: var(--node-detail-body-size);
  font-style: normal;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-diagnostic-grid b {
  color: var(--text-muted);
  font-weight: 400;
}

.node-diagnostic-grid em {
  color: var(--text-strong);
  font-weight: 500;
}

.node-diagnostic-log {
  display: grid;
  gap: 0;
  overflow: hidden;
}

.node-diagnostic-log-entry {
  display: grid;
  gap: 7px;
  min-width: 0;
  padding: 10px 12px;
}

.node-diagnostic-log-entry + .node-diagnostic-log-entry {
  border-top: 1px solid var(--line);
}

.node-diagnostic-log-entry > div {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.node-diagnostic-log-entry code,
.node-diagnostic-log-entry small {
  overflow: hidden;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-diagnostic-log-entry p {
  margin: 0;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.4;
}

.node-diagnostic-log-entry ul {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.node-diagnostic-log-entry li {
  display: grid;
  grid-template-columns: minmax(80px, 0.35fr) minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
  color: var(--text-muted);
  font-size: var(--node-detail-body-size);
  line-height: 1.5;
}

.settings-empty,
.settings-success,
.control-plane-error {
  margin: 0;
  font-size: 12px;
  font-weight: 400;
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

.node-resource-row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.node-resource-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.node-rename-form {
  display: grid;
  gap: 12px;
}

.node-rename-form > label {
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
}

.node-rename-form > code {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-folder-add-controls {
  display: flex;
  align-items: center;
}

:global(.node-diagnostic-tooltip),
:global(.node-detail-context-tooltip) {
  min-width: 230px;
  max-width: min(360px, 80vw);
  border: 1px solid var(--line-strong) !important;
  background: var(--surface-inset) !important;
  color: var(--text) !important;
  box-shadow: var(--shadow-popover);
}

:global(.node-detail-context-tooltip) {
  width: min(420px, calc(100vw - 24px));
}

:global(.node-detail-context-tooltip .node-diagnostic-tooltip-grid em) {
  overflow-wrap: anywhere;
  text-overflow: clip;
  white-space: normal;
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
  font-size: 12px;
  font-style: normal;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.node-diagnostic-tooltip-grid b) {
  color: var(--text-muted) !important;
  font-weight: 500;
}

:global(.node-diagnostic-tooltip-grid em) {
  color: var(--text-strong) !important;
  font-weight: 400;
}

.node-connection-status-trigger {
  display: inline-flex;
  appearance: none;
  border: 0;
  padding: 0;
  background: transparent;
  cursor: help;
}

:global(.node-connection-diagnostic-tooltip) {
  min-width: 236px;
  max-width: min(320px, calc(100vw - 24px));
  border: 1px solid var(--line-strong) !important;
  background: var(--surface-inset) !important;
  color: var(--text) !important;
  box-shadow: var(--shadow-popover);
}

.node-status-connection-diagnostics {
  margin-top: 9px;
  border-top: 1px solid var(--line-subtle);
  padding-top: 9px;
}

@container node-detail (max-width: 640px) {
  .node-detail-tab-list {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .node-detail-tab-trigger {
    padding-inline: 4px;
  }
}

@container node-detail (max-width: 500px) {
  .node-detail-header {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .node-listener-form {
    grid-template-columns: minmax(0, 1fr) minmax(84px, 0.65fr);
  }

  .node-listener-form > button {
    grid-column: 1 / -1;
    justify-self: end;
  }

  .node-diagnostic-grid {
    grid-auto-flow: row;
  }

  .node-diagnostic-grid span + span {
    border-top: 1px solid var(--line);
    border-left: 0;
  }

  .node-detail-header-actions {
    justify-content: flex-start;
    flex-wrap: wrap;
  }

  .node-resource-row {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 8px;
  }

  .node-resource-row-actions {
    flex-wrap: wrap;
    justify-content: flex-start;
  }
}

@container node-detail (max-width: 380px) {
  .node-detail-tab-trigger :deep(svg) {
    display: none;
  }
}
</style>
