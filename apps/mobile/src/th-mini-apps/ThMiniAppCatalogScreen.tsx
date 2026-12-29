import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { thMiniAppLibrarySections } from '@task-handoff/control-plane-client';
import { AnimatedSegmentedControl } from '../components/AnimatedSegmentedControl';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Screen } from '../components/Screen';
import { useMobileTheme } from '../components/theme';
import { useActiveDirectories } from '../directories/use-directories';
import { useI18n } from '../i18n';
import { mobileThMiniAppsAvailable, openThMiniApp } from './launch';
import { ThMiniAppStoreSection } from './ThMiniAppStoreSection';
import { ThMiniAppIcon } from './ThMiniAppIcon';
import { useInstanceThMiniApps } from './use-instance-th-mini-apps';
import { useSaveThMiniApp } from './use-save-th-mini-app';

type ViewMode = 'library' | 'store';

export function ThMiniAppCatalogScreen({ instanceId }: { instanceId: string }) {
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  const { state } = useActiveDirectories();
  const instance = state.instances.find((candidate) => candidate.id === instanceId);
  const available = mobileThMiniAppsAvailable(instance?.capabilities);
  const catalog = useInstanceThMiniApps(instanceId, 'catalog', available);
  const [view, setView] = useState<ViewMode>('library');
  const [query, setQuery] = useState('');
  const [storeQuery, setStoreQuery] = useState('');
  const { savingId, disabled, save } = useSaveThMiniApp(instanceId, catalog.refresh);
  if (!instance || !available) return <Screen contentContainerStyle={styles.center}>
    <EmptyState icon="apps-outline" message={t(instance ? 'thMiniApps.unavailable' : 'instance.notFound')} />
  </Screen>;
  const sections = thMiniAppLibrarySections(catalog.activeApps, query, locale);
  const searching = Boolean(query.trim());
  return <Screen maxContentWidth={760}>
    <View style={styles.context}>
      <Icon name="layers-outline" size={16} color={colors.textMuted} />
      <Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{instance.name}</Text>
    </View>
    <AnimatedSegmentedControl<ViewMode> accessibilityLabel={t('thMiniApps.title')} value={view} onChange={setView} options={[
      { label: t('thMiniApps.all'), value: 'library', testID: 'mini-library' },
      { label: t('thMiniApps.shop'), value: 'store', testID: 'mini-store' },
    ]} />
    {catalog.error ? <View accessibilityRole="alert" style={styles.context}>
      <Text style={[styles.meta, { color: colors.error }]}>{t('thMiniApps.loadFailed')}</Text>
      <Pressable accessibilityRole="button" onPress={catalog.refresh} style={styles.action}>
        <Text style={{ color: colors.primary }}>{t('common.retry')}</Text>
      </Pressable>
    </View> : null}
    {view === 'store' ? <ThMiniAppStoreSection instance={instance} thMiniApps={catalog} searchQuery={storeQuery} setSearchQuery={setStoreQuery} /> : <>
      <View style={[styles.search, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Icon name="search-outline" color={colors.textMuted} size={18} />
        <TextInput accessibilityLabel={t('thMiniApps.search')} placeholder={t('thMiniApps.search')} placeholderTextColor={colors.textMuted}
          autoCorrect={false} autoCapitalize="none" returnKeyType="search" value={query} onChangeText={setQuery} style={[styles.input, { color: colors.text }]} />
        {query ? <Pressable accessibilityRole="button" accessibilityLabel={t('thMiniApps.clearSearch')} onPress={() => setQuery('')} style={styles.action}>
          <Icon name="close-circle" color={colors.textMuted} size={18} />
        </Pressable> : null}
      </View>
      {!catalog.snapshot && catalog.loading ? <ActivityIndicator accessibilityLabel={t('thMiniApps.loading')} color={colors.primary} /> : null}
      {sections.map(({ key, apps }) => <View key={key} testID={`mini-section-${key}`}>
        <View style={styles.heading}>
          <Icon name={key === 'saved' ? 'star-outline' : 'time-outline'} color={colors.textMuted} size={17} />
          <Text accessibilityRole="header" style={[styles.name, { color: colors.text }]}>{t(key === 'saved' ? 'thMiniApps.mine' : 'thMiniApps.history')}</Text>
          <Text style={[styles.meta, { color: colors.textMuted }]}>{apps.length}</Text>
        </View>
        {apps.map((app) => <View key={app.id} style={[styles.row, { borderColor: colors.border }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={`${t('thMiniApps.open')}: ${app.name}`} onPress={() => openThMiniApp(instanceId, app.id)}
            style={({ pressed }) => [styles.open, pressed && styles.pressed]}>
            <View style={[styles.icon, { backgroundColor: colors.primarySoft }]}><ThMiniAppIcon app={app} /></View>
            <View style={styles.copy}>
              <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{app.name}</Text>
              <Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{app.description || app.storeOrigin?.version || t('thMiniApps.revision', { revision: app.revision })}</Text>
            </View>
            {key !== 'temporary' || !app.hasProject ? <Icon name="chevron-forward" color={colors.textMuted} size={16} /> : null}
          </Pressable>
          {key === 'temporary' && app.hasProject ? <Pressable accessibilityRole="button" accessibilityLabel={`${t('thMiniApps.save')}: ${app.name}`}
            accessibilityState={{ disabled, busy: savingId === app.id }} disabled={disabled} onPress={() => save(app)} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
            {savingId === app.id ? <ActivityIndicator color={colors.primary} /> : <Icon name="save-outline" color={colors.primary} />}
          </Pressable> : null}
        </View>)}
      </View>)}
      {!sections.length && !catalog.loading && !catalog.error ? <View style={styles.center}>
        <EmptyState icon={searching ? 'search-outline' : 'apps-outline'} message={t(searching ? 'thMiniApps.noResults' : 'thMiniApps.empty')} />
        <Pressable accessibilityRole="button" onPress={() => searching ? setQuery('') : setView('store')} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <Text style={{ color: colors.primary }}>{t(searching ? 'thMiniApps.clearSearch' : 'thMiniApps.store.open')}</Text>
        </Pressable>
      </View> : null}
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  context: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 6 },
  search: { flexDirection: 'row', alignItems: 'center', paddingLeft: 12, gap: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  input: { minHeight: 48, flex: 1, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  open: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minHeight: 64, paddingVertical: 10 },
  icon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  name: { fontSize: 15, fontWeight: '500', flexShrink: 1 },
  meta: { fontSize: 13, flexShrink: 1 },
  action: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
});
