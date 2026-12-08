<template>
  <section
    class="session-th-mini-app-widget"
    :class="{ 'is-session-switching': switching }"
    :aria-label="t('sessions.widget.regionLabel')"
    :aria-hidden="switching || undefined"
    :style="{ height: `${height}px`, minHeight: `${minHeight}px`, maxHeight: `${maxHeight}px` }"
  >
    <header class="session-th-mini-app-widget-header">
      <div class="session-th-mini-app-widget-heading">
        <strong>{{ app?.name || t("sessions.tabs.thMiniApps") }}</strong>
        <small>{{ t("sessions.widget.subtitle") }}</small>
      </div>
      <div class="session-th-mini-app-widget-actions">
        <Button v-if="supportsTab" variant="ghost" size="icon-sm" :aria-label="t('sessions.widget.openTab')" :title="t('sessions.widget.openTab')" @click="emit('openTab', appId)">
          <ExternalLink :size="14" />
        </Button>
        <Button variant="ghost" size="icon-sm" :aria-label="t('sessions.widget.retry')" :title="t('sessions.widget.retry')" @click="retry">
          <RefreshCw :size="14" />
        </Button>
        <Button variant="ghost" size="icon-sm" :aria-label="t('sessions.widget.dismiss')" :title="t('sessions.widget.dismiss')" @click="dismiss">
          <X :size="14" />
        </Button>
      </div>
    </header>
    <p v-if="storeError" class="session-th-mini-app-widget-error">{{ storeError }}</p>
    <div v-if="app" class="session-th-mini-app-widget-body">
      <ThMiniAppSurface
        :key="surfaceKey"
        ref="surfaceRef"
        :app-id="app.id"
        :app-revision="appRevision"
        :frontend-digest="app.frontend.digest"
        :instance-id="instanceId"
        :requires-agent-channel="requiresAgentChannel"
        :title="app.name"
        @ready-change="surfaceReady = $event"
      />
    </div>
    <div v-else class="session-th-mini-app-widget-state">
      {{ t("sessions.widget.loading") }}
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ExternalLink, RefreshCw, X } from "@lucide/vue";
import type { ThMiniAppAgentInvocationRequestEvent } from "@task-handoff/protocol/th-mini-app-widget";
import { Button } from "../../../components/ui/button";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import ThMiniAppSurface from "./ThMiniAppSurface.vue";
import { useThMiniAppWidgetStore } from "./useThMiniAppWidgetStore.ts";

const props = defineProps<{
  appId: string;
  appRevision: number;
  instanceId: string;
  sessionId: string;
  switching?: boolean;
}>();

const emit = defineEmits<{ dismissed: []; openTab: [appId: string] }>();
const { t } = useI18n();
const store = useThMiniAppWidgetStore();
const surfaceRef = ref<InstanceType<typeof ThMiniAppSurface>>();
const surfaceReady = ref(false);
const surfaceKey = ref(0);
const claimed = new Set<string>();
const cancelledInvocations = new Set<string>();
const cardError = ref("");
const app = computed(() => store.apps[`${props.instanceId}\u0000${props.appId}`]);
const preferences = computed(() => store.appWidgets[`${props.instanceId}\u0000${props.appId}`]);
const supportsTab = computed(() => store.appSurfaces[`${props.instanceId}\u0000${props.appId}`]?.includes("tab") === true);
const requiresAgentChannel = computed(() => {
  const catalog = store.catalogs[`${props.instanceId}\u0000${props.appId}`]?.catalog;
  return catalog?.tools.some((tool) => tool.implementation === "frontend") === true;
});
const hostMaxHeight = 720;
const minHeight = computed(() => Math.min(preferences.value?.minHeight ?? 200, hostMaxHeight));
const maxHeight = computed(() => Math.max(minHeight.value, Math.min(preferences.value?.maxHeight ?? hostMaxHeight, hostMaxHeight)));
const height = computed(() => Math.min(Math.max(preferences.value?.defaultHeight ?? 360, minHeight.value), maxHeight.value));
const storeError = computed(() => cardError.value || store.catalogs[`${props.instanceId}\u0000${props.appId}`]?.error || "");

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
  align-items: baseline;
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
.session-th-mini-app-widget-body { display: flex; flex: 1; min-height: 0; }
.session-th-mini-app-widget-body :deep(.th-mini-app-surface) { flex: 1; }
.session-th-mini-app-widget-state { display: flex; flex: 1; align-items: center; justify-content: center; color: var(--text-muted); font-size: 12px; }
.session-th-mini-app-widget-error { margin: 0; padding: 8px 12px; color: var(--status-danger); font-size: 12px; }
@media (prefers-reduced-motion: reduce) {
  .session-th-mini-app-widget { transition: none; }
}
</style>
