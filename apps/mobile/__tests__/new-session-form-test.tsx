import 'react-native-gesture-handler/jestSetup';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { useState } from 'react';
import { DeviceEventEmitter, Dimensions, StyleSheet, View } from 'react-native';
import { withTiming } from 'react-native-reanimated';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { ControlPlaneInstanceDirectoryEntry, ControlPlaneNodeDirectoryEntry } from '@task-handoff/protocol/control-plane-directory';
import type { ControlPlaneAiSessionSummary, ControlPlaneAiSessions } from '@task-handoff/control-plane-client';

import { NewSessionForm, newSessionInstanceOptions, newSessionKeyboardAvoidingBehavior, newSessionVisualBalanceInset } from '../src/ai-sessions/NewSessionForm';
import type { ComposerAttachment } from '../src/ai-sessions/ComposerAttachments';
import { initialAiSessionFolderId, storyAiSessionCreationDefaults } from '../src/ai-sessions/new-session-types';
import { newSessionMenuActions } from '../src/ai-sessions/NewSessionContextMenu.ios';
import { NO_MODEL_HINT_ACTION_ID, modelSettingsMenuActions } from '../src/ai-sessions/SessionComposerMenus.ios';
import { modelGroupSubtitle } from '../src/ai-sessions/model-settings-menu';
import { SESSION_COMPOSER_ATTACHMENT_ICON_SIZE, SESSION_COMPOSER_COLLAPSED_INPUT_RIGHT, SESSION_COMPOSER_MODEL_MAX_WIDTH, SESSION_COMPOSER_PERMISSION_HEIGHT, SESSION_COMPOSER_PERMISSION_RADIUS, SESSION_COMPOSER_TOOL_SIZE, SESSION_COMPOSER_TOOLBAR_HEIGHT, SESSION_COMPOSER_TRAILING_TOOL_GAP, sessionComposerCollapsedInputRight, sessionComposerPermissionIconSize } from '../src/ai-sessions/composer-metrics';
import {
  ANCHORED_SELECT_MENU_CONTENT_WIDTH,
  ANCHORED_SELECT_MENU_HORIZONTAL_PADDING,
  ANCHORED_SELECT_MENU_WIDTH,
} from '../src/components/anchored-select-menu-layout';

jest.mock('react-native-reanimated', () => ({
  ...jest.requireActual('react-native-reanimated/mock'),
  withTiming: jest.fn((target: number) => target),
}));

const instance = {
  id: 'instance-1',
  nodeId: 'node-1',
  name: 'Local workspace',
  ready: true,
  connectionStatus: 'online',
  workspace: { path: '/workspace/mobile' },
  availableAgents: [{ id: 'codex', name: 'Codex' }],
} as ControlPlaneInstanceDirectoryEntry;
const node = { id: 'node-1', name: 'Mac Studio' } as ControlPlaneNodeDirectoryEntry;

function storySession(overrides: Partial<ControlPlaneAiSessionSummary> & { id: string }): ControlPlaneAiSessionSummary {
  const startedAt = '2026-09-04T00:00:00.000Z';
  return {
    agent: 'codex',
    creationSource: 'ai-session',
    phase: 'unknown',
    providerSessionId: overrides.id,
    queue: { revision: 0, pendingCount: 0, items: [] },
    startedAt,
    status: 'idle',
    subAgents: [],
    toolCallsSinceLastMessage: 0,
    unread: false,
    updatedAt: startedAt,
    ...overrides,
  };
}

function storySnapshot(sessions: ControlPlaneAiSessionSummary[], instanceId: string): ControlPlaneAiSessions {
  const updatedAt = '2026-09-04T00:03:00.000Z';
  return {
    updatedAt,
    instances: [{
      instanceId,
      streamId: `stream-${instanceId}`,
      aiSessions: { runningCount: 0, waitingCount: 0, staleCount: 0, sessions, updatedAt },
    }],
  };
}

describe('<NewSessionForm />', () => {
  test('inherits the newest Story session instance, folder, and worktree like Web', () => {
    const instances = [instance, { ...instance, id: 'instance-2' }];
    const snapshot = storySnapshot([
      storySession({ id: 'older', agent: 'codex', storyId: 'story-1', cwd: '/workspace/old', cwdFolderId: 'folder-old', lastUserMessageAt: '2026-09-04T00:01:00.000Z' }),
      storySession({ id: 'newest', agent: 'claude', storyId: 'story-1', cwd: '/workspace/old/wt', cwdFolderId: 'folder-old', lastUserMessageAt: '2026-09-04T00:05:00.000Z' }),
    ], 'instance-2');

    const defaults = storyAiSessionCreationDefaults(instances, snapshot, 'story-1', 'node-1');

    expect(defaults).toEqual({ instanceId: 'instance-2', sessionId: 'newest', cwd: '/workspace/old/wt', cwdFolderId: 'folder-old', agent: 'claude' });
    expect(initialAiSessionFolderId([
      { id: 'folder-old', cwdFolderId: 'folder-old', name: 'Old', path: '/host/projects/old' },
    ], { ...defaults, runtimeType: 'docker', source: { type: 'local-folder', path: '/host/projects' }, workspacePath: '/workspace' })).toBe('folder-old');
    expect(initialAiSessionFolderId([
      { id: 'folder-old', cwdFolderId: 'folder-old', name: 'Old', path: '/host/projects/old' },
    ], { cwd: '/workspace/old', runtimeType: 'docker', source: { type: 'local-folder', path: '/host/projects' }, workspacePath: '/workspace' })).toBe('folder-old');
  });

  test('ignores Story sessions that were closed in the Story tree', () => {
    const snapshot = storySnapshot([
      storySession({ id: 'closed', agent: 'codex', storyId: 'story-1', cwd: '/workspace/closed', cwdFolderId: 'folder-closed', lastUserMessageAt: '2026-09-04T00:09:00.000Z', actions: { send: false, close: false } }),
      storySession({ id: 'open', agent: 'claude', storyId: 'story-1', cwd: '/workspace/open', cwdFolderId: 'folder-open', lastUserMessageAt: '2026-09-04T00:02:00.000Z' }),
    ], 'instance-2');

    expect(storyAiSessionCreationDefaults([instance, { ...instance, id: 'instance-2' }], snapshot, 'story-1', 'node-1'))
      .toEqual({ instanceId: 'instance-2', sessionId: 'open', cwd: '/workspace/open', cwdFolderId: 'folder-open', agent: 'claude' });
  });

  test('inherits only Story roots and falls back to the node instance when every session is closed', () => {
    const forked = storySession({ id: 'subagent', agent: 'codex', storyId: 'story-1', cwd: '/workspace/subagent', lastUserMessageAt: '2026-09-04T00:10:00.000Z', lineage: { kind: 'subagent', parentProviderSessionId: 'provider-root' } });
    const root = storySession({ id: 'root', agent: 'codex', storyId: 'story-1', cwd: '/workspace/root', lastUserMessageAt: '2026-09-04T00:01:00.000Z', providerSessionId: 'provider-root' });
    expect(storyAiSessionCreationDefaults([instance, { ...instance, id: 'instance-2' }], storySnapshot([root, forked], 'instance-2'), 'story-1', 'node-1'))
      .toEqual({ instanceId: 'instance-2', sessionId: 'root', cwd: '/workspace/root', cwdFolderId: undefined, agent: 'codex' });

    const closedRoot = storySession({ id: 'root', agent: 'codex', storyId: 'story-1', actions: { close: false } });
    expect(storyAiSessionCreationDefaults([instance, { ...instance, id: 'instance-2', nodeId: 'node-1' }], storySnapshot([closedRoot], 'instance-2'), 'story-1', 'node-1'))
      .toEqual({ instanceId: 'instance-1' });
  });

  test('disables instances that have no launchable creation agent', () => {
    const options = newSessionInstanceOptions([
      instance,
      { ...instance, id: 'unavailable', name: 'Unavailable', availableAgents: [] },
    ], [node]);
    expect(options.find((option) => option.value === 'unavailable')?.disabled).toBe(true);
    const actions = newSessionMenuActions([
      { label: 'Unavailable', value: 'unavailable', disabled: true },
    ], '', { destructiveImage: '#ff6961', image: '#aeaeb2' });
    expect(actions[0]?.attributes).toEqual({ disabled: true });
  });

  test('uses one mobile composer for context, prompt, permission, and send', async () => {
    const onCreate = jest.fn();
    const screen = await render(<NewSessionForm
      instances={[instance]}
      nodes={[node]}
      selectedInstance={instance}
      folders={[{ id: 'folder-1', cwdFolderId: 'folder-1', name: 'Mobile', path: '/workspace/mobile' }]}
      selectedInstanceId={instance.id}
      selectedAgent="codex"
      selectedFolderId="folder-1"
      workspace={{
        availability: 'available',
        currentBranch: 'main',
        dirty: false,
        worktrees: [],
        branches: [
          { name: 'main', kind: 'branch', current: true, currentFolderSelectable: true, worktreeSelectable: false, worktreeCheckout: 'attached', worktreeReason: 'current-branch' },
          { name: 'feature/cwd', kind: 'branch', current: false, currentFolderSelectable: true, worktreeSelectable: true, worktreeCheckout: 'attached' },
        ],
      }}
      workspaceMode="current-folder"
      selectedBranch="main"
      message="Build the mobile flow"
      permissionMode="auto-review"
      permissionModes={['ask', 'auto-review', 'full-access']}
      busy={false}
      disabled={false}
      attachments={[]}
      bottomInset={34}
      onInstanceChange={jest.fn()}
      onAgentChange={jest.fn()}
      onFolderChange={jest.fn()}
      onWorkspaceModeChange={jest.fn()}
      onBranchChange={jest.fn()}
      onMessageChange={jest.fn()}
      onAddCamera={jest.fn()}
      onAddImage={jest.fn()}
      onAddFile={jest.fn()}
      onRemoveAttachment={jest.fn()}
      onPermissionModeChange={jest.fn()}
      onCreate={onCreate}
    />);

    expect(screen.getByText('Start with an idea')).toBeTruthy();
    expect(screen.getByText('Local workspace')).toBeTruthy();
    expect(screen.getByText('Codex')).toBeTruthy();
    expect(screen.getByText('Mobile')).toBeTruthy();
    expect(screen.queryByText('Default workspace')).toBeNull();
    expect(screen.getByText('Current folder')).toBeTruthy();
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByDisplayValue('Build the mobile flow')).toBeTruthy();
    expect(screen.getByText('Approve for me')).toBeTruthy();
    const attachmentButton = screen.getByRole('button', { name: 'Add attachment' });
    expect(StyleSheet.flatten(attachmentButton.props.style)).toEqual(expect.objectContaining({ height: SESSION_COMPOSER_TOOL_SIZE, width: SESSION_COMPOSER_TOOL_SIZE }));
    expect(SESSION_COMPOSER_ATTACHMENT_ICON_SIZE).toBe(25);
    expect(sessionComposerPermissionIconSize('auto-review')).toBe(22);
    expect(StyleSheet.flatten(screen.getByTestId('new-session-composer-toolbar').props.style).height).toBe(SESSION_COMPOSER_TOOLBAR_HEIGHT);
    expect(StyleSheet.flatten(screen.getByTestId('new-session-permission-button').props.style)).toEqual(expect.objectContaining({
      borderRadius: SESSION_COMPOSER_PERMISSION_RADIUS,
      height: SESSION_COMPOSER_PERMISSION_HEIGHT,
    }));
    expect(sessionComposerCollapsedInputRight(false)).toBe(SESSION_COMPOSER_COLLAPSED_INPUT_RIGHT);
    expect(sessionComposerCollapsedInputRight(true)).toBe(SESSION_COMPOSER_COLLAPSED_INPUT_RIGHT + SESSION_COMPOSER_MODEL_MAX_WIDTH + SESSION_COMPOSER_TRAILING_TOOL_GAP);
    const nativeActions = newSessionMenuActions([
      ...newSessionInstanceOptions([instance], [node]),
      { label: 'Mobile', description: '/workspace/mobile', systemImage: 'folder', value: 'folder-1' },
      { label: 'Codex', systemImage: 'sparkles', value: 'codex' },
      { danger: true, label: 'Full access', systemImage: 'exclamationmark.shield', value: 'full-access' },
    ], instance.id, { destructiveImage: '#ff6961', image: '#aeaeb2' });
    const flattenedNativeActions = nativeActions.flatMap((action) => action.subactions || [action]);
    expect(flattenedNativeActions).toEqual(expect.arrayContaining([
      expect.objectContaining({ image: 'server.rack', imageColor: '#aeaeb2', title: 'Local workspace', subtitle: undefined }),
      expect.objectContaining({ image: 'folder', imageColor: '#aeaeb2', title: 'Mobile', subtitle: '/workspace/mobile' }),
      expect.objectContaining({ image: 'sparkles', imageColor: '#aeaeb2', title: 'Codex', subtitle: undefined }),
      expect.objectContaining({ image: 'exclamationmark.shield', imageColor: '#ff6961', title: 'Full access' }),
    ]));
    const modelGroups = [{
      modelEntityId: 'provider-one',
      providerName: 'Provider One',
      models: [
        { modelEntityId: 'provider-one', modelName: 'small', providerName: 'Provider One' },
        { modelEntityId: 'provider-one', modelName: 'large', providerName: 'Provider One' },
      ],
    }, {
      modelEntityId: 'provider-two',
      providerName: 'Provider Two',
      models: [{ modelEntityId: 'provider-two', modelName: 'only', providerName: 'Provider Two' }],
    }];
    const formatModelGroupSummary = (model: string, count: number) => `${model} and ${count} models`;
    expect(modelGroupSubtitle(modelGroups[0], { modelEntityId: 'provider-one', modelName: 'large' }, formatModelGroupSummary)).toBe('large');
    expect(modelGroupSubtitle(modelGroups[0], undefined, formatModelGroupSummary)).toBe('small and 2 models');
    expect(modelGroupSubtitle(modelGroups[1], undefined, formatModelGroupSummary)).toBe('only');
    const subscription = { builtinProvider: 'openai' as const, providerName: 'user@example.com', quota: 'Remaining: 5h 75%', models: ['first', 'second'].map((name) => ({
      builtinProvider: 'openai' as const, modelName: name, modelUpstreamName: name, providerName: 'Codex subscription', isDefault: name === 'first',
    })) };
    expect(modelSettingsMenuActions({
      formatModelGroupSummary, imageColor: '#aeaeb2', selectedImageColor: '#0a84ff', modelGroups: [subscription, ...modelGroups],
      modelSelection: subscription.models[1], provider: 'codex', reasoningEnabled: false, reasoningTitle: 'Reasoning effort',
    })[0]).toMatchObject({
      title: 'user@example.com', subtitle: 'second · Remaining: 5h 75%',
      subactions: [{ id: 'model:builtin:openai:first', state: 'off' }, { id: 'model:builtin:openai:second', state: 'on' }],
    });
    const renamedGroups = [{
      modelEntityId: 'provider-one',
      providerName: 'Provider One',
      models: [
        { modelEntityId: 'provider-one', modelName: 'small', modelUpstreamName: 'upstream-small', providerName: 'Provider One' },
        { modelEntityId: 'provider-one', modelName: 'large-2026', modelUpstreamName: 'upstream-large', providerName: 'Provider One' },
      ],
    }];
    const renamedSelection = { modelEntityId: 'provider-one', modelName: 'stale-label', modelUpstreamName: 'upstream-large' };
    expect(modelGroupSubtitle(renamedGroups[0], renamedSelection, formatModelGroupSummary)).toBe('large-2026');
    expect(modelSettingsMenuActions({
      formatModelGroupSummary,
      imageColor: '#aeaeb2',
      selectedImageColor: '#0a84ff',
      modelGroups: renamedGroups,
      modelSelection: renamedSelection,
      provider: 'codex',
      reasoningEnabled: false,
      reasoningTitle: 'Reasoning effort',
    })[0]).toEqual(expect.objectContaining({
      image: 'checkmark',
      imageColor: '#0a84ff',
      subtitle: 'large-2026',
      subactions: expect.arrayContaining([
        expect.objectContaining({ state: 'off', title: 'small' }),
        expect.objectContaining({ state: 'on', title: 'large-2026' }),
      ]),
    }));
    const settingsActions = modelSettingsMenuActions({
      formatModelGroupSummary,
      imageColor: '#aeaeb2',
      selectedImageColor: '#0a84ff',
      modelGroups,
      modelSelection: { modelEntityId: 'provider-one', modelName: 'large' },
      provider: 'codex',
      reasoningEffort: 'high',
      reasoningEnabled: true,
      reasoningTitle: 'Reasoning effort',
    });
    expect(settingsActions[0]).toEqual(expect.objectContaining({
      image: 'checkmark',
      imageColor: '#0a84ff',
      subtitle: 'large',
      subactions: expect.arrayContaining([expect.objectContaining({ state: 'on', title: 'large' })]),
      title: 'Provider One',
    }));
    expect(settingsActions[2]).toEqual(expect.objectContaining({
      displayInline: true,
      subactions: [expect.objectContaining({
        subtitle: 'high',
        subactions: expect.arrayContaining([expect.objectContaining({ id: 'reasoning:high', state: 'on', title: 'high' })]),
        title: 'Reasoning effort',
      })],
      title: '',
    }));
    expect(settingsActions[1]).toEqual(expect.objectContaining({
      image: 'sparkles',
      imageColor: '#aeaeb2',
      state: 'off',
      title: 'Provider Two',
    }));
    // 移动端没有模型设置：空目录时菜单第一项提示回控制面板配置。
    expect(modelSettingsMenuActions({
      formatModelGroupSummary,
      imageColor: '#aeaeb2',
      selectedImageColor: '#0a84ff',
      modelGroups: [],
      provider: 'codex',
      reasoningEffort: 'medium',
      reasoningEnabled: true,
      reasoningTitle: 'Reasoning effort',
      noModelHint: { label: '未配置模型 · 请在控制面板中设置', description: '移动端不提供模型设置。', dismissLabel: '确认' },
    })).toEqual([
      expect.objectContaining({ id: NO_MODEL_HINT_ACTION_ID, image: 'gearshape', title: '未配置模型 · 请在控制面板中设置' }),
      expect.objectContaining({ displayInline: true, title: '', subactions: [expect.objectContaining({ subtitle: 'medium', title: 'Reasoning effort' })] }),
    ]);
    expect(newSessionKeyboardAvoidingBehavior('ios')).toBe('padding');
    expect(newSessionKeyboardAvoidingBehavior('android')).toBeUndefined();
    const scroll = screen.getByTestId('new-session-scroll');
    expect(scroll.props.alwaysBounceVertical).toBe(false);
    expect(scroll.props.automaticallyAdjustKeyboardInsets).toBe(false);
    expect(scroll.props.contentInsetAdjustmentBehavior).toBe('never');
    expect(StyleSheet.flatten(scroll.props.contentContainerStyle)).toMatchObject({ flexGrow: 1 });
    const intro = within(scroll).getByTestId('new-session-intro');
    expect(StyleSheet.flatten(intro.props.style)).toMatchObject({ flexGrow: 1, flexShrink: 0, justifyContent: 'center' });
    expect(scroll.props.showsVerticalScrollIndicator).toBe(true);
    expect(scroll.props.keyboardDismissMode).toBe('none');
    expect(StyleSheet.flatten(scroll.props.style).transform).toEqual([{ scaleY: -1 }]);
    expect(StyleSheet.flatten(intro.parent?.props.style).transform).toEqual([{ scaleY: -1 }]);
    expect(newSessionVisualBalanceInset('ios', 59)).toBe(103);
    expect(newSessionVisualBalanceInset('android', 24)).toBe(80);
    expect(ANCHORED_SELECT_MENU_CONTENT_WIDTH + (ANCHORED_SELECT_MENU_HORIZONTAL_PADDING * 2)).toBe(ANCHORED_SELECT_MENU_WIDTH);

    const keyboardArea = screen.getByTestId('new-session-keyboard-area');
    const composer = within(scroll).getByTestId('new-session-composer');
    const prompt = screen.getByTestId('new-session-paste-input');
    expect(StyleSheet.flatten(keyboardArea.props.style).paddingBottom).toBe(34);
    const composerStyle = StyleSheet.flatten(composer.props.style);
    const promptStyle = StyleSheet.flatten(prompt.props.style);
    expect(composerStyle.minHeight).toBe(320);
    expect(promptStyle.minHeight).toBe(176);

    const window = Dimensions.get('window');
    function keyboardFrame(overlap: number) {
      return { duration: 250, easing: 'keyboard', endCoordinates: { height: overlap, screenX: 0, screenY: window.height - overlap, width: window.width } };
    }
    await act(() => { DeviceEventEmitter.emit('keyboardWillShow', keyboardFrame(354)); });
    expect(StyleSheet.flatten(keyboardArea.props.style).paddingBottom).toBe(362);
    expect(withTiming).toHaveBeenCalledWith(362, expect.objectContaining({ duration: 250 }));
    expect(StyleSheet.flatten(composer.props.style)).toEqual(composerStyle);
    expect(StyleSheet.flatten(prompt.props.style)).toEqual(promptStyle);
    await act(() => { DeviceEventEmitter.emit('keyboardWillChangeFrame', keyboardFrame(394)); });
    expect(StyleSheet.flatten(keyboardArea.props.style).paddingBottom).toBe(402);
    expect(withTiming).toHaveBeenCalledWith(402, expect.objectContaining({ duration: 250 }));
    expect(StyleSheet.flatten(composer.props.style)).toEqual(composerStyle);
    expect(StyleSheet.flatten(prompt.props.style)).toEqual(promptStyle);
    await fireEvent.press(within(scroll).getByRole('button', { name: 'Create session' }));
    expect(onCreate).toHaveBeenCalledTimes(1);

    await act(() => { DeviceEventEmitter.emit('keyboardWillHide', keyboardFrame(0)); });
    expect(StyleSheet.flatten(keyboardArea.props.style).paddingBottom).toBe(34);
  });

  test('shows pasted images directly above the composer with preview and removal', async () => {
    const uri = 'file:///cache/clipboard.png';
    function PastingForm() {
      const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
      return <NewSessionForm
        attachments={attachments}
        bottomInset={34}
        busy={false}
        disabled={!attachments.length}
        folders={[]}
        instances={[]}
        message=""
        nodes={[]}
        onAddCamera={jest.fn()}
        onAddFile={jest.fn()}
        onAddImage={jest.fn()}
        onAgentChange={jest.fn()}
        onCreate={jest.fn()}
        onFolderChange={jest.fn()}
        onInstanceChange={jest.fn()}
        onMessageChange={jest.fn()}
        onPasteImages={(uris) => setAttachments(uris.map((previewUri) => ({ localId: previewUri, kind: 'image', name: 'clipboard.png', size: 5, previewUri })))}
        onPermissionModeChange={jest.fn()}
        onRemoveAttachment={(localId) => setAttachments((current) => current.filter((attachment) => attachment.localId !== localId))}
        permissionMode="ask"
        selectedAgent=""
        selectedInstanceId=""
      />;
    }
    const screen = await render(<SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}><PastingForm /></SafeAreaInsetsContext.Provider>);

    expect(screen.queryByTestId('composer-attachments')).toBeNull();
    await fireEvent(screen.getByTestId('new-session-paste-input'), 'paste', { nativeEvent: { type: 'images', uris: [uri] } });
    const scroll = screen.getByTestId('new-session-scroll');
    const composer = within(scroll).getByTestId('new-session-composer');
    const list = within(scroll).getByTestId('composer-attachments');
    expect(composer.parent?.children).toEqual([list, composer]);
    expect(screen.getByTestId('attachment-image-thumbnail').props.source).toEqual({ uri });
    await fireEvent.press(screen.getByRole('button', { name: 'Preview clipboard.png' }));
    await fireEvent(screen.getByTestId('attachment-image-preview'), 'accessibilityEscape');
    expect(screen.queryByTestId('attachment-image-preview')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove clipboard.png' }));
    expect(screen.queryByTestId('composer-attachments')).toBeNull();
  });

  test('disables send while the session cannot be created', async () => {
    const screen = await render(<NewSessionForm
      instances={[]}
      nodes={[]}
      folders={[]}
      selectedInstanceId=""
      selectedAgent=""
      selectedFolderId={undefined}
      message=""
      permissionMode="ask"
      busy={false}
      disabled
      attachments={[]}
      error="Choose an instance to continue."
      onInstanceChange={jest.fn()}
      onAgentChange={jest.fn()}
      onFolderChange={jest.fn()}
      onMessageChange={jest.fn()}
      onAddCamera={jest.fn()}
      onAddImage={jest.fn()}
      onAddFile={jest.fn()}
      onRemoveAttachment={jest.fn()}
      onPermissionModeChange={jest.fn()}
      onCreate={jest.fn()}
    />);

    expect(screen.getByRole('button', { name: 'Create session' })).toBeDisabled();
    expect(screen.getByText('Choose an instance to continue.')).toBeTruthy();
  });

  test('freezes request inputs and attachment removal while creation is busy', async () => {
    const onRemoveAttachment = jest.fn();
    const screen = await render(<NewSessionForm
      instances={[instance]}
      nodes={[node]}
      selectedInstance={instance}
      folders={[{ id: 'folder-1', cwdFolderId: 'folder-1', name: 'Mobile', path: '/workspace/mobile' }]}
      selectedInstanceId={instance.id}
      selectedAgent="codex"
      selectedFolderId="folder-1"
      message="Uploading"
      permissionMode="ask"
      busy
      disabled
      attachments={[{ localId: 'attachment-1', kind: 'file', name: 'private.txt', size: 5 }]}
      onInstanceChange={jest.fn()}
      onAgentChange={jest.fn()}
      onFolderChange={jest.fn()}
      onMessageChange={jest.fn()}
      onAddCamera={jest.fn()}
      onAddImage={jest.fn()}
      onAddFile={jest.fn()}
      onRemoveAttachment={onRemoveAttachment}
      onPermissionModeChange={jest.fn()}
      onCreate={jest.fn()}
    />);

    expect(screen.getByLabelText('Prompt').props.editable).toBe(false);
    expect(screen.getByRole('button', { name: 'Local workspace' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mobile' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Codex' })).toBeDisabled();
    const remove = screen.getByRole('button', { name: 'Remove private.txt' });
    expect(remove).toBeDisabled();
    await fireEvent.press(remove);
    expect(onRemoveAttachment).not.toHaveBeenCalled();
  });

  test('hides Codex permission controls for Claude sessions', async () => {
    const claudeInstance = { ...instance, availableAgents: [{ id: 'claude', name: 'Claude', kind: 'tty' as const, supportsCwdSelection: true }] };
    const screen = await render(<NewSessionForm
      instances={[claudeInstance]}
      nodes={[node]}
      selectedInstance={claudeInstance}
      folders={[]}
      selectedInstanceId={claudeInstance.id}
      selectedAgent="claude"
      selectedFolderId={undefined}
      message="Build it"
      permissionMode="full-access"
      busy={false}
      disabled={false}
      attachments={[]}
      onInstanceChange={jest.fn()}
      onAgentChange={jest.fn()}
      onFolderChange={jest.fn()}
      onMessageChange={jest.fn()}
      onAddCamera={jest.fn()}
      onAddImage={jest.fn()}
      onAddFile={jest.fn()}
      onRemoveAttachment={jest.fn()}
      onPermissionModeChange={jest.fn()}
      onCreate={jest.fn()}
    />);

    expect(screen.queryByText('Full access')).toBeNull();
  });

  test('replaces the start title with a Story-specific hero while keeping guidance', async () => {
    const screen = await render(<NewSessionForm
      instances={[instance]}
      nodes={[node]}
      selectedInstance={instance}
      folders={[{ id: 'folder-1', cwdFolderId: 'folder-1', name: 'Mobile', path: '/workspace/mobile' }]}
      selectedInstanceId={instance.id}
      selectedAgent="codex"
      selectedFolderId="folder-1"
      message=""
      permissionMode="ask"
      busy={false}
      disabled
      attachments={[]}
      hero={<View testID="assistant-story-hero" />}
      onInstanceChange={jest.fn()}
      onAgentChange={jest.fn()}
      onFolderChange={jest.fn()}
      onMessageChange={jest.fn()}
      onAddCamera={jest.fn()}
      onAddImage={jest.fn()}
      onAddFile={jest.fn()}
      onRemoveAttachment={jest.fn()}
      onPermissionModeChange={jest.fn()}
      onCreate={jest.fn()}
    />);

    expect(screen.getByTestId('assistant-story-hero')).toBeTruthy();
    expect(screen.queryByText('Start with an idea')).toBeNull();
    expect(screen.getByText('Tell the agent what you want to build, fix, or explore.')).toBeTruthy();
  });
});
