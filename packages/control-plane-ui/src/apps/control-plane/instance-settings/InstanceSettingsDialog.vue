<template>
  <Dialog :open="open" @update:open="handleOpenChange">
    <DialogContent class="instance-settings-dialog" aria-describedby="instance-settings-description">
      <DialogDescription id="instance-settings-description" class="sr-only">
        {{ t("instances.settings.description") }}
      </DialogDescription>
      <button type="button" class="instance-settings-close" :aria-label="t('instances.settings.close')" @click="handleOpenChange(false)">
        <X :size="16" />
      </button>

      <Tabs
        :model-value="section"
        orientation="vertical"
        class="instance-settings-tabs"
        :class="{ 'instance-settings-tabs-unavailable': !instance }"
        @update:model-value="handleSectionChange"
      >
        <div v-if="instance" class="instance-settings-sidebar">
          <div class="instance-settings-identity">
            <span class="instance-settings-symbol"><Box :size="19" aria-hidden="true" /></span>
            <div class="instance-settings-identity-copy">
              <span class="instance-settings-identity-eyebrow">{{ t("instances.settings.eyebrow") }}</span>
              <DialogTitle class="sr-only">{{ instance.name }}</DialogTitle>
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <button type="button" class="instance-settings-identity-switcher" :aria-label="t('instances.list.switchInstance')" :title="instance.name">
                    <span class="instance-settings-identity-name">{{ instance.name }}</span>
                    <ChevronDown class="instance-settings-identity-switcher-chevron" :size="14" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="control-plane-instance-menu" align="start" :collision-padding="12" :side-offset="8">
                  <ScrollArea
                    class="control-plane-instance-menu-scroll"
                    :horizontal="false"
                    :style="{ '--instance-menu-rows': String(Math.max(switchableInstances.length, 1)), '--instance-menu-groups': String(switchInstanceMenuGroupCount), '--instance-menu-row-height': switchInstancesGrouped ? 'var(--instance-menu-row-height-compact)' : undefined }"
                  >
                    <div class="control-plane-instance-menu-list">
                      <template v-for="group in switchInstanceGroups" :key="group.nodeId">
                        <DropdownMenuLabel v-if="switchInstancesGrouped" class="control-plane-instance-menu-group">
                          {{ group.label }}
                        </DropdownMenuLabel>
                        <DropdownMenuItem
                          v-for="candidate in group.instances"
                          :key="candidate.id"
                          class="control-plane-instance-menu-item"
                          :class="{ selected: candidate.id === instance.id }"
                          :aria-current="candidate.id === instance.id ? 'true' : undefined"
                          @select="requestInstanceSwitch(candidate.id)"
                        >
                          <ConnectionStatusIcon kind="instance" :runtime-type="candidate.runtime?.type" :state="candidate.connectionStatus" />
                          <span class="control-plane-instance-menu-copy">
                            <strong>{{ switchableInstanceName(candidate) }}</strong>
                            <small v-if="!switchInstancesGrouped">{{ switchableInstanceNodeName(candidate) }}</small>
                          </span>
                          <Check v-if="candidate.id === instance.id" class="control-plane-instance-menu-check" aria-hidden="true" />
                        </DropdownMenuItem>
                      </template>
                      <DropdownMenuLabel v-if="!switchableInstances.length" class="control-plane-instance-menu-empty">
                        {{ t("instances.list.noMatches") }}
                      </DropdownMenuLabel>
                    </div>
                  </ScrollArea>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <ScrollArea class="instance-settings-nav-scroll">
            <TabsList class="settings-nav" :aria-label="t('instances.settings.sections')">
              <div class="settings-nav-group">
                <span class="settings-nav-label">{{ t("instances.settings.sectionGroups.instance") }}</span>
                <TabsTrigger value="general"><SlidersHorizontal :size="14" />{{ t("instances.settings.general") }}</TabsTrigger>
              </div>
              <div class="settings-nav-group">
                <span class="settings-nav-label">{{ t("instances.settings.sectionGroups.agent") }}</span>
                <TabsTrigger value="ai"><Bot :size="14" />{{ t("instances.settings.ai") }}</TabsTrigger>
                <TabsTrigger value="browser"><Globe2 :size="14" />{{ t("instances.settings.browser") }}</TabsTrigger>
                <TabsTrigger value="codex"><AiAgentIcon agent="codex" :size="14" />{{ t("instances.settings.codex") }}</TabsTrigger>
                <TabsTrigger value="opencode"><AiAgentIcon agent="opencode" :size="14" />{{ t("instances.settings.openCode") }}</TabsTrigger>
                <TabsTrigger value="models"><Cpu :size="14" />{{ t("instances.settings.models") }}</TabsTrigger>
                <TabsTrigger value="subscriptions"><BadgeCheck :size="14" />{{ t("settings.codexSubscription.navigation") }}</TabsTrigger>
              </div>
              <div class="settings-nav-group">
                <span class="settings-nav-label">{{ t("instances.settings.sectionGroups.provisioning") }}</span>
                <TabsTrigger v-if="remoteDesktopVisible" value="remote-desktop"><Monitor :size="14" />{{ t("instances.settings.remoteDesktopPage.title") }}</TabsTrigger>
                <TabsTrigger value="apps"><Boxes :size="14" />{{ t("instances.settings.apps") }}</TabsTrigger>
                <TabsTrigger v-if="thMiniAppsVisible" value="th-mini-apps"><AppWindow :size="14" />{{ t("instances.settings.thMiniApps") }}</TabsTrigger>
                <TabsTrigger value="git-credentials"><KeyRound :size="14" />{{ t("instances.settings.gitCredentials") }}</TabsTrigger>
              </div>
            </TabsList>
          </ScrollArea>
        </div>

        <div v-if="!instance" class="instance-settings-empty">
          <DialogTitle class="instance-settings-empty-title">{{ t("instances.settings.unavailableTitle") }}</DialogTitle>
          <p>{{ t("instances.settings.unavailable") }}</p>
        </div>
        <header v-if="instance" class="instance-settings-heading">
          <h2 class="instance-settings-content-title">{{ activeSectionLabel }}</h2>
        </header>
        <ScrollArea v-if="instance" :key="section" class="instance-settings-scroll" :horizontal="false" fade-top>
          <p v-if="section === 'apps'" class="instance-settings-content-description">{{ t("instances.settings.managedAppsDescription") }}</p>
          <TabsContent value="general" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.detailsTitle") }}</h3>
                <p>{{ t("instances.settings.detailsDescription") }}</p>
              </div>
              <dl class="instance-settings-grid instance-settings-surface">
                <div><dt>{{ t("instances.settings.id") }}</dt><dd><code>{{ instance.id }}</code></dd></div>
                <div><dt>{{ t("instances.settings.state") }}</dt><dd>{{ instanceStatusBadgeLabel(instance, t) }} · {{ connectionStatusLabel(instance.connectionStatus) }}</dd></div>
                <div v-if="instanceSourceLocationText">
                  <dt>{{ t(instanceFolderAccess(instance) === 'mapped' && instance.runtime?.type === 'docker' ? 'instances.create.localFolder' : 'instances.settings.source') }}</dt>
                  <dd>
                    <span>{{ instanceSourceText }}</span>
                    <small v-if="instanceSourceLocationText && instanceSourceLocationText !== instanceSourceText" class="instance-settings-detail-secondary">{{ instanceSourceLocationText }}</small>
                  </dd>
                </div>
                <div>
                  <dt>{{ t("instances.settings.node") }}</dt>
                  <dd>
                    <span>{{ instance.node?.name || instance.nodeId }}</span>
                    <small v-if="instance.node?.name && instance.nodeId !== instance.node.name" class="instance-settings-detail-secondary">{{ instance.nodeId }}</small>
                  </dd>
                </div>
                <div>
                  <dt>{{ t("instances.settings.runtime") }}</dt>
                  <dd>
                    <span>{{ instance.runtime ? runtimeDisplayName(instance.runtime, t) : instance.runtimeId }}</span>
                    <small v-if="instance.runtime" class="instance-settings-detail-secondary">{{ instanceRuntimeDetail }}</small>
                  </dd>
                </div>
                <div>
                  <dt>{{ t("instances.settings.image") }}</dt>
                  <dd>
                    <span>{{ instanceImageLabel }}</span>
                    <small v-if="instanceImageReference && instanceImageReference !== instanceImageLabel" class="instance-settings-detail-secondary">{{ instanceImageReference }}</small>
                  </dd>
                </div>
                <div v-if="instanceFolderAccess(instance) !== 'host'"><dt>{{ t("instances.settings.workspace") }}</dt><dd>{{ instance.workspace.path || instance.runtime?.workspacePath || t("instances.settings.notReported") }} · {{ instance.workspace.status }}</dd></div>
                <div><dt>{{ t("instances.settings.protocol") }}</dt><dd>{{ instanceProtocolVersion || t("instances.settings.notReported") }}</dd></div>
                <div>
                  <dt>{{ t("instances.settings.protocolStatus") }}</dt>
                  <dd>
                    <span v-if="instanceProtocolVersion" :class="{ 'instance-settings-detail-error': !instance.protocolCompatible }">{{ instance.protocolCompatible ? t("instances.settings.protocolOk") : t("instances.settings.protocolMismatch") }}</span>
                    <span v-else>{{ t("instances.settings.notReported") }}</span>
                  </dd>
                </div>
                <div>
                  <dt>{{ t("instances.settings.build") }}</dt>
                  <dd>
                    <span>{{ instanceBuildPackage || t("instances.settings.notReported") }}</span>
                    <small v-if="instanceBuildId" class="instance-settings-detail-secondary">{{ t("instances.settings.buildId") }}: {{ instanceBuildId }}</small>
                    <small v-if="instanceGitCommit" class="instance-settings-detail-secondary">{{ t("instances.settings.gitCommit") }}: {{ instanceGitCommit }}</small>
                    <small v-if="instance.build?.imageRef" class="instance-settings-detail-secondary">{{ t("instances.settings.imageReference") }}: {{ instance.build.imageRef }}</small>
                    <small v-if="instance.build?.builtAt" class="instance-settings-detail-secondary">{{ t("instances.settings.builtAt") }}: {{ instance.build.builtAt }}</small>
                  </dd>
                </div>
              </dl>
            </section>

            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.configurationTitle") }}</h3>
                <p>{{ t("instances.settings.configurationDescription") }}</p>
              </div>
              <div class="instance-settings-control-surface instance-settings-surface">
                <div class="instance-settings-general-controls">
                  <label class="instance-settings-name-control">
                    <span>
                      <strong>{{ t("instances.settings.instanceName") }}</strong>
                      <small>{{ t("instances.settings.instanceNameDescription") }}</small>
                    </span>
                    <ControlPlaneInput v-model="instanceName" :disabled="savingGeneral" maxlength="160" :placeholder="t('instances.settings.instanceName')" />
                  </label>
                  <label v-if="primaryFolderSupported" class="instance-settings-select-control">
                    <span>
                      <strong>{{ t("instances.settings.primaryFolder") }}</strong>
                      <small class="instance-settings-folder-path">{{ primaryFolderPath || t("instances.settings.primaryFolderDescription") }}</small>
                    </span>
                    <ControlPlaneSelect v-model="primaryFolderValue" :disabled="savingGeneral || primaryFoldersPending" :aria-label="t('instances.settings.primaryFolder')">
                      <ControlPlaneSelectItem value="none">{{ t("instances.settings.noPrimaryFolder") }}</ControlPlaneSelectItem>
                      <ControlPlaneSelectItem v-if="primaryFolderValue !== 'none' && !primaryFolderPath" :value="primaryFolderValue" disabled>{{ t("sessions.panel.projectUnavailable") }}</ControlPlaneSelectItem>
                      <ControlPlaneSelectItem v-for="folder in primaryFolders" :key="folder.id" :value="`folder:${folder.id}`" :title="folder.path">{{ nodeLocalFolderDisplayName(folder, locale) }}</ControlPlaneSelectItem>
                    </ControlPlaneSelect>
                  </label>
                  <label v-if="fileAccessScopeEnabled" class="instance-settings-select-control">
                    <span>
                      <strong>{{ t("instances.settings.fileAccessScope") }}</strong>
                      <small>{{ t("instances.settings.fileAccessScopeDescription") }}</small>
                    </span>
                    <ControlPlaneSelect v-model="fileAccessScopeMode" :disabled="savingGeneral">
                      <ControlPlaneSelectItem value="unrestricted">{{ t("instances.settings.fileAccessScopeUnrestricted") }}</ControlPlaneSelectItem>
                      <ControlPlaneSelectItem value="instance-directory">{{ t("instances.settings.fileAccessScopeInstanceDirectory") }}</ControlPlaneSelectItem>
                    </ControlPlaneSelect>
                  </label>
                </div>
                <div class="instance-settings-general-actions">
                  <Button size="sm" :disabled="savingGeneral || !generalChanged || !validInstanceName || !validHistoryLimit || !validAttachmentRetention || !validFileAttachmentLimit" @click="saveGeneral">
                    {{ savingGeneral ? t("instances.settings.saving") : t("instances.settings.saveChanges") }}
                  </Button>
                </div>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="ai" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.aiConfigurationTitle") }}</h3>
                <p>{{ t("instances.settings.aiConfigurationDescription") }}</p>
              </div>
              <div class="instance-settings-control-surface instance-settings-surface">
                <div class="instance-settings-general-controls">
                  <label v-for="tool in builtInToolSettings" :key="tool.field" class="instance-settings-checkbox">
                    <Checkbox :model-value="toolDraft[tool.field] ?? instance.config[tool.field] ?? true" :disabled="savingGeneral || !toolSettingsSupported" @update:model-value="toolDraft[tool.field] = $event === true" />
                    <span><strong>{{ t(tool.titleKey) }}</strong><small>{{ t(toolSettingsSupported ? tool.descriptionKey : 'instances.settings.toolSettingsUnsupported') }}</small></span>
                  </label>
                  <label class="instance-settings-checkbox"><Checkbox :model-value="aiSessionNextInputSuggestionEnabled" :disabled="savingGeneral || !nextInputSuggestionSupported" @update:model-value="aiSessionNextInputSuggestionEnabled = $event === true" /><span><strong>{{ t("instances.settings.aiSessionNextInputSuggestion") }}</strong><small>{{ nextInputSuggestionSupported ? t("instances.settings.aiSessionNextInputSuggestionDescription") : t("instances.settings.aiSessionNextInputSuggestionUnsupported") }}</small></span></label>
                  <div class="instance-settings-select-control">
                    <span><strong>{{ t("instances.settings.aiSessionNextInputSuggestionModel") }}</strong><small>{{ nextInputSuggestionSettingsSupported ? t("instances.settings.aiSessionNextInputSuggestionModelDescription") : t("instances.settings.aiSessionNextInputSuggestionModelUnsupported") }}</small></span>
                    <DropdownMenu>
                      <DropdownMenuTrigger as-child>
                        <button type="button" class="instance-settings-model-trigger" :disabled="savingGeneral || !nextInputSuggestionSettingsSupported" :aria-label="t('instances.settings.aiSessionNextInputSuggestionModel')">
                          <span>{{ aiSessionNextInputSuggestionModelTriggerLabel }}</span>
                          <ChevronDown :size="14" />
                        </button>
                      </DropdownMenuTrigger>
                      <AiSessionModelMenu
                        side="bottom"
                        align="end"
                        :model-groups="nextInputSuggestionModelSelectionSupported ? aiSessionNextInputSuggestionModelGroups : []"
                        :model-selection="aiSessionNextInputSuggestionModelSelection"
                        :reasoning-effort="aiSessionNextInputSuggestionReasoningEffort"
                        :reasoning-efforts="AI_SESSION_REASONING_EFFORTS"
                        :reasoning-effort-enabled="nextInputSuggestionReasoningEffortSupported"
                        :show-follow-session="nextInputSuggestionSettingsSupported"
                        :follow-session-selected="nextInputSuggestionFollowsSession"
                        :follow-session-label="t('instances.settings.aiSessionNextInputSuggestionFollowSession')"
                        :follow-session-description="t('instances.settings.aiSessionNextInputSuggestionFollowSessionDescription')"
                        :reasoning-follow-session-label="t('instances.settings.aiSessionNextInputSuggestionFollowSession')"
                        @select-follow-session="selectNextInputSuggestionFollowSession"
                        @select-model="selectNextInputSuggestionModel"
                        @select-reasoning-effort="selectNextInputSuggestionReasoningEffort"
                        @select-reasoning-follow-session="selectNextInputSuggestionReasoningFollowSession"
                      />
                    </DropdownMenu>
                  </div>
                  <label class="instance-settings-name-control"><span><strong>{{ t("instances.settings.aiSessionFileAttachmentLimit") }}</strong><small>{{ fileAttachmentLimitSupported ? t("instances.settings.aiSessionFileAttachmentLimitDescription") : t("instances.settings.aiSessionFileAttachmentLimitUnsupported") }}</small></span><ControlPlaneInput v-model="aiSessionMaxFileAttachmentKiB" type="number" min="1" :max="AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES / 1024" step="1" :disabled="savingGeneral || !fileAttachmentLimitSupported" /></label>
                  <label class="instance-settings-name-control"><span><strong>{{ t("instances.settings.aiSessionAttachmentRetention") }}</strong><small>{{ attachmentRetentionSupported ? t("instances.settings.aiSessionAttachmentRetentionDescription") : t("instances.settings.aiSessionAttachmentRetentionUnsupported") }}</small></span><ControlPlaneInput v-model="aiSessionAttachmentRetentionDays" type="number" min="0" :max="AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS" step="1" :disabled="savingGeneral || !attachmentRetentionSupported" /></label>
                  <p v-if="attachmentRetentionWillShorten" class="instance-settings-help instance-settings-row-note">{{ t("instances.settings.aiSessionAttachmentRetentionWarning") }}</p>
                  <label class="instance-settings-checkbox"><Checkbox :model-value="autoImportAgentConfigs" :disabled="savingGeneral" @update:model-value="autoImportAgentConfigs = $event === true" /><span><strong>{{ t("instances.settings.autoImport") }}</strong><small>{{ t("instances.settings.autoImportDescription") }}</small></span></label>
                  <label class="instance-settings-name-control"><span><strong>{{ t("instances.settings.aiSessionHistoryLimit") }}</strong><small>{{ historyLimitSupported ? t("instances.settings.aiSessionHistoryLimitDescription") : t("instances.settings.aiSessionHistoryLimitUnsupported") }}</small></span><ControlPlaneInput v-model="aiSessionHistoryLimit" type="number" min="1" :max="AI_SESSION_HISTORY_MAX_LIMIT" step="1" :disabled="savingGeneral || !historyLimitSupported" /></label>
                </div>
                <div class="instance-settings-general-actions"><Button size="sm" :disabled="savingGeneral || !aiChanged || !validHistoryLimit || !validAttachmentRetention || !validFileAttachmentLimit" @click="saveGeneral">{{ savingGeneral ? t("instances.settings.saving") : t("instances.settings.saveChanges") }}</Button></div>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="codex" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.codexConfigurationTitle") }}</h3>
                <p>{{ t("instances.settings.codexConfigurationPageDescription") }}</p>
              </div>
              <div v-if="!codexInstalled" class="instance-settings-control-surface instance-settings-surface">
                <div class="instance-settings-state instance-settings-app-missing">
                  <p>{{ t("instances.settings.codexNotInstalled") }}</p>
                  <Button size="sm" variant="outline" @click="requestSectionChange('apps')">{{ t("instances.settings.browserGoToApps") }}</Button>
                </div>
              </div>
              <div v-else class="instance-settings-control-surface instance-settings-surface">
                <div class="instance-settings-general-controls">
                  <div v-if="!codexSettingsSupported" class="instance-settings-state">{{ t("instances.settings.codexSettingsUnsupported") }}</div>
                  <label class="instance-settings-checkbox"><Checkbox :model-value="codexConfigEnabled" :disabled="savingCodex" @update:model-value="codexConfigEnabled = $event === true" /><span><strong>{{ t("instances.settings.codexConfiguration") }}</strong><small>{{ t("instances.settings.codexConfigurationDescription") }}</small></span></label>
                  <label class="instance-settings-select-control"><span><strong>{{ t("instances.settings.codexHome") }}</strong><small>{{ t("instances.settings.codexHomeDescription") }}</small></span><ControlPlaneSelect v-model="codexHomeMode" :disabled="savingCodex || !codexConfigEnabled"><ControlPlaneSelectItem value="default">{{ t("instances.settings.codexHomeDefault") }}</ControlPlaneSelectItem><ControlPlaneSelectItem v-if="instance.runtime?.type === 'local'" value="taskhandoff">{{ t("instances.settings.codexHomeTaskHandoff") }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
                  <label class="instance-settings-select-control"><span><strong>{{ t("instances.settings.sessionPermissions") }}</strong><small>{{ t("instances.settings.sessionPermissionsDescription") }}</small></span><ControlPlaneSelect v-model="defaultCodexPermissionMode" :disabled="savingCodex || !codexConfigEnabled"><ControlPlaneSelectItem value="ask">{{ t("instances.settings.askApproval") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="auto-review">{{ t("instances.settings.approveForMe") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="full-access">{{ t("instances.settings.fullAccess") }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
                  <label class="instance-settings-select-control"><span><strong>{{ t("instances.settings.codexVerbosity") }}</strong><small>{{ t("instances.settings.codexVerbosityDescription") }}</small></span><ControlPlaneSelect v-model="codexVerbosity" :disabled="codexControlsDisabled"><ControlPlaneSelectItem value="default">{{ t("instances.settings.followCodexDefault") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="low">{{ t("instances.settings.verbosityLow") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="medium">{{ t("instances.settings.verbosityMedium") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="high">{{ t("instances.settings.verbosityHigh") }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
                  <label class="instance-settings-select-control"><span><strong>{{ t("instances.settings.codexPersonality") }}</strong><small>{{ t("instances.settings.codexPersonalityDescription") }}</small></span><ControlPlaneSelect v-model="codexPersonality" :disabled="codexControlsDisabled"><ControlPlaneSelectItem value="default">{{ t("instances.settings.followCodexDefault") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="none">{{ t("instances.settings.personalityNone") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="friendly">{{ t("instances.settings.personalityFriendly") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="pragmatic">{{ t("instances.settings.personalityPragmatic") }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
                  <label class="instance-settings-checkbox"><Checkbox :model-value="codexMultiAgentEnabled" :disabled="codexControlsDisabled" @update:model-value="codexMultiAgentEnabled = $event === true" /><span><strong>{{ t("instances.settings.codexMultiAgent") }}</strong><small>{{ t("instances.settings.codexMultiAgentDescription") }}</small></span></label>
                  <label class="instance-settings-name-control"><span><strong>{{ t("instances.settings.codexMultiAgentConcurrency") }}</strong><small>{{ t("instances.settings.codexMultiAgentConcurrencyDescription") }}</small></span><ControlPlaneInput v-model="codexMultiAgentMaxThreads" type="number" min="1" max="64" step="1" :placeholder="t('instances.settings.followCodexDefault')" :disabled="codexControlsDisabled || !codexMultiAgentEnabled" /></label>
                  <label class="instance-settings-select-control"><span><strong>{{ t("instances.settings.codexDefaultSubagentModel") }}</strong><small>{{ t("instances.settings.codexDefaultSubagentModelDescription") }}</small></span><ControlPlaneSelect v-model="codexSubagentModel" :disabled="codexControlsDisabled || !codexMultiAgentEnabled"><ControlPlaneSelectItem value="default">{{ t("instances.settings.followCodexDefault") }}</ControlPlaneSelectItem><ControlPlaneSelectItem v-for="option in codexModelOptions" :key="option.value" :value="option.value">{{ option.label }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
                  <label class="instance-settings-select-control"><span><strong>{{ t("instances.settings.codexSubagentReasoning") }}</strong><small>{{ t("instances.settings.codexSubagentReasoningDescription") }}</small></span><ControlPlaneSelect v-model="codexSubagentReasoning" :disabled="codexControlsDisabled || !codexMultiAgentEnabled"><ControlPlaneSelectItem value="default">{{ t("instances.settings.followCodexDefault") }}</ControlPlaneSelectItem><ControlPlaneSelectItem v-for="effort in codexReasoningEfforts" :key="effort" :value="effort">{{ t(`instances.settings.codexReasoning.${effort}`) }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
                </div>
                <div class="instance-settings-general-actions"><Button size="sm" :disabled="savingCodex || !codexChanged || (codexSettingsSupported && !validCodexMaxThreads)" @click="saveCodex">{{ savingCodex ? t("instances.settings.saving") : t("instances.settings.saveChanges") }}</Button></div>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="opencode" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.openCodeConfigurationTitle") }}</h3>
                <p>{{ t("instances.settings.openCodeConfigurationDescription") }}</p>
              </div>
              <div class="instance-settings-control-surface instance-settings-surface">
                <div v-if="!openCodeInstalled" class="instance-settings-state instance-settings-app-missing">
                  <p>{{ t("instances.settings.openCodeNotInstalled") }}</p>
                  <Button size="sm" variant="outline" @click="requestSectionChange('apps')">{{ t("instances.settings.browserGoToApps") }}</Button>
                </div>
                <div v-else-if="!openCodeSettingsSupported" class="instance-settings-state">{{ t("instances.settings.openCodeSettingsUnsupported") }}</div>
                <template v-else>
                  <div class="instance-settings-general-controls">
                    <label class="instance-settings-checkbox">
                      <Checkbox :model-value="openCodeBriefToolUpdates" :disabled="savingOpenCode" @update:model-value="openCodeDraft = $event === true" />
                      <span>
                        <strong>{{ t("instances.settings.openCodeBriefToolUpdates") }}</strong>
                        <small>{{ t("instances.settings.openCodeBriefToolUpdatesDescription") }}</small>
                      </span>
                    </label>
                  </div>
                  <div class="instance-settings-general-actions">
                    <Button size="sm" :disabled="savingOpenCode || !openCodeChanged" @click="saveOpenCode">{{ savingOpenCode ? t("instances.settings.saving") : t("instances.settings.saveChanges") }}</Button>
                  </div>
                </template>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="browser" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <BrowserProfilesSection
                v-if="instance"
                v-model:dirty="browserProfilesDirty"
                :instance="instance"
                :app-management="appManagement"
                @open-apps="requestSectionChange('apps')"
                @open-session="(sessionId) => emit('open-app-session', instance!.id, sessionId)"
              />
            </section>
          </TabsContent>

          <TabsContent value="subscriptions" class="instance-settings-section">
            <CodexSubscriptionSettings v-if="instance" :instances="[instance]" />
          </TabsContent>

          <TabsContent value="models" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.modelSelection") }}</h3>
                <p>{{ t("instances.settings.modelSelectionDescription") }}</p>
              </div>
              <div class="instance-model-surface instance-settings-surface">
                <ModelEntitySelection v-model="modelEntityIds" :models="models" :node-id="instance?.nodeId || ''" :disabled="savingModels || !codexConfigEnabled" @open-model-settings="requestOpenModelSettings" />
                <div class="instance-settings-general-actions">
                  <Button size="sm" :disabled="savingModels || !modelsChanged" @click="saveModels">
                    {{ savingModels ? t("instances.settings.saving") : t("instances.settings.saveModels") }}
                  </Button>
                </div>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="git-credentials" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.gitCredentialsTitle") }}</h3>
                <p>{{ t("instances.settings.gitCredentialsDescription") }}</p>
              </div>
              <div class="instance-git-directory instance-settings-surface">
                <div v-if="!gitBrokerSupported" class="instance-settings-state">{{ t("instances.settings.gitCredentialsUnsupported") }}</div>
                <div v-else-if="gitAssignments.error.value || gitCredentials.error.value" class="instance-settings-state instance-settings-state-error" role="alert">
                  <span>{{ gitCredentialError }}</span>
                  <Button size="sm" variant="outline" @click="refreshGitCredentials">{{ t("instances.settings.retry") }}</Button>
                </div>
                <template v-else>
                  <div v-if="gitCredentialMatchText" class="instance-git-match-preview" :data-status="gitCredentialMatchStatus">
                    <Globe2 :size="15" />
                    <span>{{ gitCredentialMatchText }}</span>
                    <Badge variant="secondary">{{ t(`instances.settings.gitCredentialMatchStatus.${gitCredentialMatchStatus}`) }}</Badge>
                  </div>
                  <div class="instance-git-assignment-create">
                    <ControlPlaneSelect v-model="selectedGitCredentialId" :placeholder="t('instances.settings.selectGitCredential')" :disabled="gitCredentialBusy">
                      <ControlPlaneSelectItem :value="noGitCredentialValue">{{ t("instances.settings.selectGitCredential") }}</ControlPlaneSelectItem>
                      <ControlPlaneSelectItem v-for="credential in assignableGitCredentials" :key="credential.id" :value="credential.id">{{ credential.name }} · {{ credential.scope.host }}{{ credential.scope.pathPrefix }}</ControlPlaneSelectItem>
                    </ControlPlaneSelect>
                    <Button size="sm" :disabled="!selectedGitCredentialId || selectedGitCredentialId === noGitCredentialValue || gitCredentialBusy" @click="authorizeGitCredential">
                      <KeyRound :size="14" />
                      {{ t("instances.settings.authorizeGitCredential") }}
                    </Button>
                  </div>
                  <div v-if="gitAssignments.isLoading.value" class="instance-settings-state">{{ t("instances.settings.gitCredentialsLoading") }}</div>
                  <div v-else-if="!gitAssignments.data.value?.length" class="instance-settings-state instance-settings-empty-state">
                    <KeyRound :size="26" aria-hidden="true" />
                    <span>{{ t("instances.settings.noGitCredentials") }}</span>
                  </div>
                  <div v-else class="instance-app-list instance-directory-list">
                    <article v-for="assignment in gitAssignments.data.value" :key="assignment.credentialId" class="instance-app-row instance-git-assignment-row">
                      <div class="instance-directory-identity">
                        <span class="instance-app-icon" aria-hidden="true"><KeyRound :size="16" /></span>
                        <div>
                          <strong>{{ gitCredentialName(assignment.credentialId) }}</strong>
                          <code>{{ gitCredentialScope(assignment.credentialId) }}</code>
                        </div>
                      </div>
                      <div class="instance-git-assignment-actions">
                        <Badge :variant="assignment.status === 'synced' ? 'default' : 'secondary'">{{ t(`instances.settings.gitCredentialStatus.${assignment.status}`) }}</Badge>
                        <Button size="sm" variant="outline" :disabled="gitCredentialBusy" @click="revokeGitCredential(assignment.credentialId)">{{ t("instances.settings.revokeGitCredential") }}</Button>
                      </div>
                    </article>
                  </div>
                </template>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="remote-desktop" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.remoteDesktopPage.componentTitle") }}</h3>
                <p>{{ t("instances.settings.remoteDesktopPage.componentDescription") }}</p>
              </div>
              <div class="instance-settings-surface remote-desktop-component">
                <div v-if="appManagementLoading && !appManagement" class="instance-settings-state" role="status">{{ t("instances.settings.remoteDesktopPage.loadingComponent") }}</div>
                <div v-else-if="appManagementError && !appManagement" class="instance-settings-state instance-settings-state-error" role="alert">
                  <span>{{ t("instances.settings.remoteDesktopPage.componentUnavailable") }} · {{ appManagementError }}</span>
                  <Button size="sm" variant="outline" @click="refreshApps">{{ t("instances.settings.retry") }}</Button>
                </div>
                <div v-else-if="!remoteDesktopApp" class="instance-settings-state" role="status">{{ t("instances.settings.remoteDesktopPage.componentMissing") }}</div>
                <template v-else>
                  <div class="remote-desktop-component-main">
                    <span class="instance-app-icon" aria-hidden="true"><Monitor :size="18" /></span>
                    <div class="remote-desktop-component-copy">
                      <strong>{{ remoteDesktopApp.name }}</strong>
                      <small>{{ remoteDesktopApp.description || t("instances.settings.remoteDesktopPage.componentDescription") }}</small>
                      <code>{{ remoteDesktopApp.id }}<template v-if="remoteDesktopApp.version"> · {{ remoteDesktopApp.version }}</template></code>
                    </div>
                    <Badge :variant="managedAppBadgeVariant(remoteDesktopApp.state)">{{ managedAppStateLabel(remoteDesktopApp.state) }}</Badge>
                  </div>
                  <div v-if="remoteDesktopActiveJob" class="remote-desktop-component-note">
                    <span role="status">{{ t("instances.settings.remoteDesktopPage.componentTaskRunning", { status: t(appTaskStatusKey(remoteDesktopActiveJob), { operation: operationNoun(remoteDesktopActiveJob.operation) }) }) }}</span>
                    <Button size="sm" variant="outline" @click="openAppTask(remoteDesktopActiveJob.id)">{{ t("instances.settings.viewAppTasks") }}</Button>
                  </div>
                  <div v-else-if="!remoteDesktopInstalled" class="remote-desktop-component-note remote-desktop-install-guide">
                    <p>{{ t("instances.settings.remoteDesktopPage.installGuide") }}</p>
                    <Button size="sm" @click="openRemoteDesktopAppManagement">{{ t("instances.settings.remoteDesktopPage.openApps") }}</Button>
                  </div>
                  <div v-else-if="remoteDesktopSettings" class="remote-desktop-component-enable">
                    <div>
                      <strong>{{ remoteDesktopSettings.enabled ? t("instances.settings.remoteDesktopPage.enabled") : t("instances.settings.remoteDesktopPage.disabled") }}</strong>
                      <small>{{ remoteDesktopSettings.enabled ? t("instances.settings.remoteDesktopPage.enabledDescription") : t("instances.settings.remoteDesktopPage.disabledDescription") }}</small>
                    </div>
                    <Button size="sm" :variant="remoteDesktopSettings.enabled ? 'outline' : 'default'" :disabled="remoteDesktopSettingsLoading" @click="toggleRemoteDesktop">
                      <LoaderCircle v-if="remoteDesktopSettingsLoading" class="animate-spin motion-reduce:animate-none" :size="13" aria-hidden="true" />
                      {{ remoteDesktopSettings.enabled ? t("instances.settings.remoteDesktopDisable") : t("instances.settings.remoteDesktopEnable") }}
                    </Button>
                  </div>
                  <div v-else-if="remoteDesktopSettingsLoading" class="instance-settings-state" role="status">{{ t("instances.settings.remoteDesktopPage.loadingSettings") }}</div>
                  <div v-if="remoteDesktopSettingsError" class="instance-settings-state instance-settings-state-error" role="alert">
                    <span>{{ remoteDesktopSettingsError }}</span>
                    <Button size="sm" variant="outline" @click="refreshRemoteDesktopSettings">{{ t("instances.settings.retry") }}</Button>
                  </div>
                </template>
              </div>
            </section>

            <section v-if="remoteDesktopPermissionsVisible" class="instance-settings-card instance-settings-group">
              <div class="instance-settings-section-heading">
                <h3>{{ t("instances.settings.remoteDesktopPage.permissionsTitle") }}</h3>
                <p>{{ t("instances.settings.remoteDesktopPage.permissionsDescription") }}</p>
              </div>
              <div class="instance-settings-surface remote-desktop-permissions">
                <div v-if="remoteDesktopPermissionsLoading && !remoteDesktopPermissions" class="instance-settings-state" role="status">{{ t("instances.settings.remoteDesktopPage.checkingPermissions") }}</div>
                <div v-else-if="remoteDesktopPermissionsError && !remoteDesktopPermissions" class="instance-settings-state instance-settings-state-error" role="alert">
                  <span>{{ remoteDesktopPermissionsError }}</span>
                  <Button size="sm" variant="outline" @click="refreshRemoteDesktopPermissions">{{ t("instances.settings.retry") }}</Button>
                </div>
                <div v-else-if="remoteDesktopPermissions && !remoteDesktopPermissions.supported" class="instance-settings-state" role="status">{{ t("instances.settings.remoteDesktopPage.permissionsUnsupported") }}</div>
                <template v-else-if="remoteDesktopPermissions">
                  <article class="remote-desktop-permission-row">
                    <div class="remote-desktop-permission-copy">
                      <Monitor :size="17" aria-hidden="true" />
                      <div>
                        <strong>{{ t("instances.settings.remoteDesktopPage.screenCaptureTitle") }}</strong>
                        <small>{{ t("instances.settings.remoteDesktopPage.screenCaptureDescription") }}</small>
                      </div>
                    </div>
                    <Badge :variant="remoteDesktopPermissionBadgeVariant(remoteDesktopPermissions.screenCapture)">{{ remoteDesktopPermissionStatusLabel(remoteDesktopPermissions.screenCapture) }}</Badge>
                    <Button v-if="remoteDesktopPermissions.screenCapture !== 'granted'" size="sm" variant="outline" :disabled="Boolean(remoteDesktopPermissionRequesting) || remoteDesktopPermissionsLoading" @click="requestRemoteDesktopPermission('screen-capture')">
                      <LoaderCircle v-if="remoteDesktopPermissionRequesting === 'screen-capture'" class="animate-spin motion-reduce:animate-none" :size="13" aria-hidden="true" />
                      {{ remoteDesktopPermissionRequesting === 'screen-capture' ? t("instances.settings.remoteDesktopPage.requestingPermission") : t("instances.settings.remoteDesktopPage.requestPermission") }}
                    </Button>
                    <Button size="sm" variant="ghost" :disabled="remoteDesktopPermissionsLoading || Boolean(remoteDesktopPermissionRequesting)" @click="refreshRemoteDesktopPermissions">
                      <RefreshCw :class="{ 'animate-spin motion-reduce:animate-none': remoteDesktopPermissionsLoading }" :size="13" aria-hidden="true" />
                      {{ t("instances.settings.remoteDesktopPage.recheckPermission") }}
                    </Button>
                  </article>
                  <article class="remote-desktop-permission-row">
                    <div class="remote-desktop-permission-copy">
                      <Accessibility :size="17" aria-hidden="true" />
                      <div>
                        <strong>{{ t("instances.settings.remoteDesktopPage.inputControlTitle") }}</strong>
                        <small>{{ t("instances.settings.remoteDesktopPage.inputControlDescription") }}</small>
                      </div>
                    </div>
                    <Badge :variant="remoteDesktopPermissionBadgeVariant(remoteDesktopPermissions.inputControl)">{{ remoteDesktopPermissionStatusLabel(remoteDesktopPermissions.inputControl) }}</Badge>
                    <Button v-if="remoteDesktopPermissions.inputControl !== 'granted'" size="sm" variant="outline" :disabled="Boolean(remoteDesktopPermissionRequesting) || remoteDesktopPermissionsLoading" @click="requestRemoteDesktopPermission('input')">
                      <LoaderCircle v-if="remoteDesktopPermissionRequesting === 'input'" class="animate-spin motion-reduce:animate-none" :size="13" aria-hidden="true" />
                      {{ remoteDesktopPermissionRequesting === 'input' ? t("instances.settings.remoteDesktopPage.requestingPermission") : t("instances.settings.remoteDesktopPage.requestPermission") }}
                    </Button>
                    <Button size="sm" variant="ghost" :disabled="remoteDesktopPermissionsLoading || Boolean(remoteDesktopPermissionRequesting)" @click="refreshRemoteDesktopPermissions">
                      <RefreshCw :class="{ 'animate-spin motion-reduce:animate-none': remoteDesktopPermissionsLoading }" :size="13" aria-hidden="true" />
                      {{ t("instances.settings.remoteDesktopPage.recheckPermission") }}
                    </Button>
                  </article>
                  <p class="remote-desktop-permissions-note">{{ t("instances.settings.remoteDesktopPage.permissionsNote") }}</p>
                  <p v-if="remoteDesktopPermissionNotice" class="remote-desktop-permissions-status" role="status">{{ remoteDesktopPermissionNotice }}</p>
                  <p v-if="remoteDesktopPermissionsError" class="remote-desktop-permissions-error" role="alert">{{ remoteDesktopPermissionsError }}</p>
                </template>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="apps" class="instance-settings-section">
            <section class="instance-settings-card instance-settings-group">
              <Tabs v-model="appView" class="instance-app-views">
                <div class="instance-app-header">
                  <TabsList v-if="appManagement" class="instance-app-view-tabs" :aria-label="t('instances.settings.appViews')">
                    <TabsTrigger value="catalog">{{ t("instances.settings.appCatalog") }}<span class="instance-app-task-count">{{ visibleManagedApps.length }}</span></TabsTrigger>
                    <TabsTrigger ref="appTasksTab" value="tasks">{{ t("instances.settings.appTasks") }}<span v-if="appManagement.activeJobs.length" class="instance-app-task-count">{{ appManagement.activeJobs.length }}</span></TabsTrigger>
                    <TabsTrigger v-if="installEnvironmentSupported" ref="appEnvironmentTab" value="environment">{{ t("instances.settings.installSettings") }}</TabsTrigger>
                  </TabsList>
                  <div class="instance-app-heading-actions">
                    <Badge v-if="appManagement" variant="secondary">{{ appManagement.capabilities.platform }} · {{ appManagement.capabilities.arch }}</Badge>
                    <Button size="icon" variant="ghost" :aria-label="t('instances.settings.refreshApps')" :disabled="appManagementLoading" @click="refreshApps">
                      <RefreshCw :class="{ 'animate-spin motion-reduce:animate-none': appManagementLoading }" :size="14" />
                    </Button>
                  </div>
                </div>
                <div v-if="appManagementLoading && !appManagement" class="instance-app-directory instance-settings-surface instance-settings-state">{{ t("instances.settings.appsLoading") }}</div>
                <div v-else-if="appManagementError" class="instance-app-directory instance-settings-surface instance-settings-state instance-settings-state-error" role="alert">
                  <span>{{ t("instances.settings.appsUnavailable") }} · {{ appManagementError }}</span>
                  <Button size="sm" variant="outline" @click="refreshApps">{{ t("instances.settings.retry") }}</Button>
                </div>
                <div v-else-if="!appManagement" class="instance-app-directory instance-settings-surface instance-settings-state">{{ t("instances.settings.noSnapshot") }}</div>
                <div v-else class="instance-app-directory instance-settings-surface">
                  <TabsContent value="catalog" class="instance-app-view-content">
                    <div v-if="primaryAppTask" class="instance-app-task-summary">
                      <LoaderCircle v-if="primaryAppTask.state === 'running'" class="animate-spin motion-reduce:animate-none" :size="14" aria-hidden="true" />
                      <Clock3 v-else :size="14" aria-hidden="true" />
                      <span class="instance-app-task-summary-copy" role="status">{{ appTaskSummary }}<span v-if="appManagement.activeJobs.length > 1"> · {{ t("instances.settings.otherAppTasks", { count: appManagement.activeJobs.length - 1 }) }}</span></span>
                      <Button size="sm" variant="ghost" @click="openAppTask(primaryAppTask.id)">{{ t("instances.settings.viewAppTasks") }}<ChevronRight :size="14" aria-hidden="true" /></Button>
                    </div>
                    <div v-if="!visibleManagedApps.length" class="instance-settings-state instance-settings-empty-state">{{ t("instances.settings.noManagedApps") }}</div>
                    <template v-else>
                      <div class="instance-app-toolbar" :aria-label="t('instances.settings.appFilters')">
                        <div class="instance-app-filters">
                          <Button v-for="filter in appFilters" :key="filter.value" size="sm" :variant="appFilter === filter.value ? 'secondary' : 'ghost'" :aria-pressed="appFilter === filter.value" @click="appFilter = filter.value">
                            {{ filter.label }} <span>{{ filter.count }}</span>
                          </Button>
                        </div>
                        <small>{{ installableAppCount ? t("instances.settings.readyToInstall", { count: installableAppCount }) : t("instances.settings.noInstalls") }}</small>
                      </div>
                      <div v-if="!filteredManagedApps.length" class="instance-settings-state">{{ t("instances.settings.noFilterMatches") }}</div>
                      <div v-else class="instance-app-list instance-directory-list">
                        <article v-for="app in filteredManagedApps" :key="app.id" class="instance-app-row instance-managed-app-row">
                          <div class="instance-app-main">
                            <div class="instance-app-identity">
                              <span class="instance-app-icon" aria-hidden="true">
                                <AiAgentIcon v-if="isAiAgentId(app.id)" :agent="app.id" :size="17" />
                                <component :is="managedAppIcon(app)" v-else :size="17" />
                              </span>
                              <div class="instance-app-copy">
                                <strong>{{ app.name }}</strong>
                                <small v-if="app.description">{{ app.description }}</small>
                                <code>{{ app.id }} · {{ app.kind }}<template v-if="app.version"> · {{ app.version }}</template><template v-if="app.targetVersion && app.targetVersion !== 'latest'"> · {{ t('instances.settings.versionPinned') }}</template></code>
                                <small v-if="updateCheckLabel(app)" class="instance-app-update-check" :class="updateCheckClass(app)">{{ updateCheckLabel(app) }}</small>
                                <small v-if="appActionHint(app)" class="instance-app-action-reason">{{ appActionHint(app) }}</small>
                              </div>
                            </div>
                            <div class="instance-app-controls">
                              <Badge :variant="managedAppBadgeVariant(app.state)">{{ managedAppStateLabel(app.state) }}</Badge>
                              <Button v-if="openUpdateCenter && instance && app.updateCheck?.status === 'update-available' && !activeJob(app)" size="sm" variant="outline" @click="openUpdateCenter($event, instance.id, app.id)">
                                {{ t('settings.updateCenter.open') }}
                              </Button>
                              <Button v-if="activeJob(app)" size="sm" variant="outline" @click="openAppTask(activeJob(app)!.id)">
                                <LoaderCircle v-if="activeJob(app)!.state === 'running'" class="animate-spin motion-reduce:animate-none" :size="13" aria-hidden="true" />
                                <Clock3 v-else :size="13" aria-hidden="true" />
                                {{ t(appTaskStatusKey(activeJob(app)!)) }}<ChevronRight :size="13" aria-hidden="true" />
                              </Button>
                              <Button v-else-if="app.canInstall" size="sm" :disabled="operationSubmitting === app.id" @click="openAppConfirmation(app, 'install')">{{ t("instances.settings.install") }}</Button>
                              <DropdownMenu v-else-if="hasAppMenuActions(app)">
                                <DropdownMenuTrigger as-child>
                                  <Button size="sm" variant="outline" :disabled="operationSubmitting === app.id || checkingApps.has(app.id)" :aria-label="t('instances.settings.appActions')">
                                    <LoaderCircle v-if="checkingApps.has(app.id)" class="animate-spin motion-reduce:animate-none" :size="13" />
                                    <MoreHorizontal v-else :size="14" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" :side-offset="6" class="instance-app-actions-menu">
                                  <DropdownMenuItem v-if="app.canUpdate" :disabled="checkingApps.has(app.id)" @select="runAppUpdateCheck(app)">{{ checkingApps.has(app.id) ? t("instances.settings.checkingUpdate") : t("instances.settings.checkUpdate") }}</DropdownMenuItem>
                                  <DropdownMenuItem v-if="app.canUpdate || canSelectVersion(app)" :disabled="operationSubmitting === app.id" @select="openAppConfirmation(app, 'update')">{{ canSelectVersion(app) ? t("instances.settings.switchVersion") : t("instances.settings.update") }}</DropdownMenuItem>
                                  <DropdownMenuSeparator v-if="(app.canUpdate || canSelectVersion(app)) && app.canUninstall" />
                                  <DropdownMenuItem v-if="app.canUninstall" class="instance-app-action-danger" :disabled="operationSubmitting === app.id" @select="openAppConfirmation(app, 'uninstall')">{{ t("instances.settings.uninstall") }}</DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </div>
                        </article>
                      </div>
                    </template>
                  </TabsContent>
                  <TabsContent value="tasks" class="instance-app-view-content">
                    <AppManagementTasks v-model:selected-job-id="selectedAppTaskId" :snapshot="appManagement" :submitting="operationSubmitting" @retry="retryAppTask" />
                  </TabsContent>
                  <TabsContent v-if="installEnvironmentSupported" value="environment" force-mount :hidden="appView !== 'environment'" class="instance-app-view-content">
                    <div class="instance-app-environment-content">
                      <AppInstallEnvironmentCard
                        v-model:dirty="installEnvironmentDirty"
                        :instance-id="instance.id"
                        :environment="appManagement.installEnvironment"
                        :apt-supported="installEnvironmentCapabilities.aptSources"
                        :node-toolchain-supported="installEnvironmentCapabilities.nodeToolchain"
                        @refresh="refreshApps"
                      />
                    </div>
                  </TabsContent>
                </div>
              </Tabs>
            </section>

          </TabsContent>

          <TabsContent v-if="thMiniAppsVisible" value="th-mini-apps" class="instance-settings-section">
            <InstanceThMiniAppsSettingsSection
              v-model:dirty="thMiniAppsDirty"
              :instance="instance"
              :snapshot="thMiniAppSnapshot"
              :loading="thMiniAppLoading"
              :error="thMiniAppError"
              :refresh="refreshThMiniApps"
              :update-settings="updateThMiniAppSettings"
              :store-snapshot="thMiniAppStoreSnapshot"
              :store-loading="thMiniAppStoreLoading"
              :store-error="thMiniAppStoreError"
              :ensure-store="ensureThMiniAppStore"
              :refresh-store="refreshThMiniAppStore"
              :add-store-source="addThMiniAppStoreSource"
              :update-store-source="updateThMiniAppStoreSource"
              :refresh-store-source="refreshThMiniAppStoreSource"
              :remove-store-source="removeThMiniAppStoreSource"
              :install-from-store="installThMiniAppFromStore"
              @open-app="requestOpenThMiniApp($event)"
            />
          </TabsContent>
        </ScrollArea>
      </Tabs>

      <AlertDialog :open="Boolean(appConfirmation)" @update:open="(value) => { if (!value && !operationSubmitting) appConfirmation = undefined; }">
        <AlertDialogContent @close-auto-focus="handleAppConfirmationFocus">
          <AlertDialogHeader>
            <AlertDialogTitle>{{ appConfirmationTitle }}</AlertDialogTitle>
            <AlertDialogDescription>{{ appConfirmationDescription }}</AlertDialogDescription>
          </AlertDialogHeader>
          <div v-if="appConfirmation" class="instance-app-confirmation-summary">
            <span><small>{{ t("instances.settings.app") }}</small><strong>{{ appConfirmation.app.name }}</strong></span>
            <span><small>{{ t("instances.settings.target") }}</small><strong>{{ instance?.name }}</strong></span>
            <span><small>{{ t("instances.settings.privilege") }}</small><strong>{{ appManagement?.capabilities.privilege || t("instances.settings.notReported") }}</strong></span>
          </div>
          <div v-if="selectingVersion" class="instance-app-version">
            <span>{{ t('instances.settings.targetVersion') }}</span>
            <ControlPlaneSelect v-model="versionMode" :aria-label="t('instances.settings.targetVersion')" :disabled="Boolean(operationSubmitting)">
              <ControlPlaneSelectItem value="latest">{{ t('instances.settings.versionLatest') }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="exact">{{ t('instances.settings.versionExact') }}</ControlPlaneSelectItem>
            </ControlPlaneSelect>
            <ControlPlaneInput v-if="versionMode === 'exact'" v-model="exactVersion" :aria-label="t('instances.settings.versionExact')" :disabled="Boolean(operationSubmitting)" maxlength="120" :placeholder="t('instances.settings.versionPlaceholder')" />
            <span>{{ t('instances.settings.versionReminder') }}</span>
          </div>
          <div v-if="appConfirmation && appConfirmation.operation !== 'uninstall' && installEnvironmentSupported" class="instance-app-confirmation-sources">
            <div><span>{{ t("instances.settings.installSourceProfile") }}</span><span>{{ installSourceLabel }}</span></div>
            <Button size="sm" variant="ghost" :disabled="Boolean(operationSubmitting)" @click="editInstallSettings">{{ t("instances.settings.changeInstallSettings") }}<ChevronRight :size="14" aria-hidden="true" /></Button>
          </div>
          <p v-if="appOperationError" class="instance-app-confirmation-error" role="alert">{{ appOperationError }}</p>
          <AlertDialogFooter>
            <AlertDialogCancel :disabled="Boolean(operationSubmitting)">{{ t("instances.settings.cancel") }}</AlertDialogCancel>
            <Button type="button" :disabled="Boolean(operationSubmitting)" @click="confirmAppOperation">
              <LoaderCircle v-if="operationSubmitting" class="animate-spin motion-reduce:animate-none" :size="14" />
              {{ appConfirmationConfirmLabel }}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog :open="Boolean(pendingLeave)" @update:open="(value) => { if (!value) pendingLeave = undefined; }">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{{ t("instances.settings.unsavedChangesTitle") }}</AlertDialogTitle>
            <AlertDialogDescription>{{ t("instances.settings.unsavedChangesDescription") }}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{{ t("instances.settings.continueEditing") }}</AlertDialogCancel>
            <Button type="button" size="sm" @click="discardChangesAndLeave">{{ t("instances.settings.discardChanges") }}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ManagedAppVersionTargetSchema, nodeAgentCapabilitiesFromPublicNode, supportsControlledInstanceAppVersionSelection, supportsNodeBuiltInAgentToolSettings, supportsNodeOpenCodeBriefToolUpdates } from "@task-handoff/protocol/control-plane";
import { Accessibility, AppWindow, BadgeCheck, Bot, Box, Boxes, Check, ChevronDown, ChevronRight, Clock3, Cpu, Globe2, KeyRound, LoaderCircle, Monitor, MoreHorizontal, RefreshCw, SlidersHorizontal, TerminalSquare, X } from "@lucide/vue";
import { AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS, AI_SESSION_HISTORY_MAX_LIMIT, AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES, AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT, type AiSessionEntityModelSelection, type AiSessionNextInputSuggestionReasoningEffort, type AiSessionPermissionMode, type AiSessionReasoningEffort } from "@task-handoff/protocol/ai-sessions";
import { controlledInstanceAppInstallEnvironmentCapabilities, supportsAiSessionFileSizeLimitSettings, supportsAiSessionNextInputSuggestion, supportsAiSessionNextInputSuggestionModelSelection, supportsAiSessionNextInputSuggestionReasoningEffort, supportsControlledInstanceAppInstallEnvironment, supportsControlledInstanceCodexManagedSettings, supportsControlledInstanceThMiniApps, supportsGitCredentialProxy, supportsNodeAiSessionFileAttachmentLimit, supportsNodeAiSessionNextInputSuggestion, supportsNodeAiSessionNextInputSuggestionModelSelection, supportsNodeAiSessionNextInputSuggestionReasoningEffort, supportsNodeCodexManagedSettings } from "@task-handoff/protocol/control-plane";
import type {
  ThMiniAppCatalogMutationResult,
  ThMiniAppCatalogSnapshot,
  ThMiniAppCatalogSourceCreateInput,
  ThMiniAppCatalogSourceUpdateInput,
  ThMiniAppStoreInstallInput,
  ThMiniAppStoreInstallResult,
} from "@task-handoff/protocol/th-mini-app-catalog";
import type { ThMiniAppSettings, ThMiniAppSettingsUpdateInput, ThMiniAppSnapshot } from "@task-handoff/protocol/th-mini-apps";
import { resolveGitCredential, type GitCredentialPublic } from "@task-handoff/protocol/managed-git-credentials";
import type { AppManagementJob, AppManagementOperation, AppManagementSnapshot, CodexInstanceSettings, InstanceBoardItem, ManagedAppProjection, ModelConfig, ModelSelection, UpdateControlledInstanceInput } from "../../../api/types";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { Badge } from "../../../components/ui/badge";
import ConnectionStatusIcon from "../../../components/ConnectionStatusIcon.vue";
import { Button } from "../../../components/ui/button";
import AiAgentIcon from "../../../components/AiAgentIcon.vue";
import { isAiAgentId } from "../../../components/aiAgentIcon";
import { AI_SESSION_REASONING_EFFORTS } from "../../../components/ai-session/aiSessionReasoningEfforts";
import AiSessionModelMenu from "../../../components/ai-session/AiSessionModelMenu.vue";
import { sameModelSelectionRef } from "../../../components/ai-session/modelSelectionRef";
import type { AiSessionModelGroup } from "@task-handoff/control-plane-client";
import { Checkbox } from "../../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import BrowserProfilesSection from "./BrowserProfilesSection.vue";
import AppInstallEnvironmentCard from "./AppInstallEnvironmentCard.vue";
import AppManagementTasks from "./AppManagementTasks.vue";
import InstanceThMiniAppsSettingsSection from "./InstanceThMiniAppsSettingsSection.vue";
import { appTaskGroups, appTaskStatusKey, retryableAppTask } from "./appTaskPresentation";
import ModelEntitySelection from "../../../components/models/ModelEntitySelection.vue";
import CodexSubscriptionSettings from "../settings/CodexSubscriptionSettings.vue";
import { connectionStatusKeys, translateStatus } from "../../../i18n/status";
import { translateApiError } from "../../../i18n/apiError";
import { runtimeDisplayName } from "../shared/runtimeDisplay";
import { authorizeInstanceGitCredential, revokeInstanceGitCredential, useGitCredentialsQuery, useInstanceGitCredentialAssignmentsQuery, useNodeLocalFoldersQuery } from "../../../api/queries";
import { nodeLocalFolderDisplayName } from "../nodePath";
import { findInstanceCwdFolderByPath } from "../shared/instanceCwdFolders";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { instanceModelEntityId, instanceModelIdMatches, instanceSelectionIds, type InstanceSettingsTab as InstanceSettingsSection } from "./instanceSettingsState";
import { instanceSourceLabel, instanceSourceLocation, instanceStatusBadgeLabel } from "../useInstanceStatus";
import { instanceFolderAccess, instanceProjectFolderSource, supportsNodeLocalInstancePrimaryFolder } from "@task-handoff/protocol/control-plane";
import { remoteDesktopCapabilities, remoteDesktopVisibleForPlatform } from "../remoteDesktopCapability";
import { getRemoteDesktopPermissions, getRemoteDesktopSettings, requestRemoteDesktopPermission as postRemoteDesktopPermission, updateRemoteDesktopSettings, type RemoteDesktopSettings } from "../../../api/remoteDesktop";
import type { DesktopNativePermissionKind, DesktopNativePermissionStatus, DesktopNativePermissions } from "@task-handoff/protocol/remote-desktop";
import { isFeatureEnabled } from "../../../lib/featureFlags";

const { t, locale } = useI18n();
const connectionStatusLabel = (status: string) => translateStatus(connectionStatusKeys, status, t);

type AppFilter = "all" | "available" | "installed";
type PendingLeave =
  | { type: "section"; section: InstanceSettingsSection }
  | { type: "close" }
  | { type: "switch-instance"; instanceId: string }
  | { type: "open-th-mini-app"; instanceId: string; appId: string }
  | { type: "open-model-settings" };

const props = defineProps<{
  open: boolean;
  initialSection?: InstanceSettingsSection;
  instance?: InstanceBoardItem;
  instances: InstanceBoardItem[];
  models: ModelConfig[];
  appManagement?: AppManagementSnapshot;
  appManagementLoading: boolean;
  appManagementError: string;
  refreshAppManagement: (instanceId: string) => Promise<void>;
  manageApp: (instanceId: string, appId: string, operation: AppManagementOperation, targetVersion?: string) => Promise<void>;
  checkAppUpdate: (instanceId: string, appId: string) => Promise<void>;
  openUpdateCenter?: (event: Event, instanceId: string, appId: string) => void;
  updateInstance: (instance: InstanceBoardItem, input: UpdateControlledInstanceInput) => Promise<void>;
  thMiniAppSnapshot?: ThMiniAppSnapshot;
  thMiniAppLoading: boolean;
  thMiniAppError: string;
  refreshThMiniApps: (instanceId: string) => Promise<unknown>;
  updateThMiniAppSettings: (instanceId: string, input: ThMiniAppSettingsUpdateInput) => Promise<ThMiniAppSettings>;
  thMiniAppStoreSnapshot?: ThMiniAppCatalogSnapshot;
  thMiniAppStoreLoading: boolean;
  thMiniAppStoreError: string;
  ensureThMiniAppStore: () => Promise<unknown>;
  refreshThMiniAppStore: () => Promise<unknown>;
  addThMiniAppStoreSource: (input: ThMiniAppCatalogSourceCreateInput) => Promise<ThMiniAppCatalogMutationResult>;
  updateThMiniAppStoreSource: (sourceId: string, input: ThMiniAppCatalogSourceUpdateInput) => Promise<ThMiniAppCatalogMutationResult>;
  refreshThMiniAppStoreSource: (sourceId: string) => Promise<ThMiniAppCatalogMutationResult>;
  removeThMiniAppStoreSource: (sourceId: string) => Promise<ThMiniAppCatalogMutationResult>;
  installThMiniAppFromStore: (instanceId: string, input: Omit<ThMiniAppStoreInstallInput, "instanceId">) => Promise<ThMiniAppStoreInstallResult>;
}>();

const emit = defineEmits<{
  "open-app-session": [instanceId: string, sessionId: string];
  "open-th-mini-app": [instanceId: string, appId: string];
  "open-model-settings": [];
  "select-instance": [instanceId: string];
  "update:open": [open: boolean];
}>();
const switchableInstances = computed(() => props.instances);
const switchableDuplicateNames = computed(() => {
  const counts = new Map<string, number>();
  for (const instance of switchableInstances.value) counts.set(instance.name, (counts.get(instance.name) || 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
});
const switchableInstanceName = (instance: InstanceBoardItem) => switchableDuplicateNames.value.has(instance.name)
  ? `${instance.name} (${instance.id})`
  : instance.name;
const switchableInstanceNodeName = (instance: InstanceBoardItem) => instance.node?.name || instance.nodeId;
const switchInstanceGroups = computed(() => {
  const groups = new Map<string, { nodeId: string; label: string; instances: InstanceBoardItem[] }>();
  for (const instance of switchableInstances.value) {
    const key = instance.nodeId || "__unknown__";
    const current = groups.get(key);
    if (current) {
      current.instances.push(instance);
      continue;
    }
    groups.set(key, { nodeId: key, label: switchableInstanceNodeName(instance), instances: [instance] });
  }
  return [...groups.values()];
});
const switchInstancesGrouped = computed(() => switchInstanceGroups.value.length > 1);
const switchInstanceMenuGroupCount = computed(() => switchInstancesGrouped.value ? switchInstanceGroups.value.length : 0);
const section = ref<InstanceSettingsSection>("general");
const sectionLabelKeys: Record<InstanceSettingsSection, string> = {
  general: "instances.settings.general",
  ai: "instances.settings.ai",
  browser: "instances.settings.browser",
  codex: "instances.settings.codex",
  opencode: "instances.settings.openCode",
  models: "instances.settings.models",
  subscriptions: "settings.codexSubscription.navigation",
  "git-credentials": "instances.settings.gitCredentials",
  "remote-desktop": "instances.settings.remoteDesktopPage.title",
  apps: "instances.settings.apps",
  "th-mini-apps": "instances.settings.thMiniApps",
};
const activeSectionLabel = computed(() => t(sectionLabelKeys[section.value]));
const instanceSourceText = computed(() => props.instance ? instanceSourceLabel(props.instance, t) : "");
const instanceSourceLocationText = computed(() => props.instance ? instanceSourceLocation(props.instance, t) : "");
const instanceRuntimeDetail = computed(() => props.instance?.runtime ? [props.instance.runtime.type, props.instance.runtimeId].filter(Boolean).join(" · ") : "");
const instanceImageLabel = computed(() => props.instance?.image?.name || props.instance?.imageSelection?.imageId || t("instances.settings.none"));
const instanceImageReference = computed(() => {
  const image = props.instance?.image;
  if (image && "requestedReference" in image) return image.requestedReference;
  if (image && "reference" in image) return image.reference;
  return props.instance?.imageSelection?.imageId || "";
});
const instanceProtocolVersion = computed(() => props.instance?.protocolVersion || props.instance?.build?.protocolVersion || "");
const instanceBuildPackage = computed(() => props.instance?.build?.packageVersion || props.instance?.instanceVersion || "");
const instanceBuildId = computed(() => props.instance?.build?.buildId || "");
const instanceGitCommit = computed(() => props.instance?.build?.gitCommit || "");
const instanceName = ref("");
const fileAccessScopeEnabled = isFeatureEnabled("fileAccessScope");
const fileAccessScopeMode = ref<"unrestricted" | "instance-directory">("unrestricted");
const autoImportAgentConfigs = ref(true);
const codexConfigEnabled = ref(true);
const codexHomeMode = ref<"default" | "taskhandoff">("taskhandoff");
const defaultCodexPermissionMode = ref<AiSessionPermissionMode>("ask");
const codexVerbosity = ref<"default" | "low" | "medium" | "high">("default");
const codexPersonality = ref<"default" | "none" | "friendly" | "pragmatic">("default");
const codexMultiAgentEnabled = ref(true);
const codexMultiAgentMaxThreads = ref("");
const codexSubagentModel = ref("default");
const codexSubagentReasoning = ref<"default" | AiSessionReasoningEffort>("default");
const codexReasoningEfforts = AI_SESSION_REASONING_EFFORTS;
const aiSessionHistoryLimit = ref("50");
const aiSessionAttachmentRetentionDays = ref("30");
const aiSessionMaxFileAttachmentKiB = ref("500");
const aiSessionNextInputSuggestionEnabled = ref(false);
const aiSessionNextInputSuggestionReasoningEffort = ref<AiSessionNextInputSuggestionReasoningEffort>(AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT);
const aiSessionNextInputSuggestionModelValue = ref("session");
const aiSessionNextInputSuggestionModelSelection = ref<AiSessionEntityModelSelection>();
const modelSelection = ref<ModelSelection>({});
const pendingLeave = ref<PendingLeave>();
const browserProfilesDirty = ref(false);
const installEnvironmentDirty = ref(false);
const thMiniAppsDirty = ref(false);
const savingGeneral = ref(false);
const savingCodex = ref(false);
const savingOpenCode = ref(false);
const openCodeDraft = ref<boolean>();
const builtInToolSettings = [
  { field: "sessionTriggerToolsEnabled", titleKey: "instances.settings.sessionTriggerTools", descriptionKey: "instances.settings.sessionTriggerToolsDescription" },
  { field: "thMiniAppToolsEnabled", titleKey: "instances.settings.thMiniAppTools", descriptionKey: "instances.settings.thMiniAppToolsDescription" },
  { field: "notificationToolsEnabled", titleKey: "instances.settings.notificationTools", descriptionKey: "instances.settings.notificationToolsDescription" },
  { field: "thctlConnectionToolsEnabled", titleKey: "instances.settings.thctlConnectionTools", descriptionKey: "instances.settings.thctlConnectionToolsDescription" },
] as const;
type ToolDraft = Partial<Record<typeof builtInToolSettings[number]["field"], boolean>>;
const toolDraft = ref<ToolDraft>({});
const storedOpenCodeBriefToolUpdates = computed(() => props.instance?.config.openCodeBriefToolUpdates ?? true);
const openCodeBriefToolUpdates = computed(() => openCodeDraft.value ?? storedOpenCodeBriefToolUpdates.value);
const openCodeChanged = computed(() => openCodeBriefToolUpdates.value !== storedOpenCodeBriefToolUpdates.value);
const savingModels = ref(false);
const operationSubmitting = ref("");
const checkingApps = reactive(new Set<string>());
const appConfirmation = ref<{ app: ManagedAppProjection; operation: AppManagementOperation }>();
const versionMode = ref("latest");
const exactVersion = ref("");
const versionSelectionSupported = computed(() => supportsControlledInstanceAppVersionSelection(props.instance?.capabilities));
const selectingVersion = computed(() => appConfirmation.value && appConfirmation.value.operation !== "uninstall" && canSelectVersion(appConfirmation.value.app));
const appOperationError = ref("");
const remoteDesktopSettings = ref<RemoteDesktopSettings>();
const remoteDesktopSettingsLoading = ref(false);
const remoteDesktopSettingsError = ref("");
const remoteDesktopPermissions = ref<DesktopNativePermissions>();
const remoteDesktopPermissionsLoading = ref(false);
const remoteDesktopPermissionsError = ref("");
const remoteDesktopPermissionRequesting = ref<DesktopNativePermissionKind | "">("");
const remoteDesktopPermissionNotice = ref("");
const focusEnvironmentAfterConfirmation = ref(false);
const appFilter = ref<AppFilter>("all");
const appView = ref("catalog");
const appTasksTab = ref<InstanceType<typeof TabsTrigger>>();
const appEnvironmentTab = ref<InstanceType<typeof TabsTrigger>>();
const selectedAppTaskId = ref("");
const primaryAppTask = computed(() => props.appManagement ? appTaskGroups(props.appManagement).active[0] : undefined);
const appTaskSummary = computed(() => {
  const job = primaryAppTask.value;
  if (!job) return "";
  const name = props.appManagement?.apps.find((app) => app.id === job.appId)?.name || job.appId;
  return `${name} · ${t(appTaskStatusKey(job), { operation: operationNoun(job.operation) })}`;
});
function openAppTask(jobId: string) {
  selectedAppTaskId.value = jobId;
  appView.value = "tasks";
  void nextTick(() => appTasksTab.value?.$el?.focus());
}
async function refreshRemoteDesktopSettings() {
  if (!props.instance || remoteDesktopApp.value?.state !== "installed") return;
  const instanceId = props.instance.id;
  remoteDesktopSettingsLoading.value = true;
  remoteDesktopSettings.value = undefined;
  remoteDesktopSettingsError.value = "";
  try {
    const settings = await getRemoteDesktopSettings(instanceId);
    if (props.instance?.id === instanceId) remoteDesktopSettings.value = settings;
  }
  catch (reason) {
    if (props.instance?.id === instanceId) remoteDesktopSettingsError.value = translateApiError(reason, t, t("instances.settings.remoteDesktopSettingsFailed"));
  }
  finally { if (props.instance?.id === instanceId) remoteDesktopSettingsLoading.value = false; }
}
async function toggleRemoteDesktop() {
  if (!props.instance || !remoteDesktopSettings.value || remoteDesktopSettingsLoading.value) return;
  const instanceId = props.instance.id;
  const enabled = !remoteDesktopSettings.value.enabled;
  remoteDesktopSettingsLoading.value = true;
  remoteDesktopSettingsError.value = "";
  try {
    const settings = await updateRemoteDesktopSettings(instanceId, enabled);
    if (props.instance?.id === instanceId) remoteDesktopSettings.value = settings;
  }
  catch (reason) {
    if (props.instance?.id === instanceId) remoteDesktopSettingsError.value = translateApiError(reason, t, t("instances.settings.remoteDesktopSettingsFailed"));
  }
  finally { if (props.instance?.id === instanceId) remoteDesktopSettingsLoading.value = false; }
}
async function refreshRemoteDesktopPermissions() {
  if (!props.instance || !remoteDesktopInstalled.value || !remoteDesktopMac.value || remoteDesktopPermissionsLoading.value) return;
  const instanceId = props.instance.id;
  remoteDesktopPermissionsLoading.value = true;
  remoteDesktopPermissions.value = undefined;
  remoteDesktopPermissionsError.value = "";
  remoteDesktopPermissionNotice.value = "";
  try {
    const permissions = await getRemoteDesktopPermissions(instanceId);
    if (props.instance?.id === instanceId) remoteDesktopPermissions.value = permissions;
  } catch (reason) {
    if (props.instance?.id !== instanceId) return;
    remoteDesktopPermissionsError.value = translateApiError(reason, t, t("instances.settings.remoteDesktopPage.permissionLoadFailed"));
  } finally {
    if (props.instance?.id === instanceId) remoteDesktopPermissionsLoading.value = false;
  }
}
async function requestRemoteDesktopPermission(kind: DesktopNativePermissionKind) {
  if (!props.instance || !remoteDesktopPermissions.value?.supported || remoteDesktopPermissionRequesting.value) return;
  const instanceId = props.instance.id;
  remoteDesktopPermissionRequesting.value = kind;
  remoteDesktopPermissionsError.value = "";
  remoteDesktopPermissionNotice.value = "";
  try {
    const permissions = await postRemoteDesktopPermission(instanceId, kind);
    if (props.instance?.id !== instanceId) return;
    remoteDesktopPermissions.value = permissions;
    const status = kind === "screen-capture" ? permissions.screenCapture : permissions.inputControl;
    remoteDesktopPermissionNotice.value = t(status === "granted"
      ? "instances.settings.remoteDesktopPage.permissionGranted"
      : "instances.settings.remoteDesktopPage.permissionRequested");
  } catch (reason) {
    if (props.instance?.id === instanceId) remoteDesktopPermissionsError.value = translateApiError(reason, t, t("instances.settings.remoteDesktopPage.permissionRequestFailed"));
  } finally {
    if (props.instance?.id === instanceId) remoteDesktopPermissionRequesting.value = "";
  }
}
function openRemoteDesktopAppManagement() {
  if (remoteDesktopActiveJob.value) {
    openAppTask(remoteDesktopActiveJob.value.id);
    return;
  }
  appFilter.value = "all";
  appView.value = "catalog";
  requestSectionChange("apps");
}
function remoteDesktopPermissionStatusLabel(status: DesktopNativePermissionStatus) {
  return t(`instances.settings.remoteDesktopPage.permissionStatus.${status}`);
}
function remoteDesktopPermissionBadgeVariant(status: DesktopNativePermissionStatus) {
  return status === "granted" ? "default" as const : "secondary" as const;
}
function retryAppTask(job: AppManagementJob) {
  if (!props.appManagement || operationSubmitting.value) return;
  const app = retryableAppTask(props.appManagement, job);
  if (app) openAppConfirmation(app, job.operation, job.targetVersion);
}
const installSourceLabel = computed(() => {
  const profile = props.appManagement?.installEnvironment?.settings.profile;
  return profile ? t(`instances.settings.${{
    environment: "installSourceEnvironment", official: "installSourceOfficial",
    china: "installSourceChina", custom: "installSourceCustom",
  }[profile]}`) : t("instances.settings.notReported");
});
function editInstallSettings() {
  focusEnvironmentAfterConfirmation.value = true;
  appConfirmation.value = undefined;
  appView.value = "environment";
}
function handleAppConfirmationFocus(event: Event) {
  if (!focusEnvironmentAfterConfirmation.value) return;
  focusEnvironmentAfterConfirmation.value = false;
  event.preventDefault();
  if (props.open) void nextTick(() => appEnvironmentTab.value?.$el?.focus());
}
const noGitCredentialValue = "__none__";
const selectedGitCredentialId = ref(noGitCredentialValue);
const gitCredentialBusy = ref(false);
const gitBrokerSupported = computed(() => Boolean(props.instance && supportsGitCredentialProxy(props.instance.capabilities)));
const installEnvironmentSupported = computed(() => Boolean(
  props.instance && supportsControlledInstanceAppInstallEnvironment(props.instance.capabilities),
));
const installEnvironmentCapabilities = computed(() => props.instance
  ? controlledInstanceAppInstallEnvironmentCapabilities(props.instance.capabilities)
  : { sourceProfiles: [], nodeToolchain: false, npmSources: false, aptSources: false });
const gitCredentials = useGitCredentialsQuery(computed(() => props.open && section.value === "git-credentials" && gitBrokerSupported.value));
const gitAssignments = useInstanceGitCredentialAssignmentsQuery(computed(() => props.instance?.id || ""), computed(() => props.open && section.value === "git-credentials" && gitBrokerSupported.value));
const assignedGitCredentialIds = computed(() => new Set((gitAssignments.data.value || []).map((assignment) => assignment.credentialId)));
const assignableGitCredentials = computed(() => (gitCredentials.data.value || []).filter((credential) => credential.status === "enabled" && !assignedGitCredentialIds.value.has(credential.id)));
const gitCredentialError = computed(() => translateApiError(gitAssignments.error.value || gitCredentials.error.value, t, t("instances.settings.gitCredentialsLoadFailed")));
const gitCredentialMatch = computed(() => {
  const source = props.instance?.source;
  if (!source || source.type === "local-folder") return undefined;
  const syncedIds = new Set((gitAssignments.data.value || [])
    .filter((assignment) => assignment.status === "synced")
    .map((assignment) => assignment.credentialId));
  return resolveGitCredential(source.url, (gitCredentials.data.value || [])
    .filter((credential) => syncedIds.has(credential.id))
    .map((credential) => ({
      id: credential.id,
      kind: credential.kind,
      scope: credential.scope,
      status: credential.status,
      pinnedKnownHosts: credential.kind === "ssh-key",
    })));
});
const gitCredentialMatchStatus = computed(() => gitCredentialMatch.value?.status || "none");
const gitCredentialMatchText = computed(() => {
  const match = gitCredentialMatch.value;
  if (!match) return "";
  if (match.status === "unique") return t("instances.settings.gitCredentialMatchUnique", { name: gitCredentialName(match.credential.id) });
  if (match.status === "ambiguous") return t("instances.settings.gitCredentialMatchAmbiguous", { count: match.credentialIds.length });
  if (match.status === "missing-host-key") return t("instances.settings.gitCredentialMatchHostKey");
  if (match.status === "unsupported") return t("instances.settings.gitCredentialMatchUnsupported");
  return t("instances.settings.gitCredentialMatchNone");
});

function gitCredential(credentialId: string): GitCredentialPublic | undefined { return gitCredentials.data.value?.find((item) => item.id === credentialId); }
function gitCredentialName(credentialId: string) { return gitCredential(credentialId)?.name || credentialId; }
function gitCredentialScope(credentialId: string) {
  const credential = gitCredential(credentialId);
  return credential ? `${credential.scope.scheme}://${credential.scope.host}${credential.scope.port ? `:${credential.scope.port}` : ""}${credential.scope.pathPrefix}` : credentialId;
}
async function refreshGitCredentials() { await Promise.all([gitCredentials.refetch(), gitAssignments.refetch()]); }
async function authorizeGitCredential() {
  const instance = props.instance;
  if (!instance || selectedGitCredentialId.value === noGitCredentialValue) return;
  gitCredentialBusy.value = true;
  try {
    await authorizeInstanceGitCredential(instance.id, selectedGitCredentialId.value);
    selectedGitCredentialId.value = noGitCredentialValue;
    await refreshGitCredentials();
  } catch (cause) { showControlPlaneToast(translateApiError(cause, t, t("instances.settings.gitCredentialAuthorizeFailed")), "error"); }
  finally { gitCredentialBusy.value = false; }
}
async function revokeGitCredential(credentialId: string) {
  const instance = props.instance;
  if (!instance) return;
  gitCredentialBusy.value = true;
  try { await revokeInstanceGitCredential(instance.id, credentialId); await refreshGitCredentials(); }
  catch (cause) { showControlPlaneToast(translateApiError(cause, t, t("instances.settings.gitCredentialRevokeFailed")), "error"); }
  finally { gitCredentialBusy.value = false; }
}

const providerNodeCapabilities = computed(() => nodeAgentCapabilitiesFromPublicNode(props.instance?.node?.capabilities));
const primaryFolderSupported = computed(() => props.instance?.runtime?.type === "local"
  && supportsNodeLocalInstancePrimaryFolder(providerNodeCapabilities.value));
const { data: primaryFolders, isPending: primaryFoldersPending } = useNodeLocalFoldersQuery(
  () => props.instance?.nodeId || "", () => props.open && section.value === "general" && primaryFolderSupported.value,
);
const savedPrimaryFolderId = computed(() => {
  const source = props.instance && instanceProjectFolderSource(props.instance);
  return source?.localFolderId ?? findInstanceCwdFolderByPath(primaryFolders.value || [], source?.path || "")?.id ?? null;
});
const primaryFolderDraft = ref<string | null>();
const primaryFolderValue = computed({
  get() {
    const id = primaryFolderDraft.value === undefined ? savedPrimaryFolderId.value : primaryFolderDraft.value;
    return id === null ? "none" : `folder:${id}`;
  },
  set(value: string) {
    primaryFolderDraft.value = value === "none" ? null : value.slice("folder:".length);
  },
});
const primaryFolderPath = computed(() => primaryFolders.value?.find((folder) => `folder:${folder.id}` === primaryFolderValue.value)?.path);
const primaryFolderChanged = computed(() => primaryFolderSupported.value && primaryFolderDraft.value !== undefined
  && primaryFolderDraft.value !== savedPrimaryFolderId.value);
const fileAccessScopeChanged = computed(() => fileAccessScopeEnabled
  && fileAccessScopeMode.value !== (props.instance?.config.fileAccessScope?.mode ?? "unrestricted"));
const generalChanged = computed(() => Boolean(props.instance && (
  instanceName.value.trim() !== props.instance.name
  || primaryFolderChanged.value
  || fileAccessScopeChanged.value
)));
const toolSettingsSupported = computed(() => supportsNodeBuiltInAgentToolSettings(providerNodeCapabilities.value));
const toolChanges = computed(() => {
  const changes: ToolDraft = {};
  if (!props.instance || !toolSettingsSupported.value) return changes;
  for (const { field } of builtInToolSettings) {
    const value = toolDraft.value[field];
    if (value !== undefined && value !== (props.instance.config[field] ?? true)) changes[field] = value;
  }
  return changes;
});
const aiChanged = computed(() => Boolean(props.instance && (
  autoImportAgentConfigs.value !== props.instance.config.autoImportAgentConfigs
  || Object.keys(toolChanges.value).length > 0
  || (historyLimitSupported.value && Number(aiSessionHistoryLimit.value) !== props.instance.config.aiSessionHistoryLimit)
  || (attachmentRetentionSupported.value && Number(aiSessionAttachmentRetentionDays.value) !== props.instance.config.aiSessionAttachmentRetentionDays)
  || (fileAttachmentLimitSupported.value && Number(aiSessionMaxFileAttachmentKiB.value) * 1024 !== props.instance.config.aiSessionMaxFileAttachmentBytes)
  || (nextInputSuggestionSupported.value && aiSessionNextInputSuggestionEnabled.value !== props.instance.config.aiSessionNextInputSuggestionEnabled)
  || (nextInputSuggestionReasoningEffortSupported.value && aiSessionNextInputSuggestionReasoningEffort.value !== props.instance.config.aiSessionNextInputSuggestionReasoningEffort)
  || (nextInputSuggestionModelSelectionSupported.value && !sameNextInputSuggestionModelSelection())
)));
const codexSettingsSupported = computed(() => supportsNodeCodexManagedSettings(providerNodeCapabilities.value)
  && supportsControlledInstanceCodexManagedSettings(props.instance?.capabilities));
const openCodeSettingsSupported = computed(() => supportsNodeOpenCodeBriefToolUpdates(providerNodeCapabilities.value));
// 未安装时展示安装引导而不是无效表单；没有权威快照时保持现有设置界面。
function providerInstalled(id: string) {
  const app = props.appManagement?.apps.find((candidate) => candidate.id === id);
  return !app || app.state === "installed";
}
const codexInstalled = computed(() => providerInstalled("codex"));
const openCodeInstalled = computed(() => providerInstalled("opencode"));
const codexControlsDisabled = computed(() => savingCodex.value || !codexConfigEnabled.value || !codexSettingsSupported.value);
function codexModelValue(selection: AiSessionEntityModelSelection) {
  return [selection.modelEntityId, selection.modelUpstreamName || selection.modelName, selection.modelName]
    .map((part) => encodeURIComponent(part))
    .join(":");
}
function aiSessionNextInputSuggestionModelValueFor(selection: AiSessionEntityModelSelection) {
  return [selection.modelEntityId, selection.modelUpstreamName || selection.modelName, selection.modelName]
    .map((part) => encodeURIComponent(part))
    .join(":");
}
const aiSessionNextInputSuggestionModelGroups = computed<AiSessionModelGroup[]>(() => {
  const assigned = new Set(normalizedSelection(props.instance?.modelSelection || {}).modelEntityIds || []);
  return props.models
    .filter((model) => [...assigned].some((id) => instanceModelIdMatches(model, id))
      && model.enabled
      && (model.protocols?.includes("openai-responses") || model.protocols?.includes("openai-chat-completions")))
    .flatMap((model) => {
      const modelEntityId = instanceModelEntityId(model);
      const models = (model.modelNames?.length ? model.modelNames : [{ name: model.model, order: 0 }])
        .slice()
        .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name))
        .filter((entry) => entry.name.trim().length > 0)
        .map((entry) => ({
          modelEntityId,
          modelName: entry.name,
          modelUpstreamName: entry.upstreamName ?? entry.name,
          providerName: model.name,
        }));
      return models.length ? [{ modelEntityId, providerName: model.name, models }] : [];
    });
});
const aiSessionNextInputSuggestionModelOptions = computed(() => {
  return aiSessionNextInputSuggestionModelGroups.value.flatMap((group) => group.models.map((model) => {
    const selection: AiSessionEntityModelSelection = {
      modelEntityId: model.modelEntityId,
      modelName: model.modelName,
      modelUpstreamName: model.modelUpstreamName,
    };
    return {
      value: aiSessionNextInputSuggestionModelValueFor(selection),
      label: `${group.providerName} · ${selection.modelName}`,
      selection,
    };
  }));
});
function selectedNextInputSuggestionModelSelection() {
  if (aiSessionNextInputSuggestionModelValue.value === "session") return undefined;
  return aiSessionNextInputSuggestionModelOptions.value
    .find((option) => option.value === aiSessionNextInputSuggestionModelValue.value)?.selection
    ?? aiSessionNextInputSuggestionModelSelection.value;
}
function sameNextInputSuggestionModelSelection() {
  const saved = props.instance?.config.aiSessionNextInputSuggestionModelSelection;
  const selected = selectedNextInputSuggestionModelSelection();
  if (!saved || !selected) return saved === selected;
  return sameModelSelectionRef(selected, saved);
}
function nextInputSuggestionModelValue(selection: AiSessionEntityModelSelection | undefined) {
  if (!selection) return "session";
  return aiSessionNextInputSuggestionModelOptions.value
    .find((option) => sameModelSelectionRef(option.selection, selection))?.value
    ?? aiSessionNextInputSuggestionModelValueFor(selection);
}
function selectNextInputSuggestionModel(selection: AiSessionEntityModelSelection) {
  aiSessionNextInputSuggestionModelSelection.value = selection;
  aiSessionNextInputSuggestionModelValue.value = aiSessionNextInputSuggestionModelValueFor(selection);
}
function selectNextInputSuggestionReasoningEffort(effort: AiSessionReasoningEffort) {
  aiSessionNextInputSuggestionReasoningEffort.value = effort;
}
function selectNextInputSuggestionReasoningFollowSession() {
  aiSessionNextInputSuggestionReasoningEffort.value = "session";
}
function selectNextInputSuggestionFollowSession() {
  if (nextInputSuggestionModelSelectionSupported.value) {
    aiSessionNextInputSuggestionModelSelection.value = undefined;
    aiSessionNextInputSuggestionModelValue.value = "session";
  }
  if (nextInputSuggestionReasoningEffortSupported.value) aiSessionNextInputSuggestionReasoningEffort.value = "session";
}
const codexModelOptions = computed(() => {
  const assigned = new Set(normalizedSelection(props.instance?.modelSelection || {}).modelEntityIds || []);
  const nodeId = props.instance?.nodeId || "";
  return props.models
    .filter((model) => [...assigned].some((id) => instanceModelIdMatches(model, id)) && model.enabled && (model.protocols?.includes("openai-responses") || (!model.protocols?.length && model.app === "codex")))
    .flatMap((model) => (model.modelNames?.length ? model.modelNames : [{ name: model.model, order: 0 }])
      .slice()
      .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name))
      .map((entry) => {
        const selection: AiSessionEntityModelSelection = {
          modelEntityId: instanceModelEntityId(model),
          modelName: entry.name,
          modelUpstreamName: entry.upstreamName ?? entry.name,
        };
        return { value: codexModelValue(selection), label: `${model.name} · ${entry.name}`, selection };
      }));
});
function currentCodexSettings(): CodexInstanceSettings {
  const selectedModel = codexSubagentModel.value === "default"
    ? undefined
    : codexModelOptions.value.find((option) => option.value === codexSubagentModel.value);
  return {
    ...(codexVerbosity.value === "default" ? {} : { modelVerbosity: codexVerbosity.value }),
    ...(codexPersonality.value === "default" ? {} : { personality: codexPersonality.value }),
    multiAgent: {
      enabled: codexMultiAgentEnabled.value,
      ...(codexMultiAgentMaxThreads.value ? { maxConcurrentThreads: Number(codexMultiAgentMaxThreads.value) } : {}),
      ...(selectedModel ? { defaultModel: selectedModel.selection } : {}),
      ...(codexSubagentReasoning.value === "default" ? {} : { defaultReasoningEffort: codexSubagentReasoning.value }),
    },
  };
}
/**
 * Encode a stored subagent pin, resolving it through the catalog first so a
 * rename keeps the pin and the picker shows the entry's current label.
 */
function storedCodexSubagentModelValue(defaultModel: AiSessionEntityModelSelection): string {
  const option = codexModelOptions.value.find((candidate) => sameModelSelectionRef(candidate.selection, defaultModel));
  return option?.value ?? codexModelValue(defaultModel);
}
const codexChanged = computed(() => Boolean(props.instance && (
  codexConfigEnabled.value !== props.instance.config.codexConfigEnabled
  || codexHomeMode.value !== props.instance.config.codexHomeMode
  || defaultCodexPermissionMode.value !== props.instance.config.defaultCodexPermissionMode
  || (codexSettingsSupported.value && JSON.stringify(currentCodexSettings()) !== JSON.stringify(props.instance.config.codexSettings || { multiAgent: { enabled: true } }))
)));
const validCodexMaxThreads = computed(() => {
  if (!codexMultiAgentMaxThreads.value) return true;
  const value = Number(codexMultiAgentMaxThreads.value);
  return Number.isInteger(value) && value >= 1 && value <= 64;
});
const validInstanceName = computed(() => instanceName.value.trim().length > 0);
const validHistoryLimit = computed(() => {
  const value = Number(aiSessionHistoryLimit.value);
  return !historyLimitSupported.value || (Number.isInteger(value) && value >= 1 && value <= AI_SESSION_HISTORY_MAX_LIMIT);
});
const historyLimitSupported = computed(() => {
  const instance = props.instance;
  if (!instance) return false;
  const nodeAgent = instance.node?.capabilities?.agent;
  const nodeCapabilities = nodeAgent && typeof nodeAgent === "object" && !Array.isArray(nodeAgent)
    ? (nodeAgent as Record<string, unknown>).capabilities
    : undefined;
  const nodeSupported = Boolean(nodeCapabilities && typeof nodeCapabilities === "object" && !Array.isArray(nodeCapabilities)
    && (nodeCapabilities as Record<string, unknown>).aiSessionHistoryLimit === true);
  const features = instance.capabilities?.features;
  const instanceSupported = Boolean(features && typeof features === "object" && !Array.isArray(features)
    && (features as Record<string, unknown>).aiSessionPersistenceSettings === true);
  return nodeSupported && instanceSupported;
});
const validAttachmentRetention = computed(() => {
  const value = Number(aiSessionAttachmentRetentionDays.value);
  return !attachmentRetentionSupported.value || (Number.isInteger(value) && value >= 0 && value <= AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS);
});
const attachmentRetentionSupported = computed(() => {
  const instance = props.instance;
  if (!instance) return false;
  const nodeAgent = instance.node?.capabilities?.agent;
  const nodeCapabilities = nodeAgent && typeof nodeAgent === "object" && !Array.isArray(nodeAgent)
    ? (nodeAgent as Record<string, unknown>).capabilities
    : undefined;
  const nodeSupported = Boolean(nodeCapabilities && typeof nodeCapabilities === "object" && !Array.isArray(nodeCapabilities)
    && (nodeCapabilities as Record<string, unknown>).aiSessionAttachmentRetention === true);
  const features = instance.capabilities?.features;
  const feature = features && typeof features === "object" && !Array.isArray(features)
    ? (features as Record<string, unknown>).aiSessionConversationAttachments
    : undefined;
  return nodeSupported && Boolean(feature && typeof feature === "object" && !Array.isArray(feature) && (feature as Record<string, unknown>).retentionSettings === true);
});
const validFileAttachmentLimit = computed(() => {
  const value = Number(aiSessionMaxFileAttachmentKiB.value);
  return !fileAttachmentLimitSupported.value || (Number.isInteger(value) && value >= 1 && value <= AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES / 1024);
});
const fileAttachmentLimitSupported = computed(() => {
  const nodeAgent = props.instance?.node?.capabilities?.agent;
  const nodeCapabilities = nodeAgent && typeof nodeAgent === "object" && !Array.isArray(nodeAgent)
    ? (nodeAgent as Record<string, unknown>).capabilities
    : undefined;
  return supportsNodeAiSessionFileAttachmentLimit(nodeCapabilities)
    && supportsAiSessionFileSizeLimitSettings(props.instance?.capabilities);
});
const nextInputSuggestionSupported = computed(() => {
  const nodeAgent = props.instance?.node?.capabilities?.agent;
  const nodeCapabilities = nodeAgent && typeof nodeAgent === "object" && !Array.isArray(nodeAgent)
    ? (nodeAgent as Record<string, unknown>).capabilities
    : undefined;
  return supportsNodeAiSessionNextInputSuggestion(nodeCapabilities)
    && supportsAiSessionNextInputSuggestion(props.instance?.capabilities);
});
const nextInputSuggestionReasoningEffortSupported = computed(() => {
  const nodeAgent = props.instance?.node?.capabilities?.agent;
  const nodeCapabilities = nodeAgent && typeof nodeAgent === "object" && !Array.isArray(nodeAgent)
    ? (nodeAgent as Record<string, unknown>).capabilities
    : undefined;
  return nextInputSuggestionSupported.value
    && supportsNodeAiSessionNextInputSuggestionReasoningEffort(nodeCapabilities)
    && supportsAiSessionNextInputSuggestionReasoningEffort(props.instance?.capabilities);
});
const nextInputSuggestionModelSelectionSupported = computed(() => {
  const nodeAgent = props.instance?.node?.capabilities?.agent;
  const nodeCapabilities = nodeAgent && typeof nodeAgent === "object" && !Array.isArray(nodeAgent)
    ? (nodeAgent as Record<string, unknown>).capabilities
    : undefined;
  return nextInputSuggestionSupported.value
    && supportsNodeAiSessionNextInputSuggestionModelSelection(nodeCapabilities)
    && supportsAiSessionNextInputSuggestionModelSelection(props.instance?.capabilities);
});
const nextInputSuggestionSettingsSupported = computed(() => nextInputSuggestionReasoningEffortSupported.value
  || nextInputSuggestionModelSelectionSupported.value);
const nextInputSuggestionFollowsSession = computed(() => Boolean(props.instance)
  && (!nextInputSuggestionModelSelectionSupported.value || !selectedNextInputSuggestionModelSelection())
  && (!nextInputSuggestionReasoningEffortSupported.value || aiSessionNextInputSuggestionReasoningEffort.value === "session"));
const aiSessionNextInputSuggestionReasoningLabel = computed(() => aiSessionNextInputSuggestionReasoningEffort.value === "session"
  ? t("instances.settings.aiSessionNextInputSuggestionFollowSession")
  : t(`instances.settings.codexReasoning.${aiSessionNextInputSuggestionReasoningEffort.value}`));
const aiSessionNextInputSuggestionModelTriggerLabel = computed(() => {
  if (nextInputSuggestionFollowsSession.value) return t("instances.settings.aiSessionNextInputSuggestionFollowSession");
  const selected = selectedNextInputSuggestionModelSelection();
  const modelLabel = selected
    ? aiSessionNextInputSuggestionModelOptions.value.find((option) => sameModelSelectionRef(option.selection, selected))?.label
      ?? selected.modelName
    : t("instances.settings.aiSessionNextInputSuggestionFollowSession");
  return [
    modelLabel,
    nextInputSuggestionReasoningEffortSupported.value ? aiSessionNextInputSuggestionReasoningLabel.value : undefined,
  ].filter(Boolean).join(" · ");
});
const attachmentRetentionWillShorten = computed(() => Boolean(
  props.instance
  && attachmentRetentionSupported.value
  && Number(aiSessionAttachmentRetentionDays.value) < props.instance.config.aiSessionAttachmentRetentionDays,
));
const legacyModelSelectionNeedsUpgrade = computed(() => {
  const selection = props.instance?.modelSelection;
  return Boolean(selection && selection.modelEntityIds === undefined && instanceSelectionIds(selection).length);
});
const modelSelectionDirty = computed(() => JSON.stringify(normalizedSelection(modelSelection.value)) !== JSON.stringify(normalizedSelection(props.instance?.modelSelection || {})));
const modelsChanged = computed(() => legacyModelSelectionNeedsUpgrade.value || modelSelectionDirty.value);
const currentSectionDirty = computed(() => {
  if (!props.instance) return false;
  switch (section.value) {
    case "general": return generalChanged.value;
    case "ai": return aiChanged.value;
    case "codex": return codexChanged.value;
    case "opencode": return openCodeChanged.value;
    case "models": return modelSelectionDirty.value;
    case "browser": return browserProfilesDirty.value;
    case "apps": return installEnvironmentDirty.value;
    case "th-mini-apps": return thMiniAppsDirty.value;
    default: return false;
  }
});
const remoteDesktopPlatform = computed(() => props.appManagement?.capabilities.platform
  ?? (props.instance ? remoteDesktopCapabilities(props.instance).platform : undefined));
const remoteDesktopVisible = computed(() => remoteDesktopVisibleForPlatform(remoteDesktopPlatform.value));
const visibleManagedApps = computed(() => {
  const apps = props.appManagement?.apps || [];
  return remoteDesktopVisible.value ? apps : apps.filter((app) => app.id !== "remote-desktop");
});
const installableAppCount = computed(() => visibleManagedApps.value.filter((app) => app.canInstall).length);
const installedAppCount = computed(() => visibleManagedApps.value.filter((app) => app.state === "installed").length);
const appFilters = computed(() => [
  { value: "all" as const, label: t("instances.settings.filterAll"), count: visibleManagedApps.value.length },
  { value: "available" as const, label: t("instances.settings.filterAvailable"), count: installableAppCount.value },
  { value: "installed" as const, label: t("instances.settings.filterInstalled"), count: installedAppCount.value },
]);
const filteredManagedApps = computed(() => {
  const apps = visibleManagedApps.value;
  if (appFilter.value === "available") return apps.filter((app) => app.canInstall);
  if (appFilter.value === "installed") return apps.filter((app) => app.state === "installed");
  return apps;
});
const remoteDesktopApp = computed(() => visibleManagedApps.value.find((app) => app.id === "remote-desktop"));
const remoteDesktopInstalled = computed(() => remoteDesktopApp.value?.state === "installed");
const remoteDesktopActiveJob = computed(() => remoteDesktopApp.value ? activeJob(remoteDesktopApp.value) : undefined);
const remoteDesktopMac = computed(() => props.appManagement?.capabilities.platform === "darwin");
const remoteDesktopPermissionsVisible = computed(() => remoteDesktopInstalled.value && remoteDesktopMac.value && !remoteDesktopActiveJob.value);
const thMiniAppsVisible = computed(() => isFeatureEnabled("thMiniApps") && supportsControlledInstanceThMiniApps(props.instance?.capabilities));
const instanceAppManagementReachable = computed(() => props.instance?.access.status === "reachable");

function hydrateDrafts() {
  if (!props.instance) return;
  instanceName.value = props.instance.name;
  primaryFolderDraft.value = undefined;
  fileAccessScopeMode.value = props.instance.config.fileAccessScope?.mode ?? "unrestricted";
  autoImportAgentConfigs.value = props.instance.config.autoImportAgentConfigs;
  codexConfigEnabled.value = props.instance.config.codexConfigEnabled;
  openCodeDraft.value = undefined;
  toolDraft.value = {};
  codexHomeMode.value = props.instance.config.codexHomeMode;
  defaultCodexPermissionMode.value = props.instance.config.defaultCodexPermissionMode;
  const codexSettings = props.instance.config.codexSettings;
  codexVerbosity.value = codexSettings?.modelVerbosity || "default";
  codexPersonality.value = codexSettings?.personality || "default";
  codexMultiAgentEnabled.value = codexSettings?.multiAgent.enabled ?? true;
  codexMultiAgentMaxThreads.value = codexSettings?.multiAgent.maxConcurrentThreads ? String(codexSettings.multiAgent.maxConcurrentThreads) : "";
  const storedSubagentModel = codexSettings?.multiAgent.defaultModel;
  codexSubagentModel.value = storedSubagentModel ? storedCodexSubagentModelValue(storedSubagentModel) : "default";
  codexSubagentReasoning.value = codexSettings?.multiAgent.defaultReasoningEffort || "default";
  aiSessionHistoryLimit.value = String(props.instance.config.aiSessionHistoryLimit);
  aiSessionAttachmentRetentionDays.value = String(props.instance.config.aiSessionAttachmentRetentionDays);
  aiSessionMaxFileAttachmentKiB.value = String(props.instance.config.aiSessionMaxFileAttachmentBytes / 1024);
  aiSessionNextInputSuggestionEnabled.value = props.instance.config.aiSessionNextInputSuggestionEnabled === true;
  aiSessionNextInputSuggestionReasoningEffort.value = props.instance.config.aiSessionNextInputSuggestionReasoningEffort;
  aiSessionNextInputSuggestionModelSelection.value = props.instance.config.aiSessionNextInputSuggestionModelSelection;
  aiSessionNextInputSuggestionModelValue.value = nextInputSuggestionModelValue(props.instance.config.aiSessionNextInputSuggestionModelSelection);
  modelSelection.value = normalizedSelection(props.instance.modelSelection);
  appFilter.value = "all";
  appView.value = "catalog";
  selectedAppTaskId.value = "";
  browserProfilesDirty.value = false;
  installEnvironmentDirty.value = false;
  thMiniAppsDirty.value = false;
}

let hydratedOpenInstanceId = "";
watch(
  [() => props.open, () => props.instance?.id, () => props.initialSection],
  ([open, instanceId]) => {
    if (!open) {
      pendingLeave.value = undefined;
      hydratedOpenInstanceId = "";
      return;
    }
    if (!props.instance || !instanceId) return;
    const opening = hydratedOpenInstanceId === "";
    pendingLeave.value = undefined;
    hydrateDrafts();
    if (opening) section.value = props.initialSection || "general";
    hydratedOpenInstanceId = instanceId;
  },
  { immediate: true },
);

watch(() => props.instance, (instance) => {
  if (props.open && !instance) handleOpenChange(false);
});

watch(
  [() => props.open, () => props.instance?.id, () => section.value, instanceAppManagementReachable],
  ([open, instanceId, activeSection, reachable]) => {
    if (open && instanceId && reachable && (activeSection === "apps" || activeSection === "browser" || activeSection === "codex" || activeSection === "opencode" || activeSection === "remote-desktop")) {
      void props.refreshAppManagement(instanceId);
    }
  },
  { immediate: true },
);

watch(
  [() => props.open, () => props.instance?.id, () => section.value, thMiniAppsVisible],
  ([open, instanceId, activeSection, visible]) => {
    if (open && instanceId && activeSection === "th-mini-apps" && visible) {
      void props.refreshThMiniApps(instanceId).catch(() => undefined);
    }
  },
  { immediate: true },
);

watch(
  [() => props.open, () => props.instance?.id, () => section.value, remoteDesktopInstalled, remoteDesktopMac],
  ([open, instanceId, activeSection, installed, mac]) => {
    if (open && instanceId && activeSection === "remote-desktop" && installed) {
      void refreshRemoteDesktopSettings();
      if (mac) void refreshRemoteDesktopPermissions();
    } else if (!installed) {
      remoteDesktopSettings.value = undefined;
      remoteDesktopSettingsError.value = "";
      remoteDesktopPermissions.value = undefined;
      remoteDesktopPermissionsError.value = "";
      remoteDesktopPermissionNotice.value = "";
    } else if (!mac) {
      remoteDesktopPermissions.value = undefined;
      remoteDesktopPermissionsError.value = "";
      remoteDesktopPermissionNotice.value = "";
    }
  },
  { immediate: true },
);

function requestSectionChange(nextSection: InstanceSettingsSection) {
  if (nextSection === section.value) return;
  if (currentSectionDirty.value) {
    pendingLeave.value = { type: "section", section: nextSection };
    return;
  }
  section.value = nextSection;
}

function handleSectionChange(value: string | number) {
  requestSectionChange(value as InstanceSettingsSection);
}

function requestInstanceSwitch(instanceId: string) {
  if (!props.instance || instanceId === props.instance.id) return;
  if (currentSectionDirty.value) {
    pendingLeave.value = { type: "switch-instance", instanceId };
    return;
  }
  emit("select-instance", instanceId);
}

function requestOpenThMiniApp(appId: string) {
  if (!props.instance) return;
  if (currentSectionDirty.value) {
    pendingLeave.value = { type: "open-th-mini-app", instanceId: props.instance.id, appId };
    return;
  }
  emit("open-th-mini-app", props.instance.id, appId);
}

function requestOpenModelSettings() {
  if (currentSectionDirty.value) {
    pendingLeave.value = { type: "open-model-settings" };
    return;
  }
  emit("open-model-settings");
}

function handleOpenChange(open: boolean) {
  if (open) {
    emit("update:open", true);
    return;
  }
  if (currentSectionDirty.value) {
    pendingLeave.value = { type: "close" };
    return;
  }
  closeDialog();
}

function closeDialog() {
  pendingLeave.value = undefined;
  section.value = "general";
  emit("update:open", false);
}

function discardChangesAndLeave() {
  const leave = pendingLeave.value;
  pendingLeave.value = undefined;
  hydrateDrafts();
  if (!leave) return;
  switch (leave.type) {
    case "section":
      section.value = leave.section;
      break;
    case "close":
      closeDialog();
      break;
    case "switch-instance":
      emit("select-instance", leave.instanceId);
      break;
    case "open-th-mini-app":
      closeDialog();
      emit("open-th-mini-app", leave.instanceId, leave.appId);
      break;
    case "open-model-settings":
      closeDialog();
      emit("open-model-settings");
      break;
  }
}

const modelEntityIds = computed<string[]>({
  get: () => modelSelection.value.modelEntityIds || [],
  set: (value) => {
    modelSelection.value = { modelEntityIds: [...new Set(value)] };
  },
});

function normalizedSelection(value: ModelSelection): ModelSelection {
  return { modelEntityIds: instanceSelectionIds(value) };
}

async function saveGeneral() {
  if (!props.instance || savingGeneral.value || !validInstanceName.value || !validHistoryLimit.value || !validAttachmentRetention.value || !validFileAttachmentLimit.value) return;
  savingGeneral.value = true;
  const instanceId = props.instance.id;
  try {
    const input: UpdateControlledInstanceInput = {};
    if (section.value === "general") {
      if (instanceName.value.trim() !== props.instance.name) input.name = instanceName.value.trim();
      if (primaryFolderChanged.value) input.primaryFolderId = primaryFolderDraft.value;
      if (fileAccessScopeChanged.value) input.config = { fileAccessScope: { mode: fileAccessScopeMode.value } };
    } else {
      input.config = {
        autoImportAgentConfigs: autoImportAgentConfigs.value,
        ...toolChanges.value,
        ...(historyLimitSupported.value ? { aiSessionHistoryLimit: Number(aiSessionHistoryLimit.value) } : {}),
        ...(attachmentRetentionSupported.value ? { aiSessionAttachmentRetentionDays: Number(aiSessionAttachmentRetentionDays.value) } : {}),
        ...(fileAttachmentLimitSupported.value ? { aiSessionMaxFileAttachmentBytes: Number(aiSessionMaxFileAttachmentKiB.value) * 1024 } : {}),
        ...(nextInputSuggestionSupported.value ? { aiSessionNextInputSuggestionEnabled: aiSessionNextInputSuggestionEnabled.value } : {}),
        ...(nextInputSuggestionReasoningEffortSupported.value ? { aiSessionNextInputSuggestionReasoningEffort: aiSessionNextInputSuggestionReasoningEffort.value } : {}),
        ...(nextInputSuggestionModelSelectionSupported.value
          ? { aiSessionNextInputSuggestionModelSelection: selectedNextInputSuggestionModelSelection() ?? null }
          : {}),
      };
    }
    await props.updateInstance(props.instance, input);
    if (props.instance?.id !== instanceId) return;
    toolDraft.value = {};
    instanceName.value = instanceName.value.trim();
    primaryFolderDraft.value = undefined;
    showControlPlaneToast(t("instances.settings.generalSaved"), "success");
  } catch (cause) {
    if (props.instance?.id !== instanceId) return;
    toolDraft.value = {};
    instanceName.value = props.instance.name;
    primaryFolderDraft.value = undefined;
    fileAccessScopeMode.value = props.instance.config.fileAccessScope?.mode ?? "unrestricted";
    autoImportAgentConfigs.value = props.instance.config.autoImportAgentConfigs;
    aiSessionHistoryLimit.value = String(props.instance.config.aiSessionHistoryLimit);
    aiSessionAttachmentRetentionDays.value = String(props.instance.config.aiSessionAttachmentRetentionDays);
    aiSessionMaxFileAttachmentKiB.value = String(props.instance.config.aiSessionMaxFileAttachmentBytes / 1024);
    aiSessionNextInputSuggestionEnabled.value = props.instance.config.aiSessionNextInputSuggestionEnabled === true;
    aiSessionNextInputSuggestionReasoningEffort.value = props.instance.config.aiSessionNextInputSuggestionReasoningEffort;
    aiSessionNextInputSuggestionModelSelection.value = props.instance.config.aiSessionNextInputSuggestionModelSelection;
    aiSessionNextInputSuggestionModelValue.value = nextInputSuggestionModelValue(props.instance.config.aiSessionNextInputSuggestionModelSelection);
    showControlPlaneToast(translateApiError(cause, t), "error");
  } finally {
    savingGeneral.value = false;
  }
}

async function saveCodex() {
  if (!props.instance || savingCodex.value || (codexSettingsSupported.value && !validCodexMaxThreads.value)) return;
  savingCodex.value = true;
  try {
    await props.updateInstance(props.instance, {
      config: {
        codexConfigEnabled: codexConfigEnabled.value,
        codexHomeMode: codexHomeMode.value,
        defaultCodexPermissionMode: defaultCodexPermissionMode.value,
        ...(codexSettingsSupported.value ? { codexSettings: currentCodexSettings() } : {}),
      },
    });
    showControlPlaneToast(t("instances.settings.codexSettingsSaved"), "success");
  } catch (cause) {
    const settings = props.instance.config.codexSettings;
    codexConfigEnabled.value = props.instance.config.codexConfigEnabled;
    codexHomeMode.value = props.instance.config.codexHomeMode;
    defaultCodexPermissionMode.value = props.instance.config.defaultCodexPermissionMode;
    codexVerbosity.value = settings?.modelVerbosity || "default";
    codexPersonality.value = settings?.personality || "default";
    codexMultiAgentEnabled.value = settings?.multiAgent.enabled ?? true;
    codexMultiAgentMaxThreads.value = settings?.multiAgent.maxConcurrentThreads ? String(settings.multiAgent.maxConcurrentThreads) : "";
    codexSubagentModel.value = settings?.multiAgent.defaultModel
      ? storedCodexSubagentModelValue(settings.multiAgent.defaultModel)
      : "default";
    codexSubagentReasoning.value = settings?.multiAgent.defaultReasoningEffort || "default";
    showControlPlaneToast(translateApiError(cause, t), "error");
  } finally {
    savingCodex.value = false;
  }
}

async function saveOpenCode() {
  const instance = props.instance;
  if (!instance || savingOpenCode.value || !openCodeSettingsSupported.value || !openCodeChanged.value) return;
  savingOpenCode.value = true;
  try {
    await props.updateInstance(instance, { config: { openCodeBriefToolUpdates: openCodeBriefToolUpdates.value } });
    if (instance.id === props.instance?.id) openCodeDraft.value = undefined;
    showControlPlaneToast(t("instances.settings.openCodeSettingsSaved"), "success");
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t), "error");
  } finally {
    savingOpenCode.value = false;
  }
}

async function saveModels() {
  if (!props.instance || savingModels.value) return;
  savingModels.value = true;
  try {
    await props.updateInstance(props.instance, { modelSelection: normalizedSelection(modelSelection.value) });
    showControlPlaneToast(t("instances.settings.modelsSaved"), "success");
  } catch (cause) {
    modelSelection.value = normalizedSelection(props.instance.modelSelection);
    showControlPlaneToast(translateApiError(cause, t), "error");
  } finally {
    savingModels.value = false;
  }
}

function refreshApps() {
  if (props.instance) void props.refreshAppManagement(props.instance.id);
}

function activeJob(app: ManagedAppProjection) {
  return props.appManagement?.activeJobs.find((job) => job.id === app.activeJobId || job.appId === app.id);
}

function operationNoun(operation: AppManagementOperation) {
  return operation === "install" ? t("instances.settings.installation")
    : operation === "update" ? t("instances.settings.update")
      : t("instances.settings.uninstallation");
}

function managedAppBadgeVariant(state: ManagedAppProjection["state"]): "default" | "secondary" | "destructive" {
  return state === "installed" ? "default" : state === "broken" ? "destructive" : "secondary";
}

function managedAppStateLabel(state: ManagedAppProjection["state"]) {
  return ({
    installed: t("instances.settings.stateInstalled"),
    "not-installed": t("instances.settings.stateNotInstalled"),
    broken: t("instances.settings.stateBroken"),
    unsupported: t("instances.settings.stateUnsupported"),
  })[state];
}

function managedAppIcon(app: ManagedAppProjection) {
  if (app.kind === "gui") return app.id === "chromium" ? Globe2 : Monitor;
  if (app.kind === "web") return Globe2;
  return TerminalSquare;
}

function appActionHint(app: ManagedAppProjection) {
  if (activeJob(app) || app.canInstall || app.canUninstall || app.canUpdate) return "";
  const reason = app.state === "installed" || app.state === "broken"
    ? app.updateReason || app.uninstallReason
    : app.installReason;
  if (reason?.code === "BUNDLED" && app.state === "not-installed") return t("instances.settings.bundledUnavailable");
  return reason?.message || t("instances.settings.noAction");
}

function hasAppMenuActions(app: ManagedAppProjection) {
  return Boolean(app.canUpdate || app.canUninstall);
}

function canSelectVersion(app: ManagedAppProjection) {
  return versionSelectionSupported.value && Boolean(app.targetVersion);
}

function openAppConfirmation(app: ManagedAppProjection, operation: AppManagementOperation, targetVersion = app.targetVersion) {
  versionMode.value = targetVersion && targetVersion !== "latest" ? "exact" : "latest";
  exactVersion.value = versionMode.value === "exact" ? targetVersion! : app.version || "";
  appOperationError.value = "";
  focusEnvironmentAfterConfirmation.value = false;
  appConfirmation.value = { app, operation };
}

async function runAppUpdateCheck(app: ManagedAppProjection) {
  if (!props.instance || checkingApps.has(app.id) || operationSubmitting.value) return;
  checkingApps.add(app.id);
  try {
    await props.checkAppUpdate(props.instance.id, app.id);
  } catch (cause) {
    showControlPlaneToast(translateApiError(cause, t), "error");
  } finally {
    checkingApps.delete(app.id);
  }
}

function updateCheckLabel(app: ManagedAppProjection) {
  const check = app.updateCheck;
  if (!check) return "";
  if (check.status === "update-available") {
    return t("instances.settings.updateAvailable", {
      installed: check.installedVersion || app.version || t("instances.settings.notReported"),
      latest: check.latestVersion || t("instances.settings.notReported"),
    });
  }
  if (check.status === "up-to-date") return t("instances.settings.updateUpToDate");
  if (check.status === "unsupported") return t("instances.settings.updateUnsupported");
  return check.reason ? t("instances.settings.updateUnknownReason", { reason: check.reason }) : t("instances.settings.updateUnknown");
}

function updateCheckClass(app: ManagedAppProjection) {
  return app.updateCheck?.status === "update-available" ? "is-available" : "";
}

const switchingVersion = computed(() => selectingVersion.value && appConfirmation.value?.operation === "update");
const appConfirmationTitle = computed(() => appConfirmation.value
  ? t("instances.settings.operationQuestion", { operation: switchingVersion.value ? t("instances.settings.switchVersion") : operationNoun(appConfirmation.value.operation), name: appConfirmation.value.app.name })
  : "");

const appConfirmationDescription = computed(() => {
  if (switchingVersion.value) return t("instances.settings.switchVersionDescription");
  const operation = appConfirmation.value?.operation;
  return operation === "uninstall" ? t("instances.settings.uninstallDescription")
    : operation === "update" ? t("instances.settings.updateDescription")
      : t("instances.settings.installDescription");
});

const appConfirmationConfirmLabel = computed(() => {
  if (operationSubmitting.value) return t("instances.settings.queuing");
  if (switchingVersion.value) return t("instances.settings.confirmSwitchVersion");
  const operation = appConfirmation.value?.operation;
  return operation === "uninstall" ? t("instances.settings.confirmUninstall")
    : operation === "update" ? t("instances.settings.confirmUpdate")
      : t("instances.settings.confirmInstall");
});

async function confirmAppOperation() {
  if (!props.instance || !appConfirmation.value || operationSubmitting.value) return;
  const { app, operation } = appConfirmation.value;
  const targetVersion = selectingVersion.value ? versionMode.value === "latest" ? "latest" : exactVersion.value.trim() : undefined;
  if (selectingVersion.value && versionMode.value === "exact" && (targetVersion === "latest" || !ManagedAppVersionTargetSchema.safeParse(targetVersion).success)) {
    appOperationError.value = t("instances.settings.invalidVersion");
    return;
  }
  operationSubmitting.value = app.id;
  appOperationError.value = "";
  try {
    await props.manageApp(props.instance.id, app.id, operation, targetVersion);
    showControlPlaneToast(t("instances.settings.operationQueued", {
      operation: operationNoun(operation),
      name: app.name,
    }), "success");
    appConfirmation.value = undefined;
  } catch (cause) {
    appOperationError.value = translateApiError(cause, t);
  } finally {
    operationSubmitting.value = "";
  }
}
</script>

<style scoped src="../settings/SettingsNavigation.css"></style>
<style scoped>
:global(.instance-settings-dialog[role="dialog"]) {
  width: min(980px, calc(100vw - 36px));
  max-width: 980px;
  height: 680px;
  max-height: calc(100vh - 36px);
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
  gap: 0;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-popover);
  padding: 0;
}

.instance-settings-sidebar {
  display: grid;
  grid-area: nav;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  background: var(--surface-raised);
  border-right: 1px solid var(--line);
}

.instance-settings-identity {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 10px;
  align-content: center;
  min-height: 68px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line-subtle);
}

.instance-settings-symbol {
  display: grid;
  place-items: center;
  align-self: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  color: var(--text-strong);
  background: var(--brand-accent-soft);
}

.instance-settings-identity-copy {
  display: grid;
  gap: 2px;
  align-content: center;
  min-width: 0;
}

.instance-settings-identity-eyebrow {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.instance-settings-identity-switcher {
  display: flex;
  align-items: center;
  justify-self: start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  margin: 0 -6px;
  padding: 1px 6px 2px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-strong);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.instance-settings-identity-switcher:hover,
.instance-settings-identity-switcher:focus-visible,
.instance-settings-identity-switcher[data-state="open"] {
  background: var(--surface-hover);
  outline: none;
}

.instance-settings-identity-switcher:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset);
}

.instance-settings-identity-name {
  display: block;
  min-width: 0;
  overflow: hidden;
  color: var(--text-strong);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.instance-settings-identity-switcher-chevron {
  flex: none;
  color: var(--text-muted);
  transition: transform 120ms ease;
}

.instance-settings-identity-switcher[data-state="open"] .instance-settings-identity-switcher-chevron {
  transform: rotate(180deg);
}

.instance-settings-close {
  display: grid;
  position: absolute;
  top: 18px;
  right: 18px;
  z-index: 1;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.instance-settings-close:hover,
.instance-settings-close:focus-visible {
  background: var(--surface-active);
  color: var(--text-strong);
  outline: none;
}

.instance-settings-tabs {
  display: grid;
  grid-template-columns: 212px minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-areas: "nav heading" "nav content";
  min-width: 0;
  gap: 0;
  min-height: 0;
}

.instance-settings-tabs-unavailable {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  grid-template-areas: "content";
}

.instance-settings-nav-scroll {
  height: 100%;
  min-height: 0;
}

.instance-settings-heading {
  grid-area: heading;
  display: flex;
  align-items: center;
  min-height: 68px;
  padding: 12px 60px 12px 24px;
  border-bottom: 1px solid var(--line-subtle);
}

.instance-settings-scroll {
  grid-area: content;
  min-width: 0;
  height: 100%;
  min-height: 0;
}

.instance-settings-content-title {
  margin: 0;
  color: var(--text-strong);
  font-size: 19px;
  font-weight: 600;
}

.instance-settings-content-description {
  margin: 18px 24px 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.5;
}

.instance-settings-section {
  display: grid;
  gap: 22px;
  margin: 0;
  padding: 20px 24px 24px;
}

.instance-settings-section[hidden] {
  display: none;
}

.instance-settings-card {
  display: grid;
  gap: 12px;
}

.instance-settings-card h3 {
  margin: 0;
  color: var(--text-strong);
  font-size: 14px;
  font-weight: 600;
}

.instance-settings-section-heading {
  display: grid;
  gap: 2px;
  padding: 0 2px;
}

.instance-settings-section-heading p {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.5;
}

.instance-settings-group {
  gap: 7px;
}

.instance-settings-surface {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface-raised);
}

.instance-settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0;
  margin: 0;
}

.instance-settings-grid div {
  display: grid;
  min-width: 0;
  gap: 4px;
  padding: 12px 16px;
}

.instance-settings-grid div:nth-child(even) {
  border-left: 1px solid var(--line);
}

.instance-settings-grid div:nth-child(n + 3) {
  border-top: 1px solid var(--line);
}

.instance-settings-grid dt {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
}

.instance-settings-grid dd {
  overflow-wrap: anywhere;
  margin: 0;
  color: var(--text-strong);
  font-size: 13px;
  line-height: 1.5;
}

.instance-settings-detail-secondary {
  display: block;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
}

.instance-settings-detail-error {
  color: hsl(var(--destructive));
}

.instance-settings-grid code {
  color: inherit;
  font-size: 12px;
}

.instance-settings-control-surface {
  display: grid;
}

.instance-settings-general-controls {
  display: grid;
  gap: 0;
}

.instance-settings-general-controls > label,
.instance-settings-general-controls > .instance-settings-select-control {
  padding: 14px 16px;
}

.instance-settings-general-controls > :is(label, .instance-settings-select-control) + :is(label, .instance-settings-select-control),
.instance-settings-general-controls > .instance-settings-row-note + :is(label, .instance-settings-select-control),
.instance-settings-general-controls > :is(label, .instance-settings-select-control) + .instance-settings-row-note {
  border-top: 1px solid var(--line);
}

.instance-settings-general-actions {
  display: flex;
  justify-content: flex-end;
  border-top: 1px solid var(--line);
  padding: 10px 16px;
}

.instance-settings-row-note {
  background: var(--surface-inset);
  padding: 8px 16px;
}

.instance-settings-checkbox {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: 10px;
}

.instance-settings-checkbox span,
.instance-settings-name-control > span,
.instance-settings-select-control > span {
  display: grid;
  gap: 5px;
}

.instance-settings-checkbox small,
.instance-settings-name-control small,
.instance-settings-select-control small,
.instance-model-grid small,
.instance-app-row small,
.instance-settings-help {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.instance-settings-checkbox strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.instance-settings-name-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 240px);
  align-items: center;
  gap: 16px;
}

.instance-settings-name-control strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.instance-settings-select-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 240px);
  align-items: center;
  gap: 16px;
}

.instance-settings-select-control strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.instance-settings-folder-path {
  overflow-wrap: anywhere;
}

.instance-settings-model-trigger {
  display: flex;
  min-width: 0;
  min-height: 34px;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  border: 1px solid var(--control-plane-select-border);
  border-radius: 6px;
  background: var(--control-plane-select-bg);
  color: var(--control-plane-select-text);
  cursor: pointer;
  font-size: 13px;
  padding: 0 9px;
  text-align: left;
}

.instance-settings-model-trigger > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.instance-settings-model-trigger > svg {
  flex: none;
  color: var(--text-muted);
}

.instance-settings-model-trigger:not(:disabled):is(:hover, :focus-visible),
.instance-settings-model-trigger[data-state="open"] {
  background: var(--surface-hover);
  color: var(--text-strong);
  outline: none;
}

.instance-settings-model-trigger:disabled {
  color: var(--control-plane-select-placeholder);
  cursor: default;
}

.instance-model-surface {
  display: grid;
}

.remote-desktop-component,
.remote-desktop-permissions {
  display: grid;
}

.remote-desktop-component-main,
.remote-desktop-component-note,
.remote-desktop-component-enable,
.remote-desktop-permission-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
}

.remote-desktop-component-main {
  min-width: 0;
}

.remote-desktop-component-copy,
.remote-desktop-component-enable > div,
.remote-desktop-permission-copy > div {
  display: grid;
  flex: 1 1 auto;
  min-width: 0;
  gap: 4px;
}

.remote-desktop-component-copy strong,
.remote-desktop-component-enable strong,
.remote-desktop-permission-copy strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.remote-desktop-component-copy small,
.remote-desktop-component-enable small,
.remote-desktop-permission-copy small,
.remote-desktop-component-note p,
.remote-desktop-permissions-note,
.remote-desktop-permissions-status,
.remote-desktop-permissions-error {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.remote-desktop-component-copy code {
  color: var(--text-muted);
  font-size: 12px;
}

.remote-desktop-component-note,
.remote-desktop-component-enable {
  border-top: 1px solid var(--line);
}

.remote-desktop-permission-row + .remote-desktop-permission-row {
  border-top: 1px solid var(--line);
}

.remote-desktop-component-note {
  justify-content: space-between;
}

.remote-desktop-component-enable {
  justify-content: space-between;
}

.remote-desktop-install-guide {
  align-items: flex-start;
}

.remote-desktop-install-guide p {
  flex: 1 1 auto;
}

.remote-desktop-permission-row {
  justify-content: flex-end;
}

.remote-desktop-permission-copy {
  display: flex;
  flex: 1 1 320px;
  min-width: 0;
  align-items: flex-start;
  gap: 10px;
}

.remote-desktop-permission-copy > svg {
  flex: 0 0 auto;
  margin-top: 1px;
  color: var(--text-muted);
}

.remote-desktop-permissions-note,
.remote-desktop-permissions-status,
.remote-desktop-permissions-error {
  padding: 10px 14px;
  border-top: 1px solid var(--line);
}

.remote-desktop-permissions-status {
  color: var(--text);
  background: var(--surface-inset);
}

.remote-desktop-permissions-error {
  color: var(--status-danger);
}


.instance-app-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.instance-app-header {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.instance-app-heading-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
}

.instance-app-heading-actions :deep(button) {
  width: 28px;
  height: 28px;
}

.instance-app-views { display: grid; min-width: 0; gap: 8px; }
.instance-app-view-tabs { display: inline-flex; flex: 0 1 auto; flex-wrap: nowrap; align-items: center; width: fit-content; max-width: 100%; height: 32px; min-height: 32px; margin: 0; padding: 2px; overflow-x: auto; border: 1px solid var(--line); border-radius: 7px; background: var(--surface-inset); scrollbar-width: none; }
.instance-app-view-tabs::-webkit-scrollbar { display: none; }
.instance-app-view-tabs :deep(button) { flex: 0 0 auto; min-width: 0; height: 26px; min-height: 26px; padding: 0 10px; border: 0; border-radius: 5px; background: transparent; color: var(--text-muted); font-size: 12px; font-weight: 500; white-space: nowrap; box-shadow: none; }
.instance-app-view-tabs :deep(button:not([data-state="active"]):hover) { background: var(--surface-hover); color: var(--text-strong); }
.instance-app-view-tabs :deep(button[data-state="active"]) { background: var(--surface-active); color: var(--text-strong); box-shadow: none; }
.instance-app-task-count { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; margin-left: 5px; padding: 0 4px; border-radius: 4px; background: var(--surface-raised); color: var(--text); font-size: 11px; font-weight: 400; font-variant-numeric: tabular-nums; }
.instance-app-view-content { margin-top: 0; }
.instance-app-view-content[hidden] { display: none; }
.instance-app-environment-content { padding: 0; }
.instance-app-task-summary { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-block: 1px solid var(--line); background: var(--surface-inset); color: var(--text); font-size: 12px; }
.instance-app-task-summary > svg { flex-shrink: 0; color: var(--brand-accent-muted); }
.instance-app-task-summary-copy { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.instance-app-task-summary button { flex-shrink: 0; font-size: 12px; font-weight: 400; }

.instance-app-toolbar {
  display: flex;
  min-height: 36px;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--line);
  padding: 6px 10px;
}

.instance-app-toolbar > small {
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
}

.instance-app-filters {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 3px;
}

.instance-app-filters :deep(button) {
  height: 27px;
  gap: 6px;
  padding-inline: 9px;
}

.instance-app-filters :deep(button span) {
  color: var(--text-muted);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.instance-app-list {
  display: grid;
  gap: 8px;
}

.instance-directory-list {
  gap: 0;
}

.instance-directory-list .instance-app-row {
  min-height: 68px;
  padding: 10px 12px;
}

.instance-directory-list .instance-app-row + .instance-app-row {
  border-top: 1px solid var(--line);
}

.instance-app-row > div {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.instance-managed-app-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
  justify-content: normal;
  background: transparent;
}

.instance-app-copy {
  display: grid;
  flex: 1 1 auto;
  min-width: 0;
  gap: 3px;
}

.instance-app-copy > strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.instance-app-main,
.instance-app-identity {
  display: flex !important;
  min-width: 0;
  align-items: flex-start;
}

.instance-app-main {
  justify-content: space-between;
  gap: 16px;
}

.instance-app-identity {
  flex: 1 1 auto;
  gap: 10px;
}

.instance-app-icon {
  display: grid;
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-inset);
  color: var(--brand-accent-muted);
}

.instance-app-controls {
  display: flex !important;
  flex: 0 0 auto;
  align-items: center;
  gap: 7px !important;
}

.instance-app-action-reason {
  color: var(--text-muted);
}

.instance-app-update-check {
  color: var(--text-muted);
}

.instance-app-update-check.is-available {
  color: var(--status-success);
  font-weight: 600;
}

.instance-app-action-danger {
  color: var(--status-danger, #dc2626);
}

.instance-app-version { display: grid; gap: 6px; color: var(--text-muted); font-size: 12px; }
.instance-app-confirmation-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-inset);
  padding: 10px;
}

.instance-app-confirmation-summary span {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.instance-app-confirmation-summary small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.instance-app-confirmation-summary strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.instance-app-confirmation-sources { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; color: var(--text); font-size: 12px; }
.instance-app-confirmation-sources > div { display: grid; gap: 4px; }
.instance-app-confirmation-sources > div > span:first-child { color: var(--text-muted); }
.instance-app-confirmation-sources button { font-size: 12px; font-weight: 400; }
.instance-app-confirmation-error { margin: 0; color: var(--status-danger); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }

.instance-app-row code,
.instance-app-issues code {
  overflow-wrap: anywhere;
  color: var(--text-muted);
  font-size: 12px;
}

.instance-app-issues {
  border-top: 1px solid var(--line);
  background: var(--surface-inset);
  padding: 10px 12px;
  color: var(--text);
  font-size: 12px;
}

.instance-app-issues p {
  margin: 5px 0 0;
}

.instance-settings-empty {
  display: grid;
  grid-area: content;
  align-content: start;
  gap: 6px;
  color: var(--text-muted);
  font-size: 13px;
  padding: 18px 16px;
}

.instance-settings-empty-title {
  color: var(--text-strong);
  font-size: 15px;
  font-weight: 600;
}

.instance-settings-state {
  display: flex;
  min-height: 112px;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--text-muted);
  font-size: 12px;
  padding: 18px;
  text-align: center;
}

.instance-settings-state-error {
  color: var(--status-danger);
}

.instance-settings-app-missing {
  flex-direction: column;
}

.instance-settings-app-missing p {
  margin: 0;
}

.instance-settings-empty-state {
  align-content: center;
  display: grid;
  gap: 7px;
  justify-items: center;
}

.instance-app-directory,
.instance-git-directory {
  display: grid;
}

.instance-git-assignment-create {
  align-items: center;
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr) auto;
  border-bottom: 1px solid var(--line);
  padding: 10px 12px;
}

.instance-git-match-preview {
  align-items: center;
  background: var(--surface-inset);
  border-bottom: 1px solid var(--line);
  color: var(--text-muted);
  display: grid;
  font-size: 12px;
  gap: 8px;
  grid-template-columns: auto minmax(0, 1fr) auto;
  padding: 10px 12px;
}

.instance-git-match-preview[data-status="unique"] {
  color: var(--text);
}

.instance-git-assignment-row > div:first-child {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.instance-git-assignment-row {
  align-items: center;
}

.instance-directory-identity {
  display: flex !important;
  min-width: 0;
  align-items: flex-start;
  gap: 10px !important;
}

.instance-directory-identity > div {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.instance-directory-identity strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.instance-custom-app-row {
  align-items: center;
}

.instance-git-assignment-row small {
  color: var(--text-muted);
  font-size: 12px;
}

.instance-git-assignment-actions {
  align-items: center;
  display: flex;
  gap: 8px;
}

@media (max-width: 680px) {
  .instance-app-header { align-items: flex-start; }
  .remote-desktop-component-main,
  .remote-desktop-component-note,
  .remote-desktop-component-enable,
  .remote-desktop-permission-row {
    flex-wrap: wrap;
  }
  .remote-desktop-component-main > .instance-app-icon,
  .remote-desktop-component-copy,
  .remote-desktop-component-enable > div,
  .remote-desktop-permission-copy {
    flex-basis: 100%;
  }
  .remote-desktop-install-guide p {
    flex-basis: 100%;
  }
  .instance-settings-grid {
    grid-template-columns: 1fr;
  }

  .instance-settings-tabs:not(.instance-settings-tabs-unavailable) {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto auto minmax(0, 1fr);
    grid-template-areas:
      "nav"
      "heading"
      "content";
  }

  .instance-settings-sidebar {
    grid-template-rows: auto auto;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }

  .instance-settings-identity {
    gap: 2px 10px;
    padding: 12px 48px 10px 14px;
    border-bottom: 0;
  }

  .instance-settings-nav-scroll {
    height: auto;
  }

  .settings-nav {
    flex-direction: row;
    align-items: center;
    gap: 4px;
    width: max-content;
    min-width: 100%;
    padding: 2px 14px 12px;
  }

  .settings-nav-group {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .settings-nav-group + .settings-nav-group {
    margin-left: 6px;
    padding-left: 6px;
    border-left: 1px solid var(--line);
  }

  .settings-nav-label {
    display: none;
  }

  .settings-nav-group :deep(button) {
    width: auto;
    white-space: nowrap;
  }

  .instance-settings-heading {
    min-height: 44px;
    padding: 10px 14px 0;
    border-bottom: 0;
  }

  .instance-settings-content-description {
    margin: 8px 14px 0;
  }

  .instance-settings-section {
    padding: 12px 14px 18px;
  }

  .instance-settings-name-control,
  .instance-settings-select-control {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .instance-settings-grid div:nth-child(even) {
    border-left: 0;
  }

  .instance-settings-grid div:nth-child(n + 2) {
    border-top: 1px solid var(--line);
  }

  .instance-managed-app-row {
    padding: 10px;
  }

  .instance-app-toolbar,
  .instance-app-main {
    align-items: stretch;
    flex-direction: column;
  }

  .instance-app-controls {
    width: 100%;
    max-width: none;
    align-items: flex-start;
    justify-items: start;
  }

  .instance-app-confirmation-summary {
    grid-template-columns: 1fr;
  }

  .instance-git-assignment-create {
    align-items: stretch;
    grid-template-columns: 1fr;
  }
}
</style>
