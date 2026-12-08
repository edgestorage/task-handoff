import { useMemo, useState } from 'react';
import { router, Stack } from 'expo-router';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Icon } from '../../src/components/Icon';
import {
  adaptiveContentContainerStyle,
  useAdaptiveContentLayout,
} from '../../src/components/adaptive-layout';
import { useMobileTheme } from '../../src/components/theme';
import { useI18n } from '../../src/i18n';
import { mobileTriggerDirectory } from '../../src/triggers/directory';
import { triggerSourceSummary } from '../../src/triggers/model';
import { useActiveTriggers } from '../../src/triggers/use-active-triggers';

export default function TriggerListRoute() {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const adaptive = useAdaptiveContentLayout();
  const triggers = useActiveTriggers();
  const [filter, setFilter] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const directory = useMemo(() => mobileTriggerDirectory(
    triggers.state.snapshot,
    triggers.state.templates,
    triggers.state.templatesLoaded,
  ), [triggers.state.snapshot, triggers.state.templates, triggers.state.templatesLoaded]);
  const items = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return directory.filter((item) => !query || `${item.name} ${item.configHash} ${item.source.type} ${triggerSourceSummary(item.source)}`.toLowerCase().includes(query));
  }, [directory, filter]);
  const refresh = () => { setRefreshing(true); void triggers.refresh().catch(() => undefined).finally(() => setRefreshing(false)); };
  return <>
    <Stack.Screen options={{
      title: t('triggers.title'),
      headerRight: triggers.state.canMutate ? () => <Pressable accessibilityLabel={t('triggers.create')} hitSlop={10} onPress={() => router.push('/triggers/new' as never)}><Icon color={colors.primary} name="add-circle-outline" size={23} /></Pressable> : undefined,
    }} />
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={adaptiveContentContainerStyle(styles.screen, adaptive.contentInsets)} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />} scrollIndicatorInsets={adaptive.scrollIndicatorInsets} style={[{ backgroundColor: colors.background }]}>
      <View style={styles.stats}>
        <Stat label={t('triggers.templates')} value={directory.length} />
        <Stat label={t('triggers.deployments')} value={directory.reduce((sum, item) => sum + (item.group?.deploymentCount ?? 0), 0)} />
        <Stat label={t('triggers.running')} value={directory.reduce((sum, item) => sum + (item.group?.runningCount ?? 0), 0)} />
        <Stat error label={t('triggers.errors')} value={directory.reduce((sum, item) => sum + (item.group?.errorCount ?? 0), 0)} />
      </View>
      <TextInput onChangeText={setFilter} placeholder={t('triggers.filter')} placeholderTextColor={colors.textMuted} style={[styles.search, { backgroundColor: colors.surface, borderColor: colors.border, color: colors.text }]} value={filter} />
      {triggers.state.phase === 'loading' ? <ActivityIndicator color={colors.primary} /> : null}
      {triggers.state.error ? <Text style={[styles.message, { color: colors.error }]}>{triggers.state.error}</Text> : null}
      {!items.length && triggers.state.phase !== 'loading' ? <Text style={[styles.message, { color: colors.textMuted }]}>{t('triggers.empty')}</Text> : null}
      {items.map((item) => <Pressable key={item.reference} onPress={() => router.push({ pathname: '/triggers/[triggerRef]' as never, params: { triggerRef: item.reference } })} style={({ pressed }) => [styles.card, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}>
        <View style={styles.cardHead}><View style={styles.cardCopy}><Text numberOfLines={1} style={[styles.cardTitle, { color: colors.text }]}>{item.name}</Text>{item.description ? <Text numberOfLines={2} style={[styles.description, { color: colors.textMuted }]}>{item.description}</Text> : null}</View><StatusBadge error={(item.group?.errorCount ?? 0) > 0} label={(item.group?.errorCount ?? 0) ? t('triggers.statusError') : (item.group?.runningCount ?? 0) ? t('triggers.statusRunning') : (item.group?.deploymentCount ?? 0) ? t('triggers.statusActive') : t('triggers.statusUndeployed')} /></View>
        <View style={styles.source}><Icon color={colors.textMuted} name={item.source.type === 'schedule' ? 'time-outline' : item.source.type === 'file-change' ? 'folder-outline' : item.source.type === 'script' ? 'terminal-outline' : 'sparkles'} size={15} /><Text numberOfLines={2} style={[styles.sourceText, { color: colors.textMuted }]}>{triggerSourceSummary(item.source)}</Text></View>
        <Text style={[styles.meta, { color: colors.textMuted }]}>{t('triggers.bindingSummary', { deployments: item.group?.deploymentCount ?? 0, enabled: item.group?.enabledCount ?? 0 })}</Text>
      </Pressable>)}
    </ScrollView>
  </>;
}

function Stat({ error, label, value }: { error?: boolean; label: string; value: number }) { const { colors } = useMobileTheme(); return <View style={[styles.stat, { backgroundColor: colors.surface }]}><Text style={[styles.statValue, { color: error && value ? colors.error : colors.text }]}>{value}</Text><Text style={[styles.statLabel, { color: colors.textMuted }]}>{label}</Text></View>; }
function StatusBadge({ error, label }: { error?: boolean; label: string }) { const { colors } = useMobileTheme(); return <View style={[styles.badge, { backgroundColor: error ? colors.errorSoft : colors.surface }]}><Text style={[styles.badgeText, { color: error ? colors.error : colors.textMuted }]}>{label}</Text></View>; }
const styles = StyleSheet.create({ screen: { gap: 12, padding: 16, paddingBottom: 40 }, stats: { flexDirection: 'row', gap: 8 }, stat: { alignItems: 'center', borderRadius: 12, flex: 1, gap: 2, paddingHorizontal: 4, paddingVertical: 10 }, statValue: { fontSize: 20, fontWeight: '700' }, statLabel: { fontSize: 12 }, search: { borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, fontSize: 16, minHeight: 42, paddingHorizontal: 12 }, card: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, gap: 10, padding: 14 }, cardHead: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 }, cardCopy: { flex: 1, gap: 3 }, cardTitle: { fontSize: 17, fontWeight: '700' }, description: { fontSize: 13, lineHeight: 18 }, badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4 }, badgeText: { fontSize: 12, fontWeight: '600' }, source: { alignItems: 'flex-start', flexDirection: 'row', gap: 7 }, sourceText: { flex: 1, fontSize: 13, lineHeight: 18 }, meta: { fontSize: 12 }, message: { fontSize: 14, padding: 20, textAlign: 'center' }, pressed: { opacity: 0.62 } });
