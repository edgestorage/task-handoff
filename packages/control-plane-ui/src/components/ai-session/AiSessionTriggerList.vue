<template>
  <AiSessionInlineList
    v-if="rows.length"
    :title="t('triggers.session.listTitle')"
    :summary="t('triggers.session.listHint')"
  >
    <template #icon>
      <Zap :size="14" aria-hidden="true" />
    </template>
    <li
      v-for="row in rows"
      :key="row.trigger.sessionTriggerId"
      :data-state="row.trigger.state"
      :data-script-status="row.runtimeStatus"
      :data-pending="row.trigger.pending ? 'true' : undefined"
    >
      <strong :title="row.trigger.name">{{ row.trigger.name }}</strong>
      <small>
        <span>{{ row.stateLabel }}</span>
        <template v-if="row.nextRunLabel"> · {{ row.nextRunLabel }}</template>
      </small>
      <small v-if="row.lastOutputLine" class="ai-session-trigger-output" :title="row.lastOutputLine">{{ row.lastOutputLine }}</small>
    </li>
  </AiSessionInlineList>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Zap } from "@lucide/vue";
import type { SessionTriggerView } from "@task-handoff/protocol/triggers";
import { formatDateTime } from "../../i18n/presentation";
import type { SupportedLocale } from "../../i18n/locale";
import AiSessionInlineList from "./AiSessionInlineList.vue";

const props = defineProps<{
  triggers: SessionTriggerView[];
}>();

const { locale, t } = useI18n();

const rows = computed(() => props.triggers.map((trigger) => {
  const showScriptRuntime = trigger.source?.type === "script" && trigger.state === "active";
  const runtimeStatus = showScriptRuntime ? trigger.scriptRuntime?.status : undefined;
  const lastOutputLine = showScriptRuntime ? trigger.scriptRuntime?.lastOutputLine : undefined;
  const pending = Boolean(trigger.pending);
  return {
    trigger,
    runtimeStatus,
    lastOutputLine,
    stateLabel: pending
      ? t("triggers.session.pending")
      : runtimeStatus
        ? t(`triggers.session.scriptStatus.${runtimeStatus}` as never)
        : t(`triggers.session.state.${trigger.state}` as never),
    nextRunLabel: trigger.state === "active" && trigger.nextRunAt
      ? t("triggers.session.nextRun", { time: formatDateTime(trigger.nextRunAt, locale.value as SupportedLocale) })
      : undefined,
  };
}));
</script>

<style scoped>
.ai-session-trigger-output {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
