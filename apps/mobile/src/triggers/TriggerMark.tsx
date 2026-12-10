import { StyleSheet, View } from 'react-native';

import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

export function TriggerMark({ size = 13, testID = 'session-trigger-mark' }: { size?: number; testID?: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return <View
    accessibilityLabel={t('triggers.session.activeMarker')}
    accessibilityRole="image"
    accessible
    style={styles.mark}
    testID={testID}
  >
    <Icon color={colors.noticeText} name="flash" size={size} />
  </View>;
}

const styles = StyleSheet.create({
  mark: { alignItems: 'center', flexShrink: 0, height: 16, justifyContent: 'center', width: 16 },
});
