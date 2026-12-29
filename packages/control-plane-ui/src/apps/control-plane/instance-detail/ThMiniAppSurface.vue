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
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import ThMiniAppIframeHost from "./ThMiniAppIframeHost.vue";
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
const emit = defineEmits<{ readyChange: [ready: boolean] }>();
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
  () => [props.appId, props.appRevision, props.frontendDigest, props.instanceId, props.renderMode, props.requiresAgentChannel, props.debugRequestRef, props.debugSessionRef] as const,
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
