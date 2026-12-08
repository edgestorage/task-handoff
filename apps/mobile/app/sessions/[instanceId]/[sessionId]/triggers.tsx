import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

import { Screen } from '../../../../src/components/Screen';
import { Icon } from '../../../../src/components/Icon';
import { useMobileTheme } from '../../../../src/components/theme';
import { useActiveDirectoryInstances } from '../../../../src/directories/use-directories';
import { useI18n } from '../../../../src/i18n';
import { mobileTriggerDirectory, mobileTriggerTemplateAvailable } from '../../../../src/triggers/directory';
import { triggerSourceSummary } from '../../../../src/triggers/model';
import { useActiveTriggers } from '../../../../src/triggers/use-active-triggers';
import { useSessionTriggers } from '../../../../src/triggers/use-session-triggers';

export default function SessionTriggersRoute() {
  const { instanceId, sessionId } = useLocalSearchParams<{ instanceId: string; sessionId: string }>();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const templates = useActiveTriggers();
  const instances = useActiveDirectoryInstances();
  const instance = instances.find((candidate) => candidate.id === instanceId);
  const sessionTriggers = useSessionTriggers(instanceId, sessionId);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const runAction = (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    void action()
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(''));
  };

  const applyTemplate = (templateId: string) => runAction(`template:${templateId}`, () => sessionTriggers.applyTemplate(templateId, {
    target: { type: 'ai-session', aiSessionId: sessionId },
  }));

  const cancel = (sessionTriggerId: string) => runAction(`cancel:${sessionTriggerId}`, () => sessionTriggers.cancel(sessionTriggerId));
  const remove = (sessionTriggerId: string) => runAction(`remove:${sessionTriggerId}`, () => sessionTriggers.remove(sessionTriggerId));
  const templateEntries = mobileTriggerDirectory(
    templates.state.snapshot,
    templates.state.templates,
    templates.state.templatesLoaded,
  ).filter((entry) => entry.templateId && entry.ownedByControlPlane
    && (!instance || mobileTriggerTemplateAvailable(instance.capabilities, entry.source)));

  return <>
    <Stack.Screen options={{ title: t('triggers.sessionTitle') }} />
    <Screen>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {error ? <Text style={[styles.message, { color: colors.error }]}>{error}</Text> : null}
        {sessionTriggers.state.phase === 'loading' && !sessionTriggers.triggers.length ? <ActivityIndicator color={colors.primary} style={styles.loading} /> : null}
        {!sessionTriggers.triggers.length && sessionTriggers.state.phase !== 'loading' ? <Text style={[styles.message, { color: colors.textMuted }]}>{t('triggers.sessionEmpty')}</Text> : null}
        {sessionTriggers.triggers.map((trigger) => {
          const cancellable = trigger.state === 'active' || trigger.state === 'paused';
          return <View key={trigger.sessionTriggerId} style={[styles.row, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <View style={styles.copy}>
              <View style={styles.titleRow}>
                <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{trigger.name}</Text>
                <Text style={[styles.state, { color: colors.textMuted }]}>{t(`triggers.state.${trigger.state}` as never)}</Text>
              </View>
              <Text numberOfLines={2} style={[styles.summary, { color: colors.textMuted }]}>{triggerSourceSummary(trigger.source)}</Text>
              <Text style={[styles.summary, { color: colors.textMuted }]}>{t('triggers.runsSummary', { accepted: trigger.runsAccepted, max: trigger.maxRuns ?? '∞' })}</Text>
            </View>
            <View style={styles.actions}>
              {cancellable ? <Pressable accessibilityLabel={t('triggers.cancel')} accessibilityRole="button" disabled={!templates.state.canMutate || Boolean(busy)} onPress={() => cancel(trigger.sessionTriggerId)} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
                {busy === `cancel:${trigger.sessionTriggerId}` ? <ActivityIndicator color={colors.primary} /> : <Icon color={colors.textMuted} name="stop-circle-outline" size={22} />}
              </Pressable> : null}
              <Pressable accessibilityLabel={t('triggers.delete')} accessibilityRole="button" disabled={!templates.state.canMutate || Boolean(busy)} onPress={() => remove(trigger.sessionTriggerId)} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
                {busy === `remove:${trigger.sessionTriggerId}` ? <ActivityIndicator color={colors.error} /> : <Icon color={colors.error} name="trash-outline" size={21} />}
              </Pressable>
            </View>
          </View>;
        })}

        {templateEntries.length ? <Text style={[styles.sectionTitle, { color: colors.textMuted }]}>{t('triggers.applyTemplate')}</Text> : null}
        {templateEntries.map((item) => <Pressable
          accessibilityRole="button"
          disabled={!templates.state.canMutate || Boolean(busy)}
          key={item.reference}
          onPress={() => applyTemplate(item.templateId!)}
          style={({ pressed }) => [styles.row, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}
        >
          <View style={styles.copy}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{item.name}</Text>
            <Text numberOfLines={2} style={[styles.summary, { color: colors.textMuted }]}>{triggerSourceSummary(item.source)}</Text>
          </View>
          {busy === `template:${item.templateId}` ? <ActivityIndicator color={colors.primary} /> : <Icon color={colors.textMuted} name="add-circle-outline" size={23} />}
        </Pressable>)}
      </ScrollView>
    </Screen>
  </>;
}

const styles = StyleSheet.create({
  content: { gap: 10, padding: 16, paddingBottom: 40 },
  row: { alignItems: 'center', borderRadius: 13, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 12, minHeight: 76, padding: 13 },
  copy: { flex: 1, gap: 4 },
  titleRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  title: { flex: 1, fontSize: 16, fontWeight: '600' },
  state: { fontSize: 12 },
  summary: { fontSize: 13, lineHeight: 18 },
  sectionTitle: { fontSize: 12, marginTop: 14, textTransform: 'uppercase' },
  actions: { flexDirection: 'row', gap: 4 },
  action: { alignItems: 'center', height: 40, justifyContent: 'center', width: 40 },
  message: { fontSize: 14, padding: 12, textAlign: 'center' },
  loading: { marginVertical: 24 },
  pressed: { opacity: 0.62 },
});
