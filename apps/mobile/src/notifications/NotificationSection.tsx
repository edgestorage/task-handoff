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
  rows: {
    key: 'enabled' | 'preview' | 'sound';
    label: string;
    value: boolean;
    disabled: boolean;
    change(value: boolean): void;
  }[];
};

const icons = { enabled: 'notifications-outline', preview: 'eye-outline', sound: 'volume-high-outline' } as const;

export function NotificationSection({ drawer, name, busy, ready, failed, retry, test, rows }: NotificationSectionProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const section = <SettingsSection title={drawer ? name : t('notifications.title')} footer={drawer ? undefined : name}>
    {ready ? rows.map((row, index) => <Fragment key={row.key}>
      {index > 0 && <SettingsDivider />}
      <FieldRow icon={icons[row.key]}>
        <View style={styles.row}>
          <Text style={[styles.label, { color: row.disabled ? colors.textMuted : colors.text }]}>{row.label}</Text>
          <Switch accessibilityLabel={row.label} accessibilityState={{ disabled: row.disabled }} disabled={row.disabled} value={row.value} onValueChange={row.change}
            trackColor={{ false: colors.border, true: colors.primary }} />
        </View>
      </FieldRow>
    </Fragment>) : null}
    {test && <>
      <SettingsDivider />
      <CommandRow icon="paper-plane-outline" label={t('notifications.test')} disabled={busy} onPress={test} />
    </>}
    {(busy || (!ready && !failed)) && <ActivityIndicator style={styles.status} accessibilityLabel={t('common.loading')} />}
    {failed && <Text accessibilityRole="alert" style={[styles.status, { color: colors.error }]}>{t('notifications.error')}</Text>}
    {failed && !ready && <CommandRow icon="refresh" label={t('common.retry')} onPress={retry} />}
  </SettingsSection>;
  return drawer ? <ScrollView contentContainerStyle={styles.sheet}>{section}</ScrollView> : section;
}

const styles = StyleSheet.create({
  sheet: { padding: 20 },
  row: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingVertical: 6 },
  label: { flex: 1, fontSize: 15 },
  status: { padding: 14, fontSize: 14 },
});
