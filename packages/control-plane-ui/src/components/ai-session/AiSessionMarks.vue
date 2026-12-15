<template>
  <span v-if="visible" class="ai-session-marks">
    <AiSessionPinMark v-if="pinned" />
    <AiSessionTriggerMark v-if="triggered" />
    <span v-if="tags?.length" class="ai-session-color-marks" role="img" :aria-label="colorLabel" :title="colorLabel">
      <span
        v-for="(color, index) in tags.slice(0, 3)"
        :key="color"
        class="ai-session-color-slot"
        :style="{ zIndex: 3 - index }"
      >
        <AiSessionColorDot :color="color" />
      </span>
      <span v-if="tags.length > 3" class="ai-session-color-count" aria-hidden="true">+{{ tags.length - 3 }}</span>
    </span>
    <span
      v-if="unread"
      class="ai-session-unread-mark"
      role="img"
      :aria-label="t('sessions.actions.unread')"
      :title="t('sessions.actions.unread')"
    />
  </span>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionTagColor } from "@task-handoff/protocol/ai-sessions";
import AiSessionColorDot from "./AiSessionColorDot.vue";
import AiSessionPinMark from "./AiSessionPinMark.vue";
import AiSessionTriggerMark from "./AiSessionTriggerMark.vue";

const props = withDefaults(defineProps<{
  pinned?: boolean;
  triggered?: boolean;
  tags?: AiSessionTagColor[];
  unread?: boolean;
}>(), {
  pinned: false,
  triggered: false,
  unread: false,
});

const { t } = useI18n();
const visible = computed(() => Boolean(props.pinned || props.triggered || props.tags?.length || props.unread));
const colorLabel = computed(() => t("sessions.colorTags.summary", {
  colors: props.tags?.map((color) => t(`sessions.colorTags.${color}`)).join(t("sessions.colorTags.separator")),
}));
</script>

<style scoped>
.ai-session-marks {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  gap: 3px;
  height: 16px;
  line-height: 1;
  white-space: nowrap;
}
.ai-session-color-marks {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 0;
  height: 16px;
  isolation: isolate;
  color: var(--ai-board-muted, currentColor);
  font-size: 11px;
  font-weight: 400;
  white-space: nowrap;
}
.ai-session-color-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}
.ai-session-color-slot + .ai-session-color-slot { margin-left: -4px; }
.ai-session-color-count { margin-left: 3px; }
.ai-session-unread-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 7px;
  height: 16px;
}
.ai-session-unread-mark::before {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--status-info);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--status-info) 18%, transparent);
  content: "";
}
</style>
