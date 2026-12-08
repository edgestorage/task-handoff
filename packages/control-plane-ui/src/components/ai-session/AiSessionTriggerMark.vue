<template>
  <span
    class="ai-session-trigger-mark"
    role="img"
    :aria-label="t('triggers.session.activeMarker')"
    :title="t('triggers.session.activeMarker')"
  >
    <Zap :size="13" aria-hidden="true" />
  </span>
</template>

<script setup lang="ts">
import { Zap } from "@lucide/vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
</script>

<style scoped>
.ai-session-trigger-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  color: var(--brand-accent, var(--status-warning, var(--text-muted)));
  opacity: 0.78;
}
</style>
