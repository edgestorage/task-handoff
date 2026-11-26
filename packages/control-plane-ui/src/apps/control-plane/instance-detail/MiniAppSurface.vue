<template>
  <section class="mini-app-surface" data-mini-app-surface :data-instance-id="instanceId" :data-app-id="appId">
    <iframe
      v-if="frameSrc"
      ref="frameElement"
      class="mini-app-frame"
      :src="frameSrc"
      :title="title"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      data-mini-app-frame
      @load="handleFrameLoad"
    />
    <div v-else class="mini-app-state" :data-state="error ? 'error' : 'loading'">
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
  createMiniAppBridgeBootstrapScript,
  createMiniAppBridgeHost,
  MINI_APP_NAVIGATION_CHANNEL,
} from "@task-handoff/control-plane-client";
import { Button } from "../../../components/ui/button";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { canHostSecureMiniAppBridge } from "../../../lib/desktopBridge";
import { createBrowserUuid } from "../../../lib/random-id";
import { materializeMiniAppPackage } from "./miniAppPackage.ts";

const props = defineProps<{
  appId: string;
  appRevision: number;
  frontendDigest: string;
  instanceId: string;
  title: string;
}>();

const { t } = useI18n();
const frameSrc = ref("");
const error = ref("");
const frameElement = ref<HTMLIFrameElement>();
let controller: AbortController | undefined;
let leaseId = "";
let leaseTimer: ReturnType<typeof setInterval> | undefined;
let bridgeSessionId = "";
let bridgeHost: ReturnType<typeof createMiniAppBridgeHost> | undefined;
let objectUrls: string[] = [];
let loadGeneration = 0;
let frameLoaded = false;
const bridgeViewId = `mini-app-view-${createBrowserUuid()}`;
const bridgeToken = `${createBrowserUuid()}${createBrowserUuid()}`;

function revokeUrls() {
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls = [];
}

async function verifiedFrontendBytes(file: { path: string; sizeBytes: number; digest: string }, downloaded: { body: Uint8Array; digest?: string }) {
  if (downloaded.body.byteLength !== file.sizeBytes) {
    throw new Error(`${t("sessions.tabs.miniAppFileIntegrityFailed")}: ${file.path}`);
  }
  if (downloaded.digest && downloaded.digest !== file.digest) {
    throw new Error(`${t("sessions.tabs.miniAppFileIntegrityFailed")}: ${file.path}`);
  }
  if (!globalThis.crypto?.subtle) throw new Error(t("sessions.tabs.miniAppFileIntegrityFailed"));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", downloaded.body.slice().buffer));
  const actual = `sha256:${[...digest].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  if (actual !== file.digest) throw new Error(`${t("sessions.tabs.miniAppFileIntegrityFailed")}: ${file.path}`);
  return downloaded.body;
}

async function releaseLease() {
  if (leaseTimer) clearInterval(leaseTimer);
  leaseTimer = undefined;
  const currentLease = leaseId;
  leaseId = "";
  if (!currentLease) return;
  await sharedControlPlaneClient.miniApps.releaseOpening(props.instanceId, props.appId, currentLease).catch(() => undefined);
}

async function closeBridgeSession(sessionId = bridgeSessionId) {
  if (bridgeSessionId === sessionId) {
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
  const response = await bridgeHost.handleMessage(event.data);
  if (response) source.postMessage(response, "*");
}

async function handleFrameLoad() {
  if (!frameLoaded) {
    frameLoaded = true;
    return;
  }
  await handleFrameDeparture();
}

async function handleFrameDeparture() {
  if (!frameSrc.value) return;
  error.value = t("sessions.tabs.miniAppNavigationBlocked");
  frameSrc.value = "";
  revokeUrls();
  await closeBridgeSession();
  await releaseLease();
}

async function load() {
  const generation = ++loadGeneration;
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  frameSrc.value = "";
  frameLoaded = false;
  error.value = "";
  revokeUrls();
  await closeBridgeSession();
  await releaseLease();
  try {
    const lease = await sharedControlPlaneClient.miniApps.acquireOpening(props.instanceId, props.appId, {
      clientRequestId: `mini-app-open-${createBrowserUuid()}`,
      expectedRevision: props.appRevision,
      frontendDigest: props.frontendDigest,
    });
    if (generation !== loadGeneration) return;
    leaseId = lease.leaseId;
    leaseTimer = setInterval(() => {
      void sharedControlPlaneClient.miniApps.renewOpening(props.instanceId, props.appId, leaseId).catch(() => undefined);
    }, 60_000);
    let bridgeSession: Awaited<ReturnType<typeof sharedControlPlaneClient.miniApps.createBridgeSession>> | undefined;
    // Browser sandboxes cannot synchronously cancel arbitrary location.href
    // assignments. Only expose sensitive Bridge data in the Electron host,
    // whose main process blocks subframe navigation before it starts.
    if (canHostSecureMiniAppBridge()) {
      try {
        bridgeSession = await sharedControlPlaneClient.miniApps.createBridgeSession(props.instanceId, props.appId, {
          viewId: bridgeViewId,
          expectedRevision: props.appRevision,
          frontendDigest: props.frontendDigest,
        });
      } catch (cause) {
        // The frontend package may not request Bridge access. Rendering remains
        // available while every actual Bridge call is still rejected server-side.
        console.warn("Mini-app Bridge session is unavailable.", cause);
      }
    }
    if (generation !== loadGeneration) {
      if (bridgeSession) await closeBridgeSession(bridgeSession.id);
      return;
    }
    if (bridgeSession) {
      bridgeSessionId = bridgeSession.id;
      bridgeHost = createMiniAppBridgeHost({
        instanceId: props.instanceId,
        appId: props.appId,
        sessionId: bridgeSession.id,
        token: bridgeToken,
        capabilities: bridgeSession.capabilities,
        api: sharedControlPlaneClient.miniApps,
      });
    }
    const delivery = await sharedControlPlaneClient.miniApps.frontend(props.instanceId, props.appId, signal);
    if (delivery.ref.digest !== props.frontendDigest) {
      throw new Error(t("sessions.tabs.miniAppRevisionMismatch"));
    }
    const downloads = await Promise.all(delivery.files.map(async (file) => ({
      path: file.path,
      bytes: await verifiedFrontendBytes(file, await sharedControlPlaneClient.miniApps.frontendFile(
        props.instanceId,
        props.appId,
        file.path,
        { revision: props.appRevision, digest: delivery.ref.digest },
        signal,
      )),
    })));
    if (generation !== loadGeneration) {
      if (bridgeSession) await closeBridgeSession(bridgeSession.id);
      return;
    }
    const bridgeScript = bridgeSession
      ? createMiniAppBridgeBootstrapScript(bridgeSession.capabilities, bridgeToken)
      : undefined;
    if (!downloads.some((file) => file.path === delivery.entry)) {
      throw new Error(t("sessions.tabs.miniAppEntryMissing"));
    }
    const materialized = await materializeMiniAppPackage(downloads.map((file) => ({
      path: file.path,
      bytes: file.bytes,
    })), delivery.entry, {
      bridgeScript,
      createObjectUrl: (blob) => {
        const url = URL.createObjectURL(blob);
        objectUrls.push(url);
        return url;
      },
    });
    frameSrc.value = materialized.entryUrl;
  } catch (cause) {
    if (signal.aborted || generation !== loadGeneration) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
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
  revokeUrls();
});
</script>

<style scoped>
.mini-app-surface { width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden; background: var(--terminal-bg); }
.mini-app-frame { display: block; width: 100%; height: 100%; min-height: 0; border: 0; background: #fff; }
.mini-app-state { box-sizing: border-box; display: flex; width: 100%; height: 100%; align-items: center; justify-content: center; flex-direction: column; gap: 10px; padding: 24px; color: var(--text-muted); text-align: center; }
.mini-app-state[data-state="error"] { color: var(--status-danger); }
.mini-app-state strong { color: var(--text-strong); font-size: 13px; font-weight: 500; }
.mini-app-state span { max-width: 560px; font-size: 12px; overflow-wrap: anywhere; }
.mini-app-spinner { animation: mini-app-spin 1s linear infinite; }
@keyframes mini-app-spin { to { transform: rotate(360deg); } }
</style>
