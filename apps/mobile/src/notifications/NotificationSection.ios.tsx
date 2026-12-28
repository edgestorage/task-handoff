import { Button, Host, Label, List, Section, Text, Toggle } from '@expo/ui/swift-ui';
import { disabled, foregroundStyle, listStyle, tint } from '@expo/ui/swift-ui/modifiers';

import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import type { NotificationSectionProps } from './NotificationSection';

const icons = { enabled: 'bell', preview: 'eye', sound: 'speaker.wave.2', sessionCompletion: 'checkmark.circle', agent: 'bubble.left' } as const;

export function NotificationSection({ drawer, name, busy, ready, failed, retry, test, rows, personal }: NotificationSectionProps) {
  const { colors, dark } = useMobileTheme();
  const { t } = useI18n();
  const toggles = (items: NotificationSectionProps['rows']) => items.map((row) => (
        <Toggle key={row.key} label={row.label} systemImage={icons[row.key]} isOn={row.value}
          modifiers={[disabled(row.disabled)]} onIsOnChange={row.change} />
      ));
  const section = (<>
    {personal.length ? <Section title={t('notifications.center')}>{toggles(personal)}</Section> : null}
    {rows.length || failed || busy ? <Section title={drawer ? name : t('notifications.device')} footer={drawer ? undefined : <Text>{name}</Text>}>
      {ready ? toggles(rows) : null}
      {test ? (
        <Button label={t('notifications.test')} systemImage="paperplane" modifiers={[disabled(busy)]} onPress={test} />
      ) : null}
      {busy || (!ready && !failed) ? <Label title={t('common.loading')} systemImage="arrow.triangle.2.circlepath" /> : null}
      {failed ? <Label title={t('notifications.error')} systemImage="exclamationmark.triangle" modifiers={[foregroundStyle(colors.error)]} /> : null}
      {failed ? <Button label={t('common.retry')} systemImage="arrow.clockwise" onPress={retry} /> : null}
    </Section> : null}
  </>);
  if (!drawer) return section;
  return (
    <Host colorScheme={dark ? 'dark' : 'light'} seedColor={colors.primary} style={{ flex: 1 }}>
      <List modifiers={[listStyle('insetGrouped'), tint(colors.primary)]}>{section}</List>
    </Host>
  );
}
