import { useCallback, useContext, useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import type { AiSessionConversationAttachment } from '@task-handoff/protocol/ai-sessions';

import { AttachmentImage } from './AttachmentImage';
import { formatMobileAttachmentBytes } from './attachments';
import { useMobileTheme } from '../components/theme';
import { Icon } from '../components/Icon';
import { useI18n } from '../i18n';
import { forgetAttachmentImage, SessionMediaContext, useRemoteSessionImage } from './session-media';

function attachmentKey(instanceId: string, sessionId: string, messageId: string, attachmentId: string) {
  return JSON.stringify([instanceId, sessionId, messageId, attachmentId]);
}

export function MessageAttachments({ messageId, attachments }: { messageId: string; attachments: readonly AiSessionConversationAttachment[] }) {
  const scope = useContext(SessionMediaContext);
  useEffect(() => {
    if (!scope?.client) return;
    for (const attachment of attachments) {
      if (attachment.contentState !== 'available') {
        forgetAttachmentImage({ client: scope.client, key: attachmentKey(scope.instanceId, scope.sessionId, messageId, attachment.id) });
      }
    }
  }, [attachments, messageId, scope]);
  const { colors } = useMobileTheme();
  const { t, locale } = useI18n();
  return <View style={styles.list}>{attachments.map((attachment) => attachment.kind === 'image' && attachment.contentState === 'available' && scope?.client
    ? <RemoteImage attachment={attachment} client={scope.client} instanceId={scope.instanceId} key={attachment.id} messageId={messageId} sessionId={scope.sessionId} />
    : <View key={attachment.id} style={[styles.file, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Icon color={colors.textMuted} name={attachment.kind === 'image' ? 'image-outline' : 'document-text-outline'} size={18} />
      <View style={styles.copy}><Text numberOfLines={1} style={[styles.meta, { color: colors.text }]}>{attachment.name}</Text><Text style={[styles.meta, { color: colors.textMuted }]}>{attachment.contentState === 'available' ? formatMobileAttachmentBytes(attachment.size, locale) : t(attachment.contentState === 'expired' ? 'attachments.expired' : 'attachments.missing')}</Text></View>
    </View>)}</View>;
}

function RemoteImage({ attachment, client, instanceId, sessionId, messageId }: { attachment: AiSessionConversationAttachment; client: ControlPlaneClient; instanceId: string; sessionId: string; messageId: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const attachmentId = attachment.id;
  const load = useCallback((signal: AbortSignal) => client.aiSessions.attachmentContent(instanceId, sessionId, messageId, attachmentId, signal), [client, instanceId, sessionId, messageId, attachmentId]);
  const state = useRemoteSessionImage(load, attachment.mime, { client, key: attachmentKey(instanceId, sessionId, messageId, attachmentId) });
  if (state.uri) return <AttachmentImage name={attachment.name} uri={state.uri} onRetryLoad={state.retry} />;
  return <Pressable accessibilityLabel={state.failed ? t('common.retry') : t('common.loading')} accessibilityRole="button" disabled={!state.failed} onPress={state.retry} style={({ pressed }) => [styles.placeholder, { borderColor: colors.border, backgroundColor: colors.surface }, pressed && { opacity: 0.65 }]}>
    {state.failed ? <Text style={[styles.meta, { color: colors.error }]}>{t('common.retry')}</Text> : <ActivityIndicator color={colors.primary} />}
  </Pressable>;
}

const styles = StyleSheet.create({
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8, maxWidth: '100%' },
  placeholder: { width: 64, height: 64, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, padding: 10, maxWidth: 280 },
  copy: { flexShrink: 1 },
  meta: { fontSize: 12, lineHeight: 18 },
});
