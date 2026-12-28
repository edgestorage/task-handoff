<template>
  <div ref="terminalHost" @contextmenu="openSelectionMenu" />
</template>

<script setup lang="ts">
import { inject, onBeforeUnmount, ref, toRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { ComposerMentionCandidate } from "../../../components/ai-session/mentions";
import { terminalSelectionKey } from "../../../components/ai-session/terminalSelection";
import { desktopTerminalSelectionMenu } from "../../../lib/desktopBridge";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { useTerminalPreview } from "../useTerminalPreview";

const props = defineProps<{
  active: boolean;
  cacheKey: string;
  cacheScope: string;
  mention?: ComposerMentionCandidate;
  socketUrl: string;
}>();

const terminalHost = ref<HTMLElement | null>(null);
const cacheKey = toRef(props, "cacheKey");
const cacheScope = toRef(props, "cacheScope");
const socketUrl = toRef(props, "socketUrl");
const active = toRef(props, "active");
const { detachTerminalPreview, mountTerminalPreview, selection } = useTerminalPreview(cacheScope, cacheKey, socketUrl, terminalHost, active);
const composer = inject(terminalSelectionKey, undefined);
const { t } = useI18n();

async function openSelectionMenu(event: MouseEvent) {
  const showMenu = desktopTerminalSelectionMenu();
  if (!showMenu || event.defaultPrevented) return;
  const source = props.mention;
  const add = composer?.prepare(source, selection() || "");
  if (!add) return;
  event.preventDefault();
  try {
    if (!await showMenu() || !terminalHost.value || !props.active || props.mention?.path !== source?.path) return;
    if (!add()) showControlPlaneToast(t("sessions.composer.aiSessionUnavailable"), "error");
  } catch {
    showControlPlaneToast(t("sessions.composer.aiSessionUnavailable"), "error");
  }
}

watch(
  [active, cacheScope, cacheKey, socketUrl, terminalHost],
  ([active]) => {
    if (active) {
      void mountTerminalPreview();
    } else {
      detachTerminalPreview();
    }
  },
  { flush: "post", immediate: true },
);

onBeforeUnmount(detachTerminalPreview);
</script>
