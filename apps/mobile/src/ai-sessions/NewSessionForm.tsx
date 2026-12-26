import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { TextInputWrapper, type PasteEventPayload } from 'expo-paste-input';
import { Hand, Plus, ShieldAlert, ShieldCheck } from 'lucide-react-native';
import type { ControlPlaneInstanceDirectoryEntry, ControlPlaneNodeDirectoryEntry } from '@task-handoff/protocol/control-plane-directory';
import { AI_SESSION_LONG_PASTE_CODE_POINT_THRESHOLD } from '@task-handoff/control-plane-client';
import { isAiSessionBuiltinModelSelection } from '@task-handoff/protocol/ai-sessions';

import { AiAgentIcon } from '../components/AiAgentIcon';
import { AnchoredSelectMenu, type AnchoredSelectOption } from '../components/AnchoredSelectMenu';
import { ContextPill } from '../components/ContextPill';
import { Screen } from '../components/Screen';
import { adaptiveContentContainerStyle, useAdaptiveContentLayout } from '../components/adaptive-layout';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { mobileWebType } from '../components/mobile-web-typography';
import { useI18n } from '../i18n';
import { useIosKeyboardInsetStyle } from '../platform/keyboard';
import { modelSelectionLabel } from './model-selection';
import type { ModelSettingsMenuHint } from './model-settings-menu';
import {
  SESSION_COMPOSER_ACTION_ICON_SIZE,
  SESSION_COMPOSER_ACTION_RADIUS,
  SESSION_COMPOSER_ACTION_SIZE,
  SESSION_COMPOSER_ATTACHMENT_ICON_SIZE,
  SESSION_COMPOSER_EXPANDED_RADIUS,
  SESSION_COMPOSER_MODEL_MAX_WIDTH,
  SESSION_COMPOSER_PERMISSION_CHEVRON_RIGHT,
  SESSION_COMPOSER_PERMISSION_CHEVRON_SIZE,
  SESSION_COMPOSER_PERMISSION_HEIGHT,
  SESSION_COMPOSER_PERMISSION_ICON_LEFT,
  SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE,
  SESSION_COMPOSER_PERMISSION_RADIUS,
  SESSION_COMPOSER_PERMISSION_TEXT_LEFT,
  SESSION_COMPOSER_PERMISSION_TEXT_RIGHT,
  SESSION_COMPOSER_TOOL_SIZE,
  SESSION_COMPOSER_TRAILING_TOOL_GAP,
  SESSION_COMPOSER_TOOLBAR_HEIGHT,
  sessionComposerPermissionIconSize,
} from './composer-metrics';
import type { NewSessionFormProps } from './new-session-types';
import { NewSessionBranchPicker } from './NewSessionBranchPicker';
import { NewSessionContextMenu } from './NewSessionContextMenu';
import { NewSessionWorktreePicker } from './NewSessionWorktreePicker';
import { AttachmentMenu, ModelSettingsMenu } from './SessionComposerMenus';
import { ComposerAttachments } from './ComposerAttachments';
import { instanceSelectOptions } from '../directories/instance-select-options';
import { repositoryWorktreeLabel } from '../repository/worktree-presentation';
import { NativeComposer } from '../../modules/task-handoff-composer';
import { ComposerMentionMenu, NativeComposerInput, useComposerMentionPicker, useNativeComposerInput } from './NativeComposerInput';

export function NewSessionForm(props: NewSessionFormProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [promptFocused, setPromptFocused] = useState(false);
  const nativePrompt = Boolean(NativeComposer && !props.attachmentsDisabled);
  const editor = useNativeComposerInput({ enabled: nativePrompt, text: props.message, mentions: props.mentions, onChange: props.onMessageChange });
  const mentions = useComposerMentionPicker({ editor, enabled: promptFocused && !props.busy, context: props.mentionContext, trigger: props.mentionTrigger });
  const submitDisabled = props.disabled || editor.composing;
  const workspaceMode = props.workspaceMode ?? 'current-folder';
  const selectedAgentName = props.selectedInstance?.availableAgents.find((agent) => agent.id === props.selectedAgent)?.name;
  const selectedFolder = props.folders.find((folder) => folder.id === props.selectedFolderId);
  const folderName = selectedFolder?.name || t('sessions.selectFolder');
  const instanceOptions = newSessionInstanceOptions(props.instances, props.nodes);
  const folderOptions: AnchoredSelectOption[] = props.folders.map((folder) => ({ label: folder.name, description: folder.path, systemImage: 'folder' as const, value: folder.id }));
  const agentOptions: AnchoredSelectOption[] = (props.selectedInstance?.availableAgents ?? []).map((agent) => ({ label: agent.name, systemImage: 'sparkles', value: agent.id }));
  const gitWorkspace = props.workspace?.availability === 'available' && (props.workspace.branches.length || props.workspace.snapshotId) ? props.workspace : undefined;
  const workspaceModeOptions: AnchoredSelectOption<'current-folder' | 'worktree'>[] = [
    { label: t('sessions.currentFolderMode'), systemImage: 'folder', value: 'current-folder' },
    ...(gitWorkspace?.snapshotId
      ? [{ label: t('sessions.worktreeMode'), systemImage: 'arrow.triangle.branch' as const, value: 'worktree' as const }]
      : []),
  ];
  const branchOptions: AnchoredSelectOption[] = (gitWorkspace?.branches || [])
    .filter((branch) => workspaceMode === 'worktree' ? branch.worktreeSelectable : branch.currentFolderSelectable)
    .map((branch) => ({
      label: branch.worktreeCheckout === 'detached' && workspaceMode === 'worktree' ? `${branch.name} (${t('sessions.detached')})` : branch.name,
      systemImage: 'arrow.triangle.branch' as const,
      value: branch.name,
    }));
  const selectedBranchLabel = branchOptions.find((option) => option.value === props.selectedBranch)?.label || props.selectedBranch || t('sessions.selectBranch');
  const worktrees = gitWorkspace?.worktrees || [];
  const selectedWorktree = worktrees.find((worktree) => worktree.id === props.selectedWorktree);
  const selectedWorktreeLabel = props.selectedWorktreeLabel
    || (selectedWorktree ? repositoryWorktreeLabel(selectedWorktree, t) : t('sessions.selectWorktree'));
  const modelGroups = props.modelGroups || [];
  const displayedModelName = modelSelectionLabel(modelGroups, props.modelSelection) || t('sessions.model');
  const noModelHint: ModelSettingsMenuHint | undefined = !modelGroups.length && !props.modelSelection
    ? { label: t('sessions.noModelHint'), description: t('sessions.noModelHintDescription'), dismissLabel: t('common.confirm') }
    : undefined;

  const bottomAligned = !props.embedded && props.bottomInset !== undefined;
  const keyboardInsetStyle = useIosKeyboardInsetStyle(bottomAligned ? props.bottomInset : undefined);
  const adaptive = useAdaptiveContentLayout(640);
  const intro = props.header ?? <View style={[styles.intro, bottomAligned && styles.centeredIntro]} testID="new-session-intro">
    {props.hero ?? <Text style={[styles.heading, { color: colors.text }]}>{t('sessions.startIdea')}</Text>}
    <Text style={[styles.description, { color: colors.textMuted }]}>{t('sessions.ideaDescription')}</Text>
  </View>;
  const composer = <View style={styles.composerGroup}>
      <ComposerAttachments attachments={props.attachments} disabled={props.busy} onRemove={(attachment) => props.onRemoveAttachment(attachment.localId)} />
      <View style={[styles.composer, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="new-session-composer">
        <View style={styles.contextRow}>
          <NewSessionContextMenu cancelLabel={t('common.cancel')} disabled={props.busy} onSelect={props.onInstanceChange} options={instanceOptions} selectedValue={props.selectedInstanceId} title={t('sessions.instance')}>
            {(onPress) => <ContextPill disabled={props.busy || !instanceOptions.length} icon="server-outline" label={props.selectedInstance?.name || t('sessions.selectInstance')} onPress={onPress} />}
          </NewSessionContextMenu>
          <NewSessionContextMenu cancelLabel={t('common.cancel')} disabled={props.busy || Boolean(props.workspaceModeLocked)} onSelect={props.onFolderChange} options={folderOptions} selectedValue={props.selectedFolderId ?? ''} title={t('sessions.folder')}>
            {(onPress) => <ContextPill disabled={props.busy || Boolean(props.workspaceModeLocked) || !folderOptions.length} icon="folder-outline" label={folderName} onPress={onPress} />}
          </NewSessionContextMenu>
          {gitWorkspace && !props.workspaceModeLocked ? <NewSessionContextMenu cancelLabel={t('common.cancel')} disabled={props.busy} onSelect={(value) => props.onWorkspaceModeChange?.(value)} options={workspaceModeOptions} selectedValue={workspaceMode} title={t('sessions.workspaceMode')}>
            {(onPress) => <ContextPill disabled={props.busy || props.workspaceLoading} icon="git-branch-outline" label={workspaceMode === 'worktree' ? t('sessions.worktreeMode') : t('sessions.currentFolderMode')} onPress={onPress} />}
          </NewSessionContextMenu> : null}
          {gitWorkspace && !props.workspaceModeLocked && workspaceMode === 'current-folder' ? <NewSessionBranchPicker branches={gitWorkspace.branches} disabled={props.busy || props.workspaceLoading} mode={workspaceMode} onSelect={(value) => props.onBranchChange?.(value)} selectedValue={props.selectedBranch || ''} title={t('sessions.branch')}>
            {(onPress) => <ContextPill disabled={props.busy || props.workspaceLoading || !branchOptions.length} icon="git-branch-outline" label={selectedBranchLabel} onPress={onPress} />}
          </NewSessionBranchPicker> : null}
          {gitWorkspace && !props.workspaceModeLocked && workspaceMode === 'worktree' ? <NewSessionWorktreePicker busy={props.busy} disabled={props.busy || props.workspaceLoading || (!worktrees.length && !gitWorkspace.snapshotId)} newWorktreeLabel={t('sessions.newWorktree')} onNewWorktree={() => props.onNewWorktree?.()} onSelect={(value) => props.onWorktreeChange?.(value)} selectedValue={props.selectedWorktree || ''} title={t('sessions.worktreeMode')} worktrees={worktrees}>
            {(onPress) => <ContextPill disabled={props.busy || props.workspaceLoading || (!worktrees.length && !gitWorkspace.snapshotId)} icon="git-branch-outline" label={selectedWorktreeLabel} onPress={onPress} />}
          </NewSessionWorktreePicker> : null}
          <NewSessionContextMenu cancelLabel={t('common.cancel')} disabled={props.busy} onSelect={props.onAgentChange} options={agentOptions} selectedValue={props.selectedAgent} title={t('sessions.agent')}>
            {(onPress) => <ContextPill disabled={props.busy || !agentOptions.length} icon="sparkles" label={selectedAgentName || t('sessions.selectAgent')} onPress={onPress} />}
          </NewSessionContextMenu>
        </View>

        <ComposerMentionMenu mentions={mentions} />
        <TextInputWrapper
          interceptTextPasteAbove={props.attachmentsDisabled ? undefined : AI_SESSION_LONG_PASTE_CODE_POINT_THRESHOLD}
          onPaste={(payload: PasteEventPayload) => {
            if (payload.type === 'images') props.onPasteImages?.(payload.uris);
            else if (payload.type === 'text' && payload.intercepted) props.onPasteText?.(payload.value);
          }}
          style={styles.promptWrapper}
          testID="new-session-paste-input"
        >
          {nativePrompt ? <View style={styles.nativePromptFrame}>
            <NativeComposerInput registerInput={editor.registerInput} document={editor.document} onSnapshot={editor.onSnapshot} editable={!props.busy} inputLabel={t('sessions.prompt')}
              onFocusChange={setPromptFocused} onMenuKey={mentions.onKey} placeholder={t('sessions.promptPlaceholder')} testID="new-session-native-prompt" />
          </View> : <TextInput
            accessibilityLabel={t('sessions.prompt')}
            editable={!props.busy}
            multiline
            onChangeText={props.onMessageChange}
            placeholder={t('sessions.promptPlaceholder')}
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.primary}
            style={[styles.prompt, { color: colors.text }]}
            value={props.message}
          />}
        </TextInputWrapper>

        <View style={styles.toolbar} testID="new-session-composer-toolbar">
          <View style={styles.leadingTools}>
            {!props.attachmentsDisabled ? <AttachmentMenu
              cancelLabel={t('common.cancel')}
              cameraLabel={t('composer.camera')}
              fileDisabled={props.busy}
              fileLabel={t('composer.deviceFile')}
              imageDisabled={props.busy}
              imageLabel={t('composer.photo')}
              onAddCamera={props.onAddCamera}
              onAddFile={props.onAddFile}
              onAddImage={props.onAddImage}
              onAddRuntimeFile={() => undefined}
              runtimeFileDisabled
              runtimeFileLabel={t('composer.workspaceFile')}
              title={t('composer.addAttachment')}
            >
              {(onPress) => <Pressable
                accessibilityLabel={t('composer.addAttachment')}
                accessibilityRole="button"
                accessibilityState={{ disabled: props.busy }}
                disabled={props.busy}
                hitSlop={4}
                onPress={onPress}
                style={({ pressed }) => [styles.toolButton, props.busy && styles.disabled, pressed && styles.pressed]}
              >
                <Plus color={colors.textMuted} size={SESSION_COMPOSER_ATTACHMENT_ICON_SIZE} strokeWidth={1.9} />
              </Pressable>}
            </AttachmentMenu> : null}
            {props.permissionModes?.length ? <PermissionButton disabled={props.busy} mode={props.permissionMode} modes={props.permissionModes} onChange={props.onPermissionModeChange} /> : null}
          </View>
          <View style={styles.trailingTools}>
            {modelGroups.length || props.reasoningEffortEnabled ? <ModelSettingsMenu noModelHint={noModelHint} provider={props.selectedAgent} cancelLabel={t('common.cancel')} disabled={props.busy} formatModelGroupSummary={(model, count) => t('sessions.modelGroupSummary', { model, count })} modelGroups={modelGroups} modelSelection={props.modelSelection} onModelChange={(selection) => props.onModelSelectionChange?.(selection)} onReasoningChange={(effort) => props.onReasoningEffortChange?.(effort)} reasoningEffort={props.reasoningEffort} reasoningEnabled={Boolean(props.reasoningEffortEnabled)} reasoningTitle={t('sessions.reasoningEffort')} title={t('sessions.model')}>
              {(onPress) => <Pressable accessibilityLabel={displayedModelName} accessibilityRole="button" disabled={props.busy} onPress={onPress} style={({ pressed }) => [styles.modelButton, pressed && styles.pressed]}>
                {props.modelSelection && isAiSessionBuiltinModelSelection(props.modelSelection) ? <AiAgentIcon agent="codex" color={colors.textMuted} label={t('sessions.codexSubscription')} /> : null}
                <Text numberOfLines={1} style={[styles.modelLabel, { color: colors.textMuted }]}>{displayedModelName}</Text>
                <Icon color={colors.textMuted} name="chevron-down" size={10} />
              </Pressable>}
            </ModelSettingsMenu> : null}
            <Pressable
              accessibilityLabel={props.busy ? props.submittingLabel ?? t('sessions.creating') : props.submitLabel ?? t('sessions.create')}
              accessibilityRole="button"
              accessibilityState={{ disabled: submitDisabled }}
              disabled={submitDisabled}
              onPress={() => editor.runWhenCurrent(props.onCreate)}
              style={({ pressed }) => [styles.sendButton, { backgroundColor: colors.primaryButton }, submitDisabled && styles.disabled, pressed && styles.pressed]}
            >
              <Icon color="#fff" name={props.busy ? 'hourglass-outline' : 'arrow-up'} size={SESSION_COMPOSER_ACTION_ICON_SIZE} />
            </Pressable>
          </View>
        </View>
      </View>
  </View>;
  const error = props.error ? <Text accessibilityLiveRegion="polite" style={[styles.error, { backgroundColor: colors.errorSoft, color: colors.error }]}>{props.error}</Text> : null;
  const content = <>{intro}{composer}{error}</>;
  if (props.embedded) return <View style={styles.embeddedContent} testID="new-session-embedded">{content}</View>;
  if (bottomAligned) return <Animated.View style={[styles.screen, { backgroundColor: colors.background }, keyboardInsetStyle]} testID="new-session-keyboard-area">
    <ScrollView
      alwaysBounceVertical={false}
      automaticallyAdjustContentInsets={false}
      automaticallyAdjustKeyboardInsets={false}
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={adaptiveContentContainerStyle(styles.scrollContent, adaptive.contentInsets)}
      keyboardDismissMode="none"
      keyboardShouldPersistTaps="handled"
      removeClippedSubviews={false}
      scrollIndicatorInsets={adaptive.scrollIndicatorInsets}
      showsVerticalScrollIndicator
      style={[styles.screen, styles.bottomOrigin]}
      testID="new-session-scroll"
    >
      <View style={[styles.bottomAlignedContent, styles.bottomOrigin]}>
        {intro}
        {error}
        {composer}
      </View>
    </ScrollView>
  </Animated.View>;
  return <KeyboardAvoidingView behavior={newSessionKeyboardAvoidingBehavior(Platform.OS)} style={styles.screen} testID="new-session-keyboard-area">
    <Screen
      alwaysBounceVertical={false}
      automaticallyAdjustKeyboardInsets={false}
      contentContainerStyle={[styles.screenContent, { justifyContent: 'center', paddingBottom: 24 + (props.visualBalanceInset ?? 0) }]}
      testID="new-session-scroll"
    >
      {content}
    </Screen>
  </KeyboardAvoidingView>;
}

export function newSessionInstanceOptions(instances: readonly ControlPlaneInstanceDirectoryEntry[], nodes: readonly ControlPlaneNodeDirectoryEntry[]): AnchoredSelectOption[] {
  const options = instanceSelectOptions(instances, nodes);
  const unavailable = new Set(instances.filter((instance) => !instance.availableAgents.length).map((instance) => instance.id));
  return unavailable.size
    ? options.map((option) => unavailable.has(option.value) ? { ...option, disabled: true } : option)
    : options;
}

function PermissionButton({ disabled, mode, modes, onChange }: { disabled?: boolean; mode: NewSessionFormProps['permissionMode']; modes: NonNullable<NewSessionFormProps['permissionModes']>; onChange(value: NewSessionFormProps['permissionMode']): void }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const allOptions: AnchoredSelectOption<NewSessionFormProps['permissionMode']>[] = [
    { value: 'ask', label: t('composer.ask'), description: t('composer.askDescription'), systemImage: 'hand.raised' },
    { value: 'auto-review', label: t('composer.autoReview'), description: t('composer.autoReviewDescription'), systemImage: 'checkmark.shield' },
    { value: 'full-access', label: t('composer.fullAccess'), description: t('composer.fullAccessDescription'), systemImage: 'exclamationmark.shield', danger: true },
  ];
  const options = allOptions.filter((option) => modes.includes(option.value));
  const selected = options.find((option) => option.value === mode) || options[0];
  const selectedMode = selected.value;
  const PermissionIcon = selectedMode === 'ask' ? Hand : selectedMode === 'auto-review' ? ShieldCheck : ShieldAlert;
  return <AnchoredSelectMenu cancelLabel={t('common.cancel')} disabled={disabled} onSelect={onChange} options={options} selectedValue={selectedMode} title={t('sessions.permission')}>
    {(onPress) => <Pressable accessibilityLabel={t('composer.permissionModeValue', { mode: selected.label })} accessibilityRole="button" accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.permissionButton, disabled && styles.disabled, pressed && styles.pressed]} testID="new-session-permission-button">
      <View style={styles.permissionIconSlot}>
        <PermissionIcon color={selected.danger ? colors.error : colors.textMuted} size={sessionComposerPermissionIconSize(selectedMode)} strokeWidth={1.8} />
      </View>
      <Text style={[styles.permissionLabel, { color: selected.danger ? colors.error : colors.textMuted }]}>{selected.label}</Text>
      <View style={styles.permissionChevron}>
        <Icon color={colors.textMuted} name="chevron-down" size={SESSION_COMPOSER_PERMISSION_CHEVRON_SIZE} />
      </View>
    </Pressable>}
  </AnchoredSelectMenu>;
}

export function newSessionKeyboardAvoidingBehavior(platform: string): 'padding' | undefined {
  return platform === 'ios' ? 'padding' : undefined;
}

export function newSessionVisualBalanceInset(platform: string, safeAreaTop: number): number {
  if (platform === 'ios') return Math.max(0, safeAreaTop) + 44;
  if (platform === 'android') return Math.max(0, safeAreaTop) + 56;
  return 0;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  embeddedContent: { gap: 16, width: '100%' },
  screenContent: { alignSelf: 'center', maxWidth: 640, paddingTop: 24, width: '100%' },
  scrollContent: { flexGrow: 1, paddingHorizontal: 16 },
  bottomOrigin: { transform: [{ scaleY: -1 }] },
  bottomAlignedContent: { flexGrow: 1, gap: 16, paddingTop: 8 },
  intro: { alignItems: 'center', gap: 8, paddingHorizontal: 20 },
  centeredIntro: { flexGrow: 1, flexShrink: 0, justifyContent: 'center' },
  heading: { fontSize: 28, fontWeight: '700', letterSpacing: -0.6, lineHeight: 34, textAlign: 'center' },
  description: { fontSize: 15, lineHeight: 22, textAlign: 'center' },
  composerGroup: { gap: 8 },
  composer: { borderRadius: SESSION_COMPOSER_EXPANDED_RADIUS, borderWidth: StyleSheet.hairlineWidth, minHeight: 320, overflow: 'hidden', paddingBottom: 0, paddingHorizontal: 14, paddingTop: 14 },
  contextRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  promptWrapper: { flex: 1, minHeight: 176 },
  nativePromptFrame: { flex: 1, paddingHorizontal: 4, paddingVertical: 16 },
  prompt: { flex: 1, fontSize: 16, lineHeight: 24, paddingHorizontal: 4, paddingVertical: 16, textAlignVertical: 'top' },
  toolbar: { alignItems: 'center', flexDirection: 'row', height: SESSION_COMPOSER_TOOLBAR_HEIGHT, justifyContent: 'space-between', marginHorizontal: -6 },
  leadingTools: { alignItems: 'center', flexDirection: 'row' },
  trailingTools: { alignItems: 'center', flexDirection: 'row', gap: SESSION_COMPOSER_TRAILING_TOOL_GAP, minWidth: 0 },
  modelButton: { alignItems: 'center', flexDirection: 'row', gap: SESSION_COMPOSER_TRAILING_TOOL_GAP, maxWidth: SESSION_COMPOSER_MODEL_MAX_WIDTH, minHeight: SESSION_COMPOSER_TOOL_SIZE, paddingHorizontal: 5 },
  modelLabel: { flexShrink: 1, fontSize: mobileWebType.meta, fontWeight: '500' },
  toolButton: { alignItems: 'center', height: SESSION_COMPOSER_TOOL_SIZE, justifyContent: 'center', width: SESSION_COMPOSER_TOOL_SIZE },
  permissionButton: { alignItems: 'center', borderRadius: SESSION_COMPOSER_PERMISSION_RADIUS, flexDirection: 'row', height: SESSION_COMPOSER_PERMISSION_HEIGHT },
  permissionIconSlot: { alignItems: 'center', height: SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE, justifyContent: 'center', left: SESSION_COMPOSER_PERMISSION_ICON_LEFT, position: 'absolute', width: SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE },
  permissionLabel: { fontSize: mobileWebType.meta, fontWeight: '600', marginLeft: SESSION_COMPOSER_PERMISSION_TEXT_LEFT, marginRight: SESSION_COMPOSER_PERMISSION_TEXT_RIGHT },
  permissionChevron: { alignItems: 'center', height: SESSION_COMPOSER_PERMISSION_ICON_SLOT_SIZE, justifyContent: 'center', position: 'absolute', right: SESSION_COMPOSER_PERMISSION_CHEVRON_RIGHT, width: SESSION_COMPOSER_PERMISSION_CHEVRON_SIZE },
  sendButton: { alignItems: 'center', borderRadius: SESSION_COMPOSER_ACTION_RADIUS, height: SESSION_COMPOSER_ACTION_SIZE, justifyContent: 'center', width: SESSION_COMPOSER_ACTION_SIZE },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.72 },
  error: { borderRadius: 12, fontSize: 13, lineHeight: 19, padding: 12 },
});
