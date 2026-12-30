<template>
  <ThMiniAppWebviewHost
    v-if="renderMode === 'electron-debug'"
    :app-id="appId"
    :backend-traces="backendTraces"
    :debug-status="state.debugSurface?.status || 'preparing'"
    :entry-document-url="state.entryDocumentUrl"
    :error="state.error"
    :frame-ready="state.phase === 'ready'"
    :instance-id="instanceId"
    :partition="state.debugSurface?.partition || ''"
    :title="title"
    @frame-load="controller.handleFrameLoad()"
    @open-devtools="controller.openDevTools()"
    @retry="controller.load()"
  />
  <ThMiniAppIframeHost
    v-else
    ref="iframeHost"
    :app-id="appId"
    :entry-document-url="state.entryDocumentUrl"
    :error="state.error"
    :frame-ready="state.phase === 'ready'"
    :instance-id="instanceId"
    :title="title"
    @bridge-message="(data, port) => controller.acceptBridgeHandshake(data, port)"
    @frame-load="controller.handleFrameLoad()"
    @navigation-departure="controller.handleNavigationDeparture()"
    @retry="controller.load()"
  />
  <Dialog :open="!!pending" @update:open="(open) => { if (!open) pending?.finish(false) }">
    <DialogContent v-if="pending" class="min-w-0 sm:max-w-md">
      <DialogHeader>
        <DialogTitle class="break-words">{{ t('sessions.tabs.miniSendTitle', { app: title }) }}</DialogTitle>
        <DialogDescription class="break-words">{{ aiSession?.title }} · {{ pending.id }} · {{ t(`sessions.tabs.miniSendMode.${pending.mode}`) }}</DialogDescription>
      </DialogHeader>
      <ScrollArea class="min-w-0 max-h-64 rounded-md border p-3">
        <div dir="auto" class="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{{ pending.text }}</div>
      </ScrollArea>
      <DialogFooter>
        <Button variant="outline" @click="pending.finish(false)">{{ t('sessions.tabs.miniSendCancel') }}</Button>
        <Button @click="pending.finish(true)">{{ t('sessions.tabs.miniSendOnce') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { ControlPlaneAiSessionSummary, ThMiniAppSessionHost } from "@task-handoff/control-plane-client";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import ThMiniAppIframeHost from "./ThMiniAppIframeHost.vue";
import { writeSessionInput } from "../../../components/ai-session/thMiniAppInput";
import ThMiniAppWebviewHost from "./ThMiniAppWebviewHost.vue";
import {
  createThMiniAppSurfaceController,
  type ThMiniAppDebugHostAdapter,
  type ThMiniAppSurfaceSnapshot,
} from "./thMiniAppSurfaceController";
import {
  applyThMiniAppDebugTrace,
  type ThMiniAppDebugBackendInvocation,
} from "./thMiniAppDebugTrace";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { translateApiError } from "../../../i18n/apiError";
import { createBrowserUuid } from "../../../lib/random-id";
import {
  canUseDesktopThMiniAppDebug,
  onDesktopThMiniAppDebugGuestAttached,
  onDesktopThMiniAppDebugReady,
  onDesktopThMiniAppDebugRevoked,
  onDesktopThMiniAppDebugTrace,
  openDesktopThMiniAppDebugDevTools,
  prepareDesktopThMiniAppDebugSurface,
  registerDesktopThMiniAppDebugTarget,
  releaseDesktopThMiniAppDebugSurface,
} from "../../../lib/desktopBridge";

const props = withDefaults(defineProps<{
  appId: string;
  appRevision: number;
  aiSession?: ControlPlaneAiSessionSummary;
  debugRequestRef?: string;
  debugSessionRef?: string;
  frontendDigest: string;
  instanceId: string;
  renderMode?: "iframe" | "electron-debug";
  requiresAgentChannel?: boolean;
  title: string;
}>(), {
  renderMode: "iframe",
  requiresAgentChannel: false,
  debugRequestRef: "",
  debugSessionRef: "",
});

const { t } = useI18n();
const iframeHost = ref<InstanceType<typeof ThMiniAppIframeHost>>();
const pending = ref<{ id: string; mode: string; text: string; finish: (allow: boolean) => void }>();

function sessionHost(): ThMiniAppSessionHost | undefined {
  const id = props.aiSession?.id;
  if (!id) return;
  const { instanceId, appId, appRevision } = props;
  const current = () => props.instanceId === instanceId && props.appId === appId && props.appRevision === appRevision
    && props.aiSession?.id === id ? props.aiSession : undefined;
  return {
    id,
    current,
    async setInput(edit) {
      if (!current() || pending.value || !iframeHost.value?.active()) return false;
      const applied = await writeSessionInput(instanceId, id, edit);
      if (applied && edit.focus) emit("focusSession", instanceId, id);
      return applied;
    },
    subscribe: (listener) => watch(() => {
      const session = current();
      return [session?.title, session?.agent, session?.status, session?.phase, session?.queue.items.length, session?.actions?.send, session?.actions?.interrupt];
    }, listener),
    confirm: ({ text, mode }, signal) => new Promise((resolve) => {
      if (signal.aborted || !current() || pending.value || document.hidden) return resolve(false);
      const cancel = () => finish(false);
      const finish = (allow: boolean) => {
        signal.removeEventListener("abort", cancel);
        document.removeEventListener("visibilitychange", cancel);
        pending.value = undefined;
        resolve(allow && !!current() && !document.hidden);
      };
      signal.addEventListener("abort", cancel, { once: true });
      document.addEventListener("visibilitychange", cancel, { once: true });
      pending.value = { id, text, mode, finish };
    }),
    send: ({ text, mode }) => sharedControlPlaneClient.aiSessions.sendMessage(instanceId, id, {
      message: text, mode, clientRequestId: createBrowserUuid(),
    }),
  };
}
const emit = defineEmits<{ readyChange: [ready: boolean]; focusSession: [instanceId: string, sessionId: string] }>();
const backendTraces = ref<ThMiniAppDebugBackendInvocation[]>([]);
const state = reactive<ThMiniAppSurfaceSnapshot>({
  phase: "loading",
  entryDocumentUrl: "",
  error: "",
  leaseId: "",
  bridgeSessionId: "",
  renderMode: props.renderMode,
  debugSurface: undefined,
});
const debugAdapter: ThMiniAppDebugHostAdapter | undefined = canUseDesktopThMiniAppDebug()
  ? {
    prepareSurface: prepareDesktopThMiniAppDebugSurface,
    registerTarget: registerDesktopThMiniAppDebugTarget,
    releaseSurface: releaseDesktopThMiniAppDebugSurface,
    openDevTools: openDesktopThMiniAppDebugDevTools,
  }
  : undefined;
const debugRequest = computed(() => props.debugRequestRef && props.debugSessionRef
  ? { requestRef: props.debugRequestRef, debugSessionRef: props.debugSessionRef }
  : undefined);
const controller = createThMiniAppSurfaceController({
  api: sharedControlPlaneClient.thMiniApps,
  binding: () => ({
    instanceId: props.instanceId,
    appId: props.appId,
    appRevision: props.appRevision,
    frontendDigest: props.frontendDigest,
  }),
  navigationBlockedMessage: t("sessions.tabs.thMiniAppNavigationBlocked"),
  formatError: (cause) => translateApiError(cause, t, t("instances.settings.thMiniAppsOperationFailed")),
  createId: createBrowserUuid,
  resolveEntryDocumentUrl: (url) => new URL(url, window.location.href).href,
  renderMode: () => props.renderMode,
  requiresAgentChannel: () => props.requiresAgentChannel,
  sessionHost,
  debugRequest: () => debugRequest.value,
  debugHost: debugAdapter,
  onChange: (snapshot) => Object.assign(state, snapshot),
});

defineExpose({
  invokeAgentTool: (input: { requestId?: string; tool: string; arguments: Record<string, unknown>; timeoutMs?: number }) => controller.invokeAgentTool(input),
  cancelAgentTool: (requestId: string, message?: string) => controller.cancelAgentTool(requestId, message),
  notifyAgentInvoked: (input: { invocationId: string; tool: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }; isError: boolean }) => controller.notifyAgentInvoked(input),
  reload: () => controller.load(),
});

watch(() => state.phase === "ready", (ready) => emit("readyChange", ready), { immediate: true });

let removeGuestAttached: (() => void) | undefined;
let removeReady: (() => void) | undefined;
let removeRevoked: (() => void) | undefined;
let removeTrace: (() => void) | undefined;

watch(
  [
    () => props.appId,
    () => props.appRevision,
    () => props.frontendDigest,
    () => props.instanceId,
    () => props.aiSession?.id,
    () => props.renderMode,
    () => props.requiresAgentChannel,
    () => props.debugRequestRef,
    () => props.debugSessionRef,
  ],
  () => {
    backendTraces.value = [];
    void controller.load();
  },
);
onMounted(() => {
  removeGuestAttached = onDesktopThMiniAppDebugGuestAttached((input) => {
    if (input.surfaceRef !== state.debugSurface?.surfaceRef) return;
    void controller.handleDebugGuestAttached();
  });
  removeReady = onDesktopThMiniAppDebugReady((input) => {
    if (input.surfaceRef !== state.debugSurface?.surfaceRef) return;
    controller.handleDebugReady();
  });
  removeTrace = onDesktopThMiniAppDebugTrace((input) => {
    const surface = state.debugSurface;
    if (!surface || input.surfaceRef !== surface.surfaceRef) return;
    if (input.targetRef && input.targetRef !== surface.targetRef) return;
    if (input.debugSessionRef && input.debugSessionRef !== surface.debugSessionRef) return;
    backendTraces.value = applyThMiniAppDebugTrace(backendTraces.value, input.trace);
  });
  removeRevoked = onDesktopThMiniAppDebugRevoked((input) => {
    if (input.surfaceRef !== state.debugSurface?.surfaceRef) return;
    controller.handleDebugRevoked(input.code, input.message);
  });
  void controller.load();
});
onBeforeUnmount(() => {
  removeGuestAttached?.();
  removeReady?.();
  removeTrace?.();
  removeRevoked?.();
  void controller.dispose();
});
</script>
