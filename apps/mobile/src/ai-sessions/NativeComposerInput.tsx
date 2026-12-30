import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View, type NativeSyntheticEvent, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { Boxes, File, Folder, Globe, LayoutGrid, MessagesSquare, Puzzle, SquareTerminal, Zap } from 'lucide-react-native';
import { aiSessionMentionDescription, composerMentionToken, ComposerReferenceSchema, mentionCandidateKey, mentionTokenAt, readComposerSpans, sessionMentionSpans, type ComposerMentionCandidate, type ComposerSpan } from '@task-handoff/control-plane-client';
import { supportsAiSessionMentionReferenceKind } from '@task-handoff/protocol/ai-session-provider-capabilities';
import { AI_SESSION_MAX_MENTION_SPANS, AI_SESSION_MAX_REFERENCES, aiSessionReferencesForMentions } from '@task-handoff/protocol/ai-sessions';

import { NativeComposer, type NativeComposerHandle, type NativeComposerMenuKey, type NativeComposerSnapshot } from '../../modules/task-handoff-composer';
import { useI18n } from '../i18n';
import { useMobileTheme } from '../components/theme';
import { useComposerMentions, type ComposerMentionContext } from './use-composer-mentions';

const mentionIcons = {
  file: File,
  directory: Folder,
  skill: Zap,
  app: LayoutGrid,
  'th-mini-app': LayoutGrid,
  plugin: Puzzle,
  terminal: SquareTerminal,
  instance: Boxes,
  'ai-session': MessagesSquare,
  'browser-tab': Globe,
};

export function useNativeComposerInput({ enabled, text, mentions, onChange }: {
  enabled: boolean;
  text: string;
  mentions?: ComposerSpan[];
  onChange(text: string, mentions?: ComposerSpan[]): void;
}) {
  const ref = useRef<NativeComposerHandle>(null);
  const registerInput = useCallback((input: NativeComposerHandle | null) => { ref.current = input; }, []);
  const [lastSnapshot, setSnapshot] = useState<NativeComposerSnapshot>();
  const draft = { text, mentions: mentions ?? [] };
  const document = JSON.stringify(draft);
  const [revision, setRevision] = useState(() => ({ observed: document, published: document, generation: 0, input: JSON.stringify({ ...draft, generation: 0 }) }));
  if (enabled && revision.observed !== document) {
    if (revision.published === document) setRevision({ ...revision, observed: document });
    else {
      const generation = revision.generation + 1;
      setRevision({ observed: document, published: document, generation, input: JSON.stringify({ ...draft, generation }) });
    }
  }
  const snapshot = enabled && lastSnapshot?.generation === revision.generation ? lastSnapshot : undefined;

  const onSnapshot = ({ nativeEvent }: NativeSyntheticEvent<NativeComposerSnapshot>) => {
    if (nativeEvent.generation !== revision.generation) return;
    setSnapshot(nativeEvent);
    const spans = readComposerSpans(nativeEvent.text, nativeEvent.mentions);
    const next = JSON.stringify({ text: nativeEvent.text, mentions: spans ?? [] });
    if (next !== document) {
      setRevision((current) => ({ ...current, published: next }));
      onChange(nativeEvent.text, spans);
    }
  };

  const runWhenCurrent = (action: () => void) => {
    if (!enabled) { action(); return; }
    const input = ref.current;
    if (input && snapshot && !snapshot.composing) void input.isCurrent(snapshot.revision).then((current) => {
      if (current && ref.current === input) action();
    }).catch(() => undefined);
  };

  const blur = useCallback(() => { void ref.current?.blurInput().catch(() => undefined); }, []);
  const focus = useCallback((cursor?: number) => { void ref.current?.focusInput(cursor).catch(() => undefined); }, []);
  const replace = useCallback((revision: number, start: number, end: number, replacement: string) => (
    ref.current?.replaceRange(revision, start, end, replacement) ?? Promise.resolve(false)
  ), []);
  return { registerInput, blur, focus, replace, snapshot, document: revision.input, onSnapshot, runWhenCurrent, composing: enabled && (!snapshot || snapshot.composing) };
}

export function NativeComposerInput({ registerInput, document, onSnapshot, editable, inputLabel, placeholder, verticalAlignment = 'top', onFocusChange, onContentHeight, onMenuKey, style, testID }: {
  editable: boolean;
  inputLabel: string;
  placeholder: string;
  verticalAlignment?: 'top' | 'center';
  onFocusChange(focused: boolean): void;
  onContentHeight?(height: number): void;
  onMenuKey?(key: NativeComposerMenuKey): void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
} & Pick<ReturnType<typeof useNativeComposerInput>, 'registerInput' | 'document' | 'onSnapshot'>) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [frame, setFrame] = useState<{ height: number; width: number }>();
  if (!NativeComposer) return null;
  return <View
    onLayout={({ nativeEvent }) => {
      const { height, width } = nativeEvent.layout;
      setFrame((current) => current?.height === height && current.width === width ? current : { height, width });
    }}
    style={[styles.input, style]}
    testID={testID ? `${testID}-frame` : undefined}
  >
    {frame?.width ? <NativeComposer
      ref={registerInput}
      document={document}
      editable={editable}
      inputLabel={inputLabel}
      placeholder={placeholder}
      verticalAlignment={verticalAlignment}
      placeholderColor={colors.textPlaceholder}
      textColor={colors.text}
      chipTextColor={colors.primary}
      chipBackgroundColor={colors.surfaceHover}
      menuOpen={Boolean(onMenuKey)}
      onSnapshot={onSnapshot}
      onFocusChange={({ nativeEvent }) => onFocusChange(nativeEvent.focused)}
      onContentHeight={({ nativeEvent }) => onContentHeight?.(nativeEvent.height)}
      onMentionPress={({ nativeEvent }) => Alert.alert(nativeEvent.name, nativeEvent.path, [{ text: t('common.cancel'), style: 'cancel' }])}
      onMenuKey={({ nativeEvent }) => onMenuKey?.(nativeEvent.key)}
      style={{ height: frame.height, width: frame.width }}
      testID={testID}
    /> : null}
  </View>;
}

export function useComposerPicker<Item>(tokenKey: string | undefined, items: readonly Item[], select: (item: Item) => void) {
  const [dismissed, setDismissed] = useState<string>();
  const [active, setActive] = useState<{ key: string; index: number }>();
  const visible = tokenKey !== undefined && tokenKey !== dismissed;
  const index = visible && items.length && active?.key === tokenKey ? Math.min(active.index, items.length - 1) : -1;
  const onKey = visible ? (key: NativeComposerMenuKey) => {
    if (key === 'close') { setDismissed(tokenKey); return; }
    if (!items.length) return;
    if (key === 'select') { select(items[index < 0 ? 0 : index]!); return; }
    const next = index < 0 ? key === 'previous' ? items.length - 1 : 0 : (index + (key === 'next' ? 1 : -1) + items.length) % items.length;
    setActive({ key: tokenKey, index: next });
  } : undefined;
  return { visible, index, onKey };
}

export function ComposerOptionsScrollView({ activeIndex, ...props }: ScrollViewProps & { activeIndex: number }) {
  const scroll = useRef<ScrollView>(null);
  useEffect(() => {
    if (activeIndex >= 0) scroll.current?.scrollTo({ y: Math.max(0, (activeIndex - 1) * 48), animated: false });
  }, [activeIndex]);
  return <ScrollView {...props} ref={scroll} keyboardShouldPersistTaps="always" />;
}

export function useComposerMentionPicker({ editor, enabled, context, trigger }: {
  editor: ReturnType<typeof useNativeComposerInput>;
  enabled: boolean;
  context?: ComposerMentionContext;
  trigger?: string;
}) {
  const { t } = useI18n();
  const { snapshot } = editor;
  const rawToken = enabled && snapshot && !snapshot.composing && trigger && context && snapshot.start === snapshot.end
    ? mentionTokenAt(snapshot.text, snapshot.end, trigger) : undefined;
  const token = rawToken && !snapshot?.mentions.some(({ start, end }) => end > rawToken.start && start < rawToken.end) ? rawToken : undefined;
  const [dismissed, setDismissed] = useState<number>();
  const openToken = snapshot?.revision !== dismissed ? token : undefined;
  const menu = useComposerMentions(context, openToken?.query);
  const select = (candidate: ComposerMentionCandidate) => {
    if (!openToken || !context || !trigger || !snapshot) return;
    const bind = candidate.kind === 'th-mini-app' || supportsAiSessionMentionReferenceKind(context.capabilities, candidate.kind);
    const label = bind ? composerMentionToken(trigger, candidate) : candidate.path;
    const text = label + (/\s/.test(snapshot.text[openToken.end] ?? '') ? '' : ' ');
    const reference = ComposerReferenceSchema.safeParse({ kind: candidate.kind, name: candidate.name, path: candidate.path });
    if (!reference.success) return;
    const mentions = bind ? [{ start: 0, end: label.length, reference: reference.data }] : [];
    if (bind && (snapshot.mentions.length >= AI_SESSION_MAX_MENTION_SPANS || aiSessionReferencesForMentions(sessionMentionSpans([...snapshot.mentions, ...mentions])).length > AI_SESSION_MAX_REFERENCES)) {
      Alert.alert(t('sessions.composer.mentionLimit'));
      return;
    }
    void editor.replace(snapshot.revision, openToken.start, openToken.end, JSON.stringify({ text, mentions })).catch(() => undefined);
  };
  const picker = useComposerPicker(openToken && snapshot ? `${snapshot.revision}` : undefined, menu.candidates, select);
  const onKey = picker.onKey ? (key: NativeComposerMenuKey) => {
    if (key === 'close') setDismissed(snapshot?.revision);
    else picker.onKey?.(key);
  } : undefined;
  return { menu, picker, select, onKey };
}

export function ComposerMentionMenu({ mentions }: { mentions: ReturnType<typeof useComposerMentionPicker> }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const { menu, picker, select } = mentions;
  if (!picker.visible) return null;
  return <ComposerOptionsScrollView accessibilityLabel={t('sessions.composer.mentions')} activeIndex={picker.index}
    style={[styles.menu, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="session-composer-mentions"
  >
    {menu.candidates.map((candidate, index) => {
      const MentionIcon = mentionIcons[candidate.kind];
      const description = candidate.kind === 'ai-session' ? aiSessionMentionDescription(candidate,
        candidate.status === 'waiting' ? t('sessions.statusWaiting')
          : candidate.status === 'running' ? t('sessions.statusRunning')
          : candidate.status === 'idle' ? t('sessions.statusIdle')
          : candidate.status === 'failed' ? t('sessions.statusFailed') : candidate.status,
      ) : candidate.path;
      return <Pressable accessibilityRole="button" accessibilityLabel={`${candidate.name}, ${description}`} key={mentionCandidateKey(candidate)}
        accessibilityState={{ selected: index === picker.index }} onPress={() => select(candidate)}
        style={({ pressed }) => [styles.row, (pressed || index === picker.index) && { backgroundColor: colors.surfaceHover }]}
      >
        <MentionIcon color={colors.textMuted} size={16} />
        <View style={styles.label}>
          <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{candidate.name}</Text>
          <Text numberOfLines={1} style={[styles.description, { color: colors.textMuted }]}>{description}</Text>
        </View>
      </Pressable>;
    })}
    {menu.loading ? <ActivityIndicator color={colors.primary} style={styles.row} /> : null}
    {menu.catalogFailed ? <Text style={[styles.status, { color: colors.textMuted }]}>{t('sessions.composer.mentionUnavailable')}</Text> : null}
    {menu.filesFailed ? <Text style={[styles.status, { color: colors.textMuted }]}>{t('sessions.composer.fileSearchUnavailable')}</Text> : null}
    {menu.resourcesFailed ? <Text style={[styles.status, { color: colors.textMuted }]}>{t('sessions.composer.resourceMentionUnavailable')}</Text> : null}
    {menu.diagnostics.map((item) => <Text key={`${item.category}:${item.code}`} style={[styles.status, { color: colors.textMuted }]}>{item.message}</Text>)}
    {!menu.loading && !menu.candidates.length && !menu.catalogFailed && !menu.filesFailed && !menu.resourcesFailed && !menu.diagnostics.length
      ? <Text style={[styles.status, { color: colors.textMuted }]}>{t('sessions.composer.mentionEmpty')}</Text> : null}
  </ComposerOptionsScrollView>;
}

const styles = StyleSheet.create({
  input: { alignSelf: 'stretch', flex: 1, width: '100%' },
  menu: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, maxHeight: 176 },
  row: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 48, paddingHorizontal: 12, paddingVertical: 4 },
  label: { flex: 1 },
  name: { fontSize: 14, fontWeight: '500' },
  description: { fontSize: 12 },
  status: { fontSize: 12, paddingHorizontal: 12, paddingVertical: 8 },
});
