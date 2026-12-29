import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("instance settings is one top-level dialog with three independent entry points", () => {
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
  const list = read("src/apps/control-plane/instance-list/InstanceList.vue");
  const detail = read("src/apps/control-plane/instance-detail/InstanceDetail.vue");
  const settings = read("src/apps/control-plane/settings/SettingsModal.vue");
  const nodeDetail = read("src/apps/control-plane/settings/NodeDetailPanel.vue");

  assert.match(workbench, /<InstanceSettingsDialog/);
  assert.match(workbench, /v-model:open="instanceSettingsOpen"/);
  assert.match(workbench, /@open-instance-settings="openInstanceSettings"/);
  assert.match(list, /\$emit\('openSettings', instance\.id\)/);
  assert.match(detail, /\$emit\('openSettings', instance\.id\)/);
  assert.match(settings, /openInstanceSettings: \[instanceId: string, section\?: InstanceSettingsTab\]/);
  assert.match(nodeDetail, /actions\.openInstanceSettings\(instance\.id\)/);
});

test("the instance App menu opens settings directly on app management", () => {
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
  const detail = read("src/apps/control-plane/instance-detail/InstanceDetail.vue");
  const preview = read("src/apps/control-plane/instance-detail/SessionPreview.vue");
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");

  assert.match(preview, /t\("sessions\.tabs\.manageApps"\)/);
  assert.match(preview, /\$emit\('openSettings', instance\.id, 'apps'\)/);
  assert.match(detail, /\$emit\('openSettings', instanceId, section\)/);
  assert.match(workbench, /:initial-section="instanceSettingsSection"/);
  assert.match(workbench, /function openInstanceSettings\(instanceId: string, section: InstanceSettingsTab = "general"\)/);
  assert.match(dialog, /section\.value = props\.initialSection \|\| "general"/);
});

test("instance refreshes do not reset the selected settings tab", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");

  assert.match(dialog, /\[\(\) => props\.open, \(\) => props\.instance\?\.id, \(\) => props\.initialSection\]/);
  assert.match(dialog, /\[\(\) => props\.open, \(\) => props\.instance\?\.id, \(\) => section\.value, instanceAppManagementReachable\]/);
  assert.match(dialog, /if \(open && instanceId && reachable && \(activeSection === "apps"/);
  assert.doesNotMatch(dialog, /\(\) => \[props\.open, props\.instance\?\.id/);
});

test("instance model controls live only in the settings dialog", () => {
  const detail = read("src/apps/control-plane/instance-detail/InstanceDetail.vue");
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.doesNotMatch(detail, /Codex model|Claude model|updateInstanceModels|detail-model-selectors/);
  assert.match(dialog, /<ModelEntitySelection v-model="modelEntityIds"/);
  assert.match(dialog, /function normalizedSelection\(value: ModelSelection\)/);
  assert.match(dialog, /return \{ modelEntityIds: instanceSelectionIds\(value\) \}/);
  assert.match(dialog, /t\("instances\.settings\.modelSelectionDescription"\)/);
  assert.doesNotMatch(dialog, /keyPreview|\.key\b|API key/);
});

test("unsaved section changes are guarded when switching sections or closing the dialog", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  const zh = read("src/i18n/locales/zh-CN/instances.ts");
  const en = read("src/i18n/locales/en-US/instances.ts");

  assert.match(dialog, /<Tabs[\s\S]*?:model-value="section"[\s\S]*?@update:model-value="handleSectionChange"/);
  assert.match(dialog, /const modelSelectionDirty = computed\(\(\) => JSON\.stringify\(normalizedSelection\(modelSelection\.value\)\) !== JSON\.stringify\(normalizedSelection\(props\.instance\?\.modelSelection \|\| \{\}\)\)\)/);
  for (const draft of ["generalChanged", "aiChanged", "codexChanged", "modelSelectionDirty", "browserProfilesDirty", "installEnvironmentDirty", "thMiniAppsDirty"]) {
    assert.match(dialog, new RegExp(`currentSectionDirty[\\s\\S]*?${draft}`));
  }
  assert.match(dialog, /v-model:dirty="browserProfilesDirty"/);
  assert.match(dialog, /v-model:dirty="installEnvironmentDirty"/);
  assert.match(dialog, /v-model:dirty="thMiniAppsDirty"/);
  assert.match(dialog, /function requestSectionChange\(nextSection: InstanceSettingsSection\) \{[\s\S]*?if \(currentSectionDirty\.value\) \{[\s\S]*?pendingLeave\.value = \{ type: "section", section: nextSection \};[\s\S]*?\n\}/);
  assert.match(dialog, /function handleSectionChange\(value: string \| number\) \{[\s\S]*?requestSectionChange\(value as InstanceSettingsSection\);[\s\S]*?\n\}/);
  assert.match(dialog, /function handleOpenChange\(open: boolean\) \{[\s\S]*?if \(currentSectionDirty\.value\) \{[\s\S]*?pendingLeave\.value = \{ type: "close" \};[\s\S]*?\n\}/);
  assert.match(dialog, /function discardChangesAndLeave\(\) \{[\s\S]*?pendingLeave\.value = undefined;[\s\S]*?hydrateDrafts\(\);[\s\S]*?case "section":[\s\S]*?section\.value = leave\.section;[\s\S]*?case "close":[\s\S]*?closeDialog\(\);[\s\S]*?\n\}/);
  assert.match(dialog, /<AlertDialog :open="Boolean\(pendingLeave\)"[\s\S]*?instances\.settings\.unsavedChangesTitle[\s\S]*?instances\.settings\.unsavedChangesDescription[\s\S]*?instances\.settings\.continueEditing[\s\S]*?instances\.settings\.discardChanges/);
  for (const locale of [zh, en]) {
    assert.match(locale, /unsavedChangesTitle:/);
    assert.match(locale, /unsavedChangesDescription:/);
    assert.match(locale, /continueEditing:/);
    assert.match(locale, /discardChanges:/);
  }
});

test("every settings section exit and dialog-closing action uses the unsaved guard", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");

  assert.match(dialog, /@click="requestSectionChange\('apps'\)"/);
  assert.match(dialog, /@open-apps="requestSectionChange\('apps'\)"/);
  assert.match(dialog, /function openRemoteDesktopAppManagement\(\) \{[\s\S]*?requestSectionChange\("apps"\);[\s\S]*?\n\}/);
  assert.match(dialog, /@open-app="requestOpenThMiniApp\(\$event\)"/);
  assert.match(dialog, /@open-model-settings="requestOpenModelSettings"/);
  assert.match(dialog, /function requestOpenThMiniApp\(appId: string\) \{[\s\S]*?pendingLeave\.value = \{ type: "open-th-mini-app", instanceId: props\.instance\.id, appId \};[\s\S]*?emit\("open-th-mini-app", props\.instance\.id, appId\);[\s\S]*?\n\}/);
  assert.match(dialog, /function requestOpenModelSettings\(\) \{[\s\S]*?pendingLeave\.value = \{ type: "open-model-settings" \};[\s\S]*?emit\("open-model-settings"\);[\s\S]*?\n\}/);
  assert.match(dialog, /case "open-th-mini-app":[\s\S]*?closeDialog\(\);[\s\S]*?emit\("open-th-mini-app", leave\.instanceId, leave\.appId\);[\s\S]*?case "open-model-settings":[\s\S]*?closeDialog\(\);[\s\S]*?emit\("open-model-settings"\);/);
  assert.doesNotMatch(dialog, /section = 'apps'/);
  assert.doesNotMatch(dialog, /@open-th-mini-app="emit\(/);
  assert.doesNotMatch(dialog, /@open-model-settings="emit\(/);
});

test("instance name switches between instances without leaving the settings dialog", () => {
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");

  assert.match(workbench, /:instances="sortedInstances"/);
  assert.match(workbench, /@select-instance="switchInstanceSettings"/);
  assert.match(dialog, /instances: InstanceBoardItem\[\]/);
  assert.match(dialog, /"select-instance": \[instanceId: string\]/);
  assert.match(dialog, /class="instance-settings-identity-switcher"/);
  assert.match(dialog, /function requestInstanceSwitch\(instanceId: string\) \{[\s\S]*?pendingLeave\.value = \{ type: "switch-instance", instanceId \};[\s\S]*?emit\("select-instance", instanceId\);[\s\S]*?\n\}/);
  assert.match(dialog, /case "switch-instance":[\s\S]*?emit\("select-instance", leave\.instanceId\);[\s\S]*?break;/);
  assert.match(dialog, /class="control-plane-instance-menu-copy"[\s\S]*?switchableInstanceName\(candidate\)/);
});

test("instance settings exposes general, models, remote desktop, and apps without the inventory panel", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  for (const section of ["general", "models", "subscriptions", "remote-desktop", "apps"]) assert.match(dialog, new RegExp(`value=\\"${section}\\"`));
  assert.doesNotMatch(dialog, /customLaunchers|appInventory|inventoryState|inventoryBadgeVariant/);
  assert.match(dialog, /:aria-label="t\('instances\.settings\.sections'\)"/);
  assert.match(dialog, /DialogContent/);
  assert.match(dialog, /ScrollArea/);
  assert.match(dialog, /t\("instances\.settings\.sessionPermissions"\)/);
  assert.match(dialog, /defaultCodexPermissionMode/);
  assert.match(dialog, /t\("instances\.settings\.sessionPermissionsDescription"\)/);
  assert.match(dialog, /t\("instances\.settings\.aiSessionHistoryLimit"\)/);
  assert.match(dialog, /aiSessionHistoryLimit:\s*Number\(aiSessionHistoryLimit\.value\)/);
});

test("remote desktop settings own component enablement and macOS permission requests", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  const api = read("src/api/remoteDesktop.ts");
  const zh = read("src/i18n/locales/zh-CN/instances.ts");
  const en = read("src/i18n/locales/en-US/instances.ts");

  assert.match(dialog, /<TabsContent value="remote-desktop"/);
  assert.match(dialog, /t\("instances\.settings\.remoteDesktopPage\.openApps"\)/);
  assert.match(dialog, /requestSectionChange\("apps"\)/);
  assert.match(dialog, /remoteDesktopMac = computed\(\(\) => props\.appManagement\?\.capabilities\.platform === "darwin"\)/);
  assert.match(dialog, /requestRemoteDesktopPermission\('screen-capture'\)/);
  assert.match(dialog, /requestRemoteDesktopPermission\('input'\)/);
  assert.match(dialog, /role="status"/);
  assert.match(dialog, /role="alert"/);
  assert.doesNotMatch(dialog, /\.remote-desktop-component-enable,\s*\.remote-desktop-permission-row\s*\{\s*border-top/);
  assert.match(dialog, /\.remote-desktop-permission-row \+ \.remote-desktop-permission-row \{\s*border-top: 1px solid var\(--line\);\s*\}/);
  assert.doesNotMatch(dialog, /setInterval|setTimeout\([^)]*refreshRemoteDesktopPermissions/);
  assert.match(api, /remote-desktop\/permissions\/request/);
  for (const locale of [zh, en]) {
    assert.match(locale, /remoteDesktopPage: \{/);
    assert.match(locale, /screenCaptureTitle:/);
    assert.match(locale, /inputControlTitle:/);
  }
});

test("Windows hides remote desktop settings and its app catalog entry", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");

  assert.match(dialog, /import \{ remoteDesktopCapabilities, remoteDesktopVisibleForPlatform \} from "\.\.\/remoteDesktopCapability"/);
  assert.match(dialog, /<TabsTrigger v-if="remoteDesktopVisible" value="remote-desktop"/);
  assert.match(dialog, /const visibleManagedApps = computed\(\(\) => \{[\s\S]*?app\.id !== "remote-desktop"/);
  assert.match(dialog, /count: visibleManagedApps\.value\.length/);
  assert.match(dialog, /visibleManagedApps\.value\.filter\(\(app\) => app\.canInstall\)/);
  assert.match(dialog, /visibleManagedApps\.value\.filter\(\(app\) => app\.state === "installed"\)/);
  assert.match(dialog, /const apps = visibleManagedApps\.value/);
  assert.match(dialog, /!visibleManagedApps\.length/);
});

test("instance settings sections use a grouped vertical navigation", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  const zh = read("src/i18n/locales/zh-CN/instances.ts");
  const en = read("src/i18n/locales/en-US/instances.ts");

  assert.match(dialog, /<Tabs\s+:model-value="section"\s+orientation="vertical"[\s\S]*?@update:model-value="handleSectionChange"/);
  assert.match(dialog, /<TabsList class="settings-nav" :aria-label="t\('instances\.settings\.sections'\)">/);
  assert.match(dialog, /class="settings-nav-label"/);
  assert.match(dialog, /<style scoped src="\.\.\/settings\/SettingsNavigation\.css">/);
  assert.match(dialog, /class="instance-settings-symbol"><Box /);
  assert.doesNotMatch(dialog, /instance-settings-tabs-list/);
  assert.match(dialog, /\.instance-settings-tabs \{[\s\S]*?grid-template-areas: "nav heading" "nav content"/);
  assert.match(dialog, /<div v-if="instance" class="instance-settings-sidebar">/);
  assert.match(dialog, /class="instance-settings-identity-name">\{\{ instance\.name \}\}/);
  assert.doesNotMatch(dialog.match(/<div class="instance-settings-identity">[\s\S]*?<\/div>/)?.[0] || "", /<Badge/);
  assert.match(dialog, /<DialogDescription id="instance-settings-description" class="sr-only">/);
  assert.match(dialog, /\.instance-settings-close \{[\s\S]*?position: absolute/);
  assert.match(dialog, /<h2 class="instance-settings-content-title">\{\{ activeSectionLabel \}\}<\/h2>/);
  assert.match(dialog, /const activeSectionLabel = computed/);
  for (const group of ["instance", "agent", "provisioning"]) assert.match(dialog, new RegExp(`sectionGroups\\.${group}`));
  for (const locale of [zh, en]) assert.match(locale, /sectionGroups: \{ instance: /);
});

test("AI settings save only changed built-in tool switches on supported nodes", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  const locales = ["zh-CN", "en-US"].map((locale) => read(`src/i18n/locales/${locale}/instances.ts`));
  for (const key of ["sessionTriggerTools", "thMiniAppTools", "notificationTools", "thctlConnectionTools"]) {
    assert.ok(dialog.includes(`field: "${key}Enabled", titleKey: "instances.settings.${key}", descriptionKey: "instances.settings.${key}Description"`));
    for (const locale of locales) {
      assert.ok(locale.includes(`${key}:`));
      assert.ok(locale.includes(`${key}Description:`));
    }
  }
  assert.match(dialog, /toolDraft\[tool.field\] \?\? instance.config\[tool.field\] \?\? true/);
  assert.match(dialog, /supportsNodeBuiltInAgentToolSettings\(providerNodeCapabilities.value\)/);
  assert.match(dialog, /if \(!props.instance \|\| !toolSettingsSupported.value\) return changes/);
  assert.match(dialog, /Object.keys\(toolChanges.value\).length > 0/);
  assert.match(dialog, /\.\.\.toolChanges.value,/);
});

test("OpenCode has a separate capability-gated tool update preference", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(dialog, /<TabsTrigger value="opencode"><AiAgentIcon agent="opencode"/);
  assert.match(dialog, /<TabsContent value="opencode"[\s\S]*?<Checkbox :model-value="openCodeBriefToolUpdates"/);
  assert.match(dialog, /supportsNodeOpenCodeBriefToolUpdates\(providerNodeCapabilities.value\)/);
  assert.match(dialog, /case "opencode": return openCodeChanged.value/);
  assert.match(dialog, /config: \{ openCodeBriefToolUpdates: openCodeBriefToolUpdates.value \}/);
  assert.match(read("src/i18n/locales/zh-CN/instances.ts"), /openCodeBriefToolUpdates: "输出简短说明"/);
});

test("instance settings exposes managed Codex behavior and multi-agent defaults", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(dialog, /<TabsTrigger value="codex"><AiAgentIcon agent="codex" :size="14" \/>/);
  for (const setting of ["codexVerbosity", "codexPersonality", "codexMultiAgentEnabled", "codexMultiAgentMaxThreads", "codexSubagentModel", "codexSubagentReasoning"]) {
    assert.match(dialog, new RegExp(setting));
  }
  assert.match(dialog, /supportsNodeCodexManagedSettings/);
  assert.match(dialog, /supportsControlledInstanceCodexManagedSettings/);
  assert.match(dialog, /codexSettings: currentCodexSettings\(\)/);
});

test("instance settings configures the ordinary file upload limit through node capability gating", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(dialog, /aiSessionFileAttachmentLimit/);
  assert.match(dialog, /aiSessionMaxFileAttachmentKiB/);
  assert.match(dialog, /aiSessionMaxFileAttachmentBytes: Number\(aiSessionMaxFileAttachmentKiB\.value\) \* 1024/);
  assert.match(dialog, /supportsNodeAiSessionFileAttachmentLimit\(nodeCapabilities\)[\s\S]*supportsAiSessionFileSizeLimitSettings\(props\.instance\?\.capabilities\)/);
  assert.match(dialog, /AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES \/ 1024/);
});

test("instance settings edits the instance name through the general settings update", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");

  assert.match(dialog, /<strong>\{\{ t\("instances\.settings\.instanceName"\) \}\}<\/strong>/);
  assert.match(dialog, /<ControlPlaneInput v-model="instanceName"/);
  assert.match(dialog, /if \(instanceName\.value\.trim\(\) !== props\.instance\.name\) input\.name = instanceName\.value\.trim\(\)/);
  assert.match(dialog, /v-if="primaryFolderSupported"[\s\S]*?v-model="primaryFolderValue"/);
  assert.match(dialog, /if \(primaryFolderChanged\.value\) input\.primaryFolderId = primaryFolderDraft\.value/);
  assert.match(dialog, /instanceName\.value\.trim\(\) !== props\.instance\.name/);
});

test("instance settings keeps a stable height within the viewport", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(dialog, /height: 680px;/);
  assert.match(dialog, /max-height: calc\(100vh - 36px\);/);
  assert.match(dialog, /\.instance-settings-scroll\s*\{[^}]*height: 100%;/s);
});

test("instance settings details cover the instance header diagnostics", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  const zh = read("src/i18n/locales/zh-CN/instances.ts");
  const en = read("src/i18n/locales/en-US/instances.ts");

  assert.match(dialog, /instanceFolderAccess\(instance\) === 'mapped' && instance\.runtime\?\.type === 'docker' \? 'instances\.create\.localFolder' : 'instances\.settings\.source'/);
  assert.match(dialog, /instanceSourceLabel\(props\.instance, t\)/);
  assert.match(dialog, /instanceSourceLocation\(props\.instance, t\)/);
  assert.match(dialog, /instanceImageReference/);
  assert.match(dialog, /instanceRuntimeDetail/);
  assert.match(dialog, /t\("instances\.settings\.protocolStatus"\)/);
  assert.match(dialog, /instance\.protocolCompatible \? t\("instances\.settings\.protocolOk"\) : t\("instances\.settings\.protocolMismatch"\)/);
  assert.match(dialog, /t\("instances\.settings\.buildId"\)/);
  assert.match(dialog, /t\("instances\.settings\.gitCommit"\)/);
  assert.match(dialog, /t\("instances\.settings\.imageReference"\)/);
  assert.match(dialog, /t\("instances\.settings\.builtAt"\)/);
  for (const locale of [zh, en]) {
    for (const key of ["source", "primaryFolder", "primaryFolderDescription", "noPrimaryFolder", "protocolStatus", "protocolOk", "protocolMismatch", "buildId", "gitCommit", "imageReference", "builtAt"]) {
      assert.match(locale, new RegExp(`\\b${key}:`));
    }
  }
});
