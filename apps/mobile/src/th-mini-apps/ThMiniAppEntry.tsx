import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../components/Icon';
import { MenuView } from '../components/MenuView';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { mobileThMiniAppsAvailable, openThMiniAppCatalog } from './launch';

type Target = { id: string; name: string; capabilities?: unknown };

export function ThMiniAppEntry({ instances, instanceId }: { instances: readonly Target[]; instanceId?: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const targets = instances.filter((instance) => (!instanceId || instance.id === instanceId) && mobileThMiniAppsAvailable(instance.capabilities));
  if (!targets.length) return null;
  const single = targets.length === 1 ? targets[0] : undefined;
  const row = <Pressable accessibilityRole="button" accessibilityLabel={`${t('thMiniApps.title')}, ${single?.name ?? t('thMiniApps.chooseInstance')}`}
    onPress={single ? () => openThMiniAppCatalog(single.id) : undefined}
    style={({ pressed }) => [styles.row, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}>
    <Icon color={colors.primary} name="grid-outline" size={21} />
    <View style={styles.copy}>
      <Text style={[styles.title, { color: colors.text }]}>{t('thMiniApps.title')}</Text>
      <Text style={[styles.subtitle, { color: colors.textMuted }]}>{t('thMiniApps.sections')}</Text>
    </View>
    <Text numberOfLines={1} style={[styles.instance, { color: colors.textMuted }]}>{single?.name ?? t('thMiniApps.chooseInstance')}</Text>
    <Icon color={colors.textMuted} name={single ? 'chevron-forward' : 'chevron-down'} size={15} />
  </Pressable>;
  return <View style={styles.container}>{single ? row : <MenuView
    title={t('thMiniApps.chooseInstance')}
    actions={targets.map((instance) => ({ id: instance.id, title: instance.name, subtitle: instance.id, image: 'square.stack.3d.up' }))}
    onPressAction={({ nativeEvent }) => {
      if (targets.some((target) => target.id === nativeEvent.event)) openThMiniAppCatalog(nativeEvent.event);
    }}
  >{row}</MenuView>}</View>;
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: 20, paddingBottom: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 58, paddingHorizontal: 12, paddingVertical: 9, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12 },
  copy: { flex: 1, gap: 2 },
  title: { fontSize: 15, fontWeight: '500' },
  subtitle: { fontSize: 12, lineHeight: 17 },
  instance: { maxWidth: '36%', fontSize: 13 },
  pressed: { opacity: 0.65 },
});
