<script setup lang="ts">
import { Target } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import AiSessionInlineLabel from "./AiSessionInlineLabel.vue";

defineProps<{ objective: string }>();
const { t } = useI18n();
</script>

<template>
  <AiSessionInlineLabel
    kind="goal"
    :icon="Target"
    :display-name="t('sessions.goal.triggered')"
    :detail="objective"
  />
</template>
