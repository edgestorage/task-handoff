<template>
  <MiniAppWebviewHost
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
  <MiniAppIframeHost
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
import MiniAppIframeHost from "./MiniAppIframeHost.vue";
import MiniAppWebviewHost from "./MiniAppWebviewHost.vue";
import {
  createMiniAppSurfaceController,
  type MiniAppDebugHostAdapter,
  type MiniAppSurfaceSnapshot,
} from "./miniAppSurfaceController";
import {
  applyMiniAppDebugTrace,
  type MiniAppDebugBackendInvocation,
} from "./miniAppDebugTrace";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { createBrowserUuid } from "../../../lib/random-id";
import {
  canUseDesktopMiniAppDebug,
  onDesktopMiniAppDebugGuestAttached,
  onDesktopMiniAppDebugReady,
  onDesktopMiniAppDebugRevoked,
  onDesktopMiniAppDebugTrace,
  openDesktopMiniAppDebugDevTools,
  prepareDesktopMiniAppDebugSurface,
  registerDesktopMiniAppDebugTarget,
  releaseDesktopMiniAppDebugSurface,
} from "../../../lib/desktopBridge";

const props = withDefaults(defineProps<{
  appId: string;
  appRevision: number;
  debugRequestRef?: string;
  debugSessionRef?: string;
  frontendDigest: string;
  instanceId: string;
  renderMode?: "iframe" | "electron-debug";
  title: string;
}>(), {
  renderMode: "iframe",
  debugRequestRef: "",
  debugSessionRef: "",
});

const { t } = useI18n();
const backendTraces = ref<MiniAppDebugBackendInvocation[]>([]);
const state = reactive<MiniAppSurfaceSnapshot>({
  phase: "loading",
  entryDocumentUrl: "",
  error: "",
  leaseId: "",
  bridgeSessionId: "",
  renderMode: props.renderMode,
  debugSurface: undefined,
});
const debugAdapter: MiniAppDebugHostAdapter | undefined = canUseDesktopMiniAppDebug()
  ? {
    prepareSurface: prepareDesktopMiniAppDebugSurface,
    registerTarget: registerDesktopMiniAppDebugTarget,
    releaseSurface: releaseDesktopMiniAppDebugSurface,
    openDevTools: openDesktopMiniAppDebugDevTools,
  }
  : undefined;
const debugRequest = computed(() => props.debugRequestRef && props.debugSessionRef
  ? { requestRef: props.debugRequestRef, debugSessionRef: props.debugSessionRef }
  : undefined);
const controller = createMiniAppSurfaceController({
  api: sharedControlPlaneClient.miniApps,
  binding: () => ({
    instanceId: props.instanceId,
    appId: props.appId,
    appRevision: props.appRevision,
    frontendDigest: props.frontendDigest,
  }),
  navigationBlockedMessage: t("sessions.tabs.miniAppNavigationBlocked"),
  createId: createBrowserUuid,
  resolveEntryDocumentUrl: (url) => new URL(url, window.location.href).href,
  renderMode: () => props.renderMode,
  debugRequest: () => debugRequest.value,
  debugHost: debugAdapter,
  onChange: (snapshot) => Object.assign(state, snapshot),
});

let removeGuestAttached: (() => void) | undefined;
let removeReady: (() => void) | undefined;
let removeRevoked: (() => void) | undefined;
let removeTrace: (() => void) | undefined;

watch(
  () => [props.appId, props.appRevision, props.frontendDigest, props.instanceId, props.renderMode, props.debugRequestRef, props.debugSessionRef] as const,
  () => {
    backendTraces.value = [];
    void controller.load();
  },
);
onMounted(() => {
  removeGuestAttached = onDesktopMiniAppDebugGuestAttached((input) => {
    if (input.surfaceRef !== state.debugSurface?.surfaceRef) return;
    void controller.handleDebugGuestAttached();
  });
  removeReady = onDesktopMiniAppDebugReady((input) => {
    if (input.surfaceRef !== state.debugSurface?.surfaceRef) return;
    controller.handleDebugReady();
  });
  removeTrace = onDesktopMiniAppDebugTrace((input) => {
    const surface = state.debugSurface;
    if (!surface || input.surfaceRef !== surface.surfaceRef) return;
    if (input.targetRef && input.targetRef !== surface.targetRef) return;
    if (input.debugSessionRef && input.debugSessionRef !== surface.debugSessionRef) return;
    backendTraces.value = applyMiniAppDebugTrace(backendTraces.value, input.trace);
  });
  removeRevoked = onDesktopMiniAppDebugRevoked((input) => {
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
