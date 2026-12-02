import { useMemo } from 'react';
import { Alert, Text } from 'react-native';
import type { AiSessionMentionSpan, AiSessionReference } from '@task-handoff/protocol/ai-sessions';

import { useMobileToast } from '../components/MobileToast';
import { SafeMarkdown } from '../components/SafeMarkdown';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

export function SessionUserMessageContent({ text, mentions, onOpenBuiltinBrowser, onOpenFile }: {
  text: string;
  mentions?: readonly AiSessionMentionSpan[];
  onOpenBuiltinBrowser?(url: string): void | Promise<void>;
  onOpenFile?(href: string): void | Promise<void>;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const toast = useMobileToast();
  const inlineSlots = useMemo(() => {
    if (!mentions?.length) return undefined;
    const preview = (reference: AiSessionReference) => {
      Alert.alert(reference.name, reference.path, [
        { text: t('common.cancel'), style: 'cancel' },
        ...(reference.kind === 'file' && onOpenFile ? [{
          text: t('sessions.linkActions.openFile'),
          onPress: () => {
            const path = reference.path.split('/').map(encodeURIComponent).join('/');
            void Promise.resolve().then(() => onOpenFile(path)).catch(() => toast.show({ title: t('sessions.linkActions.openFileFailed'), tone: 'error' }));
          },
        }] : []),
      ]);
    };
    return {
      ranges: mentions,
      render: (index: number) => {
        const reference = mentions[index]?.reference;
        return reference ? <Text
          accessibilityLabel={`${reference.name}, ${reference.path}`}
          accessibilityRole="button"
          key={index}
          onPress={() => preview(reference)}
          style={{ backgroundColor: colors.surfaceHover, color: colors.primary, fontWeight: '500' }}
          testID="session-user-mention"
        >{reference.name}</Text> : null;
      },
    };
  }, [colors.primary, colors.surfaceHover, mentions, onOpenFile, t, toast]);
  return <SafeMarkdown inlineSlots={inlineSlots} nativeSelectable={false} onOpenBuiltinBrowser={onOpenBuiltinBrowser} onOpenFile={onOpenFile} trimEnd>{text}</SafeMarkdown>;
}
