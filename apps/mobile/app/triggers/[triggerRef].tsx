import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import type { ControlPlaneTriggerMutationFailure, ControlPlaneTriggerTemplateInput } from '@task-handoff/protocol/triggers';

import { Screen } from '../../src/components/Screen';
import { Icon, type IconName } from '../../src/components/Icon';
import { useMobileTheme } from '../../src/components/theme';
import { useActiveAiSessionsSnapshot } from '../../src/ai-sessions/use-active-sessions';
import { useI18n } from '../../src/i18n';
import { TriggerForm } from '../../src/triggers/TriggerForm';
import { mobileTriggerDirectory, mobileTriggerDirectoryEntry } from '../../src/triggers/directory';
import { triggerDraft, triggerSourceSummary } from '../../src/triggers/model';
import { useActiveTriggers } from '../../src/triggers/use-active-triggers';

export default function TriggerDetailRoute() {
  const { triggerRef } = useLocalSearchParams<{ triggerRef: string }>();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const triggers = useActiveTriggers();
  const aiSessions = useActiveAiSessionsSnapshot();
  const [editing, setEditing] = useState(false);
  const [choosingTarget, setChoosingTarget] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const item = mobileTriggerDirectoryEntry(mobileTriggerDirectory(
    triggers.state.snapshot,
    triggers.state.templates,
    triggers.state.templatesLoaded,
  ), triggerRef);
  if (!item) return <><Stack.Screen options={{ title: t('triggers.title') }} /><Screen><Text style={{ color: colors.textMuted }}>{t('triggers.notFound')}</Text></Screen></>;
  const deployments = item.group?.deployments ?? [];
  const recentRuns = item.group?.recentRuns ?? [];
  const editable = triggers.state.canMutate && item.ownedByControlPlane;
  const boundTargets = new Set(deployments.map((entry) => `${entry.instanceId}:${entry.deployment.target.aiSessionId}`));
  const availableTargets = (aiSessions?.instances ?? []).flatMap((entry) => entry.aiSessions.sessions
    .filter((session) => !boundTargets.has(`${entry.instanceId}:${session.id}`))
    .map((session) => ({ instanceId: entry.instanceId, session })));
  const partialFailureMessage = (failures: ControlPlaneTriggerMutationFailure[]) => {
    const targets = [...new Set(failures.map((failure) => failure.instanceId || failure.nodeId).filter(Boolean))];
    return t('triggers.partialFailure', { count: targets.length || failures.length, targets: targets.join(', ') });
  };
  const save = async (input: ControlPlaneTriggerTemplateInput) => {
    const result = await triggers.update(item.reference, input);
    if (result.partialFailures.length) Alert.alert(t('triggers.partialFailureTitle'), partialFailureMessage(result.partialFailures));
    setEditing(false);
  };
  const remove = () => Alert.alert(t('triggers.deleteTitle'), t('triggers.deleteDescription', { name: item.name }), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('common.remove'), style: 'destructive', onPress: () => { setBusy('delete'); setError(''); void triggers.remove(item.reference).then((result) => {
    if (result.partialFailures.length) {
      Alert.alert(t('triggers.partialFailureTitle'), partialFailureMessage(result.partialFailures), [{ text: t('common.continue'), onPress: () => router.back() }]);
      return;
    }
    router.back();
  }).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy('')); } }]);
  if (editing) return <><Stack.Screen options={{ title: t('triggers.edit') }} /><TriggerForm initial={triggerDraft(item)} onSubmit={save} submitLabel={t('common.save')} /></>;
  return <>
    <Stack.Screen options={{ title: item.name }} />
    <Screen>
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}><Text style={[styles.title, { color: colors.text }]}>{item.name}</Text>{item.description ? <Text style={[styles.body, { color: colors.textMuted }]}>{item.description}</Text> : null}<Text style={[styles.body, { color: colors.text }]}>{triggerSourceSummary(item.source)}</Text><Text style={[styles.code, { color: colors.textMuted }]}>{item.configHash}</Text></View>
      {error ? <Text style={[styles.body, { color: colors.error }]}>{error}</Text> : null}
      <Text style={[styles.heading, { color: colors.textMuted }]}>{t('triggers.deployments')}</Text>
      {!deployments.length ? <Text style={[styles.empty, { color: colors.textMuted }]}>{t('triggers.noDeployments')}</Text> : deployments.map((entry) => <View key={`${entry.instanceId}:${entry.deployment.deploymentId || entry.deployment.configHash}`} style={[styles.deployment, { backgroundColor: colors.surface, borderColor: colors.border }]}><View style={styles.deploymentCopy}><Text style={[styles.deploymentTitle, { color: colors.text }]}>{entry.instanceName}</Text><Text numberOfLines={1} style={[styles.body, { color: colors.textMuted }]}>{entry.deployment.target.aiSessionId} · {entry.runtime?.status || (entry.deployment.enabled ? 'idle' : 'disabled')}</Text>{entry.runtime?.lastError ? <Text style={[styles.body, { color: colors.error }]}>{entry.runtime.lastError}</Text> : null}</View><Pressable disabled={Boolean(busy) || !triggers.state.canMutate} onPress={() => { setBusy(`run:${entry.instanceId}`); setError(''); void triggers.run(entry.instanceId, item.configHash, entry.deployment.deploymentId).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy('')); }}><Icon color={colors.primary} name="play-circle-outline" size={25} /></Pressable>{item.ownedByControlPlane && entry.deployment.origin === 'control-plane' ? <Pressable disabled={Boolean(busy) || !triggers.state.canMutate} onPress={() => { setBusy(`unbind:${entry.instanceId}`); setError(''); void triggers.unbindSession(entry.instanceId, entry.deployment.target.aiSessionId, item.reference, entry.deployment.deploymentId).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy('')); }}><Icon color={colors.error} name="unlink-outline" size={23} /></Pressable> : null}</View>)}
      {editable && availableTargets.length ? <>
        <View style={styles.actions}><Action icon="link" label={choosingTarget ? t('triggers.hideSessions') : t('triggers.deployToSession')} onPress={() => setChoosingTarget((value) => !value)} /></View>
        {choosingTarget ? availableTargets.map(({ instanceId, session }) => <Pressable key={`${instanceId}:${session.id}`} disabled={Boolean(busy)} onPress={() => { setBusy(`bind:${instanceId}:${session.id}`); setError(''); void triggers.bindSession(instanceId, session.id, item.reference).then(() => setChoosingTarget(false)).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy('')); }} style={({ pressed }) => [styles.deployment, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}><View style={styles.deploymentCopy}><Text numberOfLines={1} style={[styles.deploymentTitle, { color: colors.text }]}>{session.title?.trim() || t('sessions.untitled')}</Text><Text numberOfLines={1} style={[styles.body, { color: colors.textMuted }]}>{instanceId}</Text></View><Icon color={colors.primary} name="link" size={23} /></Pressable>) : null}
      </> : null}
      {recentRuns.length ? <><Text style={[styles.heading, { color: colors.textMuted }]}>{t('triggers.recentRuns')}</Text>{recentRuns.slice(0, 5).map((run) => <View key={run.id} style={styles.run}><Text style={[styles.body, { color: run.status === 'failed' ? colors.error : colors.text }]}>{run.status}</Text><Text style={[styles.body, { color: colors.textMuted }]}>{run.instanceName || run.instanceId} · {new Date(run.startedAt).toLocaleString()}</Text></View>)}</> : null}
      {editable ? <View style={styles.actions}><Action icon="pencil" label={t('triggers.edit')} onPress={() => setEditing(true)} /><Action danger icon="trash-outline" label={t('triggers.delete')} onPress={remove} /></View> : null}
    </Screen>
  </>;
}

function Action({ danger, icon, label, onPress }: { danger?: boolean; icon: IconName; label: string; onPress(): void }) { const { colors } = useMobileTheme(); return <Pressable onPress={onPress} style={({ pressed }) => [styles.action, { backgroundColor: danger ? colors.errorSoft : colors.primarySoft }, pressed && styles.pressed]}><Icon color={danger ? colors.error : colors.primary} name={icon} size={18} /><Text style={[styles.actionText, { color: danger ? colors.error : colors.primary }]}>{label}</Text></Pressable>; }
const styles = StyleSheet.create({ card: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, gap: 8, padding: 15 }, title: { fontSize: 20, fontWeight: '700' }, body: { fontSize: 13, lineHeight: 18 }, code: { fontFamily: 'monospace', fontSize: 12 }, heading: { fontSize: 13, fontWeight: '600', paddingHorizontal: 4, textTransform: 'uppercase' }, deployment: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 12, padding: 13 }, deploymentCopy: { flex: 1, gap: 3 }, deploymentTitle: { fontSize: 15, fontWeight: '600' }, empty: { fontSize: 14, padding: 16, textAlign: 'center' }, run: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 5 }, actions: { flexDirection: 'row', gap: 10 }, action: { alignItems: 'center', borderRadius: 11, flex: 1, flexDirection: 'row', gap: 7, justifyContent: 'center', minHeight: 44 }, actionText: { fontSize: 15, fontWeight: '600' }, pressed: { opacity: 0.62 } });
