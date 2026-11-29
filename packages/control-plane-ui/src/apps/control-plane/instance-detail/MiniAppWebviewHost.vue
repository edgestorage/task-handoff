<template>
  <section
    class="mini-app-surface"
    data-mini-app-surface
    data-render-mode="electron-debug"
    :data-instance-id="instanceId"
    :data-app-id="appId"
  >
    <webview
      v-if="entryDocumentUrl && partition"
      ref="guestElement"
      class="mini-app-webview"
      :data-ready="frameReady"
      :src="entryDocumentUrl"
      :partition="partition"
      :title="title"
      data-mini-app-webview
      @dom-ready="$emit('frameLoad')"
    />
    <div v-if="!entryDocumentUrl || !frameReady" class="mini-app-state" :data-state="error ? 'error' : 'loading'">
      <LoaderCircle v-if="!error" :size="24" class="mini-app-spinner" />
      <CircleAlert v-else :size="24" />
      <strong>{{ error ? t("sessions.tabs.miniAppLoadFailed") : debugStatus === "preparing" ? t("sessions.tabs.miniAppDebugPreparing") : t("sessions.tabs.miniAppDebugConnecting") }}</strong>
      <span v-if="error">{{ error }}</span>
      <Button v-if="error" variant="outline" size="sm" @click="$emit('retry')">{{ t("common.actions.retry") }}</Button>
    </div>
    <div v-if="debugStatus === 'ready'" class="mini-app-debug-toolbar">
      <span class="mini-app-debug-status">{{ t("sessions.tabs.miniAppDebugReady") }}</span>
      <Button variant="outline" size="sm" data-mini-app-debug-trace-toggle @click="traceOpen = !traceOpen">
        {{ t("sessions.tabs.miniAppDebugBackendTrace") }} · {{ backendTraces.length }}
      </Button>
      <Button variant="outline" size="sm" @click="$emit('openDevTools')">{{ t("sessions.tabs.miniAppDebugOpenDevTools") }}</Button>
    </div>
    <section v-if="traceOpen && debugStatus === 'ready'" class="mini-app-trace-panel" data-mini-app-debug-trace-panel>
      <header class="mini-app-trace-header">
        <div>
          <strong>{{ t("sessions.tabs.miniAppDebugBackendTrace") }}</strong>
          <span>{{ t("sessions.tabs.miniAppDebugBackendTraceHint") }}</span>
        </div>
        <Button variant="ghost" size="sm" @click="traceOpen = false">{{ t("common.actions.close") }}</Button>
      </header>
      <ScrollArea class="mini-app-trace-scroll" :horizontal="false">
        <div v-if="!backendTraces.length" class="mini-app-trace-empty">{{ t("sessions.tabs.miniAppDebugBackendTraceEmpty") }}</div>
        <article v-for="trace in backendTraces" :key="trace.requestId" class="mini-app-trace-entry" :data-trace-status="trace.status">
          <div class="mini-app-trace-entry-head">
            <code>{{ trace.method }}</code>
            <span class="mini-app-trace-state" :data-status="trace.status">
              {{ trace.status === "running" ? t("sessions.tabs.miniAppDebugTraceRunning") : trace.status === "succeeded" ? t("sessions.tabs.miniAppDebugTraceSucceeded") : t("sessions.tabs.miniAppDebugTraceFailed") }}
            </span>
          </div>
          <div class="mini-app-trace-meta">
            <span v-if="trace.durationMs !== undefined">{{ t("sessions.tabs.miniAppDebugTraceDuration", { duration: trace.durationMs }) }}</span>
            <span>{{ t("sessions.tabs.miniAppDebugTraceBytes", { input: trace.inputBytes, output: trace.resultBytes ?? 0 }) }}</span>
            <code class="mini-app-trace-request">{{ trace.requestId }}</code>
          </div>
          <div v-if="trace.errorCode" class="mini-app-trace-error">
            <code>{{ trace.errorCode }}</code>
            <pre v-if="trace.errorStack">{{ trace.errorStack }}</pre>
          </div>
          <div v-if="trace.hostCalls.length" class="mini-app-trace-section">
            <span>{{ t("sessions.tabs.miniAppDebugTraceHostCalls") }}</span>
            <ul>
              <li v-for="(call, index) in trace.hostCalls" :key="`${call.at}:${index}`">
                <code>{{ call.operation }}</code>
                <span>{{ call.capability }}</span>
                <span :data-outcome="call.outcome">{{ call.outcome }}</span>
              </li>
            </ul>
            <em v-if="trace.hostCallsTruncated">{{ t("sessions.tabs.miniAppDebugTraceTruncated") }}</em>
          </div>
          <div v-if="trace.stderr.length" class="mini-app-trace-section">
            <span>{{ t("sessions.tabs.miniAppDebugTraceStderr") }}</span>
            <pre>{{ trace.stderr.map((entry) => entry.line).join("\n") }}</pre>
            <em v-if="trace.stderrTruncated">{{ t("sessions.tabs.miniAppDebugTraceTruncated") }}</em>
          </div>
        </article>
      </ScrollArea>
    </section>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { CircleAlert, LoaderCircle } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import type { MiniAppDebugBackendInvocation } from "./miniAppDebugTrace";

defineProps<{
  appId: string;
  backendTraces: MiniAppDebugBackendInvocation[];
  debugStatus: string;
  entryDocumentUrl: string;
  error: string;
  frameReady: boolean;
  instanceId: string;
  partition: string;
  title: string;
}>();

defineEmits<{
  frameLoad: [];
  openDevTools: [];
  retry: [];
}>();

const { t } = useI18n();
const guestElement = ref<HTMLElement>();
const traceOpen = ref(false);
</script>

<style scoped>
.mini-app-surface { position: relative; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden; background: var(--terminal-bg); }
.mini-app-webview { display: flex; width: 100%; height: 100%; min-height: 0; border: 0; background: transparent; opacity: 0; pointer-events: none; transition: opacity 140ms ease; }
.mini-app-webview[data-ready="true"] { opacity: 1; pointer-events: auto; }
.mini-app-state { position: absolute; z-index: 1; inset: 0; box-sizing: border-box; display: flex; width: 100%; height: 100%; align-items: center; justify-content: center; flex-direction: column; gap: 10px; padding: 24px; background: var(--terminal-bg); color: var(--text-muted); text-align: center; }
.mini-app-state[data-state="error"] { color: var(--status-danger); }
.mini-app-state strong { color: var(--text-strong); font-size: 13px; font-weight: 500; }
.mini-app-state span { max-width: 560px; font-size: 12px; overflow-wrap: anywhere; }
.mini-app-spinner { animation: mini-app-spin 1s linear infinite; }
.mini-app-debug-toolbar { position: absolute; z-index: 2; top: 8px; right: 8px; display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 1px solid var(--border-subtle); border-radius: 8px; background: color-mix(in srgb, var(--terminal-bg) 88%, transparent); backdrop-filter: blur(8px); }
.mini-app-debug-status { color: var(--text-muted); font-size: 12px; }
.mini-app-trace-panel { position: absolute; z-index: 3; right: 8px; bottom: 8px; display: flex; width: min(680px, calc(100% - 16px)); height: min(48%, 420px); flex-direction: column; overflow: hidden; border: 1px solid var(--border-subtle); border-radius: 8px; background: color-mix(in srgb, var(--terminal-bg) 94%, transparent); box-shadow: 0 12px 36px rgb(0 0 0 / 24%); backdrop-filter: blur(10px); }
.mini-app-trace-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--border-subtle); }
.mini-app-trace-header div { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
.mini-app-trace-header strong { color: var(--text-strong); font-size: 13px; font-weight: 500; }
.mini-app-trace-header span { color: var(--text-muted); font-size: 12px; }
.mini-app-trace-scroll { min-height: 0; flex: 1; }
.mini-app-trace-scroll :deep([data-radix-scroll-area-viewport]) { padding: 8px; }
.mini-app-trace-empty { padding: 28px 12px; color: var(--text-muted); font-size: 12px; text-align: center; }
.mini-app-trace-entry { display: flex; flex-direction: column; gap: 7px; padding: 10px; border: 1px solid var(--border-subtle); border-radius: 7px; background: color-mix(in srgb, var(--terminal-bg) 80%, var(--surface-raised)); }
.mini-app-trace-entry + .mini-app-trace-entry { margin-top: 8px; }
.mini-app-trace-entry-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.mini-app-trace-entry-head code { min-width: 0; overflow: hidden; color: var(--text-strong); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.mini-app-trace-state { flex: none; font-size: 12px; }
.mini-app-trace-state[data-status="running"] { color: var(--status-warning); }
.mini-app-trace-state[data-status="succeeded"] { color: var(--status-success); }
.mini-app-trace-state[data-status="failed"] { color: var(--status-danger); }
.mini-app-trace-meta { display: flex; flex-wrap: wrap; gap: 6px 12px; color: var(--text-muted); font-size: 12px; }
.mini-app-trace-request { overflow-wrap: anywhere; }
.mini-app-trace-error { display: flex; flex-direction: column; gap: 4px; color: var(--status-danger); font-size: 12px; }
.mini-app-trace-error pre, .mini-app-trace-section pre { max-height: 160px; margin: 0; overflow: auto; padding: 7px 8px; border-radius: 6px; background: color-mix(in srgb, var(--terminal-bg) 88%, black); color: var(--text-muted); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.mini-app-trace-section { display: flex; flex-direction: column; gap: 4px; color: var(--text-muted); font-size: 12px; }
.mini-app-trace-section ul { display: flex; flex-direction: column; gap: 3px; margin: 0; padding: 0; list-style: none; }
.mini-app-trace-section li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: center; }
.mini-app-trace-section li code { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mini-app-trace-section li [data-outcome="allowed"] { color: var(--status-success); }
.mini-app-trace-section li [data-outcome="denied"], .mini-app-trace-section li [data-outcome="failed"] { color: var(--status-danger); }
.mini-app-trace-section em { color: var(--status-warning); font-style: normal; }
@keyframes mini-app-spin { to { transform: rotate(360deg); } }
</style>
