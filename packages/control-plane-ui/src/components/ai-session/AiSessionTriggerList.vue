<template>
  <section
    v-if="rows.length"
    class="ai-session-trigger-list"
    :aria-label="t('triggers.session.listTitle')"
  >
    <header class="ai-session-trigger-list__head">
      <Zap :size="14" aria-hidden="true" />
      <div>
        <strong>{{ t("triggers.session.listTitle") }}</strong>
        <small>{{ t("triggers.session.listHint") }}</small>
      </div>
    </header>
    <ul class="ai-session-trigger-list__items">
      <li
        v-for="row in rows"
        :key="row.trigger.sessionTriggerId"
        class="ai-session-trigger-list__item"
        :data-state="row.trigger.state"
      >
        <span class="ai-session-trigger-list__copy">
          <strong :title="row.trigger.name">{{ row.trigger.name }}</strong>
          <small>
            <span>{{ row.stateLabel }}</span>
            <template v-if="row.nextRunLabel"> · {{ row.nextRunLabel }}</template>
          </small>
        </span>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Zap } from "@lucide/vue";
import type { SessionTrigger } from "@task-handoff/protocol/triggers";
import { formatDateTime } from "../../i18n/presentation";
import type { SupportedLocale } from "../../i18n/locale";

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

<style scoped>
.ai-session-trigger-list {
  display: grid;
  gap: 0;
  margin: 8px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--line-subtle);
  border-radius: 10px;
  background: var(--surface-subtle);
}

.ai-session-trigger-list__head {
  display: flex;
  align-items: flex-start;
  flex-wrap: nowrap;
  gap: 6px;
  min-width: 0;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line-subtle);
  color: var(--text-muted);
}

.ai-session-trigger-list__head > svg {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--brand-accent);
}

.ai-session-trigger-list__head > div {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  flex: 1 1 auto;
  gap: 2px 6px;
  min-width: 0;
}

.ai-session-trigger-list__head strong {
  flex: 0 0 auto;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
}

.ai-session-trigger-list__head small {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.3;
}

.ai-session-trigger-list__items {
  display: grid;
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ai-session-trigger-list__item {
  display: flex;
  align-items: flex-start;
  padding: 8px 0;
}

.ai-session-trigger-list__item:last-child {
  padding-bottom: 0;
}

.ai-session-trigger-list__item + .ai-session-trigger-list__item {
  border-top: 1px solid var(--line-subtle);
}

.ai-session-trigger-list__copy {
  display: grid;
  gap: 1px;
  min-width: 0;
}

.ai-session-trigger-list__copy strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-trigger-list__copy small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.3;
}
</style>
