import { useCallback, useContext } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';

import type { MarkdownImageProps } from '../components/markdown-image';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { AttachmentImage } from './AttachmentImage';
import { SessionMediaContext, useRemoteSessionImage } from './session-media';

export function SessionMarkdownImage({ path, name }: MarkdownImageProps) {
  const { client, instanceId, sessionId } = useContext(SessionMediaContext) ?? {};
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const load = useCallback(async (signal: AbortSignal) => {
    if (!client || !instanceId || !sessionId) throw new Error('Missing session image scope');
    const response = await client.repository.runtimeFileContent({ instanceId, sessionId, sessionKind: 'ai-session' }, path, { signal });
    if (!response.contentType?.toLowerCase().startsWith('image/')) throw new Error('Expected image content');
    return response;
  }, [client, instanceId, sessionId, path]);
  const { uri, failed, retry } = useRemoteSessionImage(load);
  if (uri) return <AttachmentImage inline name={name} uri={uri} />;
  if (!failed) return <ActivityIndicator accessibilityLabel={t('common.loading')} color={colors.primary} style={styles.placeholder} />;
  return <Pressable accessibilityRole="button" onPress={retry} style={styles.placeholder}>
    <Text style={{ color: colors.textMuted }}>{name} · {t('common.retry')}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  placeholder: { minHeight: 64, alignItems: 'center', justifyContent: 'center' },
});
