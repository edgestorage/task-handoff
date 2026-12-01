import { RotateCcw } from 'lucide-react-native';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from '../components/Icon';
import { mobileWebType } from '../components/mobile-web-typography';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { AttachmentImage } from './AttachmentImage';
import { formatMobileAttachmentBytes, formatMobileTextLength, type MobilePendingAttachment } from './attachments';

export type ComposerAttachment = Pick<MobilePendingAttachment, 'localId' | 'kind' | 'name' | 'size' | 'previewUri' | 'textPresentation' | 'progress' | 'error' | 'retryLocal'>
  & Partial<Pick<MobilePendingAttachment, 'phase'>>;

export function ComposerAttachments<Attachment extends ComposerAttachment>({ attachments, disabled = false, onRemove, onRetry }: {
  attachments: readonly Attachment[];
  disabled?: boolean;
  onRemove(attachment: Attachment): void;
  onRetry?(attachment: Attachment): void;
}) {
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  if (!attachments.length) return null;
  return <View style={styles.list} testID="composer-attachments">{attachments.map((attachment) => {
    const bytes = formatMobileAttachmentBytes(attachment.size, locale);
    const textLength = attachment.textPresentation && t('composer.textLength', { count: formatMobileTextLength(attachment.textPresentation.codePointLength, locale) });
    const summary = attachment.textPresentation && (attachment.textPresentation.summary || t('composer.blankPastedText'));
    const uploading = attachment.phase === 'uploading';
    const failed = attachment.phase === 'failed' || attachment.phase === 'result-unknown';
    const progress = attachment.progress ?? 0;
    const status = uploading && progress > 0 ? `${Math.round(progress * 100)}%` : attachment.phase;
    return <View key={attachment.localId} style={[styles.row, { backgroundColor: colors.surface }]}>
      {attachment.kind === 'image' && attachment.previewUri ? <AttachmentImage compact name={attachment.name} uri={attachment.previewUri} /> : <Icon color={colors.textMuted} name={attachment.kind === 'image' ? 'image-outline' : 'document-text-outline'} size={17} />}
      <View accessible accessibilityLabel={attachment.textPresentation ? `${attachment.name}, ${summary}, ${textLength}, ${bytes}` : attachment.name} style={styles.copy}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{attachment.name}</Text>
        {summary ? <Text numberOfLines={1} style={[styles.meta, { color: colors.text }]}>{summary}</Text> : null}
        <Text numberOfLines={1} style={[styles.meta, { color: failed ? colors.error : colors.textMuted }]}>
          {[textLength, bytes, status].filter(Boolean).join(' · ')}
        </Text>
        {attachment.error ? <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[styles.error, { color: colors.error }]}>{attachment.error}</Text> : null}
      </View>
      {uploading ? <View style={styles.progress}><ActivityIndicator color={colors.primary} size="small" /></View> : null}
      {onRetry && attachment.retryLocal && !uploading ? <Pressable accessibilityLabel={t('common.retry')} accessibilityRole="button" hitSlop={8} onPress={() => onRetry(attachment)}><RotateCcw color={colors.primary} size={16} /></Pressable> : null}
      <Pressable accessibilityLabel={t('workspace.removeAttachment', { name: attachment.name })} accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} hitSlop={8} onPress={() => onRemove(attachment)} style={disabled ? styles.disabled : undefined}>
        <Icon color={colors.textMuted} name="close-circle" size={17} />
      </Pressable>
    </View>;
  })}</View>;
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  row: { alignItems: 'center', borderRadius: 10, flexDirection: 'row', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  copy: { flex: 1, minWidth: 0 },
  name: { fontSize: mobileWebType.meta, fontWeight: '500', lineHeight: mobileWebType.metaLine },
  meta: { fontSize: 12, fontWeight: '400', lineHeight: 17 },
  error: { fontSize: mobileWebType.meta, lineHeight: mobileWebType.metaLine },
  progress: { alignItems: 'center', height: 20, justifyContent: 'center', width: 20 },
  disabled: { opacity: 0.4 },
});
