import { useEffect, useRef, useState } from 'react';
import { BlurView } from 'expo-blur';
import { TextInputWrapper, type PasteEventPayload } from 'expo-paste-input';
import { Hand, Minimize2, Pencil, Plus, ScanSearch, ShieldAlert, ShieldCheck, Target, X } from 'lucide-react-native';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, {
  interpolate,
  useAnimatedStyle,
} from 'react-native-reanimated';
import { AI_SESSION_LONG_PASTE_CODE_POINT_THRESHOLD, commandTokenAt, matchingCommands, replaceCommandToken, type AiSessionCommandCandidate } from '@task-handoff/control-plane-client';

import { AI_SESSION_MAX_MENTION_SPANS, isAiSessionBuiltinModelSelection } from '@task-handoff/protocol/ai-sessions';
import { composerInputReplacement } from '@task-handoff/control-plane-client';
import { mobileSessionInputs } from '../th-mini-apps/session-input';
import { AiAgentIcon } from '../components/AiAgentIcon';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { mobileWebType } from '../components/mobile-web-typography';
import { useI18n, type Translate } from '../i18n';
import { modelSelectionLabel } from './model-selection';
import type { ModelSettingsMenuHint } from './model-settings-menu';
import {
  SESSION_COMPOSER_ACTION_ICON_SIZE,
  SESSION_COMPOSER_ACTION_RADIUS,
  SESSION_COMPOSER_ACTION_SIZE,
  SESSION_COMPOSER_ATTACHMENT_ICON_SIZE,
  SESSION_COMPOSER_COLLAPSED_RADIUS,
  SESSION_COMPOSER_COLLAPSED_HEIGHT,
  SESSION_COMPOSER_COLLAPSED_INPUT_LEFT,
  SESSION_COMPOSER_COLLAPSED_INPUT_LEFT_WITHOUT_PERMISSION,
  SESSION_COMPOSER_EXPANDED_INPUT_BOTTOM,
  SESSION_COMPOSER_EXPANDED_INPUT_PADDING_BOTTOM,
  SESSION_COMPOSER_EXPANDED_INPUT_PADDING_TOP,
  SESSION_COMPOSER_EXPANDED_RADIUS,
  SESSION_COMPOSER_INPUT_FONT_SIZE,
  SESSION_COMPOSER_INPUT_LINE_HEIGHT,
  SESSION_COMPOSER_MODEL_MAX_WIDTH,
  SESSION_COMPOSER_PERMISSION_CHEVRON_RIGHT,
  SESSION_COMPOSER_PERMISSION_CHEVRON_SIZE,
  SESSION_COMPOSER_PERMISSION_COLLAPSED_WIDTH,
  SESSION_COMPOSER_PERMISSION_HEIGHT,
  SESSION_COMPOSER_PERMISSION_ICON_LEFT,
  SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE,
  SESSION_COMPOSER_PERMISSION_RADIUS,
  SESSION_COMPOSER_PERMISSION_TEXT_LEFT,
  SESSION_COMPOSER_PERMISSION_TEXT_RIGHT,
  SESSION_COMPOSER_PERMISSION_WIDTH_OVERHEAD,
  SESSION_COMPOSER_TOOLBAR_HEIGHT,
  SESSION_COMPOSER_TOOL_SIZE,
  sessionComposerCollapsedInputRight,
  sessionComposerExpandedHeightForContentSize,
  sessionComposerPermissionIconSize,
} from './composer-metrics';
import { AttachmentMenu, ModelSettingsMenu, PermissionMenu, type PermissionOption } from './SessionComposerMenus';
import type { SessionComposerProps } from './session-composer-types';
import { NativeComposer } from '../../modules/task-handoff-composer';
import { ComposerMentionMenu, ComposerOptionsScrollView, NativeComposerInput, useComposerMentionPicker, useComposerPicker, useNativeComposerInput } from './NativeComposerInput';

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);
const commandIcons = { review: ScanSearch, rename: Pencil, goal: Target, compact: Minimize2 };

export function SessionComposer(props: SessionComposerProps) {
  const { dark, colors } = useMobileTheme();
  const { t } = useI18n();
  const attachmentDisabled = props.actionBusy || props.imageDisabled && props.fileDisabled && props.runtimeFileDisabled;
  const permissionOptions: PermissionOption[] = ([
    { value: 'ask', label: t('composer.ask'), description: t('composer.askDescription'), systemImage: 'hand.raised' },
    { value: 'auto-review', label: t('composer.autoReview'), description: t('composer.autoReviewDescription'), systemImage: 'checkmark.shield' },
    { value: 'full-access', label: t('composer.fullAccess'), description: t('composer.fullAccessDescription'), systemImage: 'exclamationmark.shield', danger: true },
  ] satisfies PermissionOption[]).filter((option) => props.permissionModes.includes(option.value));
  const effectivePermissionMode = permissionOptions.find((option) => option.value === props.permissionMode)?.value || permissionOptions[0]?.value || props.permissionMode;
  const permissionDanger = effectivePermissionMode === 'full-access';
  const PermissionIcon = effectivePermissionMode === 'ask' ? Hand : effectivePermissionMode === 'auto-review' ? ShieldCheck : ShieldAlert;
  const currentPermissionLabel = permissionLabel(effectivePermissionMode, t);
  const primaryActionLabel = props.actionLabel ?? actionLabel(props.action, t, props.actionBusy);
  const modelGroups = props.modelGroups || [];
  const displayedModelName = modelSelectionLabel(modelGroups, props.modelSelection) || t('sessions.model');
  const noModelHint: ModelSettingsMenuHint | undefined = !modelGroups.length && !props.modelSelection
    ? { label: t('sessions.noModelHint'), description: t('sessions.noModelHintDescription'), dismissLabel: t('common.confirm') }
    : undefined;
  const modelControlsVisible = Boolean(modelGroups.length || props.reasoningEffortEnabled);
  const [permissionLabelMeasurement, setPermissionLabelMeasurement] = useState<{ label: string; width: number }>();
  const { embedded, expansion } = props;
  const inputRef = useRef<TextInput>(null);
  const [selectedCommandText, setSelectedCommandText] = useState<string>();
  const editor = useNativeComposerInput({ enabled: Boolean(NativeComposer), text: props.value, mentions: props.mentions, onChange: (text, mentions) => {
    if (selectedCommandText !== text) setSelectedCommandText(undefined);
    props.onValueChange(text, mentions);
  } });
  const nativeSnapshot = editor.snapshot;
  const blurNativeInput = editor.blur;
  const focusNativeInput = editor.focus;
  const [plainSelection, setSelection] = useState({ start: 0, end: 0 });
  const selection = nativeSnapshot ?? plainSelection;
  const focusOnReturn = useRef(false);
  useEffect(() => {
    if (!props.inputScope) return;
    return mobileSessionInputs.register(props.inputScope, async (edit) => {
      if (!props.editable || props.actionBusy || props.editingLabel || editor.composing) return false;
      const { start, end, text, mentions } = composerInputReplacement(edit, props.value, selection, props.mentionTrigger);
      if (NativeComposer) {
        if (!nativeSnapshot || nativeSnapshot.text !== props.value) return false;
        const kept = nativeSnapshot.mentions.filter(span => span.end <= start || span.start >= end);
        if (kept.length + mentions.length > AI_SESSION_MAX_MENTION_SPANS) return false;
        if (!await editor.replace(nativeSnapshot.revision, start, end, JSON.stringify({ text, mentions }))) return false;
      } else {
        props.onValueChange(props.value.slice(0, start) + text + props.value.slice(end));
        const cursor = start + text.length;
        setSelection({ start: cursor, end: cursor });
        inputRef.current?.setNativeProps({ selection: { start: cursor, end: cursor } });
      }
      focusOnReturn.current = edit.focus;
      return true;
    });
  }, [editor, nativeSnapshot, props, selection]);
  useEffect(() => {
    if (!props.screenFocused || !focusOnReturn.current) return;
    focusOnReturn.current = false;
    if (NativeComposer) focusNativeInput();
    else inputRef.current?.focus();
  }, [focusNativeInput, props.screenFocused]);
  const commandTrigger = props.commandTrigger;
  const canSuggest = props.focused && props.editable && !props.actionBusy && !props.editingLabel && !editor.composing;
  const commandToken = commandTrigger && canSuggest
    && selection.start === selection.end && selectedCommandText !== props.value
    ? commandTokenAt(props.value, selection.end, commandTrigger) : undefined;
  const commands = commandToken ? matchingCommands(commandToken.query) : [];
  const selectCommand = (command: AiSessionCommandCandidate) => {
    if (!commandTrigger || !commandToken || (props.sessionBusy && command.requiresIdle)) return;
    const next = replaceCommandToken(props.value, selection.end, commandTrigger, command);
    if (!next) return;
    setSelectedCommandText(next.value);
    if (NativeComposer) {
      const suffixLength = props.value.length - commandToken.end;
      const text = next.value.slice(commandToken.start, next.value.length - suffixLength);
      if (nativeSnapshot) void editor.replace(nativeSnapshot.revision, commandToken.start, commandToken.end, JSON.stringify({ text })).then((accepted) => {
        if (!accepted) setSelectedCommandText(undefined);
      }).catch(() => setSelectedCommandText(undefined));
      return;
    }
    props.onValueChange(next.value);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setNativeProps({ selection: { start: next.cursor, end: next.cursor } });
    });
  };
  const enabledCommands = commands.filter((command) => !props.sessionBusy || !command.requiresIdle);
  const commandPicker = useComposerPicker(commands.length ? JSON.stringify([props.value, selection.end, commandTrigger]) : undefined, enabledCommands, selectCommand);
  const mentions = useComposerMentionPicker({ editor, enabled: canSuggest && !commandToken, context: props.mentionContext, trigger: props.mentionTrigger });
  useEffect(() => {
    if (!props.focusRequestKey) return;
    const frame = requestAnimationFrame(() => {
      if (NativeComposer) {
        focusNativeInput(props.selectionRequestKey === props.focusRequestKey ? props.selectionEnd : undefined);
        return;
      }
      const input = inputRef.current;
      input?.focus();
      if (input && props.selectionRequestKey === props.focusRequestKey && props.selectionEnd !== undefined) {
        input.setNativeProps({ selection: { start: props.selectionEnd, end: props.selectionEnd } });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNativeInput, props.focusRequestKey, props.selectionEnd, props.selectionRequestKey]);
  useEffect(() => {
    if (!props.blurRequestKey) return;
    if (NativeComposer) blurNativeInput();
    else inputRef.current?.blur();
  }, [blurNativeInput, props.blurRequestKey]);
  const animatedContainerStyle = useAnimatedStyle(() => ({
    borderRadius: embedded ? 0 : interpolate(expansion.value, [0, 1], [SESSION_COMPOSER_COLLAPSED_RADIUS, SESSION_COMPOSER_EXPANDED_RADIUS]),
    height: interpolate(expansion.value, [0, 1], [SESSION_COMPOSER_COLLAPSED_HEIGHT, props.expandedHeight.value]),
  }));
  const measuredPermissionWidth = permissionLabelMeasurement?.label === currentPermissionLabel
    ? Math.ceil(permissionLabelMeasurement.width) + SESSION_COMPOSER_PERMISSION_WIDTH_OVERHEAD
    : estimatedPermissionWidth(effectivePermissionMode);
  const permissionWidthStyle = useAnimatedStyle(() => ({
    width: interpolate(expansion.value, [0, 1], [SESSION_COMPOSER_PERMISSION_COLLAPSED_WIDTH, measuredPermissionWidth]),
  }));
  const permissionContentStyle = useAnimatedStyle(() => ({
    opacity: interpolate(expansion.value, [0, 0.2, 0.7, 1], [0, 0, 0.72, 1]),
    transform: [{ translateX: interpolate(expansion.value, [0, 0.2, 0.7, 1], [4, 4, 1, 0]) }],
  }));
  const collapsedInputLeft = permissionOptions.length ? SESSION_COMPOSER_COLLAPSED_INPUT_LEFT : SESSION_COMPOSER_COLLAPSED_INPUT_LEFT_WITHOUT_PERMISSION;
  const collapsedInputRight = sessionComposerCollapsedInputRight(modelControlsVisible);
  const animatedInputStyle = useAnimatedStyle(() => ({
    bottom: interpolate(expansion.value, [0, 1], [0, SESSION_COMPOSER_EXPANDED_INPUT_BOTTOM]),
    left: interpolate(expansion.value, [0, 1], [Platform.OS === 'android' ? 0 : collapsedInputLeft, 0]),
    paddingBottom: interpolate(expansion.value, [0, 1], [15, SESSION_COMPOSER_EXPANDED_INPUT_PADDING_BOTTOM]),
    paddingLeft: interpolate(expansion.value, [0, 1], [4, 14]),
    paddingRight: interpolate(expansion.value, [0, 1], [4, 14]),
    paddingTop: interpolate(expansion.value, [0, 1], [15, SESSION_COMPOSER_EXPANDED_INPUT_PADDING_TOP]),
    right: interpolate(expansion.value, [0, 1], [Platform.OS === 'android' ? 0 : collapsedInputRight, 0]),
  }));
  // Android's expo-paste-input wrapper stretches children to its own bounds, so collapsed input
  // offsets must live on the wrapper there instead of on the TextInput.
  const androidInputWrapperStyle = useAnimatedStyle(() => {
    if (Platform.OS !== 'android') return {};
    return {
      left: interpolate(expansion.value, [0, 1], [collapsedInputLeft, 0]),
      right: interpolate(expansion.value, [0, 1], [collapsedInputRight, 0]),
    };
  });
  const actionDisabled = props.actionDisabled || editor.composing;
  return (
    <>
    <ComposerMentionMenu mentions={mentions} />
    {commandPicker.visible ? <ComposerOptionsScrollView
      accessibilityLabel={t('sessions.composer.commands')}
      activeIndex={commandPicker.index < 0 ? -1 : commands.indexOf(enabledCommands[commandPicker.index]!)}
      style={[styles.commandMenu, { backgroundColor: colors.surface, borderColor: colors.border }]}
      testID="session-composer-commands"
    >
      {commands.map((command) => {
        const CommandIcon = commandIcons[command.name];
        const disabled = Boolean(props.sessionBusy && command.requiresIdle);
        const selected = commandPicker.index >= 0 && command === enabledCommands[commandPicker.index];
        return <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled, selected }}
          disabled={disabled}
          key={command.name}
          onPress={() => selectCommand(command)}
          style={({ pressed }) => [styles.commandRow, disabled && styles.disabled, (pressed || selected) && { backgroundColor: colors.surfaceHover }]}
          testID={`session-composer-command-${command.name}`}
        >
          <CommandIcon accessible={false} color={colors.textMuted} size={17} />
          <View style={styles.commandText}>
            <Text style={[styles.commandName, { color: colors.text }]}>{commandTrigger}{command.name}{command.argumentHintKey ? ` <${t(command.argumentHintKey)}>` : ''}</Text>
            <Text style={[styles.commandDescription, { color: colors.textMuted }]}>{t(disabled ? 'sessions.composer.commandNeedsIdle' : command.descriptionKey)}</Text>
          </View>
        </Pressable>;
      })}
    </ComposerOptionsScrollView> : null}
    <Animated.View
      accessibilityState={{ expanded: props.focused }}
      onTouchStart={(event) => event.stopPropagation()}
      testID="session-composer"
      style={[
        styles.composer,
        animatedContainerStyle,
        !embedded && [styles.surface, { borderColor: colors.border }],
      ]}
    >
      {!embedded ? <>
        <View
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          testID="session-composer-blur"
        >
          <BlurView
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            intensity={56}
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            tint={dark ? 'systemUltraThinMaterialDark' : 'systemUltraThinMaterialLight'}
          />
        </View>
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: dark ? 'rgba(23, 24, 28, 0.30)' : 'rgba(255, 255, 255, 0.44)' }]}
          testID="session-composer-material"
        />
      </> : null}
      <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, androidInputWrapperStyle]}>
        <TextInputWrapper
          interceptTextPasteAbove={
            props.editingLabel ? undefined : AI_SESSION_LONG_PASTE_CODE_POINT_THRESHOLD
          }
          onPaste={(payload: PasteEventPayload) => {
            if (payload.type === 'images') props.onPasteImages(payload.uris);
            else if (payload.type === 'text' && payload.intercepted) props.onPasteText(payload.value);
          }}
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
          testID="session-message-paste-input"
        >
          {NativeComposer ? <Animated.View style={[styles.inputFrame, animatedInputStyle]}>
            <NativeComposerInput
              registerInput={editor.registerInput}
              document={editor.document}
              onSnapshot={editor.onSnapshot}
              editable={props.editable && !props.actionBusy}
              inputLabel={t('composer.message')}
              placeholder={t('composer.placeholder')}
              verticalAlignment={props.focused ? 'top' : 'center'}
              onFocusChange={props.onFocusChange}
              onMenuKey={commandPicker.onKey ?? mentions.onKey}
              onContentHeight={(height) => props.onExpandedHeightChange(sessionComposerExpandedHeightForContentSize(height))}
              testID="session-message-input"
            />
          </Animated.View> : <AnimatedTextInput
            ref={inputRef}
            accessibilityLabel={t('composer.message')}
            editable={props.editable && !props.actionBusy}
            multiline
            onBlur={() => props.onFocusChange(false)}
            onChangeText={(value) => {
              setSelectedCommandText(undefined);
              props.onValueChange(value);
            }}
            onContentSizeChange={(event) => {
              props.onExpandedHeightChange(sessionComposerExpandedHeightForContentSize(event.nativeEvent.contentSize.height));
            }}
            onFocus={() => props.onFocusChange(true)}
            onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
            placeholder={t('composer.placeholder')}
            placeholderTextColor={colors.textPlaceholder}
            scrollEnabled={props.focused}
            style={[styles.input, styles.inputFrame, animatedInputStyle, { color: colors.text }]}
            textAlignVertical={props.focused ? 'top' : 'center'}
            testID="session-message-input"
            value={props.value}
          />}
        </TextInputWrapper>
      </Animated.View>
      <View pointerEvents="box-none" style={styles.toolbar}>
        {props.editingLabel ? <View style={styles.editingState}>
          <Pencil color={colors.textMuted} size={16} strokeWidth={1.8} />
          <Text numberOfLines={1} style={[styles.editingLabel, { color: colors.textMuted }]}>{props.editingLabel}</Text>
          <Pressable accessibilityLabel={props.cancelEditLabel ?? t('composer.cancelEdit')} accessibilityRole="button" accessibilityState={{ disabled: props.actionBusy }} disabled={props.actionBusy} hitSlop={6} onPress={props.onCancelEdit} style={({ pressed }) => [styles.cancelEditButton, props.actionBusy && styles.disabled, pressed && styles.pressed]}>
            <X color={colors.textMuted} size={17} strokeWidth={1.9} />
          </Pressable>
        </View> : <View style={styles.leadingTools}>
          <AttachmentMenu
            cancelLabel={t('common.cancel')}
            cameraLabel={t('composer.camera')}
            fileDisabled={props.fileDisabled}
            fileLabel={t('composer.deviceFile')}
            imageDisabled={props.imageDisabled}
            imageLabel={t('composer.photo')}
            onAddCamera={props.onAddCamera}
            onAddFile={props.onAddFile}
            onAddImage={props.onAddImage}
            onAddRuntimeFile={props.onAddRuntimeFile}
            runtimeFileDisabled={props.runtimeFileDisabled}
            runtimeFileLabel={t('composer.workspaceFile')}
            title={t('composer.addAttachment')}
          >
            {(onPress) => <Pressable
              accessibilityLabel={t('composer.addAttachment')}
              accessibilityRole="button"
              accessibilityState={{ disabled: attachmentDisabled }}
              disabled={attachmentDisabled}
              hitSlop={4}
              onPress={onPress}
              style={({ pressed }) => [styles.toolButton, pressed && styles.pressed, attachmentDisabled && styles.disabled]}
            >
              <Plus color={colors.textMuted} size={SESSION_COMPOSER_ATTACHMENT_ICON_SIZE} strokeWidth={1.9} />
            </Pressable>}
          </AttachmentMenu>
          {permissionOptions.length ? <Animated.View style={[styles.permissionButtonFrame, permissionWidthStyle]} testID="session-permission-button-frame">
            <PermissionMenu
              cancelLabel={t('common.cancel')}
              disabled={props.actionBusy}
              mode={effectivePermissionMode}
              onChange={props.onPermissionModeChange}
              options={permissionOptions}
              title={t('composer.permissionMode')}
            >
              {(onPress) => <Animated.View style={[styles.permissionMenuTriggerFrame, permissionWidthStyle]} testID="session-permission-menu-trigger-frame">
                <Pressable
                  accessibilityLabel={t('composer.permissionModeValue', { mode: currentPermissionLabel })}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: props.actionBusy }}
                  disabled={props.actionBusy}
                  onPress={onPress}
                  style={({ pressed }) => [styles.permissionButton, props.actionBusy && styles.disabled, pressed && { backgroundColor: colors.surface }]}
                >
                  <View style={styles.permissionIconSlot}>
                    <PermissionIcon color={permissionDanger ? colors.error : colors.textMuted} size={sessionComposerPermissionIconSize(effectivePermissionMode)} strokeWidth={1.8} />
                  </View>
                  <Animated.Text numberOfLines={1} style={[styles.permissionText, permissionContentStyle, { color: permissionDanger ? colors.error : colors.textMuted }]}>
                    {currentPermissionLabel}
                  </Animated.Text>
                  <Animated.View pointerEvents="none" style={[styles.permissionChevron, permissionContentStyle]} testID="session-permission-chevron">
                    <Icon color={colors.textMuted} name="chevron-down" size={10} />
                  </Animated.View>
                </Pressable>
              </Animated.View>}
            </PermissionMenu>
          </Animated.View> : null}
          {permissionOptions.length ? <View
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            testID="session-permission-label-measurement"
          >
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              onLayout={(event) => setPermissionLabelMeasurement({ label: currentPermissionLabel, width: event.nativeEvent.layout.width })}
              style={styles.permissionTextMeasurement}
            >
              {currentPermissionLabel}
            </Text>
          </View> : null}
        </View>}
        <View style={styles.trailingTools}>
        {modelControlsVisible ? <ModelSettingsMenu noModelHint={noModelHint} provider={props.provider} cancelLabel={t('common.cancel')} disabled={Boolean(props.actionBusy || props.modelSelectionBusy || props.reasoningEffortBusy)} formatModelGroupSummary={(model, count) => t('sessions.modelGroupSummary', { model, count })} modelGroups={modelGroups} modelSelection={props.modelSelection} onModelChange={(selection) => props.onModelSelectionChange?.(selection)} onReasoningChange={(effort) => props.onReasoningEffortChange?.(effort)} reasoningEffort={props.reasoningEffort} reasoningEnabled={Boolean(props.reasoningEffortEnabled)} reasoningTitle={t('sessions.reasoningEffort')} title={t('sessions.model')}>
          {(onPress) => <Pressable accessibilityLabel={displayedModelName} accessibilityRole="button" disabled={props.actionBusy || props.modelSelectionBusy} onPress={onPress} style={({ pressed }) => [styles.modelButton, pressed && styles.pressed]}>
            {props.modelSelectionBusy || props.reasoningEffortBusy ? <ActivityIndicator color={colors.textMuted} size="small" /> : <>
              {props.modelSelection && isAiSessionBuiltinModelSelection(props.modelSelection) ? <AiAgentIcon agent="codex" color={colors.textMuted} label={t('sessions.codexSubscription')} /> : null}
              <Text numberOfLines={1} style={[styles.modelText, { color: colors.textMuted }]}>{displayedModelName}</Text>
            </>}
            <Icon color={colors.textMuted} name="chevron-down" size={10} />
          </Pressable>}
        </ModelSettingsMenu> : null}
        <Pressable
          accessibilityLabel={primaryActionLabel}
          accessibilityRole="button"
          accessibilityState={{ busy: props.actionBusy, disabled: actionDisabled }}
          disabled={actionDisabled}
          onPress={() => editor.runWhenCurrent(props.onAction)}
          testID="session-composer-action"
          style={({ pressed }) => [styles.actionButton, { backgroundColor: props.action === 'stop' ? colors.destructiveButton : colors.primaryButton }, pressed && styles.pressed, actionDisabled && styles.disabled]}
        >
          {props.actionBusy
            ? <ActivityIndicator color="#ffffff" size="small" testID="session-composer-action-loading" />
            : <Icon color="#ffffff" name={props.action === 'stop' ? 'stop' : props.action === 'save' ? 'checkmark' : 'arrow-up'} size={SESSION_COMPOSER_ACTION_ICON_SIZE} />}
        </Pressable>
        </View>
      </View>
    </Animated.View>
    </>
  );
}

function actionLabel(action: SessionComposerProps['action'], t: Translate, busy: boolean) {
  if (busy) return action === 'stop' ? t('composer.stopping') : action === 'save' ? t('composer.saving') : t('composer.sending');
  return action === 'stop' ? t('composer.stop') : action === 'save' ? t('composer.saveEdit') : t('composer.send');
}

function permissionLabel(mode: SessionComposerProps['permissionMode'], t: Translate) {
  return mode === 'ask' ? t('composer.ask') : mode === 'auto-review' ? t('composer.autoReview') : t('composer.fullAccess');
}

function estimatedPermissionWidth(mode: SessionComposerProps['permissionMode']) {
  return mode === 'ask' ? 158 : mode === 'auto-review' ? 148 : 142;
}

const styles = StyleSheet.create({
  composer: { overflow: 'hidden' },
  surface: {
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
  },
  input: { fontSize: SESSION_COMPOSER_INPUT_FONT_SIZE, lineHeight: SESSION_COMPOSER_INPUT_LINE_HEIGHT },
  commandMenu: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, maxHeight: 176 },
  commandRow: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 48, paddingHorizontal: 12, paddingVertical: 4 },
  commandText: { flex: 1 },
  commandName: { fontSize: 14, fontWeight: '500' },
  commandDescription: { fontSize: 12 },
  inputFrame: { position: 'absolute', top: 0 },
  toolbar: { alignItems: 'center', bottom: 0, flexDirection: 'row', height: SESSION_COMPOSER_TOOLBAR_HEIGHT, justifyContent: 'space-between', left: 0, paddingHorizontal: 8, position: 'absolute', right: 0 },
  leadingTools: { alignItems: 'center', flexDirection: 'row' },
  trailingTools: { alignItems: 'center', flexDirection: 'row', gap: 4, minWidth: 0 },
  modelButton: { alignItems: 'center', flexDirection: 'row', gap: 4, maxWidth: SESSION_COMPOSER_MODEL_MAX_WIDTH, minHeight: 40, paddingHorizontal: 5 },
  modelText: { flexShrink: 1, fontSize: mobileWebType.meta, fontWeight: '500' },
  editingState: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 7, minWidth: 0, paddingLeft: 8, paddingRight: 6 },
  editingLabel: { flexShrink: 1, fontSize: mobileWebType.meta, fontWeight: '600' },
  cancelEditButton: { alignItems: 'center', height: 34, justifyContent: 'center', width: 34 },
  toolButton: { alignItems: 'center', height: SESSION_COMPOSER_TOOL_SIZE, justifyContent: 'center', width: SESSION_COMPOSER_TOOL_SIZE },
  permissionButtonFrame: { borderRadius: SESSION_COMPOSER_PERMISSION_RADIUS, height: SESSION_COMPOSER_PERMISSION_HEIGHT, overflow: 'hidden' },
  permissionMenuTriggerFrame: { height: SESSION_COMPOSER_PERMISSION_HEIGHT },
  permissionButton: { alignItems: 'center', borderRadius: SESSION_COMPOSER_PERMISSION_RADIUS, flex: 1, flexDirection: 'row' },
  permissionIconSlot: { alignItems: 'center', height: SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE, justifyContent: 'center', left: SESSION_COMPOSER_PERMISSION_ICON_LEFT, position: 'absolute', width: SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE },
  permissionText: { fontSize: mobileWebType.meta, fontWeight: '600', marginLeft: SESSION_COMPOSER_PERMISSION_TEXT_LEFT, marginRight: SESSION_COMPOSER_PERMISSION_TEXT_RIGHT },
  permissionChevron: { alignItems: 'center', height: SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE, justifyContent: 'center', position: 'absolute', right: SESSION_COMPOSER_PERMISSION_CHEVRON_RIGHT, width: SESSION_COMPOSER_PERMISSION_CHEVRON_SIZE },
  permissionTextMeasurement: { fontSize: mobileWebType.meta, fontWeight: '600', opacity: 0, position: 'absolute' },
  actionButton: { alignItems: 'center', borderRadius: SESSION_COMPOSER_ACTION_RADIUS, height: SESSION_COMPOSER_ACTION_SIZE, justifyContent: 'center', width: SESSION_COMPOSER_ACTION_SIZE },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
});
