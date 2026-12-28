import { Fragment } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { useMobileTheme } from '../components/theme';
import { CommandRow, FieldRow, SettingsDivider, SettingsSection } from '../control-plane/CloudAccountSettingsUI';
import { useI18n } from '../i18n';

export type NotificationSectionProps = {
  drawer: boolean;
  name: string;
  busy: boolean;
  ready: boolean;
  failed: boolean;
  retry(): void;
  test?(): void;
  personal: NotificationRow[];
  rows: NotificationRow[];
};

type NotificationRow = {
    key: 'enabled' | 'preview' | 'sound' | 'sessionCompletion' | 'agent';
    label: string;
    value: boolean;
    disabled: boolean;
    change(value: boolean): void;
};

const icons = { enabled: 'notifications-outline', preview: 'eye-outline', sound: 'volume-high-outline', sessionCompletion: 'checkmark-circle-outline', agent: 'chatbubble-outline' } as const;

export function NotificationSection({ drawer, name, busy, ready, failed, retry, test, rows, personal }: NotificationSectionProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const toggles = (items: NotificationRow[]) => items.map((row, index) => <Fragment key={row.key}>
      {index > 0 && <SettingsDivider />}
      <FieldRow icon={icons[row.key]}>
        <View style={styles.row}>
          <Text style={[styles.label, { color: row.disabled ? colors.textMuted : colors.text }]}>{row.label}</Text>
          <Switch accessibilityLabel={row.label} accessibilityState={{ disabled: row.disabled }} disabled={row.disabled} value={row.value} onValueChange={row.change}
            trackColor={{ false: colors.border, true: colors.primary }} />
        </View>
      </FieldRow>
    </Fragment>);
  const section = <>
    {!!personal.length && <SettingsSection title={t('notifications.center')}>{toggles(personal)}</SettingsSection>}
    {(!!rows.length || failed || busy) && <SettingsSection title={drawer ? name : t('notifications.device')} footer={drawer ? undefined : name}>
    {ready && toggles(rows)}
    {test && <>
      <SettingsDivider />
      <CommandRow icon="paper-plane-outline" label={t('notifications.test')} disabled={busy} onPress={test} />
    </>}
    {(busy || (!ready && !failed)) && <ActivityIndicator style={styles.status} accessibilityLabel={t('common.loading')} />}
    {failed && <Text accessibilityRole="alert" style={[styles.status, { color: colors.error }]}>{t('notifications.error')}</Text>}
    {failed && <CommandRow icon="refresh" label={t('common.retry')} onPress={retry} />}
  </SettingsSection>}</>;
  return drawer ? <ScrollView contentContainerStyle={styles.sheet}>{section}</ScrollView> : section;
}

const styles = StyleSheet.create({
  sheet: { padding: 20 },
  row: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingVertical: 6 },
  label: { flex: 1, fontSize: 15 },
  status: { padding: 14, fontSize: 14 },
});
