<template>
  <ScrollArea class="model-settings-scroll settings-page-scroll" :horizontal="false">
    <div class="model-settings-page settings-content-page">
      <header class="model-page-head">
        <p>{{ t("settings.modelRegistry.pageDescription") }}</p>
        <Button size="sm" @click="openCreateDialog">
          <Plus :size="15" />
          <span>{{ t("settings.modelRegistry.add") }}</span>
        </Button>
      </header>

      <div class="model-toolbar">
        <div class="model-search">
          <Search :size="15" aria-hidden="true" />
          <ControlPlaneInput v-model="searchQuery" :aria-label="t('settings.modelRegistry.search')" :placeholder="t('settings.modelRegistry.searchPlaceholder')" />
        </div>
        <ControlPlaneSelect v-model="appFilter" :aria-label="t('settings.fields.app')">
          <ControlPlaneSelectItem value="all">{{ t("settings.modelRegistry.allApps") }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem value="codex">Codex</ControlPlaneSelectItem>
          <ControlPlaneSelectItem value="claude">Claude</ControlPlaneSelectItem>
          <ControlPlaneSelectItem value="opencode">OpenCode</ControlPlaneSelectItem>
        </ControlPlaneSelect>
        <ControlPlaneSelect v-model="locationFilter" :aria-label="t('settings.fields.location')">
          <ControlPlaneSelectItem value="all">{{ t("settings.modelRegistry.allLocationsFilter") }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem value="control-plane">{{ t("settings.modelRegistry.controlPlane") }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem v-for="node in nodes.data.value || []" :key="node.id" :value="node.id">{{ node.name }}</ControlPlaneSelectItem>
        </ControlPlaneSelect>
        <ControlPlaneSelect v-model="statusFilter" :aria-label="t('settings.modelRegistry.statusFilter')">
          <ControlPlaneSelectItem value="all">{{ t("settings.modelRegistry.allStatuses") }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem value="enabled">{{ t("settings.modelRegistry.enabled") }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem value="disabled">{{ t("settings.modelRegistry.disabled") }}</ControlPlaneSelectItem>
        </ControlPlaneSelect>
      </div>

      <div v-if="canManageInstances && (filteredModels.length || selectedModels.length)" class="model-batch-bar">
        <label class="model-batch-select">
          <Checkbox :model-value="visibleSelection" :disabled="!filteredModels.length" @update:model-value="toggleVisibleModels($event === true)" />
          {{ t('settings.modelRegistry.selectVisible') }}
        </label>
        <Button v-if="selectedModels.length" size="sm" variant="ghost" @click="selectedIds.clear()">
          {{ t('settings.modelRegistry.clearSelected', { count: selectedModels.length }) }}<X />
        </Button>
        <div class="model-batch-actions">
          <Button size="sm" variant="outline" :disabled="!selectedModels.some(model => model.enabled)" @click="openBatch('add', selectedModels)"><Plus />{{ t('settings.modelRegistry.addToInstances') }}</Button>
          <Button size="sm" variant="outline" :disabled="!selectedModels.length" @click="openBatch('remove', selectedModels)"><Unlink />{{ t('settings.modelRegistry.removeFromInstances') }}</Button>
        </div>
      </div>

      <section v-if="modelRegistry.data.value?.nodeDiagnostics.length" class="model-diagnostics" role="status" aria-live="polite">
        <div class="model-diagnostics-head">
          <AlertTriangle :size="16" aria-hidden="true" />
          <div><strong>{{ t("settings.modelRegistry.diagnostics") }}</strong><span>{{ t("settings.modelRegistry.diagnosticsDescription", { count: modelRegistry.data.value.nodeDiagnostics.length }) }}</span></div>
          <Button variant="ghost" size="sm" :disabled="modelRegistry.isFetching.value" @click="modelRegistry.refetch()"><RefreshCw :size="14" :class="{ spin: modelRegistry.isFetching.value }" /><span>{{ modelRegistry.isFetching.value ? t("settings.modelRegistry.retrying") : t("common.actions.retry") }}</span></Button>
        </div>
        <div class="model-diagnostic-list">
          <div v-for="diagnostic in modelRegistry.data.value.nodeDiagnostics" :key="`${diagnostic.nodeId}:${diagnostic.code}`" class="model-diagnostic-row">
            <strong>{{ nodeName(diagnostic.nodeId) }}</strong><span>{{ diagnostic.message }}</span><code>{{ diagnostic.code }}</code>
          </div>
        </div>
      </section>

      <section v-if="models.isLoading.value || models.error.value || !filteredModels.length" class="model-directory" :aria-label="t('settings.modelRegistry.count', { count: filteredModels.length })">
        <header class="model-directory-head">
          <strong>{{ t("settings.modelRegistry.count", { count: filteredModels.length }) }}</strong>
          <span v-if="hasActiveFilters">{{ t("settings.modelRegistry.filteredFrom", { count: models.data.value?.length || 0 }) }}</span>
        </header>

        <div v-if="models.isLoading.value" class="model-state" role="status">{{ t("settings.modelRegistry.loading") }}</div>
        <div v-else-if="models.error.value" class="model-state model-state-error">
          <span>{{ translateError(models.error.value) }}</span>
          <Button variant="outline" size="sm" @click="models.refetch()">{{ t("common.actions.retry") }}</Button>
        </div>
        <div v-else-if="!filteredModels.length" class="model-state model-empty-state">
          <Boxes :size="28" aria-hidden="true" />
          <strong>{{ hasActiveFilters ? t("settings.modelRegistry.noMatches") : t("settings.modelRegistry.empty") }}</strong>
          <p>{{ hasActiveFilters ? t("settings.modelRegistry.noMatchesDescription") : t("settings.modelRegistry.emptyDescription") }}</p>
          <Button v-if="hasActiveFilters" variant="outline" size="sm" @click="clearFilters">{{ t("settings.modelRegistry.clearFilters") }}</Button>
          <Button v-else size="sm" @click="openCreateDialog"><Plus :size="14" />{{ t("settings.modelRegistry.add") }}</Button>
        </div>
      </section>

      <template v-else>
        <section v-for="group in modelGroups" :key="group.id" class="model-directory" :aria-labelledby="`model-group-${group.id}`">
          <header class="model-directory-head model-group-head">
            <div class="model-group-heading">
              <h2 :id="`model-group-${group.id}`">{{ t(group.titleKey, { count: group.models.length }) }}</h2>
              <p>{{ t(group.descriptionKey) }}</p>
            </div>
            <span v-if="hasActiveFilters">{{ t("settings.modelRegistry.filteredFrom", { count: group.total }) }}</span>
          </header>
          <div v-if="!group.models.length" class="model-state">{{ hasActiveFilters ? t("settings.modelRegistry.noMatches") : t(group.emptyKey) }}</div>
          <div v-else class="model-list">
            <article v-for="model in group.models" :key="model.id" class="model-row" data-model-row>
              <div class="model-row-main">
                <div class="model-identity">
                  <div class="model-title-line">
                    <Checkbox v-if="canManageInstances" :model-value="selectedIds.has(model.id)" :aria-label="t('settings.modelRegistry.selectModel', { name: model.name })" @update:model-value="toggleModel(model.id, $event === true)" />
                    <strong>{{ model.name }}</strong>
                    <Badge variant="secondary">{{ compatibleAppLabel(model) }}</Badge>
                    <Badge :variant="model.enabled ? 'default' : 'secondary'">{{ model.enabled ? t("settings.modelRegistry.enabled") : t("settings.modelRegistry.disabled") }}</Badge>
                  </div>
                  <code>{{ model.model }}</code>
                  <span class="model-endpoint" :title="model.endpoint">{{ model.endpoint }}</span>
                </div>
                <div class="model-summary">
                  <Popover>
                    <PopoverTrigger as-child>
                      <button type="button" class="model-summary-item model-summary-trigger">
                        <MapPin :size="14" aria-hidden="true" />
                        <span>{{ t("settings.modelRegistry.locationCount", { count: model.locations?.length || 0 }) }}</span>
                        <ChevronDown :size="14" aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent class="model-summary-popover w-[min(272px,var(--reka-popover-content-available-width))] overflow-hidden p-0" align="start" :collision-padding="10" :side-offset="4">
                      <header class="model-summary-popover-head"><strong>{{ t("settings.modelRegistry.locations") }}</strong><span>{{ t("settings.modelRegistry.locationCount", { count: model.locations?.length || 0 }) }}</span></header>
                      <ScrollArea class="model-summary-popover-scroll" :horizontal="false">
                        <div class="model-summary-popover-list">
                          <div v-for="location in model.locations || []" :key="modelLocationKey(location)" class="model-summary-popover-row">
                            <MapPin :size="14" aria-hidden="true" />
                            <span>
                              <strong>{{ modelLocationLabel(location) }}</strong>
                              <small v-if="location.type === 'node' && location.revision && model.revision && location.revision !== model.revision" class="model-location-stale">{{ t("settings.modelRegistry.locationPending") }}</small>
                              <small v-else-if="location.type === 'node' && location.revision && model.revision">{{ t("settings.modelRegistry.locationSynced") }}</small>
                              <small v-else>{{ location.type === "node" ? t("settings.modelRegistry.references", { count: location.referenceCount }) : t("settings.modelRegistry.controlPlaneManaged") }}</small>
                            </span>
                          </div>
                        </div>
                      </ScrollArea>
                    </PopoverContent>
                  </Popover>
                  <span v-if="staleLocations(model).length" class="model-summary-item model-summary-alert" role="status">
                    <AlertTriangle :size="14" aria-hidden="true" />
                    <span>{{ t("settings.modelRegistry.pendingSync", { count: staleLocations(model).length }) }}</span>
                  </span>
                  <Popover>
                    <PopoverTrigger as-child>
                      <button type="button" class="model-summary-item model-summary-trigger">
                        <Link2 :size="14" aria-hidden="true" />
                        <span>{{ t("settings.modelRegistry.references", { count: model.referenceCount || 0 }) }}</span>
                        <ChevronDown :size="14" aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent class="model-summary-popover w-[min(272px,var(--reka-popover-content-available-width))] overflow-hidden p-0" align="start" :collision-padding="10" :side-offset="4">
                      <header class="model-summary-popover-head"><strong>{{ t("settings.modelRegistry.referenceDistribution") }}</strong><span>{{ t("settings.modelRegistry.references", { count: model.referenceCount || 0 }) }}</span></header>
                      <ScrollArea v-if="referenceLocations(model).length" class="model-summary-popover-scroll" :horizontal="false">
                        <div class="model-summary-popover-list">
                          <div v-for="location in referenceLocations(model)" :key="modelLocationKey(location)" class="model-reference-group">
                            <button
                              type="button"
                              class="model-summary-popover-row model-reference-toggle"
                              :aria-expanded="referenceGroupExpanded(model.id, location)"
                              @click="toggleReferenceGroup(model.id, location)"
                            >
                              <Link2 :size="14" aria-hidden="true" />
                              <span><strong>{{ modelLocationLabel(location) }}</strong><small>{{ t("settings.modelRegistry.inUseBy", { count: location.referenceCount }) }}</small></span>
                              <ChevronDown :size="14" class="model-reference-chevron" :class="{ 'is-open': referenceGroupExpanded(model.id, location) }" aria-hidden="true" />
                            </button>
                            <div v-if="referenceGroupExpanded(model.id, location)" class="model-reference-instances">
                              <button
                                v-for="instance in nodeReferenceInstances(model, location)"
                                :key="instance.id"
                                type="button"
                                class="model-reference-instance"
                                :aria-label="t('settings.modelRegistry.openInstanceSettings', { name: instance.name })"
                                @click="openInstanceModelSettings(instance)"
                              >
                                <span>{{ instance.name }}</span>
                                <small>{{ localizedStatus(instanceStatusKeys, instance.status) }}</small>
                              </button>
                              <p v-if="unlistedReferenceCount(model, location)" class="model-reference-remainder">
                                {{ t("settings.modelRegistry.unlistedReferences", { count: unlistedReferenceCount(model, location) }) }}
                              </p>
                            </div>
                          </div>
                        </div>
                      </ScrollArea>
                      <p v-else class="model-summary-popover-empty">{{ t("settings.modelRegistry.noReferences") }}</p>
                    </PopoverContent>
                  </Popover>
                  <span class="model-summary-item"><KeyRound :size="14" aria-hidden="true" />{{ t("settings.modelRegistry.credential", { value: model.keyPreview || (model.keySet ? t("settings.modelRegistry.set") : t("settings.modelRegistry.missing")) }) }}</span>
                </div>
                <div class="model-row-actions">
                  <Button variant="outline" size="sm" :disabled="savingModelId === model.id" @click="openEditDialog(model)"><Settings :size="14" /><span>{{ t("settings.modelRegistry.configure") }}</span></Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child><Button variant="ghost" size="icon" :aria-label="t('settings.modelRegistry.moreActions')" :disabled="savingModelId === model.id || deletingModelId === model.id"><MoreHorizontal :size="16" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end" :side-offset="6">
                      <template v-if="canManageInstances">
                        <DropdownMenuItem :disabled="!model.enabled" @select="openBatch('add', [model])"><Plus />{{ t('settings.modelRegistry.addToInstances') }}</DropdownMenuItem>
                        <DropdownMenuItem @select="openBatch('remove', [model])"><Unlink />{{ t('settings.modelRegistry.removeFromInstances') }}</DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </template>
                      <DropdownMenuItem @select="openCopyDialog(model)"><Copy /><span>{{ t("settings.modelRegistry.copy") }}</span></DropdownMenuItem>
                      <DropdownMenuSeparator v-if="model.locations?.some((location) => location.type === 'control-plane')" />
                      <DropdownMenuItem v-if="model.locations?.some((location) => location.type === 'control-plane')" :disabled="!canMoveModel(model.id, -1)" @select="moveModel(model.id, -1)"><ChevronUp /><span>{{ t("settings.modelRegistry.moveUp") }}</span></DropdownMenuItem>
                      <DropdownMenuItem v-if="model.locations?.some((location) => location.type === 'control-plane')" :disabled="!canMoveModel(model.id, 1)" @select="moveModel(model.id, 1)"><ChevronDown /><span>{{ t("settings.modelRegistry.moveDown") }}</span></DropdownMenuItem>
                      <DropdownMenuSeparator v-if="model.locations?.some((location) => location.type === 'control-plane')" />
                      <DropdownMenuItem v-if="staleLocations(model).length" :disabled="syncingModelId === model.id" @select="syncModelLocations(model)"><RefreshCw /><span>{{ t("settings.modelRegistry.syncLocations") }}</span></DropdownMenuItem>
                      <DropdownMenuSub v-if="mergeCandidates(model).length">
                        <DropdownMenuSubTrigger><Combine /><span>{{ t("settings.modelRegistry.mergeInto") }}</span></DropdownMenuSubTrigger>
                        <DropdownMenuSubContent class="model-merge-menu">
                          <DropdownMenuItem v-for="candidate in mergeCandidates(model)" :key="candidate.id" @select="requestMerge(model, candidate)">
                            <span class="model-menu-copy">
                              <strong>{{ candidate.name }} · {{ candidate.model }}</strong>
                              <small>{{ t("settings.modelRegistry.mergeIntoDescription", { model: candidate.model, endpoint: candidate.endpoint }) }}</small>
                            </span>
                          </DropdownMenuItem>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                      <DropdownMenuSeparator v-if="staleLocations(model).length || mergeCandidates(model).length" />
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger><Trash2 /><span>{{ t("settings.modelRegistry.deleteFrom") }}</span></DropdownMenuSubTrigger>
                        <DropdownMenuSubContent class="model-delete-location-menu">
                          <DropdownMenuItem v-for="location in model.locations || []" :key="modelLocationKey(location)" :disabled="location.type === 'node' && location.referenceCount > 0" @select="requestDelete(model, location)">
                            <MapPin /><span class="model-menu-copy"><strong>{{ modelLocationLabel(location) }}</strong><small v-if="location.type === 'node' && location.referenceCount > 0">{{ t("settings.modelRegistry.inUseBy", { count: location.referenceCount }) }}</small><small v-else>{{ t("settings.modelRegistry.deleteLocation") }}</small></span>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem :disabled="!canDeleteModelEverywhere(model)" @select="requestDelete(model, 'all')">
                            <Trash2 /><span class="model-menu-copy"><strong>{{ t("settings.modelRegistry.deleteAll") }}</strong><small>{{ t("settings.modelRegistry.deleteAllDescription") }}</small></span>
                          </DropdownMenuItem>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </article>
          </div>
        </section>
      </template>
    </div>
  </ScrollArea>

  <ModelInstanceBatchDialog v-if="canManageInstances && batch" :action="batch.action" :models="batchModels" :instances="instances" :node-name="nodeName"
    @close="batch = undefined" @saved="finishBatch" />

  <Dialog :open="editorOpen" @update:open="handleEditorOpenChange">
    <DialogContent class="model-editor-dialog w-[min(680px,calc(100vw-32px))] max-w-none gap-0 overflow-hidden p-0">
      <DialogHeader class="model-editor-head space-y-0">
        <div>
          <DialogTitle>{{ copyingModelId ? t("settings.modelRegistry.copyTitle") : editingModelId ? t("settings.modelRegistry.edit") : t("settings.modelRegistry.add") }}</DialogTitle>
          <DialogDescription>{{ copyingModelId ? t("settings.modelRegistry.copyDescription") : editingModelId ? t("settings.modelRegistry.editDescription", { count: editingModelLocationCount }) : t("settings.modelRegistry.addDescription") }}</DialogDescription>
        </div>
        <Button variant="ghost" size="icon" :aria-label="t('common.actions.close')" @click="requestCloseEditor"><X :size="16" /></Button>
      </DialogHeader>
      <ScrollArea class="model-editor-scroll" :horizontal="false">
        <form id="model-editor-form" ref="editorForm" class="model-editor-form" novalidate @submit.prevent="submitModel">
          <div v-if="editingModelId" class="model-scope-notice"><Layers :size="16" aria-hidden="true" /><div><strong>{{ t("settings.modelRegistry.allLocations", { count: editingModelLocationCount }) }}</strong><span>{{ t("settings.modelRegistry.editScopeWarning") }}</span></div></div>
          <div v-else-if="copyingModelId" class="model-scope-notice"><Copy :size="16" aria-hidden="true" /><div><strong>{{ t("settings.modelRegistry.controlPlane") }}</strong><span>{{ canInheritCopyCredential ? t("settings.modelRegistry.copyIdentityHint") : t("settings.modelRegistry.nodeCopyCredential") }}</span></div></div>

          <section class="model-form-section">
            <header><h3>{{ t("settings.modelRegistry.basicInformation") }}</h3><p>{{ t("settings.modelRegistry.basicInformationDescription") }}</p></header>
            <label v-if="!editingModelId && !copyingModelId" :aria-invalid="!!modelErrors.location">
              <span class="model-required">{{ t("settings.fields.location") }}</span>
              <ControlPlaneSelect v-model="settingsModel.locationScope" :placeholder="t('settings.modelRegistry.selectLocation')">
                <ControlPlaneSelectItem value="control-plane">{{ t("settings.modelRegistry.controlPlane") }}</ControlPlaneSelectItem>
                <ControlPlaneSelectItem v-for="node in nodes.data.value || []" :key="node.id" :value="node.id">{{ t("settings.modelRegistry.nodeLocation", { name: node.name }) }}</ControlPlaneSelectItem>
              </ControlPlaneSelect>
              <small v-if="modelErrors.location" class="model-field-error">{{ modelErrors.location }}</small>
            </label>
            <label>
              <span class="model-required">{{ t("settings.fields.name") }}</span>
              <ControlPlaneInput v-model="settingsModel.name" required :aria-invalid="!!modelErrors.name" :aria-describedby="modelErrors.name ? 'model-name-error' : undefined" :placeholder="t('settings.modelRegistry.namePlaceholder')" />
              <small v-if="modelErrors.name" id="model-name-error" class="model-field-error">{{ modelErrors.name }}</small>
            </label>
            <label class="model-enabled-toggle"><Checkbox :model-value="settingsModel.enabled" @update:model-value="(value) => settingsModel.enabled = value === true" /><span><strong>{{ t("common.status.enabled") }}</strong><small>{{ t("settings.modelRegistry.enabledDescription") }}</small></span></label>
            <label class="model-enabled-toggle"><Checkbox :model-value="settingsModel.imageInput" :disabled="!imageInputEditable" @update:model-value="(value) => settingsModel.imageInput = value === true" /><span><strong>{{ t("settings.modelRegistry.imageInput") }}</strong><small>{{ imageInputEditable ? t("settings.modelRegistry.imageInputDescription") : t("settings.modelRegistry.imageInputUnsupported") }}</small></span></label>
          </section>

          <section class="model-form-section">
            <header><h3>{{ t("settings.modelRegistry.connection") }}</h3><p>{{ t("settings.modelRegistry.connectionDescription") }}</p></header>
            <label>
              <span class="model-required">{{ t("settings.fields.endpoint") }}</span>
              <!-- i18n-audit-allow-next-line code-token: example model API endpoint -->
              <ControlPlaneInput v-model="settingsModel.endpoint" required :aria-invalid="!!modelErrors.endpoint" :aria-describedby="modelErrors.endpoint ? 'model-endpoint-error' : undefined" placeholder="https://api.openai.com/v1" />
              <small v-if="modelErrors.endpoint" id="model-endpoint-error" class="model-field-error">{{ modelErrors.endpoint }}</small>
            </label>
            <div class="model-protocol-field" role="group" aria-labelledby="model-protocol-label" :aria-invalid="!!modelErrors.protocols" :aria-describedby="modelErrors.protocols ? 'model-protocol-error' : undefined">
              <span id="model-protocol-label" class="model-protocol-label model-required">{{ t("settings.modelRegistry.protocols") }}</span>
              <ToggleGroup class="model-protocol-options" type="multiple" :model-value="settingsModel.protocols" :aria-label="t('settings.modelRegistry.protocols')" @update:model-value="setProtocols">
                <ToggleGroupItem v-for="protocol in modelProtocols" :key="protocol" class="model-protocol-option" :value="protocol" variant="outline" :title="t(`settings.modelRegistry.protocol.${protocol}`)">
                  <span class="model-protocol-copy">
                    <Check v-if="settingsModel.protocols.includes(protocol)" :size="12" class="model-protocol-check" aria-hidden="true" />
                    <strong>{{ t(`settings.modelRegistry.protocol.${protocol}`) }}</strong>
                    <small>{{ t(`settings.modelRegistry.protocolDescription.${protocol}`) }}</small>
                  </span>
                </ToggleGroupItem>
              </ToggleGroup>
              <small v-if="modelErrors.protocols" id="model-protocol-error" class="model-field-error">{{ modelErrors.protocols }}</small>
              <small v-else>{{ t("settings.modelRegistry.protocolsDescription") }}</small>
            </div>
            <label>
              <span :class="{ 'model-required': keyRequired }">{{ t("settings.fields.apiKey") }}</span>
              <ControlPlaneInput v-model="settingsModel.key" type="password" :required="keyRequired" :aria-invalid="!!modelErrors.key" :aria-describedby="modelErrors.key ? 'model-key-error' : undefined" :placeholder="keyRequired ? t('settings.fields.apiKey') : t('settings.modelRegistry.keepKey')" />
              <small v-if="modelErrors.key" id="model-key-error" class="model-field-error">{{ modelErrors.key }}</small>
              <small v-else-if="editingModelId">{{ t("settings.modelRegistry.keepCredential") }}</small>
              <small v-else-if="copyingModelId">{{ canInheritCopyCredential ? t("settings.modelRegistry.copyCredential") : t("settings.modelRegistry.nodeCopyCredential") }}</small>
            </label>
          </section>

          <section class="model-form-section">
            <header><h3>{{ t("settings.modelRegistry.model") }}</h3><p>{{ t("settings.modelRegistry.manualModelHint") }}</p></header>
            <div class="model-name-list">
              <div class="model-name-list-head"><span>{{ t("settings.modelRegistry.modelNames") }}</span><div><Popover v-model:open="modelPickerOpen" @update:open="handleModelPickerOpen"><PopoverTrigger as-child><Button type="button" variant="ghost" size="sm" :disabled="!canDiscoverModels" :aria-label="t('settings.modelRegistry.chooseDiscovered')"><RefreshCw :size="13" :class="{ spin: discoveringModels }" />{{ discoveringModels ? t("settings.modelRegistry.discovering") : t("settings.modelRegistry.chooseDiscovered") }}</Button></PopoverTrigger><PopoverContent class="model-picker-popover w-[min(360px,var(--reka-popover-content-available-width))] overflow-hidden p-1" align="end" :collision-padding="12" :side-offset="6"><Command class="model-picker-command" @update:model-value="selectDiscoveredModel"><CommandInput class="model-picker-search-input h-8 py-0 text-[13px]" :placeholder="t('settings.modelRegistry.searchModels')" /><ScrollArea class="model-picker-scroll" :horizontal="false"><CommandList class="model-picker-list" :scrollable="false"><CommandEmpty>{{ discoveringModels ? t("settings.modelRegistry.discovering") : t("settings.modelRegistry.noModelMatches") }}</CommandEmpty><CommandGroup><CommandItem v-for="option in discoveredModels" :key="option.id" :value="option.id" :clear-search-on-select="false"><span>{{ option.id }}</span><small v-if="option.ownedBy">{{ option.ownedBy }}</small><Check :size="14" :class="{ 'model-option-unselected': !settingsModel.modelNames.some((entry) => modelUpstreamName(entry) === option.id) }" /></CommandItem></CommandGroup></CommandList></ScrollArea></Command></PopoverContent></Popover><Button type="button" size="sm" variant="ghost" @click="addModelName">{{ t("settings.modelRegistry.addModelName") }}</Button></div></div>
              <small v-if="modelErrors.modelList" class="model-field-error" aria-invalid="true" tabindex="-1">{{ modelErrors.modelList }}</small>
              <ModelEntryList
                :entries="settingsModel.modelNames"
                :errors="modelErrors.modelNames"
                :external-label="t('settings.modelRegistry.externalName')"
                :upstream-label="t('settings.modelRegistry.upstreamName')"
                :external-placeholder="t('settings.modelRegistry.modelNamePlaceholder')"
                :upstream-placeholder="modelNameUpstreamPlaceholder"
                :reorder-label="t('settings.modelRegistry.reorderRow')"
                :move-up-label="t('settings.modelRegistry.moveRowUp')"
                :move-down-label="t('settings.modelRegistry.moveRowDown')"
                :remove-label="t('settings.modelRegistry.removeModelName')"
                :remove-disabled="settingsModel.modelNames.length === 1"
                @remove="removeModelName"
                @move="moveModelName"
                @reorder="reorderModelName"
                @external-name-input="(index, value) => index === 0 && (settingsModel.model = value)"
              />
            </div>
            <small v-if="!selectedNodeSupportsModelEndpointProbe" class="model-form-note">{{ t("settings.modelRegistry.probeUnsupported") }}</small>
          </section>

          <section class="model-form-section">
            <header>
              <h3>{{ t("settings.modelRegistry.mappings") }}</h3>
              <p>{{ t("settings.modelRegistry.mappingsDescription") }}</p>
            </header>
            <div class="model-mapping-list">
              <div class="model-mapping-list-head">
                <span>{{ t("settings.modelRegistry.mappingCount", { count: settingsModel.mappings.length }) }}</span>
                <div>
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child>
                      <Button type="button" size="sm" variant="ghost" :disabled="!mappingsEditable">{{ t("settings.modelRegistry.mappingPresets") }}<ChevronDown :size="14" /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" :side-offset="6">
                      <DropdownMenuItem v-for="preset in mappingPresets" :key="preset.id" @select="applyMappingPreset(preset.id)">
                        <span>{{ t(`settings.modelRegistry.mappingPreset.${preset.id}.label`) }}</span>
                        <small class="model-mapping-preset-description">{{ t(`settings.modelRegistry.mappingPreset.${preset.id}.description`) }}</small>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button type="button" size="sm" variant="ghost" :disabled="!mappingsEditable || settingsModel.mappings.length >= requestMappingLimit" @click="addMapping">{{ t("settings.modelRegistry.addMapping") }}</Button>
                </div>
              </div>
              <small v-if="modelErrors.mappingList" class="model-field-error" aria-invalid="true" tabindex="-1">{{ modelErrors.mappingList }}</small>
              <ModelEntryList
                :entries="settingsModel.mappings"
                :errors="modelErrors.mappings"
                upstream-required
                :external-label="t('settings.modelRegistry.mappingRequestName')"
                :upstream-label="t('settings.modelRegistry.mappingUpstreamName')"
                :external-placeholder="t('settings.modelRegistry.mappingRequestNamePlaceholder')"
                :upstream-placeholder="mappingTargetPlaceholder"
                :reorder-label="t('settings.modelRegistry.reorderRow')"
                :move-up-label="t('settings.modelRegistry.moveRowUp')"
                :move-down-label="t('settings.modelRegistry.moveRowDown')"
                :remove-label="t('settings.modelRegistry.removeMapping')"
                :empty-text="t('settings.modelRegistry.mappingsEmpty')"
                :row-note="mappingRowNote"
                @remove="removeMapping"
                @move="moveMapping"
                @reorder="reorderMapping"
              />
              <small v-if="!mappingsEditable && !modelErrors.mappingList" class="model-form-note">{{ t("settings.modelRegistry.mappingsUnsupported") }}</small>
              <small class="model-form-note">{{ t("settings.modelRegistry.mappingsRelayHint") }}</small>
            </div>
          </section>
        </form>
      </ScrollArea>
      <DialogFooter class="model-editor-footer">
        <Button variant="outline" @click="requestCloseEditor">{{ t("common.actions.cancel") }}</Button>
        <Button variant="outline" :disabled="!canTestModel || testingModel" @click="checkModel"><Activity :size="14" /><span>{{ testingModel ? t("settings.modelRegistry.testing") : t("settings.modelRegistry.test") }}</span></Button>
        <Button type="submit" form="model-editor-form" :disabled="!!savingModelId"><span>{{ savingModelId === formModelBusyId ? t("settings.modelRegistry.saving") : copyingModelId ? t("settings.modelRegistry.createCopy") : editingModelId ? t("settings.modelRegistry.save") : t("settings.modelRegistry.create") }}</span></Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <AlertDialog :open="Boolean(pendingDelete)" @update:open="(open) => !open && !deletingModelId && (pendingDelete = undefined)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ pendingDelete?.location === 'all' ? t("settings.modelRegistry.deleteAllTitle") : t("settings.modelRegistry.deleteTitle") }}</AlertDialogTitle>
        <AlertDialogDescription v-if="pendingDelete?.location === 'all'">{{ t("settings.modelRegistry.deleteAllConfirm", { name: pendingDelete.model.name, count: pendingDelete.model.locations?.length || 0 }) }}</AlertDialogDescription>
        <AlertDialogDescription v-else>{{ t("settings.modelRegistry.deleteConfirm", { name: pendingDelete?.model.name || '', location: pendingDelete ? modelLocationLabel(pendingDelete.location) : '' }) }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel :disabled="Boolean(deletingModelId)">{{ t("common.actions.cancel") }}</AlertDialogCancel><Button variant="destructive" size="sm" :disabled="Boolean(deletingModelId)" @click="confirmDelete">{{ deletingModelId ? t("settings.modelRegistry.deleting") : t("common.actions.delete") }}</Button></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <AlertDialog :open="closeConfirmationOpen" @update:open="closeConfirmationOpen = $event">
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{{ t("settings.modelRegistry.discardTitle") }}</AlertDialogTitle><AlertDialogDescription>{{ t("settings.modelRegistry.discardDescription") }}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>{{ t("common.actions.cancel") }}</AlertDialogCancel><AlertDialogAction @click="discardAndClose">{{ t("settings.modelRegistry.discard") }}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <AlertDialog :open="Boolean(pendingMerge)" @update:open="(open) => !open && (pendingMerge = undefined)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t("settings.modelRegistry.mergeTitle") }}</AlertDialogTitle>
        <AlertDialogDescription>{{ t("settings.modelRegistry.mergeConfirm", { source: pendingMerge?.model.model || '', target: pendingMerge?.target.model || '' }) }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel :disabled="Boolean(mergingModelId)">{{ t("common.actions.cancel") }}</AlertDialogCancel><Button variant="destructive" size="sm" :disabled="Boolean(mergingModelId)" @click="confirmMerge">{{ mergingModelId ? t("settings.modelRegistry.merging") : t("settings.modelRegistry.merge") }}</Button></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Activity, AlertTriangle, Boxes, Check, ChevronDown, ChevronUp, ChevronsUpDown, Combine, Copy, KeyRound, Layers, Link2, MapPin, MoreHorizontal, Plus, RefreshCw, Search, Settings, Trash2, Unlink, X } from "@lucide/vue";
import { MODEL_REQUEST_MAPPING_PRESETS } from "@task-handoff/protocol/control-plane";
import type { InstanceBoardItem, ModelApp, ModelConfig, ModelLocation } from "../../../api/types";
import { useModelRegistryQuery, useModelsQuery, useNodesQuery } from "../../../api/queries";
import { instanceStatusKeys, translateStatus } from "../../../i18n/status";
import { invalidateControlPlaneDomains } from "../../../api/queryInvalidation";
import { useQueryClient } from "@tanstack/vue-query";
import { translateApiError } from "../../../i18n/apiError";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../../../components/ui/command";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import ModelEntryList from "./ModelEntryList.vue";
import { modelUpstreamName, useModelSettings } from "./useModelSettings";
import { instanceSelectionIds, modelSupportsApp } from "../instance-settings/instanceSettingsState";
import ModelInstanceBatchDialog from "./ModelInstanceBatchDialog.vue";
import { modelReferenceId, type ModelBatchAction } from "./modelInstanceBatch";

type FilterValue = "all" | string;
type NodeLocation = Extract<ModelLocation, { type: "node" }>;
const props = withDefaults(defineProps<{ instances?: InstanceBoardItem[]; canManageInstances?: boolean }>(), { instances: () => [] });
const emit = defineEmits<{ openInstanceSettings: [instanceId: string, section: "models"] }>();
const { t } = useI18n();
const queryClient = useQueryClient();
const models = useModelsQuery();
const modelRegistry = useModelRegistryQuery();
const nodes = useNodesQuery();
const searchQuery = ref("");
const appFilter = ref<FilterValue>("all");
const locationFilter = ref<FilterValue>("all");
const statusFilter = ref<"all" | "enabled" | "disabled">("all");
const editorOpen = ref(false);
const editorForm = ref<HTMLFormElement>();
const closeConfirmationOpen = ref(false);
const modelPickerOpen = ref(false);
const pendingDelete = ref<{ model: ModelConfig; location: ModelLocation | "all" }>();
const pendingMerge = ref<{ model: ModelConfig; target: ModelConfig }>();
const refreshModels = () => invalidateControlPlaneDomains(queryClient, ["models"]);
const translateError = (error: unknown) => translateApiError(error, t, error instanceof Error ? error.message : String(error));
const {
  addMapping, addModelName, applyMappingPreset, canDeleteModelEverywhere, canDiscoverModels, canInheritCopyCredential,
  canMoveModel, canTestModel, checkModel, copyingModelId, copyModelDraft, deletingModelId, discoveredModels, discoveringModels,
  editModel, editingModelId, formModelBusyId, imageInputEditable, keyRequired, mappingsEditable, mergeCandidates, mergeModelInto,
  mergingModelId, modelDraftDirty, modelErrors, moveMapping, moveModel, moveModelName, reorderMapping, reorderModelName,
  removeMapping, removeModel, removeModelEverywhere, removeModelName, requestMappingInactive, requestMappingLimit, resetModelForm,
  saveModel, savingModelId, selectedNodeSupportsModelEndpointProbe, setProtocols, settingsModel, staleLocations, syncModelLocations,
  syncingModelId, testingModel, fetchModelOptions,
} = useModelSettings({ errorText: translateError, models: () => models.data.value || [], nodes: () => nodes.data.value || [], onModelDeleted() {}, refreshModels, translate: t });
const modelProtocols = ["openai-responses", "openai-chat-completions", "anthropic-messages", "google-generative-ai"] as const;
const mappingPresets = MODEL_REQUEST_MAPPING_PRESETS;
const mappingTargetPlaceholder = computed(() => {
  const primary = settingsModel.modelNames[0];
  return (primary ? modelUpstreamName(primary) : "") || t("settings.modelRegistry.mappingUpstreamNamePlaceholder");
});
function modelNameUpstreamPlaceholder(entry: { name: string; upstreamName?: string }) { return modelUpstreamName(entry) || t("settings.modelRegistry.upstreamNamePlaceholder"); }
function mappingRowNote(entry: { name: string }) { return requestMappingInactive(entry) ? t("settings.modelRegistry.mappingInactive") : undefined; }
const editingModelLocationCount = computed(() => (models.data.value || []).find((model) => model.id === editingModelId.value)?.locations?.length || 1);
const hasActiveFilters = computed(() => Boolean(searchQuery.value.trim() || appFilter.value !== "all" || locationFilter.value !== "all" || statusFilter.value !== "all"));
const filteredModels = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase();
  return (models.data.value || []).filter((model) => {
    if (query && ![model.name, model.model, model.endpoint].some((value) => value.toLocaleLowerCase().includes(query))) return false;
    if (appFilter.value !== "all" && !modelSupportsApp(model, appFilter.value as ModelApp)) return false;
    if (statusFilter.value !== "all" && model.enabled !== (statusFilter.value === "enabled")) return false;
    if (locationFilter.value !== "all" && !model.locations?.some((location) => locationFilter.value === "control-plane" ? location.type === "control-plane" : location.type === "node" && location.nodeId === locationFilter.value)) return false;
    return true;
  });
});
// Registry locations are authoritative; node replicas of a Control Plane model
// stay in its group instead of appearing again among node-only models.
const modelGroups = computed(() => {
  const groups = [
    { id: "control-plane", titleKey: "settings.modelRegistry.controlPlaneModels", descriptionKey: "settings.modelRegistry.controlPlaneModelsDescription", emptyKey: "settings.modelRegistry.noControlPlaneModels", models: [] as ModelConfig[], total: 0 },
    { id: "nodes", titleKey: "settings.modelRegistry.nodeModels", descriptionKey: "settings.modelRegistry.nodeModelsDescription", emptyKey: "settings.modelRegistry.noNodeModels", models: [] as ModelConfig[], total: 0 },
  ];
  const filteredIds = new Set(filteredModels.value.map((model) => model.id));
  for (const model of models.data.value || []) {
    const group = groups[model.locations?.some((location) => location.type === "control-plane") ? 0 : 1]!;
    group.total++;
    if (filteredIds.has(model.id)) group.models.push(model);
  }
  return groups;
});
const selectedIds = ref(new Set<string>());
const selectedModels = computed(() => (models.data.value || []).filter((model) => selectedIds.value.has(model.id)));
const visibleSelection = computed(() => {
  const count = filteredModels.value.filter((model) => selectedIds.value.has(model.id)).length;
  return count === 0 ? false : count === filteredModels.value.length ? true : "indeterminate";
});
const batch = ref<{ action: ModelBatchAction; ids: Set<string> }>();
const batchModels = computed(() => (models.data.value || []).filter((model) => batch.value?.ids.has(model.id)));
function toggleModel(id: string, checked: boolean) {
  if (checked) selectedIds.value.add(id);
  else selectedIds.value.delete(id);
}
function toggleVisibleModels(checked: boolean) {
  for (const model of filteredModels.value) toggleModel(model.id, checked);
}
function openBatch(action: ModelBatchAction, items: ModelConfig[]) {
  batch.value = { action, ids: new Set(items.map((model) => model.id)) };
}
function finishBatch() {
  for (const model of batchModels.value) selectedIds.value.delete(model.id);
  batch.value = undefined;
}
function clearFilters() { searchQuery.value = ""; appFilter.value = "all"; locationFilter.value = "all"; statusFilter.value = "all"; }
function nodeName(nodeId: string) { return (nodes.data.value || []).find((node) => node.id === nodeId)?.name || nodeId; }
function modelLocationKey(location: ModelLocation) { return location.type === "control-plane" ? "control-plane" : `node:${location.nodeId}`; }
function modelLocationLabel(location: ModelLocation) { return location.type === "control-plane" ? t("settings.modelRegistry.controlPlane") : nodeName(location.nodeId); }
function appLabel(app: string) { return app === "opencode" ? "OpenCode" : app === "claude" ? "Claude" : "Codex"; }
function compatibleAppLabel(model: ModelConfig) { return (["codex", "claude", "opencode"] as ModelApp[]).filter((app) => modelSupportsApp(model, app)).map(appLabel).join(" · "); }
function referenceLocations(model: ModelConfig) { return (model.locations || []).filter((location): location is Extract<ModelLocation, { type: "node" }> => location.type === "node" && location.referenceCount > 0); }
const localizedStatus = (keys: Record<string, string>, value: string) => translateStatus(keys, value, t);
const expandedReferenceGroups = ref(new Set<string>());
function referenceGroupKey(modelId: string, location: NodeLocation) { return `${modelId}:${location.nodeId}`; }
function referenceGroupExpanded(modelId: string, location: NodeLocation) { return expandedReferenceGroups.value.has(referenceGroupKey(modelId, location)); }
function toggleReferenceGroup(modelId: string, location: NodeLocation) {
  const key = referenceGroupKey(modelId, location);
  const next = new Set(expandedReferenceGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedReferenceGroups.value = next;
}
function nodeReferenceInstances(model: ModelConfig, location: NodeLocation) {
  const entityId = modelReferenceId(model.id);
  return (props.instances || [])
    .filter((instance) => instance.nodeId === location.nodeId
      && instanceSelectionIds(instance.modelSelection).some((id) => modelReferenceId(id) === entityId))
    .sort((left, right) => left.name.localeCompare(right.name));
}
/** Node reference counts include replicas the control plane cannot resolve to an instance yet. */
function unlistedReferenceCount(model: ModelConfig, location: NodeLocation) {
  return Math.max(0, location.referenceCount - nodeReferenceInstances(model, location).length);
}
function openInstanceModelSettings(instance: InstanceBoardItem) { emit("openInstanceSettings", instance.id, "models"); }
function openCreateDialog() { resetModelForm(); editorOpen.value = true; }
function openEditDialog(model: ModelConfig) { editModel(model); editorOpen.value = true; }
function openCopyDialog(model: ModelConfig) { copyModelDraft(model); editorOpen.value = true; }
function requestCloseEditor() { if (modelDraftDirty.value) closeConfirmationOpen.value = true; else closeEditor(); }
function handleEditorOpenChange(open: boolean) { if (open) editorOpen.value = true; else requestCloseEditor(); }
function closeEditor() { editorOpen.value = false; closeConfirmationOpen.value = false; modelPickerOpen.value = false; resetModelForm(); }
function discardAndClose() { closeEditor(); }
async function submitModel() {
  if (await saveModel()) return closeEditor();
  await nextTick();
  const invalid = editorForm.value?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!invalid) return;
  const control = invalid.querySelector<HTMLElement>("button") ?? invalid;
  control.focus({ preventScroll: true });
  invalid.scrollIntoView({ block: "center" });
}
function handleModelPickerOpen(open: boolean) { if (open && !discoveredModels.value.length && !discoveringModels.value) void fetchModelOptions(); }
function selectDiscoveredModel(value: unknown) {
  if (typeof value !== "string") return;
  // Discovered ids are upstream model ids; the external name is operator-owned.
  const selectedIndex = settingsModel.modelNames.findIndex((entry) => modelUpstreamName(entry) === value);
  if (selectedIndex >= 0) {
    if (settingsModel.modelNames.length > 1) removeModelName(selectedIndex);
    else {
      settingsModel.modelNames[0].name = "";
      settingsModel.modelNames[0].upstreamName = "";
    }
  } else {
    const empty = settingsModel.modelNames.find((entry) => !entry.name.trim() && !entry.upstreamName?.trim());
    // A discovered id is initialized into both fields so the upstream name is
    // explicit before the operator optionally edits the external name.
    if (empty) {
      empty.name = value;
      empty.upstreamName = value;
    } else settingsModel.modelNames.push({ name: value, upstreamName: value, order: (settingsModel.modelNames.length + 1) * 100 });
  }
  settingsModel.model = settingsModel.modelNames[0]?.name || "";
}
function requestDelete(model: ModelConfig, location: ModelLocation | "all") { pendingDelete.value = { model, location }; }
async function confirmDelete() {
  const target = pendingDelete.value;
  if (!target) return;
  if (target.location === "all") {
    // A failed attempt may already have removed locations. Retry from the
    // refreshed registry rather than resending the original location list.
    const current = (models.data.value || []).find((model) => model.id === target.model.id);
    if (!current || await removeModelEverywhere(current)) pendingDelete.value = undefined;
    else {
      const refreshed = (models.data.value || []).find((model) => model.id === target.model.id);
      pendingDelete.value = refreshed ? { model: refreshed, location: "all" } : undefined;
    }
  } else if (await removeModel(target.model, target.location)) pendingDelete.value = undefined;
}
function requestMerge(model: ModelConfig, target: ModelConfig) { pendingMerge.value = { model, target }; }
async function confirmMerge() {
  const target = pendingMerge.value;
  if (!target) return;
  if (await mergeModelInto(target.model, target.target.id)) pendingMerge.value = undefined;
}
</script>

<style scoped>
.model-settings-scroll { height: 100%; min-height: 0; width: 100%; }
.model-settings-page { display: grid; gap: 12px; }
.model-page-head { align-items: center; display: flex; gap: 16px; justify-content: space-between; }
.model-page-head p, .model-form-section h3, .model-form-section p { margin: 0; }
.model-page-head p { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
.model-toolbar { display: grid; gap: 8px; grid-template-columns: minmax(240px,1fr) 150px 180px 150px; }
.model-batch-bar, .model-batch-actions, .model-batch-select { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.model-batch-bar { font-size: 13px; min-height: 32px; }
.model-batch-actions { margin-inline-start: auto; }
.model-search { align-items: center; display: flex; min-width: 0; position: relative; }
.model-search > svg { color: var(--text-muted); left: 10px; pointer-events: none; position: absolute; z-index: 1; }
.model-search :deep(input) { padding-left: 32px; }
.model-diagnostics { background: var(--status-danger-bg); border: 1px solid color-mix(in srgb,var(--status-danger) 32%,var(--line)); border-radius: 8px; display: grid; overflow: hidden; }
.model-diagnostics-head { align-items: center; display: grid; gap: 9px; grid-template-columns: auto minmax(0,1fr) auto; padding: 9px 11px; }
.model-diagnostics-head > svg { color: var(--status-danger); }
.model-diagnostics-head > div { display: grid; gap: 2px; }
.model-diagnostics-head strong { color: var(--text-strong); font-size: 12px; }
.model-diagnostics-head span { color: var(--text-muted); font-size: 12px; }
.model-diagnostic-list { border-top: 1px solid color-mix(in srgb,var(--status-danger) 24%,transparent); display: grid; padding: 0 11px 8px; }
.model-diagnostic-row { display: grid; font-size: 12px; gap: 8px; grid-template-columns: minmax(120px,.3fr) minmax(0,1fr) auto; padding-top: 8px; }
.model-diagnostic-row span, .model-diagnostic-row code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-diagnostic-row code { color: var(--status-danger); }
.model-directory { background: var(--surface-raised); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.model-directory-head { align-items: center; border-bottom: 1px solid var(--line); display: flex; gap: 8px; min-height: 38px; padding: 0 12px; }
.model-directory-head strong { color: var(--text-strong); font-size: 13px; font-weight: 500; }
.model-directory-head span { color: var(--text-muted); font-size: 12px; }
.model-group-head { flex-wrap: wrap; justify-content: space-between; padding: 10px 12px; }
.model-group-heading { display: grid; gap: 3px; }
.model-group-heading h2 { color: var(--text-strong); font-size: 13px; font-weight: 500; margin: 0; }
.model-group-heading p { color: var(--text-muted); font-size: 12px; line-height: 1.45; margin: 0; }
.model-list { display: grid; }
.model-row + .model-row { border-top: 1px solid var(--line); }
.model-row-main { align-items: center; display: grid; gap: 16px; grid-template-columns: minmax(220px,1.35fr) minmax(300px,1fr) auto; min-height: 92px; padding: 12px; }
.model-identity { display: grid; gap: 3px; min-width: 0; }
.model-title-line { align-items: center; display: flex; gap: 6px; min-width: 0; }
.model-title-line > strong { color: var(--text-strong); font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-identity code, .model-endpoint { color: var(--text-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-summary { align-content: center; display: grid; gap: 5px; min-width: 0; }
.model-summary-item { align-items: center; color: var(--text-muted); display: flex; font-size: 12px; gap: 6px; min-width: 0; }
.model-summary-item svg { flex: 0 0 auto; }
.model-summary-alert { color: var(--status-warning); }
.model-location-stale { color: var(--status-warning); }
.model-summary-trigger { background: transparent; border: 0; cursor: pointer; padding: 0; text-align: left; width: fit-content; }
.model-summary-trigger:hover, .model-summary-trigger[data-state="open"] { color: var(--text-strong); }
.model-summary-trigger > svg:last-child { transition: transform 140ms ease; }
.model-summary-trigger[data-state="open"] > svg:last-child { transform: rotate(180deg); }
.model-row-actions { align-items: center; display: flex; gap: 4px; justify-content: flex-end; }
:global(.model-summary-popover) { display: grid; gap: 0; max-height: var(--reka-popover-content-available-height); overflow: hidden; padding: 0; width: min(272px,var(--reka-popover-content-available-width)); }
.model-summary-popover-head { align-items: center; border-bottom: 1px solid var(--line); display: flex; gap: 8px; justify-content: space-between; padding: 7px 9px; }
.model-summary-popover-head strong { color: var(--text-strong); font-size: 12px; font-weight: 500; }
.model-summary-popover-head span { color: var(--text-muted); font-size: 12px; }
.model-summary-popover-scroll { max-height: min(240px,calc(var(--reka-popover-content-available-height) - 34px)); min-height: 0; }
.model-summary-popover-list { display: grid; padding: 2px; }
.model-summary-popover-row { align-items: flex-start; border-radius: 5px; display: grid; gap: 7px; grid-template-columns: auto minmax(0,1fr); padding: 5px 7px; }
.model-summary-popover-row:hover { background: var(--surface-hover); }
.model-summary-popover-row > svg { color: var(--text-muted); margin-top: 2px; }
.model-summary-popover-row > span { display: grid; gap: 2px; min-width: 0; }
.model-summary-popover-row strong, .model-summary-popover-row small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-summary-popover-row strong { color: var(--text-strong); font-size: 12px; font-weight: 500; }
.model-summary-popover-row small { color: var(--text-muted); font-size: 12px; }
.model-reference-group { display: grid; }
.model-reference-toggle { background: transparent; border: 0; cursor: pointer; font: inherit; grid-template-columns: auto minmax(0,1fr) auto; text-align: left; width: 100%; }
.model-reference-chevron { transition: transform 140ms ease; }
.model-reference-chevron.is-open { transform: rotate(180deg); }
.model-reference-instances { display: grid; gap: 1px; padding: 0 2px 4px 27px; }
.model-reference-instance { align-items: center; background: transparent; border: 0; border-radius: 5px; cursor: pointer; display: grid; font: inherit; gap: 6px; grid-template-columns: minmax(0,1fr) auto; padding: 4px 7px; text-align: left; width: 100%; }
.model-reference-instance:hover { background: var(--surface-hover); }
.model-reference-instance > span { color: var(--text-strong); font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-reference-instance > small { color: var(--text-muted); font-size: 12px; }
.model-reference-remainder { color: var(--text-muted); font-size: 12px; margin: 0; padding: 2px 7px 0; }
.model-summary-popover-empty { color: var(--text-muted); font-size: 12px; margin: 0; padding: 10px 9px; }
.model-state { align-items: center; color: var(--text-muted); display: flex; font-size: 12px; justify-content: center; min-height: 160px; padding: 20px; }
.model-state-error { gap: 10px; }
.model-empty-state { align-content: center; display: grid; gap: 7px; justify-items: center; text-align: center; }
.model-empty-state strong { color: var(--text-strong); font-size: 13px; }
.model-empty-state p { margin: 0; }
:global(.model-delete-location-menu) { min-width: 260px; }
:global(.model-merge-menu) { min-width: 260px; }
.model-menu-copy { display: grid; gap: 2px; min-width: 0; }
.model-menu-copy strong { font-size: 12px; font-weight: 500; }
.model-menu-copy small { color: var(--text-muted); font-size: 12px; }
:global(.model-editor-dialog) { display: grid; grid-template-rows: auto minmax(0,1fr) auto; height: min(700px,calc(100vh - 40px)); }
.model-editor-head { align-items: center; border-bottom: 1px solid var(--line); display: flex; flex-direction: row; justify-content: space-between; padding: 13px 16px; }
.model-editor-head > div { display: grid; gap: 4px; }
.model-editor-scroll { min-height: 0; }
.model-editor-form { display: grid; gap: 16px; padding: 14px 16px 18px; }
.model-scope-notice { align-items: flex-start; background: var(--surface-active); border: 1px solid var(--line); border-radius: 8px; display: flex; gap: 9px; padding: 10px; }
.model-scope-notice > div { display: grid; gap: 2px; }
.model-scope-notice strong { color: var(--text-strong); font-size: 12px; }
.model-scope-notice span { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
.model-form-section { display: grid; gap: 10px; }
.model-form-section + .model-form-section { border-top: 1px solid var(--line); padding-top: 16px; }
.model-form-section > header { display: grid; gap: 2px; }
.model-form-section h3 { color: var(--text-strong); font-size: 13px; font-weight: 600; }
.model-form-section header p { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
.model-form-section label { display: grid; gap: 5px; }
.model-form-section label > span, .model-field-head > span { color: var(--text-muted); font-size: 12px; }
.model-form-section label > small, .model-form-note { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
.model-protocol-field { display: grid; gap: 7px; }
.model-protocol-label { color: var(--text-muted); font-size: 12px; }
.model-protocol-options { display: grid; gap: 8px; grid-template-columns: repeat(3,minmax(0,1fr)); justify-content: stretch; }
.model-protocol-options :deep(.model-protocol-option) { background: transparent; border-color: var(--line-strong); border-radius: 6px; color: var(--text-muted); justify-content: center; min-height: 58px; min-width: 0; padding: 5px 8px; }
.model-protocol-options :deep(.model-protocol-option:hover), .model-protocol-options :deep(.model-protocol-option:focus-visible) { background: var(--surface-hover); border-color: var(--brand-accent); color: var(--text-strong); }
.model-protocol-options :deep(.model-protocol-option[data-state="on"]) { background: var(--surface-active); border-color: var(--brand-accent); color: var(--text-strong); }
.model-protocol-copy { align-content: center; display: grid; gap: 3px; height: 100%; min-width: 0; position: relative; text-align: center; width: 100%; }
.model-protocol-copy strong { font-size: 13px; font-weight: 500; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-protocol-copy small { color: var(--text-muted); font-family: var(--font-mono); font-size: 12px; font-weight: 400; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-protocol-check { position: absolute; right: 0; top: 0; }
.model-protocol-field > small { color: var(--text-muted); font-size: 12px; line-height: 1.45; margin-top: 1px; }
.model-required::after { color: var(--status-danger); content: " *"; }
.model-form-section small.model-field-error { color: var(--status-danger); font-size: 12px; line-height: 1.45; }
.model-editor-form :deep(input[aria-invalid="true"]),
.model-editor-form [aria-invalid="true"] :deep(button) { border-color: var(--status-danger); }
.model-enabled-toggle { align-items: flex-start; display: flex !important; gap: 9px !important; }
.model-enabled-toggle > span { display: grid; gap: 2px; }
.model-enabled-toggle strong { color: var(--text-strong); font-size: 12px; font-weight: 500; }
.model-field-head, .model-input-row { align-items: center; display: flex; gap: 7px; justify-content: space-between; }
.model-input-row > :first-child { flex: 1 1 auto; min-width: 0; }
.model-name-list { display: grid; gap: 7px; }
.model-name-list-head { align-items: center; display: flex; justify-content: space-between; }
.model-name-list-head > div { align-items: center; display: flex; gap: 4px; }
.model-name-list-head > span { color: var(--text-muted); font-size: 12px; }
.model-mapping-list { display: grid; gap: 7px; }
.model-mapping-list-head { align-items: center; display: flex; justify-content: space-between; }
.model-mapping-list-head > div { align-items: center; display: flex; gap: 4px; }
.model-mapping-list-head > span { color: var(--text-muted); font-size: 12px; }
.model-mapping-preset-description { color: var(--text-muted); display: block; font-size: 12px; font-weight: 400; }
.model-editor-footer { border-top: 1px solid var(--line); display: flex; gap: 8px; justify-content: flex-end; padding: 8px 16px; }
:global(.model-picker-popover) { height: min(360px,var(--reka-popover-content-available-height)); overflow: hidden; padding: 4px; width: min(360px,var(--reka-popover-content-available-width)); }
.model-picker-command { display: grid; grid-template-rows: auto minmax(0,1fr); height: 100%; }
.model-picker-scroll { min-height: 0; }
.model-picker-scroll :deep([data-task-handoff-scroll-viewport]) { padding-right: 8px; }
.model-picker-command :deep([cmdk-input-wrapper]) { background: var(--surface-inset); border: 1px solid var(--line-subtle); border-radius: 6px; gap: 7px; height: 34px; margin: 0 0 4px; padding: 0 9px; }
.model-picker-command :deep([cmdk-input-wrapper]:focus-within) { border-color: var(--focus-ring); }
.model-picker-command :deep([cmdk-input-wrapper] > svg) { height: 14px; margin-right: 0; width: 14px; }
.model-picker-command :deep([role="group"]) { display: grid; gap: 2px; grid-template-columns: minmax(0,1fr); padding: 0; }
.model-picker-command :deep([role="option"]) { border-radius: 5px; cursor: pointer; font-size: 13px; gap: 7px; min-height: 32px; padding: 5px 8px; }
.model-picker-command :deep([role="option"]:hover), .model-picker-command :deep([role="option"][data-highlighted]) { background: var(--surface-hover); color: var(--text-strong); }
.model-picker-command :deep([role="option"][data-state="checked"]) { background: var(--surface-active); color: var(--status-success); }
.model-picker-command :deep([role="option"] > span:first-child) { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-picker-command :deep([role="option"] small) { color: var(--text-muted); font-size: 12px; font-weight: 400; margin-left: auto; white-space: nowrap; }
.model-picker-command :deep([role="option"] svg) { margin-left: 8px; }
.model-option-unselected { opacity: 0; }
.spin { animation: model-spin .8s linear infinite; }
@keyframes model-spin { to { transform: rotate(360deg); } }
@media(max-width:900px) { .model-toolbar { grid-template-columns: minmax(220px,1fr) repeat(3,minmax(130px,.35fr)); } .model-row-main { grid-template-columns: minmax(210px,1fr) minmax(220px,.8fr) auto; } }
@media(max-width:720px) { .model-toolbar { grid-template-columns: 1fr 1fr; } .model-search { grid-column: 1/-1; } .model-row-main { align-items: start; grid-template-columns: 1fr auto; gap: 10px; } .model-summary { grid-column: 1/-1; } .model-diagnostic-row { grid-template-columns: 1fr; } .model-protocol-options { grid-template-columns: 1fr; } }
</style>
