<template>
  <AiSessionInlineList
    v-if="rows.length"
    :title="t('triggers.session.listTitle')"
    :summary="t('triggers.session.listHint')"
  >
    <template #icon>
      <Zap :size="14" aria-hidden="true" />
    </template>
    <li v-for="row in rows" :key="row.trigger.sessionTriggerId" :data-state="row.trigger.state">
      <strong :title="row.trigger.name">{{ row.trigger.name }}</strong>
      <small>
        <span>{{ row.stateLabel }}</span>
        <template v-if="row.nextRunLabel"> · {{ row.nextRunLabel }}</template>
      </small>
    </li>
  </AiSessionInlineList>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Zap } from "@lucide/vue";
import type { SessionTrigger } from "@task-handoff/protocol/triggers";
import { formatDateTime } from "../../i18n/presentation";
import type { SupportedLocale } from "../../i18n/locale";
import AiSessionInlineList from "./AiSessionInlineList.vue";

const props = defineProps<{
  triggers: SessionTrigger[];
}>();

const { locale, t } = useI18n();

const rows = computed(() => props.triggers.map((trigger) => ({
  trigger,
  stateLabel: t(`triggers.session.state.${trigger.state}` as never),
  nextRunLabel: trigger.state === "active" && trigger.nextRunAt
    ? t("triggers.session.nextRun", { time: formatDateTime(trigger.nextRunAt, locale.value as SupportedLocale) })
    : undefined,
})));
</script>
