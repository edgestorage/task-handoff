<template>
  <ScrollArea class="basic-settings-scroll settings-page-scroll">
    <div class="basic-settings-page settings-content-page">
      <section v-if="section === 'basic'" class="settings-group" aria-labelledby="preferences-heading">
        <header class="group-heading">
          <h3 id="preferences-heading">{{ t("settings.appearance.preferences") }}</h3>
          <p>{{ t("settings.appearance.preferencesDescription") }}</p>
        </header>
        <div class="group-surface">
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("common.language.label") }}</strong><p>{{ t("settings.appearance.languageDescription") }}</p></div>
            <div class="language-select row-control">
              <ControlPlaneSelect :model-value="preference" @update:model-value="updateLocalePreference">
                <ControlPlaneSelectItem value="system">{{ t("common.language.system") }}</ControlPlaneSelectItem>
                <ControlPlaneSelectItem value="en-US">{{ t("common.language.enUS") }}</ControlPlaneSelectItem>
                <ControlPlaneSelectItem value="zh-CN">{{ t("common.language.zhCN") }}</ControlPlaneSelectItem>
              </ControlPlaneSelect>
            </div>
          </div>
          <div v-if="mainWindowStyleEditable" class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.windowStyle") }}</strong><p>{{ t("settings.appearance.windowStyleDescription") }}</p></div>
            <ToggleGroup class="segmented-choice row-control" type="single" :model-value="mainWindowStyle" :aria-label="t('settings.appearance.windowStyle')" @update:model-value="updateMainWindowStyle">
              <ToggleGroupItem value="standard" size="sm">{{ t("settings.appearance.windowStyleStandard") }}</ToggleGroupItem>
              <ToggleGroupItem value="compact" size="sm">{{ t("settings.appearance.windowStyleCompact") }}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div v-if="zoomAvailable" class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.zoom") }}</strong><p>{{ t("settings.appearance.zoomDescription") }}</p></div>
            <div class="zoom-control row-control" role="group" :aria-label="t('settings.appearance.zoom')">
              <Slider class="zoom-slider" :model-value="[zoomLevel]" :min="zoomMinLevel" :max="zoomMaxLevel" :step="zoomStep" :disabled="!zoomReady || zoomBusy" :aria-label="t('settings.appearance.zoom')" @update:model-value="previewZoomFromSlider" @value-commit="commitZoomFromSlider" />
              <Button variant="outline" size="sm" class="zoom-value" :disabled="!zoomReady || zoomBusy" :aria-label="t('settings.appearance.zoomReset')" :title="t('settings.appearance.zoomReset')" @click="resetZoom">{{ zoomPercent }}%</Button>
            </div>
          </div>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.theme") }}</strong><p>{{ t("settings.appearance.themeDescription") }}</p></div>
            <div class="theme-choice-group row-control" :aria-label="t('settings.appearance.theme')">
              <Button variant="outline" :class="{ active: themePreference === 'system' }" :aria-pressed="themePreference === 'system'" @click="emit('update:themePreference', 'system')"><Monitor :size="16" /><span>{{ t("settings.appearance.system") }}</span></Button>
              <Button variant="outline" :class="{ active: themePreference === 'light' }" :aria-pressed="themePreference === 'light'" @click="emit('update:themePreference', 'light')"><Sun :size="16" /><span>{{ t("settings.appearance.light") }}</span></Button>
              <Button variant="outline" :class="{ active: themePreference === 'dark' }" :aria-pressed="themePreference === 'dark'" @click="emit('update:themePreference', 'dark')"><Moon :size="16" /><span>{{ t("settings.appearance.dark") }}</span></Button>
            </div>
          </div>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.colorTheme") }}</strong><p>{{ t("settings.appearance.colorThemeDescription") }}</p></div>
            <div class="theme-color-choice-group row-control" role="group" :aria-label="t('settings.appearance.colorTheme')">
              <Button v-for="option in colorThemes" :key="option.id" variant="outline" size="sm" class="theme-color-choice" :class="{ active: colorTheme === option.id }" :aria-pressed="colorTheme === option.id" @click="emit('update:colorTheme', option.id)">
                <span class="theme-color-swatch" :data-color-theme="option.id" aria-hidden="true"><Check v-if="colorTheme === option.id" :size="11" :stroke-width="3" /></span>
                <span>{{ t(option.labelKey) }}</span>
              </Button>
            </div>
          </div>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.queuePlacement") }}</strong><p>{{ t("settings.appearance.queuePlacementDescription") }}</p></div>
            <ToggleGroup class="segmented-choice row-control" type="single" :model-value="queuePlacement" :aria-label="t('settings.appearance.queuePlacement')" @update:model-value="setQueuePlacement">
              <ToggleGroupItem value="detail" size="sm">{{ t("settings.appearance.queuePlacementDetail") }}</ToggleGroupItem>
              <ToggleGroupItem value="composer" size="sm">{{ t("settings.appearance.queuePlacementComposer") }}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.remoteDesktopPreview") }}</strong><p>{{ t("settings.appearance.remoteDesktopPreviewDescription") }}</p></div>
            <ToggleGroup class="segmented-choice row-control" type="single" :model-value="sessionRemoteDesktopPreviewPresentation" :aria-label="t('settings.appearance.remoteDesktopPreview')" @update:model-value="setSessionRemoteDesktopPreviewPresentation">
              <ToggleGroupItem value="floating" size="sm">{{ t("settings.appearance.remoteDesktopPreviewFloating") }}</ToggleGroupItem>
              <ToggleGroupItem value="expanded" size="sm">{{ t("settings.appearance.remoteDesktopPreviewExpanded") }}</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>
      </section>

      <section v-if="section === 'basic'" class="settings-group" aria-labelledby="markdown-display-heading">
        <header class="group-heading">
          <h3 id="markdown-display-heading">{{ t("settings.appearance.markdownDisplay") }}</h3>
        </header>
        <div class="group-surface">
          <div class="setting-row compact-row">
            <div class="setting-copy">
              <strong>{{ t("settings.appearance.inlineCodeStyle") }}</strong>
              <MarkdownContent class="inline-code-preview" :content="t('settings.appearance.inlineCodePreview')" />
            </div>
            <ToggleGroup class="segmented-choice row-control" type="single" :model-value="inlineCodeStyle" :aria-label="t('settings.appearance.inlineCodeStyle')" @update:model-value="saveInlineCodeStyle">
              <ToggleGroupItem value="background" size="sm">{{ t("settings.appearance.inlineCodeBackground") }}</ToggleGroupItem>
              <ToggleGroupItem value="highlight" size="sm">{{ t("settings.appearance.inlineCodeHighlight") }}</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>
      </section>

      <section v-else-if="section === 'public-access' || section === 'input'" class="settings-group">
        <div class="group-surface">
          <div v-if="section === 'public-access'" class="setting-row">
            <div class="setting-copy"><strong>{{ t("settings.publicAccess.title") }}</strong><p>{{ t("settings.publicAccess.description") }}</p></div>
            <div class="setting-form">
              <label>
                <span>{{ t("settings.publicAccess.field") }}</span>
                <!-- i18n-audit-allow-next-line code-token: example control-plane URL -->
                <ControlPlaneInput :model-value="publicBaseUrl" placeholder="https://control.example.com" @update:model-value="emit('update:publicBaseUrl', $event)" />
              </label>
              <div class="row-actions"><Button variant="outline" size="sm" @click="emit('detectPublicBaseUrl')">{{ t("settings.publicAccess.useCurrent") }}</Button><Button size="sm" :disabled="savingPublicBaseUrl" @click="emit('savePublicBaseUrl')">{{ t("common.actions.save") }}</Button></div>
              <p v-if="publicBaseUrlMessage" class="settings-success" role="status">{{ publicBaseUrlMessage }}</p>
            </div>
          </div>
          <div v-else class="setting-row">
            <div class="setting-copy"><strong>{{ t("settings.composer.title") }}</strong><p>{{ t("settings.composer.description") }}</p></div>
            <div class="setting-form">
              <div class="composer-fields">
                <label><span>{{ t("settings.composer.commandTrigger") }}</span><ControlPlaneInput :model-value="commandTrigger" :aria-label="t('settings.composer.commandTriggerAria')" @update:model-value="emit('update:commandTrigger', $event)" /><small v-if="commandTriggerError" class="settings-error">{{ commandTriggerError }}</small></label>
                <label><span>{{ t("settings.composer.mentionTrigger") }}</span><ControlPlaneInput :model-value="mentionTrigger" :aria-label="t('settings.composer.mentionTriggerAria')" @update:model-value="emit('update:mentionTrigger', $event)" /><small v-if="mentionTriggerError" class="settings-error">{{ mentionTriggerError }}</small></label>
              </div>
              <div class="row-actions"><Button variant="outline" size="sm" :disabled="savingTriggerSettings || triggerSettingsAtDefaults" @click="emit('resetTriggers')">{{ t("settings.composer.reset") }}</Button><Button size="sm" :disabled="savingTriggerSettings || !triggerSettingsDirty || Boolean(commandTriggerError || mentionTriggerError)" @click="emit('saveTriggers')">{{ t("common.actions.save") }}</Button></div>
              <p v-if="triggerSettingsMessage" :class="triggerSettingsMessageError ? 'settings-error' : 'settings-success'" role="status">{{ triggerSettingsMessage }}</p>
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="section === 'maintenance'" class="settings-group" aria-labelledby="maintenance-heading">
        <header class="group-heading group-heading-with-action">
          <div class="group-heading-copy">
            <h3 id="maintenance-heading">{{ t("settings.appearance.maintenance") }}</h3>
            <p>{{ t("settings.appearance.maintenanceDescription") }}</p>
          </div>
          <Button v-if="!updateCenterDisabled && (updateCenterSupported || desktopUpdatesAvailable)" variant="outline" size="sm" @click="emit('openUpdateCenter', $event)">
            <Download :size="14" aria-hidden="true" />{{ t('settings.updateCenter.open') }}
          </Button>
        </header>
        <div class="group-surface">
          <div class="setting-row">
            <div class="setting-copy"><strong>{{ desktopUpdatesAvailable ? t("settings.appearance.desktopUpdates") : t("settings.appearance.serverUpdates") }}</strong><p>{{ desktopUpdatesAvailable ? t("settings.appearance.desktopProduct") : t("settings.appearance.serverProduct") }}</p></div>
            <div v-if="desktopUpdatesAvailable" class="maintenance-control">
              <div class="update-toolbar"><code>{{ desktopUpdateSummary }}</code><div class="update-channel-select"><ControlPlaneSelect :model-value="desktopUpdateState?.channel || 'stable'" :disabled="desktopUpdateBusy" @update:model-value="emit('update:desktopUpdateChannel', $event)"><ControlPlaneSelectItem value="stable">{{ t("settings.appearance.stable") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="beta">{{ t("settings.appearance.beta") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="alpha">{{ t("settings.appearance.alpha") }}</ControlPlaneSelectItem></ControlPlaneSelect></div></div>
              <div v-if="desktopUpdateReason" class="inline-notice" role="status"><AlertTriangle :size="15" aria-hidden="true" /><span>{{ desktopUpdateReason }}</span></div>
              <small v-if="desktopUpdateState?.error" class="settings-error">{{ desktopUpdateState.error.message }}</small>
              <div class="row-actions"><Button v-if="desktopUpdateState?.capabilities.check" variant="outline" size="sm" :disabled="desktopUpdateCheckDisabled" @click="emit('checkDesktopUpdate')"><RefreshCw :size="14" /><span>{{ desktopUpdateState?.phase === 'checking' ? t("settings.appearance.checking") : t("settings.appearance.check") }}</span></Button><Button v-if="desktopUpdateState?.phase === 'available' && desktopUpdateState.capabilities.download" size="sm" @click="emit('downloadDesktopUpdate')"><Download :size="14" /><span>{{ t("settings.appearance.download") }}</span></Button><Button v-if="desktopUpdateState?.phase === 'downloaded' && desktopUpdateState.capabilities.install" size="sm" @click="emit('installDesktopUpdate')"><RotateCw :size="14" /><span>{{ t("settings.appearance.restartInstall") }}</span></Button><Button v-if="showDesktopReleaseButton" variant="outline" size="sm" @click="emit('openDesktopRelease')"><ExternalLink :size="14" /><span>{{ t("settings.appearance.openRelease") }}</span></Button></div>
              <div v-if="desktopUpdateState?.phase === 'downloading'" class="desktop-update-progress" role="progressbar" :aria-valuenow="desktopUpdatePercent" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: `${desktopUpdatePercent}%` }"></span><code>{{ desktopUpdatePercent }}%</code></div><p v-if="desktopUpdateState?.releaseName" class="setting-note">{{ desktopUpdateState.releaseName }}</p>
            </div>
            <div v-else class="maintenance-control">
              <div class="update-toolbar">
                <code v-if="serverUpdateCheck?.reason && !serverUpdateCheck.updateAvailable">{{ serverUpdateCheck.reason }}</code><code v-else-if="serverUpdateCheck">{{ serverUpdateCheck.currentVersion || serverCurrentVersion || t("settings.appearance.unknown") }} → {{ serverUpdateCheck.availableVersion }} · {{ serverUpdateCheck.updateAvailable ? t("settings.appearance.updateAvailable") : t("settings.appearance.upToDate") }}</code><code v-else>{{ serverUpdatesAvailable ? t("settings.appearance.currentNotChecked", { version: serverCurrentVersion || t("settings.appearance.unknown") }) : serverUnavailableReason }}</code>
                <div class="update-channel-select"><ControlPlaneSelect :model-value="serverUpdateChannel" :disabled="!serverUpdatesAvailable" @update:model-value="emit('update:serverUpdateChannel', $event)"><ControlPlaneSelectItem value="stable">{{ t("settings.appearance.stable") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="beta">{{ t("settings.appearance.beta") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="alpha">{{ t("settings.appearance.alpha") }}</ControlPlaneSelectItem></ControlPlaneSelect></div>
              </div>
              <div class="row-actions"><Button variant="outline" size="sm" :disabled="!serverUpdatesAvailable || checkingServerUpdate" @click="emit('checkServerUpdate')"><RefreshCw :size="14" /><span>{{ checkingServerUpdate ? t("settings.appearance.checking") : t("settings.appearance.check") }}</span></Button><Button size="sm" :disabled="!serverUpdateCheck?.supported || !serverUpdateCheck.updateAvailable || !serverUpdateCheck.preflightToken || applyingServerUpdate" @click="emit('applyServerUpdate')"><Download :size="14" /><span>{{ applyingServerUpdate ? t("settings.appearance.queuing") : t("settings.appearance.update") }}</span></Button></div>
              <p v-if="serverUpdateCheck" class="setting-note">{{ t("settings.nodeDetail.serverUpdateImpact", { restarting: serverUpdateCheck.impact.restartInstanceCount, active: serverUpdateCheck.impact.activeInstanceCount, stopped: serverUpdateCheck.impact.stoppedInstanceCount }) }}</p>
              <div v-if="serverUpdateJob" class="server-update-job"><span>{{ t("settings.appearance.latestJob") }}</span><code>{{ serverUpdateJob.fromVersion || t("settings.appearance.unknown") }} → {{ serverUpdateJob.toVersion }}</code><Badge :variant="serverUpdateJob.status === 'succeeded' ? 'default' : 'secondary'">{{ translateStatus(updateJobStatusKeys, serverUpdateJob.status, t) }}</Badge></div>
              <p v-if="serverUpdateJob?.error" class="setting-note settings-error">{{ serverUpdateJob.error.message }}</p>
            </div>
          </div>
          <div v-if="desktopUpdatesAvailable" class="setting-row diagnostic-row">
            <div class="setting-copy"><strong>{{ t("settings.appearance.silentDownload") }}</strong><p>{{ t("settings.appearance.silentDownloadDescription") }}</p></div>
            <div class="diagnostic-control">
              <label class="diagnostic-toggle"><Checkbox :model-value="desktopSilentDownloadEnabled" :disabled="!desktopUpdateState?.capabilities.download" @update:model-value="emit('update:desktopSilentDownload', $event === true)" /><span>{{ desktopSilentDownloadEnabled ? t("common.status.enabled") : t("common.status.disabled") }}</span></label>
            </div>
          </div>
          <div class="setting-row diagnostic-row">
            <div class="setting-copy"><strong>{{ t("settings.diagnosticLogs.title") }}</strong><p>{{ t("settings.diagnosticLogs.description") }}</p></div>
            <div class="diagnostic-control">
              <label class="diagnostic-toggle"><Checkbox :model-value="diagnosticLogs" :disabled="savingDiagnosticLogs" @update:model-value="emit('update:diagnosticLogs', $event === true)" /><span>{{ diagnosticLogs ? t("settings.diagnosticLogs.enabled") : t("settings.diagnosticLogs.disabled") }}</span></label>
              <div class="privacy-note"><AlertTriangle :size="15" aria-hidden="true" /><span>{{ t("settings.diagnosticLogs.sensitive") }}</span></div>
              <div class="row-actions"><Button variant="outline" size="sm" :disabled="exportingDiagnosticLogs" @click="emit('exportDiagnosticLogs')"><Archive :size="14" /><span>{{ exportingDiagnosticLogs ? t("settings.diagnosticLogs.exporting") : t("settings.diagnosticLogs.export") }}</span></Button></div>
            </div>
          </div>
        </div>
      </section>
    </div>
  </ScrollArea>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Archive, Check, Download, ExternalLink, Monitor, Moon, RefreshCw, RotateCw, Sun } from "@lucide/vue";
import type { UpdateChannel, UpdateCheckResult, UpdateJob } from "../../../api/types";
import { Badge } from "../../../components/ui/badge";
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import { COLOR_THEME_IDS, saveInlineCodeStyle, useInlineCodeStyle, type ColorTheme, type ThemePreference } from "../../../utils/theme";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Slider } from "../../../components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { useControlPlaneLocale, type LocalePreference } from "../../../i18n/index.ts";
import { useAiSessionQueuePlacement } from "../useAiSessionQueuePlacement";
import { useSessionRemoteDesktopPreviewPresentation } from "../instance-detail/sessionRemoteDesktopPreviewPresentation.ts";
import { type MainWindowStyle, useWorkbenchLayoutPreferences } from "../useWorkbenchLayoutPreferences";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import type { DesktopUpdateState } from "./useDesktopUpdates";
import type { PreferenceSection } from "./settingsSections";
import { useControlPlaneZoom } from "./useControlPlaneZoom";
import { translateStatus, updateJobStatusKeys } from "../../../i18n/status.ts";

const props = defineProps<{ section: PreferenceSection; mainWindowStyleEditable?: boolean; updateCenterSupported?: boolean; updateCenterDisabled?: boolean; publicBaseUrl: string; publicBaseUrlMessage?: string; mentionTrigger: string; commandTrigger: string; commandTriggerError?: string; mentionTriggerError?: string; savingTriggerSettings?: boolean; triggerSettingsAtDefaults: boolean; triggerSettingsDirty: boolean; triggerSettingsMessage?: string; triggerSettingsMessageError?: boolean; savingPublicBaseUrl?: boolean; serverUpdatesAvailable: boolean; serverUnavailableReason: string; serverCurrentVersion?: string; serverUpdateChannel: UpdateChannel; serverUpdateCheck?: UpdateCheckResult; serverUpdateJob?: UpdateJob; checkingServerUpdate: boolean; applyingServerUpdate: boolean; desktopUpdatesAvailable: boolean; desktopUpdateState?: DesktopUpdateState; themePreference: ThemePreference; colorTheme: ColorTheme; diagnosticLogs: boolean; savingDiagnosticLogs: boolean; exportingDiagnosticLogs: boolean }>();
const { t } = useI18n();
const { preference, setPreference } = useControlPlaneLocale();
const inlineCodeStyle = useInlineCodeStyle();
const { mainWindowStyle, setMainWindowStyle } = useWorkbenchLayoutPreferences();
const { queuePlacement, setQueuePlacement } = useAiSessionQueuePlacement();
const { presentation: sessionRemoteDesktopPreviewPresentation, setSessionRemoteDesktopPreviewPresentation } = useSessionRemoteDesktopPreviewPresentation();
const { available: zoomAvailable, busy: zoomBusy, ready: zoomReady, percent: zoomPercent, level: zoomLevel, minLevel: zoomMinLevel, maxLevel: zoomMaxLevel, step: zoomStep, previewZoom, commitZoom, resetZoom } = useControlPlaneZoom();
function previewZoomFromSlider(value: number[] | undefined) { const level = value?.[0]; if (typeof level === "number") previewZoom(level); }
function commitZoomFromSlider(value: number[]) { const level = value[0]; if (typeof level === "number") void commitZoom(level); }
const colorThemes = COLOR_THEME_IDS.map((id) => ({ id, labelKey: `settings.appearance.colorThemes.${id}` }));
function updateLocalePreference(value: string) { if (value === "system" || value === "en-US" || value === "zh-CN") setPreference(value satisfies LocalePreference); }
function updateMainWindowStyle(value: string) { if (value === "standard" || value === "compact") setMainWindowStyle(value satisfies MainWindowStyle); }
const emit = defineEmits<{ openUpdateCenter: [event: Event]; detectPublicBaseUrl: []; checkServerUpdate: []; applyServerUpdate: []; checkDesktopUpdate: []; downloadDesktopUpdate: []; installDesktopUpdate: []; openDesktopRelease: []; savePublicBaseUrl: []; resetTriggers: []; saveTriggers: []; "update:commandTrigger": [value: string]; "update:mentionTrigger": [value: string]; "update:publicBaseUrl": [value: string]; "update:serverUpdateChannel": [value: string]; "update:desktopUpdateChannel": [value: string]; "update:desktopSilentDownload": [enabled: boolean]; "update:themePreference": [theme: ThemePreference]; "update:colorTheme": [theme: ColorTheme]; "update:diagnosticLogs": [enabled: boolean]; exportDiagnosticLogs: [] }>();
const desktopUpdateBusy = computed(() => ["checking", "downloading", "installing"].includes(props.desktopUpdateState?.phase || ""));
const desktopUpdateCheckDisabled = computed(() => !props.desktopUpdateState?.capabilities.check || desktopUpdateBusy.value || props.desktopUpdateState?.phase === "downloaded");
const desktopUpdatePercent = computed(() => Math.max(0, Math.min(100, Math.round(props.desktopUpdateState?.progress?.percent || 0))));
const desktopSilentDownloadEnabled = computed(() => props.desktopUpdateState?.silentDownload !== false);
const desktopUpdateReasonCodes = new Set(["development-build", "windows-signing-required", "appimage-required", "unsupported-platform"]);
const desktopUpdateReason = computed(() => {
  const reasonCode = props.desktopUpdateState?.capabilities.reasonCode;
  if (!reasonCode || !desktopUpdateReasonCodes.has(reasonCode)) {
    return props.desktopUpdateState?.capabilities.reason || reasonCode ? t("settings.appearance.updateUnavailable") : "";
  }
  return t(`settings.appearance.updateReason.${reasonCode}`);
});
const showDesktopReleaseButton = computed(() => Boolean(props.desktopUpdateState && (!props.desktopUpdateState.capabilities.check || (props.desktopUpdateState.phase === "available" && !props.desktopUpdateState.capabilities.download) || props.desktopUpdateState.phase === "error")));
const desktopUpdateSummary = computed(() => { const state = props.desktopUpdateState; if (!state) return t("settings.appearance.loadingUpdateState"); if (state.phase === "available") return `${state.currentVersion} → ${state.availableVersion || t("settings.appearance.unknown")} · ${t("settings.appearance.updateAvailable")}`; if (state.phase === "downloaded") return t("settings.appearance.downloadedRestart", { version: state.availableVersion || t("settings.appearance.update") }); if (state.phase === "downloading") return t("settings.appearance.versionDownloading", { current: state.currentVersion, available: state.availableVersion || t("settings.appearance.update") }); if (state.phase === "checking") return t("settings.appearance.currentChecking", { version: state.currentVersion }); if (state.phase === "up-to-date") return `${state.currentVersion} · ${t("settings.appearance.upToDate")}`; if (state.phase === "installing") return t("settings.appearance.preparingRestart", { version: state.availableVersion || t("settings.appearance.update") }); return state.phase === "unsupported" ? t("settings.appearance.currentManual", { version: state.currentVersion }) : t("settings.appearance.currentNotChecked", { version: state.currentVersion }); });
</script>

<style scoped src="./SettingsFormLayout.css"></style>
<style scoped>
.language-select, .update-channel-select { width: 180px; }
.zoom-control { display: grid; width: min(100%, 320px); grid-template-columns: minmax(120px, 1fr) auto; align-items: center; gap: 10px; }
.zoom-slider { min-width: 0; }
.zoom-value { min-width: 62px; font-variant-numeric: tabular-nums; }
.theme-choice-group { display: flex; flex-wrap: wrap; gap: 6px; }
.theme-choice-group :deep(button.active) { background: var(--surface-active); border-color: var(--accent); color: var(--text-strong); }
.theme-color-choice-group { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.theme-color-choice-group :deep(button.active) { background: var(--surface-active); border-color: var(--brand-accent); color: var(--text-strong); }
.theme-color-choice { min-width: 78px; }
.theme-color-swatch { display: grid; place-items: center; width: 15px; height: 15px; flex: 0 0 auto; border-radius: 50%; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 24%), 0 0 0 1px var(--line-strong); color: var(--white); }
.theme-color-swatch[data-color-theme="graphite"] { background: var(--theme-swatch-graphite); }
.theme-color-swatch[data-color-theme="ink"] { background: var(--theme-swatch-ink); }
.inline-code-preview { font-size: 14px; }
.segmented-choice { display: inline-flex; width: fit-content; height: 32px; min-height: 32px; align-items: center; gap: 1px; border: 1px solid var(--line); border-radius: 7px; background: var(--surface-active); padding: 2px; }
.segmented-choice :deep(button) { min-width: 82px; height: 26px; min-height: 26px; border-radius: 5px; color: var(--text-muted); font-size: 12px; font-weight: 500; padding: 0 10px; }
.segmented-choice :deep(button[data-state="on"]) { background: var(--surface-raised); color: var(--text-strong); box-shadow: 0 1px 2px rgb(0 0 0 / 18%); }
.maintenance-control { display: grid; gap: 8px; min-width: 0; }
.setting-form label, .composer-fields label { display: grid; gap: 5px; }
.setting-form label > span { color: var(--text-muted); font-size: 12px; }
.composer-fields { display: grid; gap: 8px; grid-template-columns: repeat(2,minmax(120px,1fr)); }
.update-toolbar { align-items: center; display: grid; gap: 10px; grid-template-columns: minmax(0,1fr) 180px; }
.update-toolbar > code, .server-update-job code { color: var(--text-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inline-notice, .privacy-note { align-items: flex-start; background: var(--surface-inset); border: 1px solid var(--line); border-radius: 7px; color: var(--text-muted); display: flex; font-size: 12px; gap: 7px; line-height: 1.4; padding: 7px 9px; }
.inline-notice svg, .privacy-note svg { flex: 0 0 auto; margin-top: 1px; }
.server-update-job { align-items: center; border-top: 1px solid var(--line); display: grid; gap: 7px; grid-template-columns: auto minmax(0,1fr) auto; padding-top: 8px; }
.server-update-job > span { color: var(--text-muted); font-size: 12px; }
.desktop-update-progress { background: var(--surface-muted); border: 1px solid var(--line); border-radius: 999px; height: 20px; overflow: hidden; position: relative; }
.desktop-update-progress > span { background: var(--accent); display: block; height: 100%; transition: width 180ms ease; }
.desktop-update-progress > code { color: var(--text-strong); display: grid; font-size: 12px; inset: 0; place-items: center; position: absolute; }
.diagnostic-control { display: grid; gap: 8px; min-width: 0; }
.diagnostic-toggle { align-items: center; color: var(--text-strong); cursor: pointer; display: flex; font-size: 13px; font-weight: 500; gap: 10px; min-height: 28px; }
@media (max-width: 760px) { .language-select, .update-channel-select { width: 100%; } .segmented-choice { display: grid; width: 100%; grid-template-columns: repeat(2,minmax(0,1fr)); } .segmented-choice :deep(button) { min-width: 0; } .theme-color-choice-group { display: grid; width: 100%; grid-template-columns: repeat(3,minmax(0,1fr)); } .theme-color-choice { min-width: 0; } .update-toolbar { grid-template-columns: 1fr; } }
@media (max-width: 520px) { .composer-fields, .server-update-job { grid-template-columns: 1fr; } }
</style>
