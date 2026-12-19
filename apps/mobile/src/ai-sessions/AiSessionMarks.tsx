import type { AiSessionTagColor } from '@task-handoff/protocol/ai-sessions';
import { Pin } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';

import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { TriggerMark } from '../triggers/TriggerMark';
import { sessionTagColors } from './session-tag-colors';

export function AiSessionMarks({ pinned, tags, triggered, unread }: { pinned?: boolean; tags?: AiSessionTagColor[]; triggered?: boolean; unread?: boolean }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  if (!pinned && !triggered && !unread && !tags?.length) return null;
  const label = tags?.length
    ? t('sessions.colorTagsSummary', { colors: tags.map((tag) => t(`sessions.colorTag.${tag}`)).join(t('sessions.colorTagsSeparator')) })
    : '';
  return <View style={styles.marks} testID="session-marks">
    {pinned ? <View accessible accessibilityLabel={t('sessions.pinned')} accessibilityRole="image" style={[styles.slot, styles.markOpacity]} testID="session-pin-mark">
      <Pin accessible={false} color={colors.textMuted} size={13} />
    </View> : null}
    {triggered ? <TriggerMark /> : null}
    {tags?.length ? <View accessible accessibilityLabel={label} accessibilityRole="image" style={styles.tags} testID="session-color-marks">
      {tags.slice(0, 3).map((tag, index) => <View key={tag} style={[styles.dot, index > 0 && styles.dotOverlap, { backgroundColor: sessionTagColors[tag], zIndex: 3 - index }]} />)}
      {tags.length > 3 ? <Text style={[styles.count, styles.countAfterDots, { color: colors.textMuted }]}>+{tags.length - 3}</Text> : null}
    </View> : null}
    {unread ? <View accessible accessibilityLabel={t('sessions.unread')} accessibilityRole="image" style={styles.unread} testID="session-unread-mark">
      <View style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  marks: { alignItems: 'center', flexDirection: 'row', flexShrink: 0, gap: 3, height: 16 },
  slot: { alignItems: 'center', height: 16, justifyContent: 'center', width: 16 },
  markOpacity: { opacity: 0.78 },
  tags: { alignItems: 'center', flexDirection: 'row', height: 16 },
  dot: { borderColor: '#fff', borderRadius: 5, borderWidth: 1, height: 10, width: 10 },
  dotOverlap: { marginLeft: -4 },
  count: { fontSize: 11 },
  countAfterDots: { marginLeft: 3 },
  unread: { alignItems: 'center', height: 16, justifyContent: 'center', width: 8 },
  unreadDot: { borderRadius: 999, height: 7, width: 7 },
});
