<template>
  <component :is="as" class="session-tagged-title">
    <slot />
    <span v-if="tags?.length" class="session-title-tags" role="img" :aria-label="label" :title="label">
      <span v-for="(color, index) in tags.slice(0, 3)" :key="color" class="session-title-tag-slot" :style="{ zIndex: 3 - index }">
        <AiSessionColorDot :color="color" />
      </span>
      <span v-if="tags.length > 3" class="session-title-tag-count" aria-hidden="true">+{{ tags.length - 3 }}</span>
    </span>
  </component>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionTagColor } from "@task-handoff/protocol/ai-sessions";
import AiSessionColorDot from "./AiSessionColorDot.vue";

const props = withDefaults(defineProps<{ tags?: AiSessionTagColor[]; as?: "span" | "div" }>(), { as: "span" });
const { t } = useI18n();
const label = computed(() => t("sessions.colorTags.summary", {
  colors: props.tags?.map((color) => t(`sessions.colorTags.${color}`)).join(t("sessions.colorTags.separator")),
}));
</script>

<style scoped>
.session-tagged-title {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
}
.session-tagged-title > :slotted(*) { min-width: 0; }
.session-tagged-title:not(:has(.session-title-tags)) { display: contents; }
.session-title-tags {
  display: inline-flex;
  align-items: center;
  gap: 0;
  flex: none;
  isolation: isolate;
  color: var(--ai-board-muted, currentColor);
  font-size: 11px;
  font-weight: 400;
  white-space: nowrap;
}
.session-title-tag-slot {
  position: relative;
  display: inline-flex;
  flex: none;
}
.session-title-tag-slot + .session-title-tag-slot { margin-left: -4px; }
.session-title-tag-count { margin-left: 3px; }
</style>
