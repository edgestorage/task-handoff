<template>
  <section class="mini-app-surface" data-mini-app-surface :data-instance-id="instanceId" :data-app-id="appId">
    <iframe
      v-if="frameSrc"
      ref="frameElement"
      class="mini-app-frame"
      :data-ready="frameReady"
      :src="frameSrc"
      :title="title"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      data-mini-app-frame
      @load="handleFrameLoad"
    />
    <div v-if="!frameSrc || !frameReady" class="mini-app-state" :data-state="error ? 'error' : 'loading'">
      <LoaderCircle v-if="!error" :size="24" class="mini-app-spinner" />
      <CircleAlert v-else :size="24" />
      <strong>{{ error ? t("sessions.tabs.miniAppLoadFailed") : t("sessions.tabs.miniAppLoading") }}</strong>
      <span v-if="error">{{ error }}</span>
      <Button v-if="error" variant="outline" size="sm" @click="load">{{ t("common.actions.retry") }}</Button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CircleAlert, LoaderCircle } from "@lucide/vue";
import {
  createMiniAppBridgePortBootstrapScript,
  createMiniAppBridgePortHost,
  MINI_APP_NAVIGATION_CHANNEL,
} from "@task-handoff/control-plane-client";
import { Button } from "../../../components/ui/button";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { createBrowserUuid } from "../../../lib/random-id";
import { materializeMiniAppPackage } from "./miniAppPackage.ts";
import { MiniAppFrontendLoadError } from "./miniAppFrontendLoader.ts";
import { miniAppFrontendLoader } from "./miniAppFrontendRuntime.ts";

const props = defineProps<{
  appId: string;
  appRevision: number;
  frontendDigest: string;
  instanceId: string;
  title: string;
}>();

const { t } = useI18n();
const frameSrc = ref("");
const frameReady = ref(false);
const error = ref("");
const frameElement = ref<HTMLIFrameElement>();
let controller: AbortController | undefined;
let leaseId = "";
let leaseTimer: ReturnType<typeof setInterval> | undefined;
let bridgeSessionId = "";
let bridgeHost: ReturnType<typeof createMiniAppBridgePortHost> | undefined;
let loadGeneration = 0;
let frameLoaded = false;
const bridgeViewId = `mini-app-view-${createBrowserUuid()}`;

function miniAppFrontendErrorMessage(cause: unknown) {
  if (cause instanceof MiniAppFrontendLoadError) {
    if (cause.code === "revision_mismatch" || cause.code === "delivery_incomplete") {
      return t("sessions.tabs.miniAppRevisionMismatch");
    }
    if (cause.code === "entry_missing") return t("sessions.tabs.miniAppEntryMissing");
    if (cause.code === "file_integrity") {
      return cause.path
        ? `${t("sessions.tabs.miniAppFileIntegrityFailed")}: ${cause.path}`
        : t("sessions.tabs.miniAppFileIntegrityFailed");
    }
  }
  return cause instanceof Error ? cause.message : String(cause);
}

async function releaseOpening(instanceId: string, appId: string, openingLeaseId: string) {
  if (!openingLeaseId) return;
  await sharedControlPlaneClient.miniApps.releaseOpening(instanceId, appId, openingLeaseId).catch(() => undefined);
}

async function releaseLease() {
  if (leaseTimer) clearInterval(leaseTimer);
  leaseTimer = undefined;
  const currentLease = leaseId;
  leaseId = "";
  if (!currentLease) return;
  await releaseOpening(props.instanceId, props.appId, currentLease);
}

async function closeBridgeSession(sessionId = bridgeSessionId) {
  if (bridgeSessionId === sessionId) {
    bridgeHost?.close();
    bridgeSessionId = "";
    bridgeHost = undefined;
  }
  if (!sessionId) return;
  await sharedControlPlaneClient.miniApps.closeBridgeSession(props.instanceId, props.appId, sessionId).catch(() => undefined);
}

async function handleBridgeMessage(event: MessageEvent) {
  const source = frameElement.value?.contentWindow;
  if (!source || event.source !== source) return;
  if (event.data && typeof event.data === "object" && event.data.channel === MINI_APP_NAVIGATION_CHANNEL) {
    if (event.data.type === "departed") await handleFrameDeparture();
    return;
  }
  if (!bridgeHost) return;
  bridgeHost.acceptHandshake(event.data, event.ports?.[0]);
}

async function handleFrameLoad() {
  if (!frameLoaded) {
    frameLoaded = true;
    frameReady.value = true;
    return;
  }
  await handleFrameDeparture();
}

async function handleFrameDeparture() {
  if (!frameSrc.value) return;
  error.value = t("sessions.tabs.miniAppNavigationBlocked");
  frameSrc.value = "";
  await closeBridgeSession();
  await releaseLease();
}

async function load() {
  const generation = ++loadGeneration;
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  frameSrc.value = "";
  frameReady.value = false;
  frameLoaded = false;
  error.value = "";
  await closeBridgeSession();
  await releaseLease();
  try {
    const lease = await sharedControlPlaneClient.miniApps.acquireOpening(props.instanceId, props.appId, {
      clientRequestId: `mini-app-open-${createBrowserUuid()}`,
      expectedRevision: props.appRevision,
      frontendDigest: props.frontendDigest,
    });
    if (generation !== loadGeneration) {
      await releaseOpening(props.instanceId, props.appId, lease.leaseId);
      return;
    }
    leaseId = lease.leaseId;
    leaseTimer = setInterval(() => {
      void sharedControlPlaneClient.miniApps.renewOpening(props.instanceId, props.appId, leaseId).catch(() => undefined);
    }, 60_000);
    const handshakeNonce = `${createBrowserUuid()}${createBrowserUuid()}`;
    const bridgePromise = sharedControlPlaneClient.miniApps.createBridgeSession(props.instanceId, props.appId, {
      viewId: bridgeViewId,
      expectedRevision: props.appRevision,
      frontendDigest: props.frontendDigest,
    }).catch((cause) => {
      // The frontend package may not request Bridge access. Rendering remains
      // available while every actual Bridge call is still rejected server-side.
      console.warn("Mini-app Bridge session is unavailable.", cause);
      return undefined;
    });
    const packagePromise = miniAppFrontendLoader().load({
      instanceId: props.instanceId,
      appId: props.appId,
      revision: props.appRevision,
      digest: props.frontendDigest,
    }, signal);
    const [packageResult, bridgeResult] = await Promise.allSettled([packagePromise, bridgePromise]);
    if (generation !== loadGeneration) {
      const staleBridge = bridgeResult.status === "fulfilled" ? bridgeResult.value : undefined;
      if (staleBridge) await closeBridgeSession(staleBridge.id);
      return;
    }
    const bridgeSession = bridgeResult.status === "fulfilled" ? bridgeResult.value : undefined;
    if (packageResult.status === "rejected") {
      if (bridgeSession) await closeBridgeSession(bridgeSession.id);
      throw packageResult.reason;
    }
    if (bridgeSession) {
      bridgeSessionId = bridgeSession.id;
      bridgeHost = createMiniAppBridgePortHost({
        instanceId: props.instanceId,
        appId: props.appId,
        sessionId: bridgeSession.id,
        handshakeNonce,
        capabilities: bridgeSession.bridge,
        api: sharedControlPlaneClient.miniApps,
      });
    }
    const frontend = packageResult.value;
    const bridgeScript = bridgeSession
      ? createMiniAppBridgePortBootstrapScript(bridgeSession.backend, bridgeSession.bridge, handshakeNonce)
      : undefined;
    const materialized = await materializeMiniAppPackage(frontend.files, frontend.delivery.entry, { bridgeScript });
    if (generation !== loadGeneration) {
      if (bridgeSession) await closeBridgeSession(bridgeSession.id);
      return;
    }
    frameSrc.value = materialized.entryUrl;
  } catch (cause) {
    if (signal.aborted || generation !== loadGeneration) return;
    error.value = miniAppFrontendErrorMessage(cause);
    await closeBridgeSession();
    await releaseLease();
  }
}

watch(() => [props.appId, props.appRevision, props.frontendDigest, props.instanceId] as const, () => { void load(); });
onMounted(() => {
  window.addEventListener("message", handleBridgeMessage);
  void load();
});
onBeforeUnmount(() => {
  loadGeneration += 1;
  window.removeEventListener("message", handleBridgeMessage);
  controller?.abort();
  void closeBridgeSession();
  void releaseLease();
});
</script>

<style scoped>
.mini-app-surface { position: relative; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden; background: var(--terminal-bg); }
.mini-app-frame { display: block; width: 100%; height: 100%; min-height: 0; border: 0; background: transparent; opacity: 0; pointer-events: none; transition: opacity 140ms ease; }
.mini-app-frame[data-ready="true"] { opacity: 1; pointer-events: auto; }
.mini-app-state { position: absolute; z-index: 1; inset: 0; box-sizing: border-box; display: flex; width: 100%; height: 100%; align-items: center; justify-content: center; flex-direction: column; gap: 10px; padding: 24px; background: var(--terminal-bg); color: var(--text-muted); text-align: center; }
.mini-app-state[data-state="error"] { color: var(--status-danger); }
.mini-app-state strong { color: var(--text-strong); font-size: 13px; font-weight: 500; }
.mini-app-state span { max-width: 560px; font-size: 12px; overflow-wrap: anywhere; }
.mini-app-spinner { animation: mini-app-spin 1s linear infinite; }
@keyframes mini-app-spin { to { transform: rotate(360deg); } }
</style>
