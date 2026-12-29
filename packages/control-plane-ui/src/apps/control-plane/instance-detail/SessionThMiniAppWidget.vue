<template>
  <section
    class="session-th-mini-app-widget"
    :class="{ 'is-session-switching': switching }"
    :aria-label="t('sessions.widget.regionLabel')"
    :aria-hidden="switching || undefined"
  >
    <header class="session-th-mini-app-widget-header">
      <div class="session-th-mini-app-widget-heading">
        <ThMiniAppIcon :app="app" :size="18" class="text-muted-foreground" />
        <strong>{{ app?.name || t("sessions.tabs.thMiniApps") }}</strong>
        <small>{{ t("sessions.widget.subtitle") }}</small>
      </div>
      <div class="session-th-mini-app-widget-actions">
        <ThMiniAppSaveButton :app="catalog?.app(instanceId, appId)" />
        <TooltipProvider :delay-duration="120">
          <Tooltip v-if="supportsTab">
            <TooltipTrigger as-child>
              <Button variant="ghost" size="icon-sm" :aria-label="t('sessions.widget.openTab')" @click="emit('openTab', appId)">
                <ExternalLink :size="14" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{{ t('sessions.widget.openTab') }}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child>
              <Button variant="ghost" size="icon-sm" :aria-label="t('sessions.widget.retry')" @click="retry">
                <RefreshCw :size="14" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{{ t('sessions.widget.retry') }}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child>
              <Button variant="ghost" size="icon-sm" :aria-label="t('sessions.widget.dismiss')" @click="dismiss">
                <X :size="14" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{{ t('sessions.widget.dismiss') }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    </header>
    <p v-if="storeError" class="session-th-mini-app-widget-error">{{ storeError }}</p>
    <div class="session-th-mini-app-widget-body" :style="{ height: `${height}px` }">
      <ThMiniAppSurface
        v-if="app"
        :key="surfaceKey"
        ref="surfaceRef"
        :app-id="app.id"
        :app-revision="appRevision"
        :ai-session="!switching && aiSession?.id === sessionId ? aiSession : undefined"
        :frontend-digest="app.frontend.digest"
        :instance-id="instanceId"
        :requires-agent-channel="requiresAgentChannel"
        :title="app.name"
        @ready-change="surfaceReady = $event"
      />
      <div v-else class="session-th-mini-app-widget-state">{{ t("sessions.widget.loading") }}</div>
    </div>
    <TooltipProvider v-if="app && preferences.minHeight < preferences.maxHeight" :delay-duration="120">
      <Tooltip :disabled="!!drag || switching">
        <TooltipTrigger as-child>
          <div
            class="session-th-mini-app-widget-resize"
            role="separator"
            aria-orientation="horizontal"
            :aria-label="t('sessions.widget.resize')"
            :aria-valuemin="preferences.minHeight"
            :aria-valuemax="preferences.maxHeight"
            :aria-valuenow="height"
            :tabindex="switching ? -1 : 0"
            @pointerdown="startResize"
            @pointermove="moveResize"
            @pointerup="finishResize"
            @pointercancel="finishResize"
            @lostpointercapture="finishResize"
            @dblclick.prevent.stop="resizeTo(preferences.defaultHeight)"
            @keydown.up.prevent.stop="resizeTo(height - 10)"
            @keydown.down.prevent.stop="resizeTo(height + 10)"
            @keydown.home.prevent.stop="resizeTo(preferences.minHeight)"
            @keydown.end.prevent.stop="resizeTo(preferences.maxHeight)"
            @keydown.enter.prevent.stop="resizeTo(preferences.defaultHeight)"
          />
        </TooltipTrigger>
        <TooltipContent side="top">{{ t('sessions.widget.resize') }}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ExternalLink, RefreshCw, X } from "@lucide/vue";
import { ThMiniAppWidgetPreferencesSchema, type ThMiniAppAgentInvocationRequestEvent } from "@task-handoff/protocol/th-mini-app-widget";
import { Button } from "../../../components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import ThMiniAppSurface from "./ThMiniAppSurface.vue";
import ThMiniAppIcon from "../shared/ThMiniAppIcon.vue";
import ThMiniAppSaveButton from "../shared/ThMiniAppSaveButton.vue";
import { thMiniAppCatalogKey } from "../useThMiniAppCatalog.ts";
import { useThMiniAppWidgetStore } from "./useThMiniAppWidgetStore.ts";

const props = defineProps<{
  aiSession?: import("@task-handoff/control-plane-client").ControlPlaneAiSessionSummary;
  appId: string;
  appRevision: number;
  instanceId: string;
  sessionId: string;
  switching?: boolean;
}>();

const emit = defineEmits<{ dismissed: []; openTab: [appId: string]; resize: [] }>();
const { t } = useI18n();
const store = useThMiniAppWidgetStore();
const catalog = inject(thMiniAppCatalogKey);
watch(() => props.instanceId, (instanceId) => void catalog?.ensure([instanceId]), { immediate: true });
const surfaceRef = ref<InstanceType<typeof ThMiniAppSurface>>();
const surfaceReady = ref(false);
const surfaceKey = ref(0);
const claimed = new Set<string>();
const cancelledInvocations = new Set<string>();
const cardError = ref("");
const appKey = computed(() => `${props.instanceId}\u0000${props.appId}`);
const app = computed(() => store.apps[appKey.value]);
const defaultPreferences = ThMiniAppWidgetPreferencesSchema.parse({});
const preferences = computed(() => store.appWidgets[appKey.value] ?? defaultPreferences);
const supportsTab = computed(() => store.appSurfaces[appKey.value]?.includes("tab") === true);
const requiresAgentChannel = computed(() => {
  const catalog = store.catalogs[appKey.value]?.catalog;
  return catalog?.tools.some((tool) => tool.implementation === "frontend") === true;
});
const storeError = computed(() => cardError.value || store.catalogs[appKey.value]?.error || "");
const resizedHeight = ref<number>();
const height = computed(() => clampHeight(resizedHeight.value ?? preferences.value.defaultHeight));
const drag = shallowRef<{ pointerId: number; startY: number; startHeight: number; handle: HTMLElement }>();

function clampHeight(value: number) {
  const { minHeight, maxHeight } = preferences.value;
  return Math.min(maxHeight, Math.max(minHeight, Math.round(value)));
}

function resizeTo(value: number) {
  const next = clampHeight(value);
  if (next === height.value || props.switching) return;
  emit("resize");
  resizedHeight.value = next === preferences.value.defaultHeight ? undefined : next;
}

function startResize(event: PointerEvent) {
  if (event.button !== 0 || drag.value || props.switching) return;
  const handle = event.currentTarget as HTMLElement;
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  drag.value = { pointerId: event.pointerId, startY: event.clientY, startHeight: height.value, handle };
}

function moveResize(event: PointerEvent) {
  const active = drag.value;
  if (active && event.pointerId === active.pointerId) resizeTo(active.startHeight + event.clientY - active.startY);
}

function finishResize(event?: PointerEvent) {
  if (!drag.value || (event && event.pointerId !== drag.value.pointerId)) return;
  const { handle, pointerId } = drag.value;
  drag.value = undefined;
  if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
}

watch([appKey, () => props.sessionId, () => props.appRevision], () => {
  finishResize();
  resizedHeight.value = undefined;
});
watch([() => props.switching, () => preferences.value.minHeight, () => preferences.value.maxHeight], () => finishResize());
onBeforeUnmount(() => finishResize());

let unsubscribeInvocation: (() => void) | undefined;
let unsubscribeCancellation: (() => void) | undefined;
let unsubscribeInvoked: (() => void) | undefined;

async function processInvocation(request: ThMiniAppAgentInvocationRequestEvent) {
  if (!surfaceReady.value || request.appId !== props.appId || request.appRevision !== props.appRevision) return;
  if (claimed.has(request.invocationId)) return;
  claimed.add(request.invocationId);
  cardError.value = "";
  try {
    const claim = await sharedControlPlaneClient.thMiniApps.claimAgentInvocation(props.instanceId, props.sessionId, {
      sessionId: props.sessionId,
      invocationId: request.invocationId,
      appId: request.appId,
      appRevision: request.appRevision,
    });
    if (cancelledInvocations.has(request.invocationId)) {
      store.removePending(props.instanceId, props.sessionId, request.invocationId);
      return;
    }
    const result = await surfaceRef.value?.invokeAgentTool({
      requestId: request.invocationId,
      tool: claim.invocation.tool,
      arguments: claim.invocation.arguments,
      timeoutMs: Math.max(1_000, Date.parse(claim.invocation.expiresAt) - Date.now()),
    });
    if (!result) throw Object.assign(new Error(t("sessions.widget.surfaceUnavailable")), { code: "AGENT_SURFACE_UNAVAILABLE" });
    await sharedControlPlaneClient.thMiniApps.completeAgentInvocation(props.instanceId, props.sessionId, {
      claimToken: claim.claimToken,
      result,
    });
    store.removePending(props.instanceId, props.sessionId, request.invocationId);
  } catch (error) {
    const code = typeof (error as { code?: unknown })?.code === "string" ? String((error as { code: string }).code) : "";
    if (code === "AGENT_TOOL_CANCELLED" || code.includes("NOT_FOUND") || code.includes("CLAIMED")) {
      store.removePending(props.instanceId, props.sessionId, request.invocationId);
      return;
    }
    cardError.value = error instanceof Error ? error.message : String(error);
  } finally {
    claimed.delete(request.invocationId);
    cancelledInvocations.delete(request.invocationId);
  }
}

function processPending() {
  const state = store.sessions[`${props.instanceId}\u0000${props.sessionId}`];
  for (const request of state?.pending ?? []) void processInvocation(request);
}

watch(surfaceReady, (ready) => {
  if (ready) processPending();
});

function retry() {
  cardError.value = "";
  surfaceKey.value += 1;
  surfaceReady.value = false;
}

async function dismiss() {
  const state = store.sessions[`${props.instanceId}\u0000${props.sessionId}`];
  try {
    await store.dismiss(props.instanceId, props.sessionId, state?.snapshot?.revision);
    emit("dismissed");
  } catch (error) {
    cardError.value = error instanceof Error ? error.message : String(error);
  }
}

onMounted(() => {
  void store.loadInstance(props.instanceId);
  void store.loadCatalog(props.instanceId, props.appId);
  void store.load(props.instanceId, props.sessionId);
  unsubscribeInvocation = store.subscribeInvocation(props.instanceId, props.sessionId, (request) => { void processInvocation(request); });
  unsubscribeCancellation = store.subscribeCancellation(props.instanceId, props.sessionId, (event) => {
    if (claimed.has(event.invocationId)) cancelledInvocations.add(event.invocationId);
    surfaceRef.value?.cancelAgentTool(event.invocationId);
    store.removePending(props.instanceId, props.sessionId, event.invocationId);
  });
  unsubscribeInvoked = store.subscribeInvoked(props.instanceId, props.sessionId, (event) => {
    surfaceRef.value?.notifyAgentInvoked(event);
  });
});

onBeforeUnmount(() => {
  unsubscribeInvocation?.();
  unsubscribeCancellation?.();
  unsubscribeInvoked?.();
});

defineExpose({ processPending });
</script>

<style scoped>
.session-th-mini-app-widget {
  display: flex;
  min-width: 0;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--line-subtle);
  border-radius: 10px;
  background: var(--surface-raised);
  transition: opacity 140ms ease;
}
.session-th-mini-app-widget.is-session-switching {
  opacity: 0;
  pointer-events: none;
  transition: none;
}
.session-th-mini-app-widget-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 36px;
  padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--line-subtle);
}
.session-th-mini-app-widget-heading {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  flex-wrap: nowrap;
  gap: 2px 6px;
  min-width: 0;
}
.session-th-mini-app-widget-heading strong {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-th-mini-app-widget-heading small {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-th-mini-app-widget-actions { display: flex; flex: none; align-items: center; gap: 2px; }
.session-th-mini-app-widget-body { display: flex; flex: none; min-width: 0; }
.session-th-mini-app-widget-body :deep(.th-mini-app-surface) { flex: 1; }
.session-th-mini-app-widget-resize {
  display: grid;
  flex: none;
  height: 14px;
  place-items: center;
  border-top: 1px solid var(--line-subtle);
  color: var(--text-subtle);
  cursor: ns-resize;
  touch-action: none;
  user-select: none;
}
.session-th-mini-app-widget-resize::before {
  width: 32px;
  height: 3px;
  border-radius: 999px;
  background: currentColor;
  content: "";
}
.session-th-mini-app-widget-resize:is(:hover, :active, :focus-visible) {
  color: var(--text-strong);
  background: var(--surface-hover);
}
.session-th-mini-app-widget-resize:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
@media (pointer: coarse) {
  .session-th-mini-app-widget-resize { height: 28px; }
}
.session-th-mini-app-widget-state { display: flex; flex: 1; align-items: center; justify-content: center; color: var(--text-muted); font-size: 12px; }
.session-th-mini-app-widget-error { margin: 0; padding: 8px 12px; color: var(--status-danger); font-size: 12px; }
@media (prefers-reduced-motion: reduce) {
  .session-th-mini-app-widget { transition: none; }
}
</style>
