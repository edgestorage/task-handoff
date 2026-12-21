import { Zap } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';

import type { SessionTriggerView } from '@task-handoff/protocol/triggers';

import { mobileWebMetric, mobileWebType } from '../components/mobile-web-typography';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/messages';
import { SessionEndInlineList } from './SessionEndInlineList';

export function SessionTriggerList({ locale, triggers }: { locale: string; triggers: readonly SessionTriggerView[] }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  if (!triggers.length) return null;

  return <SessionEndInlineList
    icon={<Zap color={colors.primary} size={mobileWebMetric(14)} />}
    summary={t('triggers.session.listHint')}
    testID="session-trigger-list"
    title={t('triggers.session.listTitle')}
  >
    {triggers.map((trigger) => {
      const showScriptRuntime = trigger.source?.type === 'script' && trigger.state === 'active';
      const runtimeStatus = showScriptRuntime ? trigger.scriptRuntime?.status : undefined;
      const lastOutputLine = showScriptRuntime ? trigger.scriptRuntime?.lastOutputLine : undefined;
      const pending = Boolean(trigger.pending);
      const nextRun = trigger.state === 'active' && trigger.nextRunAt
        ? t('triggers.session.nextRun', { time: formatNextRun(trigger.nextRunAt, locale) })
        : undefined;
      return <View
        key={trigger.sessionTriggerId}
        style={[styles.row, { borderTopColor: colors.workbenchCardBorder }]}
        testID={`session-trigger-${trigger.sessionTriggerId}`}
      >
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{trigger.name}</Text>
        <Text style={[styles.meta, { color: colors.textMuted }]}>
          {pending
            ? t('triggers.session.pending')
            : runtimeStatus
              ? t(`triggers.session.scriptStatus.${runtimeStatus}` as MessageKey)
              : t(`triggers.state.${trigger.state}` as MessageKey)}{nextRun ? ` · ${nextRun}` : ''}
        </Text>
        {lastOutputLine ? <Text
          ellipsizeMode="tail"
          numberOfLines={1}
          style={[styles.output, { color: colors.textMuted }]}
        >{lastOutputLine}</Text> : null}
      </View>;
    })}
  </SessionEndInlineList>;
}

function formatNextRun(value: string, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}

const styles = StyleSheet.create({
  row: { borderTopWidth: StyleSheet.hairlineWidth, gap: mobileWebMetric(1), minWidth: 0, paddingVertical: mobileWebMetric(8) },
  name: { fontSize: mobileWebType.meta, fontWeight: '500', lineHeight: mobileWebType.metaLine },
  meta: { fontSize: mobileWebType.small, fontWeight: '400', lineHeight: mobileWebType.smallLine },
  output: { fontSize: mobileWebType.small, fontWeight: '400', lineHeight: mobileWebType.smallLine },
});
