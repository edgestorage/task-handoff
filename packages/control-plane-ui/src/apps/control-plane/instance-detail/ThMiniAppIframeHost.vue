<template>
  <section class="th-mini-app-surface" data-th-mini-app-surface :data-instance-id="instanceId" :data-app-id="appId">
    <iframe
      v-if="entryDocumentUrl"
      ref="frameElement"
      class="th-mini-app-frame"
      :data-ready="frameReady"
      :src="entryDocumentUrl"
      :title="title"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      data-th-mini-app-frame
      @load="$emit('frameLoad')"
    />
    <div v-if="!entryDocumentUrl || !frameReady" class="th-mini-app-state" :data-state="error ? 'error' : 'loading'">
      <LoaderCircle v-if="!error" :size="24" class="th-mini-app-spinner" />
      <CircleAlert v-else :size="24" />
      <strong>{{ error ? t("sessions.tabs.thMiniAppLoadFailed") : t("sessions.tabs.thMiniAppLoading") }}</strong>
      <span v-if="error">{{ error }}</span>
      <Button v-if="error" variant="outline" size="sm" @click="$emit('retry')">{{ t("common.actions.retry") }}</Button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { CircleAlert, LoaderCircle } from "@lucide/vue";
import { TH_MINI_APP_NAVIGATION_CHANNEL } from "@task-handoff/control-plane-client";
import { Button } from "../../../components/ui/button";

defineProps<{
  appId: string;
  entryDocumentUrl: string;
  error: string;
  frameReady: boolean;
  instanceId: string;
  title: string;
}>();

const emit = defineEmits<{
  bridgeMessage: [data: unknown, port: MessagePort | undefined];
  frameLoad: [];
  navigationDeparture: [];
  retry: [];
}>();

const { t } = useI18n();
const frameElement = ref<HTMLIFrameElement>();
defineExpose({ active: () => !document.hidden && document.hasFocus() && document.activeElement === frameElement.value
  && navigator.userActivation?.isActive !== false });

function handleWindowMessage(event: MessageEvent) {
  const source = frameElement.value?.contentWindow;
  if (!source || event.source !== source) return;
  if (event.data && typeof event.data === "object" && event.data.channel === TH_MINI_APP_NAVIGATION_CHANNEL) {
    if (event.data.type === "departed") emit("navigationDeparture");
    return;
  }
  emit("bridgeMessage", event.data, event.ports?.[0]);
}

onMounted(() => window.addEventListener("message", handleWindowMessage));
onBeforeUnmount(() => window.removeEventListener("message", handleWindowMessage));
</script>

<style scoped>
.th-mini-app-surface { position: relative; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden; background: var(--terminal-bg); }
.th-mini-app-frame { display: block; width: 100%; height: 100%; min-height: 0; border: 0; background: transparent; opacity: 0; pointer-events: none; transition: opacity 140ms ease; }
.th-mini-app-frame[data-ready="true"] { opacity: 1; pointer-events: auto; }
.th-mini-app-state { position: absolute; z-index: 1; inset: 0; box-sizing: border-box; display: flex; width: 100%; height: 100%; align-items: center; justify-content: center; flex-direction: column; gap: 10px; padding: 24px; background: var(--terminal-bg); color: var(--text-muted); text-align: center; }
.th-mini-app-state[data-state="error"] { color: var(--status-danger); }
.th-mini-app-state strong { color: var(--text-strong); font-size: 13px; font-weight: 500; }
.th-mini-app-state span { max-width: 560px; font-size: 12px; overflow-wrap: anywhere; }
.th-mini-app-spinner { animation: th-mini-app-spin 1s linear infinite; }
@keyframes th-mini-app-spin { to { transform: rotate(360deg); } }
</style>
