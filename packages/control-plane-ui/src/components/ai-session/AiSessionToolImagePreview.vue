<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Tooltip, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { acquireAttachmentImage, attachmentImageState, releaseAttachmentImage, retryAttachmentImage } from "./attachmentImageCache";
import AiSessionImageHoverContent from "./AiSessionImageHoverContent.vue";
import AiSessionImagePreview from "./AiSessionImagePreview.vue";

const props = defineProps<{ url: string; name: string }>();
const { t } = useI18n();
const hovering = ref(false);
const open = ref(false);
const acquired = ref(false);
let trigger: HTMLElement | undefined;
const image = computed(() => acquired.value ? attachmentImageState(props.url) : undefined);
const status = computed(() => image.value?.status === "error"
  ? t("sessions.timeline.attachmentMissing")
  : t("sessions.composer.loading"));

function load() {
  if (acquired.value) return;
  acquired.value = true;
  acquireAttachmentImage(props.url);
}

function setHovering(value: boolean) {
  hovering.value = value && !open.value;
  if (hovering.value) load();
}

function openPreview(event: MouseEvent) {
  trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  hovering.value = false;
  open.value = true;
  load();
  if (image.value?.status === "error") void retryAttachmentImage(props.url);
}

function closePreview(value: boolean) {
  if (value) return;
  open.value = false;
  void nextTick(() => trigger?.focus({ preventScroll: true }));
}

onBeforeUnmount(() => { if (acquired.value) releaseAttachmentImage(props.url); });
</script>

<template>
  <TooltipProvider :delay-duration="200">
    <Tooltip :open="hovering" @update:open="setHovering">
      <TooltipTrigger as-child>
        <slot :open-preview="openPreview" />
      </TooltipTrigger>
      <AiSessionImageHoverContent :src="image?.src" :alt="name">
        <div class="ai-session-tool-image-hover-status" role="status">{{ status }}</div>
      </AiSessionImageHoverContent>
    </Tooltip>
  </TooltipProvider>
  <AiSessionImagePreview v-if="open" :open="open" :src="image?.src" :alt="name" :status="status" @update:open="closePreview" />
</template>

<style scoped>
.ai-session-tool-image-hover-status { padding: 8px 12px; font-size: 13px; }
</style>
