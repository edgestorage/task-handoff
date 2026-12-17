import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Zap } from 'lucide-react-native';
import type { AiSessionMessageTrigger, AiSessionMessageTriggerSourceType } from '@task-handoff/protocol/ai-sessions';

import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/messages';

const SOURCE_TYPE_KEYS: Record<AiSessionMessageTriggerSourceType, MessageKey> = {
  manual: 'sessions.triggerMessage.sourceTypes.manual',
  schedule: 'sessions.triggerMessage.sourceTypes.schedule',
  'file-change': 'sessions.triggerMessage.sourceTypes.fileChange',
  'ai-session': 'sessions.triggerMessage.sourceTypes.aiSession',
  script: 'sessions.triggerMessage.sourceTypes.script',
};

export function SessionUserMessageTriggerMessage({ trigger, prompt = '' }: { trigger: AiSessionMessageTrigger; prompt?: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const sourceLabel = t(SOURCE_TYPE_KEYS[trigger.sourceType]);
  const promptText = prompt.trim() ? prompt : '';
  const sourceLine = `${t('sessions.triggerMessage.source')}: ${sourceLabel}`;
  const details = [
    sourceLine,
    trigger.eventSummary,
    promptText ? `${t('sessions.triggerMessage.prompt')}\n${promptText}` : '',
  ].filter(Boolean).join('\n\n');
  const accessibilityLabel = [trigger.name, sourceLine, trigger.eventSummary].filter(Boolean).join(', ');

  return <Pressable
    accessibilityHint={promptText ? t('sessions.triggerMessage.viewPrompt') : undefined}
    accessibilityLabel={accessibilityLabel}
    accessibilityRole="button"
    hitSlop={6}
    onPress={() => Alert.alert(trigger.name, details, [{ text: t('common.cancel'), style: 'cancel' }])}
    style={({ pressed }) => [
      styles.card,
      { backgroundColor: colors.surfaceRaised, borderColor: colors.border },
      pressed && styles.pressed,
    ]}
    testID="session-user-trigger"
  >
    <View style={[styles.icon, { backgroundColor: colors.primarySoft }]}>
      <Zap color={colors.primary} size={14} />
    </View>
    <View style={styles.body}>
      <View style={styles.header}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{trigger.name}</Text>
        <View style={[styles.source, { backgroundColor: colors.surfaceHover, borderColor: colors.border }]}>
          <Text numberOfLines={1} style={[styles.sourceText, { color: colors.textMuted }]}>{sourceLabel}</Text>
        </View>
      </View>
      {promptText ? <Text numberOfLines={1} style={[styles.prompt, { color: colors.textMuted }]}>{promptText}</Text> : null}
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  card: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    gap: 9,
    maxWidth: '100%',
    minWidth: 240,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  icon: { alignItems: 'center', borderRadius: 8, height: 26, justifyContent: 'center', width: 26 },
  body: { flex: 1, gap: 2, minWidth: 0 },
  header: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  name: { flex: 1, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  source: { borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 6, paddingVertical: 1 },
  sourceText: { fontSize: 12, fontWeight: '400', lineHeight: 16 },
  prompt: { flexShrink: 1, fontSize: 12, fontWeight: '400', lineHeight: 16 },
  pressed: { opacity: 0.65 },
});
