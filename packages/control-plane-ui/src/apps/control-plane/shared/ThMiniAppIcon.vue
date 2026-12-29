<template>
  <img v-if="src" :src="src" :width="size" :height="size" alt="" class="mini-app-icon" @error="src = undefined" />
  <Boxes v-else :size="fallbackSize ?? size" class="shrink-0" aria-hidden="true" />
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { Boxes } from "@lucide/vue";
import { loadThMiniAppIcon } from "@task-handoff/control-plane-client";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { sharedControlPlaneClient } from "../../../api/sharedClient";

const props = defineProps<{ app?: ThMiniAppRecord; size: number; fallbackSize?: number }>();
const src = ref<string>();
watch([
  () => props.app?.instanceId, () => props.app?.id, () => props.app?.revision,
  () => props.app?.icon, () => props.app?.status,
], async (_, __, onCleanup) => {
  src.value = undefined;
  if (!props.app?.icon || props.app.status !== "active") return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const icon = await loadThMiniAppIcon(sharedControlPlaneClient.thMiniApps, props.app, controller.signal).catch(() => undefined);
  if (!controller.signal.aborted) src.value = icon;
}, { immediate: true });
</script>

<style scoped>
.mini-app-icon { flex: none; object-fit: contain; border-radius: 20%; }
</style>
