import type { AiSessionTagColor } from '@task-handoff/protocol/ai-sessions';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { sessionTagColors } from './session-tag-colors';

export function AiSessionTaggedTitle({ children, tags }: { children: ReactNode; tags?: AiSessionTagColor[] }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  if (!tags?.length) return <>{children}</>;
  const label = t('sessions.colorTagsSummary', { colors: tags.map((tag) => t(`sessions.colorTag.${tag}`)).join(t('sessions.colorTagsSeparator')) });
  return <View style={styles.row}>
    <View style={styles.title}>{children}</View>
    <View accessible accessibilityLabel={label} accessibilityRole="image" style={styles.tags}>
      {tags.slice(0, 3).map((tag, index) => <View key={tag} style={[styles.dot, index > 0 && styles.dotOverlap, { backgroundColor: sessionTagColors[tag], zIndex: 3 - index }]} />)}
      {tags.length > 3 ? <Text style={[styles.count, styles.countAfterDots, { color: colors.textMuted }]}>+{tags.length - 3}</Text> : null}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', flexDirection: 'row', flexShrink: 1, gap: 5, minWidth: 0 },
  title: { flexShrink: 1, minWidth: 0 },
  tags: { alignItems: 'center', flexDirection: 'row', gap: 0 },
  dot: { borderColor: '#fff', borderRadius: 5, borderWidth: 1, height: 10, position: 'relative', width: 10 },
  dotOverlap: { marginLeft: -4 },
  count: { fontSize: 11 },
  countAfterDots: { marginLeft: 3 },
});
