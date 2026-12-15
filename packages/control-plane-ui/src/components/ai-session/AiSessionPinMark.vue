<template>
  <span
    class="ai-session-pin-mark"
    role="img"
    :aria-label="t('sessions.pinned')"
    :title="t('sessions.pinned')"
  >
    <Pin :size="13" aria-hidden="true" />
  </span>
</template>

<script setup lang="ts">
import { Pin } from "@lucide/vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
</script>

<style scoped>
.ai-session-pin-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  color: var(--ai-board-muted, currentColor);
  opacity: 0.78;
}
</style>
