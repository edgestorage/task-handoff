import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '../components/Icon';
import { useI18n } from '../i18n';
import {
  EMPTY_REMOTE_DESKTOP_MODIFIER_STATE,
  REMOTE_DESKTOP_MODIFIER_KEYS,
  REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES,
  activeRemoteDesktopModifiers,
  lockRemoteDesktopModifier,
  releaseArmedRemoteDesktopModifiers,
  remoteDesktopModifierBitMask,
  tapRemoteDesktopModifier,
  type RemoteDesktopKeyboardMode,
  type RemoteDesktopModifierState,
  type RemoteDesktopVirtualKey,
  type RemoteDesktopVirtualKeyboardPageDefinition,
} from './virtual-keyboard';

const ACCENT = '#9fd2ff';
const KEY_LABEL = 'rgba(255,255,255,0.88)';
const KEY_MUTED = 'rgba(255,255,255,0.52)';

type SendKey = (code: string, down: boolean, modifiers?: number, repeat?: boolean) => void;

type KeyboardBarProps = {
  mode: RemoteDesktopKeyboardMode;
  pageTabs?: ReactNode;
  onCollapse(): void;
  onMode(mode: RemoteDesktopKeyboardMode): void;
};

export function RemoteDesktopKeyboardBar({ mode, onCollapse, onMode, pageTabs }: KeyboardBarProps) {
  const { t } = useI18n();
  return <View style={styles.bar}>
    <View accessibilityRole="tablist" style={styles.modeSwitch}>
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: mode === 'system' }}
        onPress={() => onMode('system')}
        style={({ pressed }) => [styles.modeButton, mode === 'system' && styles.modeButtonActive, pressed && styles.pressed]}
      >
        <Icon color={mode === 'system' ? ACCENT : KEY_MUTED} name="keypad" size={15} />
        <Text numberOfLines={1} style={[styles.modeLabel, mode === 'system' && styles.modeLabelActive]}>{t('remoteDesktop.systemKeyboard')}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: mode === 'virtual' }}
        onPress={() => onMode('virtual')}
        style={({ pressed }) => [styles.modeButton, mode === 'virtual' && styles.modeButtonActive, pressed && styles.pressed]}
      >
        <Icon color={mode === 'virtual' ? ACCENT : KEY_MUTED} name="keypad-outline" size={15} />
        <Text numberOfLines={1} style={[styles.modeLabel, mode === 'virtual' && styles.modeLabelActive]}>{t('remoteDesktop.virtualKeyboard')}</Text>
      </Pressable>
    </View>
    {pageTabs}
    <Pressable
      accessibilityLabel={t('remoteDesktop.hideKeyboard')}
      accessibilityRole="button"
      hitSlop={8}
      onPress={onCollapse}
      style={({ pressed }) => [styles.collapseButton, pressed && styles.pressed]}
      testID="remote-desktop-keyboard-collapse"
    >
      <Icon color={KEY_MUTED} name="chevron-down" size={19} />
    </Pressable>
  </View>;
}

type VirtualKeyboardProps = {
  enabled: boolean;
  mode?: RemoteDesktopKeyboardMode;
  onCollapse(): void;
  onMode(mode: RemoteDesktopKeyboardMode): void;
  sendKey: SendKey;
};

export function RemoteDesktopVirtualKeyboard(props: VirtualKeyboardProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const compact = height < 500;
  const inlineTabs = width - insets.left - insets.right >= 560;
  const [page, setPage] = useState(REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES[0]);
  const pageTabs = <View accessibilityRole="tablist" style={inlineTabs ? styles.inlinePages : styles.pages}>
    {REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES.map((candidate) => <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: candidate === page }}
      key={candidate.id}
      onPress={() => setPage(candidate)}
      style={({ pressed }) => [styles.pageButton, candidate === page && styles.pageButtonActive, pressed && styles.pressed]}
    >
      <Text numberOfLines={1} style={[styles.pageLabel, candidate === page && styles.pageLabelActive]}>{candidate.label}</Text>
    </Pressable>)}
  </View>;

  return <View style={[styles.dock, {
    paddingBottom: Math.max(4, insets.bottom), paddingLeft: insets.left, paddingRight: insets.right,
  }]} testID="remote-desktop-virtual-keyboard">
    <RemoteDesktopKeyboardBar mode={props.mode ?? 'virtual'} onCollapse={props.onCollapse} onMode={props.onMode} pageTabs={inlineTabs ? pageTabs : null} />
    {!inlineTabs && pageTabs}
    <VirtualKeyGrid
      compact={compact}
      enabled={props.enabled}
      key={props.enabled ? 'interactive' : 'disabled'}
      page={page}
      sendKey={props.sendKey}
    />
  </View>;
}

function VirtualKeyGrid(props: {
  compact: boolean;
  enabled: boolean;
  page: RemoteDesktopVirtualKeyboardPageDefinition;
  sendKey: SendKey;
}) {
  const { t } = useI18n();
  const [modifiers, setModifiers] = useState<RemoteDesktopModifierState>(EMPTY_REMOTE_DESKTOP_MODIFIER_STATE);
  const modifiersRef = useRef(modifiers);
  const pressedKeys = useRef(new Set<string>());
  const sendKeyRef = useRef(props.sendKey);

  useEffect(() => {
    sendKeyRef.current = props.sendKey;
  }, [props.sendKey]);

  const updateModifiers = (next: RemoteDesktopModifierState) => {
    modifiersRef.current = next;
    setModifiers(next);
  };

  useEffect(() => {
    const held = pressedKeys.current;
    return () => {
      for (const code of held) sendKeyRef.current(code, false, 0);
      held.clear();
      for (const modifier of activeRemoteDesktopModifiers(modifiersRef.current)) {
        sendKeyRef.current(REMOTE_DESKTOP_MODIFIER_KEYS[modifier].code, false, 0);
      }
    };
  }, []);

  const pressModifier = (key: RemoteDesktopVirtualKey) => {
    if (!props.enabled || !key.modifier) return;
    const update = tapRemoteDesktopModifier(modifiersRef.current, key.modifier);
    updateModifiers(update.state);
    sendKeyRef.current(key.code, update.down, remoteDesktopModifierBitMask(update.state));
  };

  const lockModifier = (key: RemoteDesktopVirtualKey) => {
    if (!props.enabled || !key.modifier) return;
    const update = lockRemoteDesktopModifier(modifiersRef.current, key.modifier);
    updateModifiers(update.state);
    if (update.down) sendKeyRef.current(key.code, true, remoteDesktopModifierBitMask(update.state));
  };

  const pressKey = (key: RemoteDesktopVirtualKey) => {
    if (!props.enabled || pressedKeys.current.has(key.code)) return;
    pressedKeys.current.add(key.code);
    sendKeyRef.current(key.code, true, remoteDesktopModifierBitMask(modifiersRef.current));
  };

  const releaseKey = (key: RemoteDesktopVirtualKey) => {
    if (!pressedKeys.current.delete(key.code)) return;
    sendKeyRef.current(key.code, false, remoteDesktopModifierBitMask(modifiersRef.current));
    const released = releaseArmedRemoteDesktopModifiers(modifiersRef.current);
    if (!released.released.length) return;
    updateModifiers(released.state);
    const nextMask = remoteDesktopModifierBitMask(released.state);
    for (const modifier of released.released) {
      sendKeyRef.current(REMOTE_DESKTOP_MODIFIER_KEYS[modifier].code, false, nextMask);
    }
  };

  return <View style={styles.keys}>
    {props.page.rows.map((row, rowIndex) => <View key={rowIndex} style={[
      styles.keyRow, props.compact && styles.compactRow, props.page.id === 'abc' && rowIndex === 3 && styles.homeRow,
    ]}>
      {row.map((key) => {
        const modifierState = key.modifier ? modifiers[key.modifier] : undefined;
        return <KeyButton
          accessibilityHint={key.modifier ? t('remoteDesktop.modifierKeyHint') : undefined}
          active={Boolean(modifierState && modifierState !== 'off')}
          disabled={!props.enabled}
          key={key.code}
          keyDefinition={key}
          locked={modifierState === 'locked'}
          shifted={modifiers.shift !== 'off'}
          onLongPress={key.modifier ? () => lockModifier(key) : undefined}
          onPressIn={() => key.modifier ? pressModifier(key) : pressKey(key)}
          onPressOut={key.modifier ? undefined : () => releaseKey(key)}
        />;
      })}
    </View>)}
  </View>;
}

function KeyButton({ accessibilityHint, active, disabled, keyDefinition, locked, shifted, onLongPress, onPressIn, onPressOut }: {
  accessibilityHint?: string;
  active: boolean;
  disabled: boolean;
  keyDefinition: RemoteDesktopVirtualKey;
  locked: boolean;
  shifted: boolean;
  onLongPress?(): void;
  onPressIn(): void;
  onPressOut?(): void;
}) {
  const meta = keyDefinition.modifier === 'meta';
  const label = meta ? (Platform.OS === 'ios' ? '⌘' : 'Win')
    : shifted && keyDefinition.shiftedLabel ? keyDefinition.shiftedLabel : keyDefinition.label;
  const accessibilityLabel = meta ? (Platform.OS === 'ios' ? 'Command' : 'Windows') : keyDefinition.accessibilityLabel ?? label;
  const character = Boolean(keyDefinition.shiftedLabel) || (keyDefinition.code.startsWith('Numpad') && label.length === 1);
  const enter = keyDefinition.code === 'Enter' || keyDefinition.code === 'NumpadEnter';
  return <Pressable
    accessibilityHint={accessibilityHint}
    accessibilityLabel={accessibilityLabel}
    accessibilityRole="button"
    accessibilityState={{ disabled, selected: active }}
    delayLongPress={450}
    disabled={disabled}
    onLongPress={onLongPress}
    onPressIn={onPressIn}
    onPressOut={onPressOut}
    style={[styles.keyTarget, { flex: keyDefinition.flex ?? 1 }, disabled && styles.disabled]}
  >
    {({ pressed }) => <View style={[
      styles.key, character && styles.character, enter && styles.enter,
      active && styles.keyActive, locked && styles.keyLocked, pressed && styles.keyPressed,
    ]}>
      {keyDefinition.code === 'Backspace' ? <Icon name="backspace-outline" color={KEY_LABEL} size={21} />
        : enter ? <Icon name="return-down-back" color={KEY_LABEL} size={21} />
        : <Text adjustsFontSizeToFit numberOfLines={1} style={[
        styles.keyLabel, character && styles.characterLabel, !character && label.length === 1 && styles.glyph,
        active && styles.keyLabelActive,
      ]}>{label}</Text>}
      {locked && <Icon name="lock-closed" color={ACCENT} size={10} style={styles.lockIcon} />}
    </View>}
  </Pressable>;
}

const styles = StyleSheet.create({
  dock: { backgroundColor: 'rgba(20,21,25,0.98)', borderTopColor: 'rgba(255,255,255,0.12)', borderTopWidth: StyleSheet.hairlineWidth },
  bar: { alignItems: 'center', flexDirection: 'row', gap: 6, minHeight: 44, paddingHorizontal: 6, paddingVertical: 4 },
  modeSwitch: { backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 10, flex: 1, flexDirection: 'row', gap: 2, padding: 2 },
  modeButton: { alignItems: 'center', borderRadius: 8, flex: 1, flexDirection: 'row', gap: 5, justifyContent: 'center', minHeight: 32, paddingHorizontal: 6 },
  modeButtonActive: { backgroundColor: 'rgba(91,161,255,0.18)' },
  modeLabel: { color: KEY_MUTED, fontSize: 12, fontWeight: '500', lineHeight: 16 },
  modeLabelActive: { color: ACCENT },
  collapseButton: { alignItems: 'center', borderRadius: 10, height: 36, justifyContent: 'center', width: 40 },
  pages: { flexDirection: 'row', gap: 4, paddingBottom: 4, paddingHorizontal: 6 },
  inlinePages: { flex: 1, flexDirection: 'row', gap: 4 },
  pageButton: { alignItems: 'center', borderRadius: 7, flex: 1, justifyContent: 'center', minHeight: 34 },
  pageButtonActive: { backgroundColor: 'rgba(159,210,255,0.13)' },
  pageLabel: { color: KEY_MUTED, fontSize: 14, fontWeight: '500', lineHeight: 18 },
  pageLabelActive: { color: ACCENT },
  keys: { paddingHorizontal: 4 },
  keyRow: { flexDirection: 'row', height: 44 },
  compactRow: { height: 32 },
  homeRow: { marginHorizontal: '5%' },
  keyTarget: { minWidth: 0, padding: 2 },
  key: { alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.11)', borderColor: 'rgba(255,255,255,0.08)', borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, flex: 1, justifyContent: 'center' },
  character: { backgroundColor: 'rgba(255,255,255,0.2)' },
  enter: { backgroundColor: 'rgba(91,161,255,0.32)' },
  keyActive: { backgroundColor: 'rgba(91,161,255,0.24)', borderColor: 'rgba(159,210,255,0.36)' },
  keyLocked: { borderColor: ACCENT },
  keyPressed: { backgroundColor: 'rgba(255,255,255,0.36)' },
  keyLabel: { color: KEY_LABEL, fontSize: 14, fontWeight: '400', lineHeight: 18, textAlign: 'center' },
  characterLabel: { color: '#fff', fontSize: 20, lineHeight: 24 },
  glyph: { fontSize: 19, lineHeight: 22 },
  keyLabelActive: { color: ACCENT },
  lockIcon: { position: 'absolute', right: 2, top: 2 },
  disabled: { opacity: 0.34 },
  pressed: { opacity: 0.58 },
});
