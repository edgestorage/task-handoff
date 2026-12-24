import { useMemo } from 'react';
import { Alert, Text } from 'react-native';
import { aiSessionMentionTargetSessionId, terminalMentionTargetId } from '@task-handoff/control-plane-client';
import { parseAiSessionInstanceMentionPath, parseAiSessionResourceMentionPath, type AiSessionMentionSpan, type AiSessionReference } from '@task-handoff/protocol/ai-sessions';

import { useMobileToast } from '../components/MobileToast';
import { SafeMarkdown } from '../components/SafeMarkdown';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

export function SessionUserMessageContent({ text, mentions, appSessions, aiSessions, instanceId, onOpenBuiltinBrowser, onOpenFile, onOpenTerminal, onOpenAiSession, instances, onOpenInstance }: {
  onOpenInstance?(instanceId: string): void;
  instances?: readonly { id: string }[];
  text: string;
  mentions?: readonly AiSessionMentionSpan[];
  appSessions?: readonly Record<string, unknown>[];
  aiSessions?: readonly Record<string, unknown>[];
  instanceId?: string;
  onOpenBuiltinBrowser?(url: string): void | Promise<void>;
  onOpenFile?(href: string): void | Promise<void>;
  onOpenTerminal?(sessionId: string): void | Promise<void>;
  onOpenAiSession?(instanceId: string, sessionId: string): void | Promise<void>;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const toast = useMobileToast();
  const inlineSlots = useMemo(() => {
    if (!mentions?.length) return undefined;
    const preview = (reference: AiSessionReference) => {
      const targetId = reference.kind === 'instance' ? parseAiSessionInstanceMentionPath(reference.path) : undefined;
      const terminalSessionId = reference.kind === 'terminal' && instanceId
        ? terminalMentionTargetId(instanceId, appSessions ?? [], reference)
        : undefined;
      const parsedAiSession = reference.kind === 'ai-session'
        ? parseAiSessionResourceMentionPath('ai-session', reference.path)
        : undefined;
      const aiSessionId = parsedAiSession && instanceId && parsedAiSession.instanceId === instanceId
        ? aiSessionMentionTargetSessionId(instanceId, aiSessions ?? [], reference)
        : parsedAiSession?.resourceId;
      const aiSessionInstanceId = parsedAiSession?.instanceId;
      const unavailable = reference.kind === 'terminal'
        ? t('sessions.linkActions.terminalUnavailable')
        : reference.kind === 'ai-session' ? t('sessions.linkActions.aiSessionUnavailable') : undefined;
      const message = unavailable && !terminalSessionId && !aiSessionId
        ? `${reference.path}\n\n${unavailable}`
        : reference.path;
      Alert.alert(reference.name, message, [
        { text: t('common.cancel'), style: 'cancel' },
        ...(targetId && onOpenInstance && instances?.some(({ id }) => id === targetId) ? [{
          text: t('nav.instance'), onPress: () => onOpenInstance(targetId),
        }] : []),
        ...(reference.kind === 'file' && onOpenFile ? [{
          text: t('sessions.linkActions.openFile'),
          onPress: () => {
            const path = reference.path.split('/').map(encodeURIComponent).join('/');
            void Promise.resolve().then(() => onOpenFile(path)).catch(() => toast.show({ title: t('sessions.linkActions.openFileFailed'), tone: 'error' }));
          },
        }] : []),
        ...(terminalSessionId && onOpenTerminal ? [{
          text: t('sessions.linkActions.openTerminal'),
          onPress: () => {
            void Promise.resolve().then(() => onOpenTerminal(terminalSessionId)).catch(() => toast.show({ title: t('sessions.linkActions.openTerminalFailed'), tone: 'error' }));
          },
        }] : []),
        ...(aiSessionId && aiSessionInstanceId && onOpenAiSession ? [{
          text: t('sessions.linkActions.openAiSession'),
          onPress: () => {
            void Promise.resolve().then(() => onOpenAiSession(aiSessionInstanceId, aiSessionId)).catch(() => toast.show({ title: t('sessions.linkActions.openAiSessionFailed'), tone: 'error' }));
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
  }, [aiSessions, appSessions, colors.primary, colors.surfaceHover, instanceId, instances, mentions, onOpenAiSession, onOpenInstance, onOpenFile, onOpenTerminal, t, toast]);
  return <SafeMarkdown inlineSlots={inlineSlots} nativeSelectable={false} onOpenBuiltinBrowser={onOpenBuiltinBrowser} onOpenFile={onOpenFile} trimEnd>{text}</SafeMarkdown>;
}
