import { createRef, useEffect, useReducer } from 'react';
import type { RepositoryComposer } from '../src/ai-sessions/SessionWorkspace';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { File } from 'expo-file-system';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { Alert, Animated, Dimensions, FlatList, Keyboard, PixelRatio, Platform, StyleSheet, Text, View } from 'react-native';
import { BookOpen, Brain, CircleHelp, ClipboardCheck, CornerDownRight, Download, FilePenLine, FileSearch, FolderOpen, ListTodo, Minimize2, Pencil, RotateCcw, Search, SquareTerminal, Trash2 } from 'lucide-react-native';
import { SafeAreaInsetsContext, SafeAreaProvider } from 'react-native-safe-area-context';
import { ControlPlaneAiSessionSummarySchema, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import { AiSessionDetailSchema, AiSessionTurnIndexSchema, AiSessionTurnSchema, type AiSessionTimelineActivity } from '@task-handoff/protocol/ai-sessions';
import { ControlPlaneInstanceDirectoryCapabilitiesSchema } from '@task-handoff/protocol/control-plane-directory';
import { SessionTriggerSchema, SessionTriggerViewSchema } from '@task-handoff/protocol/triggers';

import { conversationDetailItems, conversationListOptions, detailItems, isSessionScrollNearBottom, latestAiSessionMessage, processedDurationLabel, sameDetailItem, sessionTurnPickerPage, SessionDetail } from '../src/ai-sessions/SessionDetail';
import { appendConversationText, COMPOSER_BACKDROP_OPACITIES, composerBottomBackdropGeometry, moveQueueId, OFFLINE_NOTICE_DELAY_MS, queueActionIcon, queueDragPreview, queueItemsWithQueuedOrder, queueListScrollEnabled, sessionKeyboardAvoidingBehavior, SessionWorkspace } from '../src/ai-sessions/SessionWorkspace';
import { RunningTurnCapsule } from '../src/ai-sessions/RunningTurnCapsule';
import { MobileAiSessionActionCoordinator } from '../src/ai-sessions/actions';
import { advanceStreamingMarkdownBlocks, CHARACTER_FADE_MS, hasUnclosedMarkdownFence, initialStreamingText, SafeMarkdown, shouldAnimateMarkdownText, safeMarkdownLink, sanitizeMarkdown, StreamingMarkdownText, streamingMarkdownStableCutoff } from '../src/components/SafeMarkdown';
import { mobileMarkdownLinkTarget } from '../src/components/markdown-link-target';
import { nextStreamingMarkdownCommit } from '../src/components/useStreamingMarkdown';
import { MobileAiSessionPermissionStore } from '../src/ai-sessions/permission-store';
import type { ValueStore } from '../src/platform/secure-storage';
import { mobileAiSessionStore, MobileAiSessionStore } from '../src/ai-sessions/store';
import { MobileToastProvider } from '../src/components/MobileToast';
import { TimelineActivityGroup, timelineActivityIcon } from '../src/ai-sessions/TimelineActivityGroup';
import { SessionDisclosureProvider } from '../src/ai-sessions/session-disclosure-state';
import { mobileWebMetric, mobileWebType } from '../src/components/mobile-web-typography';
import { mobileLightColors } from '../src/components/theme';
import { setSessionPreviewPresentation } from '../src/remote-desktop/session-preview-presentation';
import { updateAiSessionViewPreferences } from '../src/ai-sessions/session-view-preferences';

jest.mock('../src/components/MenuView', () => {
  const { Children, cloneElement, isValidElement } = require('react');
  const { Pressable, Text, View } = require('react-native');
  return {
    MenuView: ({ actions, children, onPressAction }: {
      actions: Array<{ id: string; title: string }>;
      children: unknown;
      onPressAction?(input: { nativeEvent: { event: string } }): void;
    }) => <View testID="menu-view">
      {Children.count(children) === 1 && isValidElement(children)
        ? cloneElement(children as never, { onPress: () => undefined } as never)
        : children as never}
      {actions.map((action) => <Pressable key={action.id} onPress={() => onPressAction?.({ nativeEvent: { event: action.id } })} testID={`menu-action-${action.id}`}>
        <Text>{action.title}</Text>
      </Pressable>)}
    </View>,
  };
});

const session = ControlPlaneAiSessionSummarySchema.parse({
  id: 'session-1', agent: 'codex', title: 'Long session', status: 'running', phase: 'tool',
  currentTool: { name: 'shell', inputPreview: 'pnpm test' },
  turns: [{ id: 'turn-1', userPrompt: 'Please **test** this', status: 'running', phase: 'responding', revision: 1, startedAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:01:00.000Z' }],
  subAgents: Array.from({ length: 50 }, (_, index) => ({
    threadId: `thread-${index}`, path: `root/worker-${index}`, status: 'running',
    activity: 'interacted', message: `Worker ${index}`, updatedAt: '2026-08-05T00:01:00.000Z',
  })),
  startedAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:01:00.000Z',
});
const codexPermissionCapabilities = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
  aiSessionProviders: [{ agent: 'codex', actions: {}, permissionModes: ['ask', 'auto-review', 'full-access'], timeline: {} }],
});
const opencodePermissionCapabilities = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
  aiSessionProviders: [{ agent: 'opencode', actions: {}, permissionModes: ['ask', 'auto-review', 'full-access'], timeline: {} }],
});
const initialWindowMetrics = Dimensions.get('window');
const initialScreenMetrics = Dimensions.get('screen');

afterEach(() => {
  updateAiSessionViewPreferences({ toolActivityExpanded: false });
});

test('session footer opens the saved remote desktop preview after tool activity', async () => {
  const onOpenRemoteDesktopPreview = jest.fn();
  const screen = await render(<SessionDetail
    messages={[]}
    onOpenRemoteDesktopPreview={onOpenRemoteDesktopPreview}
    remoteDesktopTarget={{ kind: 'window', sourceRef: 'window_1', subtitle: 'Preview', title: 'Editor' }}
    session={ControlPlaneAiSessionSummarySchema.parse({ ...session, currentTool: undefined, phase: 'thinking', status: 'idle', subAgents: [] })}
  />);
  screen.getByText('Editor');
  screen.getByText('Last opened · Preview');
  await fireEvent.press(screen.getByTestId('session-remote-desktop-entry'));
  expect(onOpenRemoteDesktopPreview).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('session remote desktop card separates preview, details, and removal actions', async () => {
  const onChangeRemoteDesktopSource = jest.fn();
  const onOpenRemoteDesktopPreview = jest.fn();
  const onOpenRemoteDesktopDetail = jest.fn();
  const onRemoveRemoteDesktop = jest.fn();
  const screen = await render(<SessionDetail
    messages={[]}
    onChangeRemoteDesktopSource={onChangeRemoteDesktopSource}
    onOpenRemoteDesktopDetail={onOpenRemoteDesktopDetail}
    onOpenRemoteDesktopPreview={onOpenRemoteDesktopPreview}
    onRemoveRemoteDesktop={onRemoveRemoteDesktop}
    remoteDesktopTarget={{ kind: 'window', sourceRef: 'window_1', subtitle: 'Preview', title: 'Editor' }}
    session={ControlPlaneAiSessionSummarySchema.parse({ ...session, currentTool: undefined, phase: 'thinking', status: 'idle', subAgents: [] })}
  />);

  await fireEvent.press(screen.getByTestId('session-remote-desktop-entry'));
  expect(onOpenRemoteDesktopPreview).toHaveBeenCalledTimes(1);
  expect(onChangeRemoteDesktopSource).not.toHaveBeenCalled();
  expect(onOpenRemoteDesktopDetail).not.toHaveBeenCalled();
  expect(onRemoveRemoteDesktop).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('session-remote-desktop-menu'));
  expect(screen.getByTestId('menu-action-change-source')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('menu-action-change-source'));
  expect(onChangeRemoteDesktopSource).toHaveBeenCalledTimes(1);
  expect(onOpenRemoteDesktopDetail).not.toHaveBeenCalled();
  expect(onRemoveRemoteDesktop).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('menu-action-open-details'));
  expect(onOpenRemoteDesktopPreview).toHaveBeenCalledTimes(1);
  expect(onOpenRemoteDesktopDetail).toHaveBeenCalledTimes(1);
  expect(onRemoveRemoteDesktop).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('menu-action-remove'));
  expect(onOpenRemoteDesktopPreview).toHaveBeenCalledTimes(1);
  expect(onOpenRemoteDesktopDetail).toHaveBeenCalledTimes(1);
  expect(onRemoveRemoteDesktop).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('source-ended remote desktop cards expose a direct view switch action', async () => {
  const onChangeRemoteDesktopSource = jest.fn();
  const screen = await render(<SessionDetail
    messages={[]}
    onChangeRemoteDesktopSource={onChangeRemoteDesktopSource}
    onOpenRemoteDesktopPreview={jest.fn()}
    remoteDesktopSourceEnded
    remoteDesktopTarget={{ kind: 'window', sourceRef: 'window_1', subtitle: 'Preview', title: 'Editor' }}
    session={ControlPlaneAiSessionSummarySchema.parse({ ...session, currentTool: undefined, phase: 'thinking', status: 'idle', subAgents: [] })}
  />);

  expect(screen.getByText('View unavailable')).toBeTruthy();
  expect(screen.queryByText('Editor')).toBeNull();
  expect(screen.getByText('The current view is no longer available. Switch to another view to continue.')).toBeTruthy();
  expect(screen.queryByText(/Last opened/)).toBeNull();
  await fireEvent.press(screen.getByTestId('session-remote-desktop-change-source'));
  expect(onChangeRemoteDesktopSource).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('expanded preview mode toggles an inline surface from the session card', async () => {
  setSessionPreviewPresentation('expanded');
  const onOpenRemoteDesktopPreview = jest.fn();
  const onOpenRemoteDesktopDetail = jest.fn();
  const screen = await render(<SessionDetail
    instanceId="instance-1"
    messages={[]}
    onOpenRemoteDesktopDetail={onOpenRemoteDesktopDetail}
    onOpenRemoteDesktopPreview={onOpenRemoteDesktopPreview}
    remoteDesktopTarget={{ kind: 'window', sourceRef: 'window_1', subtitle: 'Preview', title: 'Editor' }}
    renderRemoteDesktopInlinePreview={() => <View testID="session-remote-desktop-inline-preview-stub" />}
    session={ControlPlaneAiSessionSummarySchema.parse({ ...session, currentTool: undefined, phase: 'thinking', status: 'idle', subAgents: [] })}
  />);

  expect(screen.queryByTestId('session-remote-desktop-inline-preview-stub')).toBeNull();
  await fireEvent.press(screen.getByTestId('session-remote-desktop-entry'));
  expect(screen.getByTestId('session-remote-desktop-inline-preview-stub')).toBeTruthy();
  expect(onOpenRemoteDesktopPreview).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('session-remote-desktop-entry'));
  expect(screen.queryByTestId('session-remote-desktop-inline-preview-stub')).toBeNull();
  expect(onOpenRemoteDesktopPreview).not.toHaveBeenCalled();
  await screen.unmount();
  setSessionPreviewPresentation('floating');
});

test('switching the remote desktop source keeps the inline preview expanded', async () => {
  setSessionPreviewPresentation('expanded');
  const idleSession = ControlPlaneAiSessionSummarySchema.parse({ ...session, currentTool: undefined, phase: 'thinking', status: 'idle', subAgents: [] });
  const renderSession = (sourceRef: string, title: string) => <SessionDetail
    instanceId="instance-1"
    messages={[]}
    onOpenRemoteDesktopPreview={jest.fn()}
    remoteDesktopTarget={{ kind: 'window', sourceRef, subtitle: title, title }}
    renderRemoteDesktopInlinePreview={() => <View testID="session-remote-desktop-inline-preview-stub" />}
    session={idleSession}
  />;
  const screen = await render(renderSession('window_1', 'Editor'));

  await fireEvent.press(screen.getByTestId('session-remote-desktop-entry'));
  expect(screen.getByTestId('session-remote-desktop-inline-preview-stub')).toBeTruthy();

  await screen.rerender(renderSession('window_2', 'Terminal'));
  expect(screen.getByText('Terminal')).toBeTruthy();
  expect(screen.getByTestId('session-remote-desktop-inline-preview-stub')).toBeTruthy();

  await screen.unmount();
  setSessionPreviewPresentation('floating');
});

test('expanding an inline remote desktop reserves its height and animates the list to the bottom', async () => {
  setSessionPreviewPresentation('expanded');
  const frame = jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    setTimeout(() => callback(Date.now()), 0);
    return 1;
  });
  const cancelFrame = jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
  const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => undefined);
  const screen = await render(<SessionDetail
    instanceId="instance-1"
    messages={[]}
    mode="turn"
    onOpenRemoteDesktopPreview={jest.fn()}
    remoteDesktopTarget={{ kind: 'window', sourceRef: 'window_1', subtitle: 'Preview', title: 'Editor' }}
    renderRemoteDesktopInlinePreview={() => <View testID="session-remote-desktop-inline-preview-stub" />}
    session={ControlPlaneAiSessionSummarySchema.parse({ ...session, currentTool: undefined, phase: 'thinking', status: 'idle', subAgents: [] })}
  />);
  const list = screen.getByTestId('session-detail-scroll');
  await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await fireEvent(list, 'contentSizeChange', 390, 1_200);

  await fireEvent.press(screen.getByTestId('session-remote-desktop-entry'));

  expect(scrollToOffset).not.toHaveBeenCalled();
  await fireEvent(screen.getByTestId('session-remote-desktop-expansion-content'), 'layout', {
    nativeEvent: { layout: { height: 200, width: 390 } },
  });
  expect(scrollToOffset).not.toHaveBeenCalled();
  await fireEvent(list, 'contentSizeChange', 390, 1_400);
  await waitFor(() => expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: true, offset: 900 }));
  const expansion = StyleSheet.flatten(screen.getByTestId('session-remote-desktop-expansion').props.style);
  expect(expansion).toHaveProperty('opacity');
  expect(expansion).toHaveProperty('transform');
  const divider = StyleSheet.flatten(screen.getByTestId('session-remote-desktop-inline-preview-divider').props.style);
  expect(divider.borderTopWidth).toBeGreaterThan(0);
  expect(divider.borderTopColor).toBeTruthy();

  await screen.unmount();
  scrollToOffset.mockRestore();
  frame.mockRestore();
  cancelFrame.mockRestore();
  setSessionPreviewPresentation('floating');
});

function setViewportWidth(width: number) {
  Dimensions.set({
    screen: { ...initialScreenMetrics, width },
    window: { ...initialWindowMetrics, width },
  });
}

function actionClient(sendMessage: jest.Mock) {
  return {
    aiSessions: {
      list: jest.fn().mockResolvedValue({ updatedAt: session.updatedAt, instances: [] }),
      sendMessage,
    },
  } as unknown as ControlPlaneClient;
}

test('mobile timeline activities use the latest Web activity-kind icons', () => {
  expect(timelineActivityIcon('commandExecution')).toBe(SquareTerminal);
  expect(timelineActivityIcon('fileChange')).toBe(FilePenLine);
  expect(timelineActivityIcon('reasoning')).toBe(Brain);
  expect(timelineActivityIcon('contextCompaction')).toBe(Minimize2);
  expect(timelineActivityIcon('fileRead')).toBe(BookOpen);
  expect(timelineActivityIcon('fileSearch')).toBe(FileSearch);
  expect(timelineActivityIcon('fileList')).toBe(FolderOpen);
  expect(timelineActivityIcon('explore')).toBe(Search);
  expect(timelineActivityIcon('webFetch')).toBe(Download);
  expect(timelineActivityIcon('todoUpdate')).toBe(ListTodo);
  expect(timelineActivityIcon('userQuestion')).toBe(CircleHelp);
  expect(timelineActivityIcon('skillLoad')).toBe(Brain);
  expect(timelineActivityIcon('exitedPlanMode')).toBe(ClipboardCheck);
  expect(timelineActivityIcon('unknown')).toBeUndefined();
});

test('selected Markdown text appends to the composer draft without losing existing text', () => {
  expect(appendConversationText('', '  selected text  ')).toBe('selected text');
  expect(appendConversationText('  ', 'selected text')).toBe('selected text');
  expect(appendConversationText('Keep this', 'and this')).toBe('Keep this\n\nand this');
  expect(appendConversationText('Keep this\n\n', 'and this')).toBe('Keep this\n\nand this');
  expect(appendConversationText('Keep this', '   \n')).toBe('Keep this');
});

test('a missing session stays in recovery until the snapshot is authoritative', async () => {
  const recovering = await render(<SessionDetail messages={[]} recovering session={undefined} />);
  recovering.getByTestId('session-recovering');
  recovering.getByText('Restoring session…');
  expect(recovering.queryByText('Session unavailable')).toBeNull();
  await recovering.unmount();

  const missing = await render(<SessionDetail messages={[]} session={undefined} />);
  missing.getByText('Session unavailable');
  expect(missing.queryByTestId('session-recovering')).toBeNull();
  await missing.unmount();
});

test('detail status row reuses the inbox card context row', async () => {
  const screen = await render(<SessionDetail
    instanceName="Instance A"
    messages={[]}
    session={session}
    workspaceName="Project A"
  />);
  const context = within(screen.getByTestId('session-detail-context'));

  expect(StyleSheet.flatten(screen.getByTestId('session-detail-context').props.style)).toEqual(expect.objectContaining({ gap: 6 }));
  expect(context.getByTestId('session-detail-workspace-context')).toBeTruthy();
  expect(context.getByTestId('session-detail-instance-context').props.children).toBeTruthy();
  expect(context.getByText('Project A')).toBeTruthy();
  expect(context.getByText('Instance A')).toBeTruthy();
  expect(context.getByTestId('ai-agent-icon-codex')).toBeTruthy();
  expect(screen.queryByText('Active')).toBeNull();
  await screen.unmount();
});

test('timeline activity groups stay collapsed until explicitly expanded', async () => {
  const screen = await render(<TimelineActivityGroup activities={[{
    id: 'failed-command',
    turnId: 'turn-1',
    type: 'activity',
    activityKind: 'commandExecution',
    title: 'Command',
    status: 'failed',
    input: 'pnpm test',
  }]} />);

  screen.getByText('Command failed');
  expect(screen.queryByText('1 activities')).toBeNull();
  expect(screen.queryByTestId('timeline-command-input')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /Command failed/ }));
  screen.getByTestId('timeline-command-input');
  await screen.unmount();
});

test('timeline activity groups keep a parent disclosure only for multiple activities', async () => {
  const screen = await render(<TimelineActivityGroup activities={[
    { id: 'reasoning-1', turnId: 'turn-1', type: 'activity', activityKind: 'reasoning', title: 'First thought', status: 'completed' },
    { id: 'reasoning-2', turnId: 'turn-1', type: 'activity', activityKind: 'reasoning', title: 'Second thought', status: 'completed' },
  ]} />);

  screen.getByTestId('timeline-activity-group-icon');
  expect(screen.queryByText('First thought')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /2 activities/ }));
  screen.getByText('First thought');
  screen.getByText('Second thought');
  expect(StyleSheet.flatten(screen.getByTestId('timeline-activity-list').props.style)).toEqual(expect.objectContaining({ gap: 7 }));
  expect(StyleSheet.flatten(screen.getByTestId('timeline-activity-list').props.style).marginLeft).toBeUndefined();
  await screen.unmount();
});

test('session disclosures survive activity updates and virtualized row remounts', async () => {
  const activity = (id: string, title: string): AiSessionTimelineActivity => ({ id, turnId: 'turn-1', type: 'activity', activityKind: 'reasoning', title, status: 'completed' });
  const activities = [activity('reasoning-1', 'First thought'), activity('reasoning-2', 'Second thought')];
  const updated = [...activities, activity('reasoning-3', 'Third thought')];
  const view = (next: readonly AiSessionTimelineActivity[]) => <SessionDisclosureProvider scope="session-1">
    <TimelineActivityGroup activities={next} disclosureKey="timeline-activities:group" />
  </SessionDisclosureProvider>;
  const screen = await render(view(activities));

  await fireEvent.press(screen.getByRole('button', { name: /2 activities/ }));
  screen.getByText('First thought');
  await screen.rerender(view(updated));
  screen.getByText('First thought');
  expect(screen.getByRole('button', { name: /3 activities/ }).props.accessibilityState).toEqual(expect.objectContaining({ expanded: true }));

  await screen.rerender(view([]));
  await screen.rerender(view(updated));
  screen.getByText('First thought');
  expect(screen.getByRole('button', { name: /3 activities/ }).props.accessibilityState).toEqual(expect.objectContaining({ expanded: true }));
  await screen.unmount();
});

test.each([true, undefined])('Shell keeps the output warning out of copied content (truncated: %s)', async (outputTruncated) => {
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const screen = await render(<TimelineActivityGroup activities={[{
    id: 'command-1',
    turnId: 'turn-1',
    type: 'activity',
    activityKind: 'commandExecution',
    title: 'Command',
    status: 'completed',
    input: 'pnpm test',
    output: 'passed',
    outputTruncated,
    exitCode: 0,
  }]} />);

  await fireEvent.press(screen.getByRole('button', { name: /Ran command/ }));
  screen.getByText('Shell');
  if (outputTruncated) {
    expect(StyleSheet.flatten(screen.getByText('Output truncated').props.style).color).toBe(mobileLightColors.noticeText);
  } else {
    expect(screen.queryByText('Output truncated')).toBeNull();
  }
  screen.getByText('$ pnpm test');
  screen.getByText('passed');
  expect(StyleSheet.flatten(screen.getByTestId('timeline-command-input').props.style).color).toBe(mobileLightColors.textMuted);
  expect(StyleSheet.flatten(screen.getByTestId('timeline-command-output').props.style).color).toBe(mobileLightColors.text);
  expect(StyleSheet.flatten(screen.getByTestId('timeline-command-result-content').props.style).height).toBe(Math.ceil(2 * mobileWebMetric(12 * 1.55) * PixelRatio.getFontScale() + mobileWebMetric(9) + mobileWebMetric(18)));
  expect(screen.queryByText('Input')).toBeNull();
  expect(screen.queryByText('Output')).toBeNull();
  expect(screen.queryByText('Exit code: 0')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Copy output' }));
  await waitFor(() => expect(write).toHaveBeenCalledWith('$ pnpm test\npassed'));
  await waitFor(() => screen.getByRole('button', { name: 'Copied' }));
  write.mockRestore();
  await screen.unmount();
});

test('file change activities show the same inline diff after a live event and snapshot recovery', async () => {
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const store = new MobileAiSessionStore();
  const turn = { id: 'turn-1', providerTurnId: 'provider-turn-1' };
  const diff = '@@ -3 +3 @@\n-before\n+after';
  const activity = {
    id: 'file-change', turnId: turn.providerTurnId, type: 'activity', activityKind: 'fileChange', title: 'File change',
    status: 'completed', paths: ['/workspace/old.ts', '/workspace/empty.ts'],
    output: JSON.stringify([
      { path: '/workspace/old.ts', kind: { type: 'move', move_path: '/workspace/new.ts' }, diff },
      { path: '/workspace/empty.ts', kind: { type: 'update' } },
    ]),
  } as const;
  const items = () => store.timelineTurnState('cp-files', 'instance-1', session.id, turn).items.filter((item) => item.type === 'activity');
  store.applyTimelineItem('cp-files', {
    instanceId: 'instance-1', sessionId: session.id, providerSessionId: 'provider-session', generatedAt: '2026-08-05T00:01:00.000Z',
    item: { ...activity, paths: [...activity.paths] },
  });
  const screen = await render(<TimelineActivityGroup activities={items()} />);
  const path = '/workspace/old.ts → /workspace/new.ts';
  expect(screen.queryByRole('button', { name: path })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /File change/ }));
  screen.getByText('+1');
  screen.getByText('-1');
  expect(screen.queryByTestId('repository-diff-addition')).toBeNull();
  expect(screen.queryByText('Output')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: path }));
  screen.getByTestId('repository-diff-deletion');
  screen.getByTestId('repository-diff-addition');
  await fireEvent.press(screen.getByRole('button', { name: `Copy diff: ${path}` }));
  expect(write).toHaveBeenCalledWith(diff);
  await fireEvent.press(screen.getByRole('button', { name: '/workspace/empty.ts' }));
  screen.getByText('No textual diff is available');

  store.recoverTimelines('cp-files');
  store.resolveTurnTimeline('cp-files', 'instance-1', session.id, turn, [{ ...activity, paths: [...activity.paths] }], 'timeline-r1');
  expect(items()).toEqual([{ ...activity, paths: [...activity.paths] }]);
  await screen.rerender(<TimelineActivityGroup activities={items()} />);
  screen.getByRole('button', { name: path, expanded: true });
  screen.getByTestId('repository-diff-addition');
  expect(screen.queryByText('Output')).toBeNull();
  write.mockRestore();
  await screen.unmount();
});

test('file change activities retain path-only and unparsed details', async () => {
  const activity = { id: 'paths', turnId: 'turn-1', type: 'activity', activityKind: 'fileChange', title: 'File change' } as const;
  const screen = await render(<TimelineActivityGroup activities={[{ ...activity, paths: ['/workspace/a.ts'] }]} />);
  await fireEvent.press(screen.getByRole('button', { name: /File change/ }));
  await fireEvent.press(screen.getByRole('button', { name: '/workspace/a.ts' }));
  screen.getByText('No textual diff is available');

  await screen.rerender(<TimelineActivityGroup activities={[{ ...activity, output: 'Unstructured provider output' }]} />);
  screen.getByText('Unstructured provider output');
  expect(screen.queryByRole('button', { name: '/workspace/a.ts' })).toBeNull();
  await screen.unmount();
});

test.each([
  { kind: 'fileRead', title: 'Read', input: 'sed -n 1,4p src/app.ts', output: 'export const ready = true;' },
  { kind: 'fileSearch', title: 'Search', input: 'rg ready src', output: 'src/app.ts:1:export const ready = true;' },
  { kind: 'fileList', title: 'List', input: 'ls src', output: 'app.ts\nindex.ts' },
  { kind: 'explore', title: 'Explored', input: 'ls src && rg ready src', output: 'app.ts\nsrc/app.ts:1:export const ready = true;' },
])('$title details use the Shell text surface and copy the original fields', async ({ kind, title, input, output }) => {
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const screen = await render(<TimelineActivityGroup activities={[{
    id: kind, turnId: 'turn-1', type: 'activity', activityKind: kind, title, input, output,
  }]} />);

  expect(screen.queryByTestId('timeline-text-result')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: title }));
  const body = within(screen.getByTestId('timeline-text-result-content'));
  body.getByText('Input');
  body.getByText(input);
  body.getByText('Output');
  body.getByText(output);
  expect(screen.getByTestId('timeline-text-result-content').props.horizontal).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Copy details' }));
  expect(write).toHaveBeenCalledWith(`${input}\n\n${output}`);
  write.mockRestore();
  await screen.unmount();
});

test('a path-only directory activity can expand without inventing output', async () => {
  const path = '/workspace/src/a/long/directory';
  const screen = await render(<TimelineActivityGroup activities={[{
    id: 'list', turnId: 'turn-1', type: 'activity', activityKind: 'fileList', title: 'List', paths: [path],
  }]} />);
  await fireEvent.press(screen.getByRole('button', { name: /List/ }));
  within(screen.getByTestId('timeline-text-result-content')).getByText(path);
  expect(screen.queryByText('Output')).toBeNull();
  await screen.unmount();
});

test('failed command activities keep the exit code in the command card header', async () => {
  const screen = await render(<TimelineActivityGroup activities={[{
    id: 'failed-command',
    turnId: 'turn-1',
    type: 'activity',
    activityKind: 'commandExecution',
    title: 'Command',
    status: 'failed',
    input: 'pnpm test',
    exitCode: 1,
  }]} />);

  await fireEvent.press(screen.getByRole('button', { name: /Command failed/ }));
  screen.getByText('Exit code: 1');
  screen.getByText('$ pnpm test');
  await screen.unmount();
});

test('command cards without command or output show the Web empty state', async () => {
  const screen = await render(<TimelineActivityGroup activities={[{
    id: 'status-only-command',
    turnId: 'turn-1',
    type: 'activity',
    activityKind: 'commandExecution',
    title: 'Command',
    status: 'completed',
    exitCode: 0,
  }]} />);

  await fireEvent.press(screen.getByRole('button', { name: /Ran command/ }));
  screen.getByText('No output');
  expect(screen.queryByRole('button', { name: 'Copy output' })).toBeNull();
  await screen.unmount();
});

test('mobile detail scales Web typography, spacing, and icon metrics upward from 14px to 16px', () => {
  expect(mobileWebType.body).toBe(16);
  expect(mobileWebMetric(5)).toBe(6);
  expect(mobileWebMetric(13)).toBe(15);
  expect(mobileWebMetric(14)).toBe(16);
  expect(mobileWebMetric(15)).toBe(18);
});

test('mobile queue uses the same action icons as Web', () => {
  expect(queueActionIcon('edit')).toBe(Pencil);
  expect(queueActionIcon('steer')).toBe(CornerDownRight);
  expect(queueActionIcon('retry')).toBe(RotateCcw);
  expect(queueActionIcon('remove')).toBe(Trash2);
});

test('detail preserves turn and streaming message identity order', () => {
  const items = detailItems(session, [{ instanceId: 'instance-1', sessionId: 'session-1', turnId: 'turn-1', itemId: 'item-1', receivedText: 'Streaming result', status: 'streaming', updatedAt: '2026-08-05T00:01:00.000Z' }]);
  expect(items.map((item) => [item.role, item.text])).toEqual([['user', 'Please **test** this'], ['assistant', 'Streaming result']]);
  expect(items[1]).toEqual(expect.objectContaining({ streamKey: 'turn-1:item-1', streaming: true }));
});

test.each([detailItems, conversationDetailItems])('%p keeps the assistant row and playback identity through completion', (project) => {
  const message = { instanceId: 'instance-1', sessionId: session.id, turnId: 'provider-turn', itemId: 'item-1', receivedText: 'Final answer', status: 'streaming' as const, updatedAt: session.updatedAt };
  const turn = { ...session.turns![0], providerTurnId: message.turnId };
  const running = { ...session, turns: [turn] };
  const completed = { ...session, status: 'idle' as const, turns: [{
    ...turn, status: 'completed' as const, lastMessageItemId: message.itemId, lastMessage: message.receivedText,
  }] };
  const live = project(running, [message]).find((item) => item.role === 'assistant')!;
  const final = project(completed, []).find((item) => item.role === 'assistant');
  expect(final).toMatchObject({ id: live.id, streamKey: live.streamKey, text: live.text, streaming: false });
  expect(final?.actions).toBeDefined();
});

test('streaming detail comparison skips unchanged history rows and updates the live row', () => {
  const history = { id: 'history-1', role: 'assistant' as const, text: 'Settled answer', actions: { timestamp: '2026-08-05T00:00:00.000Z' } };
  const streaming = { id: 'stream-1', role: 'assistant' as const, text: 'Live', streaming: true, streamKey: 'turn-1:item-1' };
  const nextHistory = { ...history };
  const nextStreaming = { ...streaming, text: 'Live answer' };

  expect(sameDetailItem(history, nextHistory)).toBe(true);
  expect(sameDetailItem(streaming, nextStreaming)).toBe(false);
});

test('detail comparison follows array contents instead of reference identity', () => {
  const item = {
    id: 'user-1',
    role: 'user' as const,
    text: 'Review these files',
    attachments: [{ id: 'att_1', kind: 'file' as const, name: 'a.ts', mime: 'text/plain', size: 12, contentState: 'available' as const }],
    activities: [{ type: 'activity' as const, id: 'activity_1', turnId: 'turn_1', activityKind: 'commandExecution', title: 'Ran tests' }],
    history: [{ id: 'history-row', role: 'assistant' as const, text: 'Earlier answer' }],
  };
  const same = {
    ...item,
    attachments: item.attachments.map((attachment) => ({ ...attachment })),
    activities: item.activities.map((activity) => ({ ...activity })),
    history: item.history.map((entry) => ({ ...entry })),
  };
  expect(sameDetailItem(item, same)).toBe(true);
  expect(sameDetailItem(item, { ...same, activities: [{ ...same.activities[0], title: 'Ran lint' }] })).toBe(false);
});

test('same-Turn user messages collapse into one prompt and stay in timeline order', () => {
  const multiMessageSession = {
    ...session,
    currentTool: undefined,
    status: 'idle' as const,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({
      ...session.turns![0],
      status: 'completed',
      userPrompt: 'Initial prompt',
      lastMessage: 'Final response',
      userMessages: [
        { id: 'message-first', text: 'Initial prompt', attachments: [] },
        { id: 'message-middle', text: 'Middle adjustment', attachments: [] },
        { id: 'message-last', text: 'Last adjustment', attachments: [] },
      ],
    })],
  };
  const timelines = {
    'turn-1': {
      status: 'ready' as const,
      items: [
        { id: 'message-first', turnId: 'turn-1', type: 'user-message' as const, text: 'Initial prompt' },
        { id: 'ai-progress', turnId: 'turn-1', type: 'ai-message' as const, text: 'Working' },
        { id: 'activity-before', turnId: 'turn-1', type: 'activity' as const, activityKind: 'commandExecution', title: 'Command' },
        { id: 'message-middle', turnId: 'turn-1', type: 'user-message' as const, text: 'Middle adjustment' },
        { id: 'activity-after', turnId: 'turn-1', type: 'activity' as const, activityKind: 'fileChange', title: 'File change' },
        { id: 'message-last', turnId: 'turn-1', type: 'user-message' as const, text: 'Last adjustment' },
        { id: 'ai-final', turnId: 'turn-1', type: 'ai-message' as const, text: 'Final response' },
      ],
    },
  };

  const items = detailItems(multiMessageSession, [], undefined, undefined, timelines, true);

  expect(items.map((item) => item.role)).toEqual(['user', 'history', 'assistant']);
  expect(items[0]).toEqual(expect.objectContaining({
    text: 'Initial prompt\n\nMiddle adjustment\n\nLast adjustment',
    promptMessages: expect.arrayContaining([
      expect.objectContaining({ id: 'message-first' }),
      expect.objectContaining({ id: 'message-middle' }),
      expect.objectContaining({ id: 'message-last' }),
    ]),
  }));
  expect(items[1].history?.map((item) => [item.role, item.messageId])).toEqual([
    ['assistant', 'ai-progress'],
    ['activity', undefined],
    ['user', 'message-middle'],
    ['activity', undefined],
    ['user', 'message-last'],
  ]);
});

test('Turn prompt collapses middle adjustments, keeps the latest one visible, and copies the whole prompt', async () => {
  const multiMessageSession = {
    ...session,
    currentTool: undefined,
    status: 'idle' as const,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({
      ...session.turns![0],
      status: 'completed',
      userPrompt: 'Initial prompt',
      lastMessage: 'Final response',
      userMessages: [
        { id: 'message-first', text: 'Initial prompt', attachments: [] },
        { id: 'message-middle', text: 'Middle adjustment', attachments: [] },
        { id: 'message-last', text: 'Last adjustment', attachments: [] },
      ],
    })],
  };
  const copy = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const screen = await render(<SessionDetail messages={[]} session={multiMessageSession} />);

  expect(screen.getByText('Initial prompt')).toBeTruthy();
  expect(screen.queryByText('Middle adjustment')).toBeNull();
  expect(screen.getByText('Last adjustment')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('session-prompt-history-toggle'));
  await waitFor(() => expect(screen.getByText('Middle adjustment')).toBeTruthy());

  await fireEvent.press(within(screen.getByTestId('session-message-actions-user')).getByLabelText('Copy'));
  expect(copy).toHaveBeenCalledWith('Initial prompt\n\nMiddle adjustment\n\nLast adjustment');

  copy.mockRestore();
  await screen.unmount();
});

test('triggered user messages render a standalone trigger card and reveal the prompt on tap', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const trigger = {
    name: 'Nightly review',
    sourceType: 'schedule' as const,
    eventSummary: 'Review changed files',
  };
  const triggeredSession = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({
      ...session.turns![0],
      status: 'completed',
      lastMessage: 'Done.',
      userMessages: [{ id: 'message-triggered', text: 'Check the changes', attachments: [], trigger }],
    })],
  };
  const screen = await render(<SessionDetail messages={[]} session={triggeredSession} />);

  const card = screen.getByTestId('session-user-trigger');
  expect(within(card).getByText('Nightly review')).toBeTruthy();
  expect(within(card).getByText('Check the changes')).toBeTruthy();
  expect(card.props.accessibilityLabel).toBe('Nightly review, Triggered by: Schedule, Review changed files');
  expect(card.props.accessibilityHint).toBe('Tap to view full prompt');
  expect(screen.queryByTestId('user-message-viewport')).toBeNull();
  expect(within(screen.getByTestId('session-user-message')).queryByTestId('markdown-selectable-text')).toBeNull();

  await fireEvent.press(card);
  expect(alert).toHaveBeenCalledWith(
    'Nightly review',
    'Triggered by: Schedule\n\nReview changed files\n\nPrompt\nCheck the changes',
    [{ text: 'Cancel', style: 'cancel' }],
  );

  await fireEvent.press(within(screen.getByTestId('session-message-actions-user')).getByRole('button', { name: 'Copy' }));
  await waitFor(() => expect(write).toHaveBeenCalledWith('Check the changes'));
  expect(write).not.toHaveBeenCalledWith(expect.stringContaining('Nightly review'));

  await screen.unmount();
  alert.mockRestore();
  write.mockRestore();
});

test('trigger-only messages render without body and timeline adjustments keep trigger metadata', () => {
  const promptTrigger = { name: 'Manual check', sourceType: 'manual' as const };
  const adjustmentTrigger = { name: 'File watcher', sourceType: 'file-change' as const, eventSummary: 'src/app.ts changed' };
  const multiMessageSession = {
    ...session,
    currentTool: undefined,
    status: 'idle' as const,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({
      ...session.turns![0],
      status: 'completed',
      lastMessage: 'Final response',
      userMessages: [
        { id: 'message-first', text: '', attachments: [], trigger: promptTrigger },
        { id: 'message-last', text: 'Follow up', attachments: [], trigger: adjustmentTrigger },
      ],
    })],
  };
  const timelines = {
    'turn-1': {
      status: 'ready' as const,
      items: [
        { id: 'message-first', turnId: 'turn-1', type: 'user-message' as const, text: '' },
        { id: 'message-last', turnId: 'turn-1', type: 'user-message' as const, text: 'Follow up' },
        { id: 'ai-final', turnId: 'turn-1', type: 'ai-message' as const, text: 'Final response' },
      ],
    },
  };

  const items = detailItems(multiMessageSession, [], undefined, undefined, timelines, true);
  const historyUser = items.find((item) => item.role === 'history')?.history?.find((item) => item.messageId === 'message-last');
  expect(historyUser?.trigger).toEqual(adjustmentTrigger);
  expect(sameDetailItem({ id: 'message', role: 'user', trigger: promptTrigger }, { id: 'message', role: 'user' })).toBe(false);
});

test('trigger-only user messages render a trigger card without a markdown body', async () => {
  const triggerOnlySession = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({
      ...session.turns![0],
      status: 'completed',
      lastMessage: 'Done.',
      userMessages: [{ id: 'message-trigger-only', text: '', attachments: [], trigger: { name: 'Manual check', sourceType: 'manual' } }],
    })],
  };
  const screen = await render(<SessionDetail messages={[]} session={triggerOnlySession} />);

  const userMessage = screen.getByTestId('session-user-message');
  expect(within(userMessage).getByTestId('session-user-trigger')).toBeTruthy();
  expect(within(userMessage).queryByTestId('markdown-selectable-text')).toBeNull();

  await screen.unmount();
});

test('resource activity selects the latest streamed or historical AI message', () => {
  const multiTurn = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    lastMessage: 'Session fallback',
    status: 'running',
    turns: [
      { id: 'turn-old', status: 'completed', revision: 1, lastMessage: 'Older answer', startedAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:01:00.000Z' },
      { id: 'turn-live', status: 'running', revision: 1, startedAt: '2026-08-05T00:02:00.000Z', updatedAt: '2026-08-05T00:03:00.000Z' },
    ],
  });
  expect(latestAiSessionMessage(multiTurn, [])).toBe('Older answer');
  expect(latestAiSessionMessage(multiTurn, [{
    instanceId: 'instance-1', sessionId: 'session-1', turnId: 'turn-live', itemId: 'item-live',
    receivedText: 'Live answer', status: 'streaming', updatedAt: '2026-08-05T00:03:00.000Z',
  }])).toBe('Live answer');
  expect(latestAiSessionMessage(ControlPlaneAiSessionSummarySchema.parse({ ...session, turns: undefined, lastMessage: 'Last answer' }), [])).toBe('Last answer');
});

test('failed detail displays the authoritative session error', () => {
  const failedSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    error: 'Provider rejected the request: invalid authentication token.',
    status: 'failed',
    subAgents: [],
    turns: [{ ...session.turns![0], status: 'failed' }],
  });

  expect(detailItems(failedSession, []).at(-1)).toEqual(expect.objectContaining({
    role: 'error',
    text: 'Provider rejected the request: invalid authentication token.',
  }));
});

test('failed detail keeps a localized fallback for older producers without an error', () => {
  const failedSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    status: 'failed',
    subAgents: [],
    turns: [{ ...session.turns![0], status: 'failed' }],
  });

  expect(detailItems(failedSession, []).at(-1)).toEqual(expect.objectContaining({
    role: 'error',
    text: 'Session failed. No diagnostic details were provided.',
  }));
});

test('provider retry errors render as warnings until normal progress clears them', () => {
  const timeline = {
    'turn-1': {
      status: 'ready' as const,
      items: [{
        id: 'codex_retry:turn-1',
        turnId: 'turn-1',
        type: 'activity' as const,
        activityKind: 'codexRetry',
        title: 'Codex retry',
        status: 'waiting' as const,
        summary: 'Reconnecting to the model stream',
      }],
    },
  };
  expect(detailItems(session, [], undefined, undefined, timeline, true).find((item) => item.role === 'warning')).toEqual(expect.objectContaining({
    text: 'Reconnecting to the model stream',
  }));

  const openCodeTimeline = {
    'turn-1': {
      status: 'ready' as const,
      items: [{ ...timeline['turn-1'].items[0], id: 'opencode_retry:turn-1', activityKind: 'retry', title: 'Retry', summary: 'Retrying provider request' }],
    },
  };
  expect(detailItems(session, [], undefined, undefined, openCodeTimeline, true).find((item) => item.role === 'warning')).toEqual(expect.objectContaining({
    text: 'Retrying provider request',
  }));

  const recovered = {
    'turn-1': {
      ...timeline['turn-1'],
      items: [{ ...timeline['turn-1'].items[0], status: 'completed' as const }],
    },
  };
  expect(detailItems(session, [], undefined, undefined, recovered, true).some((item) => item.role === 'warning')).toBe(false);
});

test('renders the latest provider retry warning above the AI response and toggles its details', async () => {
  const retrySession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [{ ...session.turns![0], lastMessage: 'Recovered AI response' }],
  });
  const warning = 'Reconnecting... 2/5\n\nstream disconnected before completion: Transport error\n\nCodex error: responseStreamDisconnected';
  const timelines = {
    'turn-1': {
      status: 'ready' as const,
      items: [
        { id: 'retry-1', turnId: 'turn-1', type: 'activity' as const, activityKind: 'codexRetry' as const, title: 'Codex retry', status: 'waiting' as const, summary: warning },
        { id: 'assistant-1', turnId: 'turn-1', type: 'ai-message' as const, text: 'Recovered AI response' },
      ],
    },
  };

  expect(detailItems(retrySession, [], undefined, undefined, timelines, true).map((item) => item.role)).toEqual([
    'user',
    'history',
    'warning',
    'assistant',
    'current',
  ]);

  const screen = await render(<SessionDetail messages={[]} session={retrySession} timelineEnabled timelines={timelines} />);
  const collapsed = screen.getByTestId('session-retry-warning');
  expect(collapsed.props.accessibilityState).toEqual({ expanded: false });
  expect(screen.getByText('Reconnecting... 2/5')).toBeTruthy();
  expect(screen.queryByText(/stream disconnected before completion/)).toBeNull();

  await fireEvent.press(collapsed);
  expect(screen.getByTestId('session-retry-warning').props.accessibilityState).toEqual({ expanded: true });
  expect(screen.getByTestId('session-retry-warning-detail').props.children).toBe(warning);
  await screen.unmount();
});

test('short detail content does not force a full viewport scroll range', async () => {
  const shortSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [{ ...session.turns![0], lastMessage: 'Done.', status: 'completed' }],
  });
  const screen = await render(<SessionDetail bottomInset={98} messages={[]} session={shortSession} />);
  const contentStyle = StyleSheet.flatten(screen.getByTestId('session-detail-scroll').props.contentContainerStyle);

  expect(contentStyle.flexGrow).toBeUndefined();
  expect(contentStyle.paddingBottom).toBe(114);
  await screen.unmount();
});

test('AI detail keeps user bubble metrics on RN text while assistant Markdown uses native selection', async () => {
  const selectableSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [{
      ...session.turns![0],
      lastMessage: 'Selectable AI response',
      status: 'completed',
      userPrompt: 'Selectable user message',
    }],
  });
  const screen = await render(<SessionDetail messages={[]} session={selectableSession} />);

  const markdownHosts = screen.getAllByTestId('markdown-selectable-text');
  expect(markdownHosts).toHaveLength(2);
  const userText = within(screen.getByTestId('session-user-message')).getByTestId('markdown-selectable-text');
  expect(userText.props.selectable).toBe(true);
  expect(userText.props.uiTextView).toBeUndefined();
  const assistantText = markdownHosts.find((host) => host !== userText);
  expect(assistantText?.props.selectable).toBe(true);
  expect(assistantText?.props.uiTextView).toBe(true);
  await screen.unmount();
});

test('user messages restore only the selected occurrence and open its exact workspace path', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const openFile = jest.fn();
  const reference = { kind: 'file', name: 'README.md', path: 'work#1/docs?/README.md' };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-mention', text: '\u{1F600} **@README.md** @README.md', attachments: [], mentions: [{ start: 5, end: 15, reference }],
    }] })],
  };
  const screen = await render(<SessionDetail messages={[]} onOpenFile={openFile} session={annotated} />);
  expect(screen.getAllByTestId('session-user-mention')).toHaveLength(1);
  expect(screen.getByText('@README.md')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('README.md', reference.path, expect.any(Array));
  expect(openFile).not.toHaveBeenCalled();
  const actions = alert.mock.calls[0][2];
  const open = actions?.find((button) => button.text === 'Open in file manager');
  expect(open).toBeDefined();
  open?.onPress?.();
  await waitFor(() => expect(openFile).toHaveBeenCalledWith('work%231/docs%3F/README.md'));
  await screen.unmount();
  alert.mockRestore();
});

test('sent terminal mentions open the exact running tty app session', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenTerminal = jest.fn();
  const reference = {
    kind: 'terminal' as const,
    name: 'Build shell',
    path: 'terminal://instance-1/app-terminal',
  };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-terminal', text: '@Build shell', attachments: [], mentions: [{ start: 0, end: 12, reference }],
    }] })],
  };
  const screen = await render(<SessionDetail
    appSessions={[{ id: 'app-terminal', kind: 'tty', status: 'running' }]}
    instanceId="instance-1"
    messages={[]}
    onOpenTerminal={onOpenTerminal}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Build shell', reference.path, expect.any(Array));
  expect(onOpenTerminal).not.toHaveBeenCalled();
  const actions = alert.mock.calls[0][2];
  const open = actions?.find((button) => button.text === 'Open Terminal');
  expect(open).toBeDefined();
  open?.onPress?.();
  await waitFor(() => expect(onOpenTerminal).toHaveBeenCalledWith('app-terminal'));
  await screen.unmount();
  alert.mockRestore();
});

test('sent AI Session mentions open the exact session from the same instance', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenAiSession = jest.fn();
  const reference = {
    kind: 'ai-session' as const,
    name: 'Planner',
    path: 'session://instance-1/session-planner',
  };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-ai-session', text: '@Planner', attachments: [], mentions: [{ start: 0, end: 8, reference }],
    }] })],
  };
  const screen = await render(<SessionDetail
    aiSessions={[{ id: 'session-planner', title: 'Planner' }]}
    instanceId="instance-1"
    messages={[]}
    onOpenAiSession={onOpenAiSession}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Planner', reference.path, expect.any(Array));
  expect(onOpenAiSession).not.toHaveBeenCalled();
  const actions = alert.mock.calls[0][2];
  const open = actions?.find((button) => button.text === 'Open AI Session');
  expect(open).toBeDefined();
  open?.onPress?.();
  await waitFor(() => expect(onOpenAiSession).toHaveBeenCalledWith('instance-1', 'session-planner'));
  await screen.unmount();
  alert.mockRestore();
});

test('sent missing AI Session mentions stay unavailable without navigation', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenAiSession = jest.fn();
  const path = 'session://instance-1/session-planner';
  const reference = { kind: 'ai-session' as const, name: 'Planner', path };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-ai-session', text: '@Planner', attachments: [], mentions: [{ start: 0, end: 8, reference }],
    }] })],
  };
  const screen = await render(<SessionDetail
    aiSessions={[]}
    instanceId="instance-1"
    messages={[]}
    onOpenAiSession={onOpenAiSession}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Planner', `${path}\n\nAI Session unavailable`, expect.any(Array));
  expect(alert.mock.calls[0][2]?.map((button) => button.text)).toEqual(['Cancel']);
  expect(onOpenAiSession).not.toHaveBeenCalled();
  await screen.unmount();
  alert.mockRestore();
});

test('sent cross-instance AI Session mentions open their canonical session', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenAiSession = jest.fn();
  const path = 'session://other-instance/session-planner';
  const reference = { kind: 'ai-session' as const, name: 'Planner', path };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-ai-session', text: '@Planner', attachments: [], mentions: [{ start: 0, end: 8, reference }],
    }] })],
  };
  const screen = await render(<SessionDetail
    aiSessions={[{ id: 'session-planner' }]}
    instanceId="instance-1"
    messages={[]}
    onOpenAiSession={onOpenAiSession}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Planner', path, expect.any(Array));
  const open = alert.mock.calls[0][2]?.find((button) => button.text === 'Open AI Session');
  expect(open).toBeDefined();
  open?.onPress?.();
  await waitFor(() => expect(onOpenAiSession).toHaveBeenCalledWith('other-instance', 'session-planner'));
  await screen.unmount();
  alert.mockRestore();
});

test('AI Session mention activation follows the canonical instance after switching sessions', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenAiSession = jest.fn();
  const reference = { kind: 'ai-session' as const, name: 'Planner', path: 'session://instance-1/session-planner' };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-ai-session', text: '@Planner', attachments: [], mentions: [{ start: 0, end: 8, reference }],
    }] })],
  };
  const aiSessions = [{ id: 'session-planner' }];
  const screen = await render(<SessionDetail
    aiSessions={aiSessions}
    instanceId="instance-1"
    messages={[]}
    onOpenAiSession={onOpenAiSession}
    session={annotated}
  />);
  await screen.rerender(<SessionDetail
    aiSessions={aiSessions}
    instanceId="instance-2"
    messages={[]}
    onOpenAiSession={onOpenAiSession}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Planner', reference.path, expect.any(Array));
  const open = alert.mock.calls[0][2]?.find((button) => button.text === 'Open AI Session');
  expect(open).toBeDefined();
  open?.onPress?.();
  await waitFor(() => expect(onOpenAiSession).toHaveBeenCalledWith('instance-1', 'session-planner'));
  await screen.unmount();
  alert.mockRestore();
});

test.each([
  ['stopped', 'terminal://instance-1/app-terminal', [{ id: 'app-terminal', kind: 'tty', status: 'stopped' }]],
  ['missing', 'terminal://instance-1/app-terminal', []],
  ['cross-instance', 'terminal://other-instance/app-terminal', [{ id: 'app-terminal', kind: 'tty', status: 'running' }]],
  ['non-tty', 'terminal://instance-1/app-terminal', [{ id: 'app-terminal', kind: 'browser', status: 'running' }]],
] as const)('sent %s terminal mentions stay unavailable without navigation', async (_case, path, appSessions) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenTerminal = jest.fn();
  const reference = { kind: 'terminal' as const, name: 'Build shell', path };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-terminal', text: '@Build shell', attachments: [], mentions: [{ start: 0, end: 12, reference }],
    }] })],
  };
  const screen = await render(<SessionDetail
    appSessions={appSessions}
    instanceId="instance-1"
    messages={[]}
    onOpenTerminal={onOpenTerminal}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Build shell', `${path}\n\nTerminal unavailable`, expect.any(Array));
  const actions = alert.mock.calls[0][2];
  expect(actions?.map((button) => button.text)).toEqual(['Cancel']);
  expect(onOpenTerminal).not.toHaveBeenCalled();
  await screen.unmount();
  alert.mockRestore();
});

test('terminal mention activation follows the current instance after switching sessions', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onOpenTerminal = jest.fn();
  const reference = { kind: 'terminal' as const, name: 'Build shell', path: 'terminal://instance-1/app-terminal' };
  const annotated = {
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-terminal', text: '@Build shell', attachments: [], mentions: [{ start: 0, end: 12, reference }],
    }] })],
  };
  const appSessions = [{ id: 'app-terminal', kind: 'tty', status: 'running' }];
  const screen = await render(<SessionDetail
    appSessions={appSessions}
    instanceId="instance-1"
    messages={[]}
    onOpenTerminal={onOpenTerminal}
    session={annotated}
  />);
  await screen.rerender(<SessionDetail
    appSessions={appSessions}
    instanceId="instance-2"
    messages={[]}
    onOpenTerminal={onOpenTerminal}
    session={annotated}
  />);

  await fireEvent.press(screen.getByTestId('session-user-mention'));
  expect(alert).toHaveBeenCalledWith('Build shell', `${reference.path}\n\nTerminal unavailable`, expect.any(Array));
  expect(alert.mock.calls[0][2]?.map((button) => button.text)).toEqual(['Cancel']);
  await screen.unmount();
  alert.mockRestore();
});

test.each(['`@README.md`', '[@README.md](https://example.com)'])('leaves annotated Markdown code or links unchanged: %s', async (text) => {
  const annotated = {
    ...session,
    subAgents: [],
    turns: [AiSessionTurnSchema.parse({ ...session.turns![0], userMessages: [{
      id: 'message-mention', text, attachments: [], mentions: [{ start: 1, end: 11, reference: { kind: 'file', name: 'README.md', path: 'docs/README.md' } }],
    }] })],
  };
  const screen = await render(<SessionDetail messages={[]} session={annotated} />);
  expect(screen.queryByTestId('session-user-mention')).toBeNull();
  expect(screen.getByText('@README.md')).toBeTruthy();
  await screen.unmount();
});

test('uses the active workbench background for user messages in turn and conversation views', async () => {
  const screen = await render(<SessionDetail messages={[]} session={session} />);

  expect(StyleSheet.flatten(screen.getByTestId('session-user-message').props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);

  await screen.rerender(<SessionDetail messages={[]} mode="conversation" session={session} />);
  const conversationList = screen.getByTestId('session-detail-scroll');
  await fireEvent(conversationList, 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await waitFor(() => expect(StyleSheet.flatten(screen.getByTestId('session-user-message').props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground));
  await screen.unmount();
});

test('short user bubbles hug their content in turn and conversation views', async () => {
  const shortSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    subAgents: [],
    turns: [{ ...session.turns![0], lastMessage: 'Done.', status: 'completed', userPrompt: '继续' }],
  });
  const screen = await render(<SessionDetail messages={[]} session={shortSession} />);

  expect(StyleSheet.flatten(screen.getByTestId('session-user-message').props.style).alignSelf).toBe('flex-end');

  await screen.rerender(<SessionDetail messages={[]} mode="conversation" session={shortSession} />);
  const conversationList = screen.getByTestId('session-detail-scroll');
  await fireEvent(conversationList, 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await waitFor(() => expect(StyleSheet.flatten(screen.getByTestId('session-user-message').props.style).alignSelf).toBe('flex-end'));
  await screen.unmount();
});

test('detail pauses scroll following away from the bottom and resumes it from the floating action', async () => {
  const frame = jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0);
    return 1;
  });
  const cancelFrame = jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
  const scrollToEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => undefined);
  const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => undefined);
  const screen = await render(<SessionDetail messages={[]} session={session} />);
  const list = screen.getByTestId('session-detail-scroll');

  await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 500 } } });
  await fireEvent(list, 'contentSizeChange', 390, 1_200);
  await fireEvent(list, 'scrollBeginDrag');
  await fireEvent.scroll(list, {
    nativeEvent: {
      contentOffset: { x: 0, y: 300 },
      contentSize: { height: 1_200, width: 390 },
      layoutMeasurement: { height: 500, width: 390 },
    },
  });

  const resume = await screen.findByRole('button', { name: 'Scroll to latest message' });
  scrollToEnd.mockClear();
  scrollToOffset.mockClear();
  await fireEvent.press(resume);
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(scrollToOffset).toHaveBeenCalledWith({ animated: true, offset: 700 });
  expect(screen.queryByRole('button', { name: 'Scroll to latest message' })).not.toBeNull();
  await fireEvent.scroll(list, {
    nativeEvent: {
      contentOffset: { x: 0, y: 700 },
      contentSize: { height: 1_200, width: 390 },
      layoutMeasurement: { height: 500, width: 390 },
    },
  });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Scroll to latest message' })).toBeNull());
  await screen.unmount();
  scrollToEnd.mockRestore();
  scrollToOffset.mockRestore();
  frame.mockRestore();
  cancelFrame.mockRestore();
});

test('unread latest-turn capsule replaces the running spinner with a blue dot', async () => {
  const onPress = jest.fn();
  const screen = await render(<RunningTurnCapsule label="Back to latest message" onPress={onPress} unread />);

  expect(screen.getByText('Back to latest message')).toBeTruthy();
  expect(screen.getByTestId('session-latest-unread-dot', { includeHiddenElements: true })).toBeTruthy();
  expect(screen.queryByTestId('session-status-spinner')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to latest message' }));
  expect(onPress).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('read visibility changes only when the latest turn or conversation bottom is visible', async () => {
  const onLatestVisibilityChange = jest.fn();
  const twoTurnSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    status: 'idle',
    turns: [
      { id: 'turn-1', userPrompt: 'First', status: 'completed', revision: 1, startedAt: session.startedAt, updatedAt: session.updatedAt },
      { id: 'turn-2', userPrompt: 'Second', status: 'completed', revision: 2, startedAt: session.startedAt, updatedAt: session.updatedAt },
    ],
  });
  const screen = await render(<SessionDetail messages={[]} onLatestVisibilityChange={onLatestVisibilityChange} session={twoTurnSession} turnIndex={0} />);
  await waitFor(() => expect(onLatestVisibilityChange).toHaveBeenLastCalledWith(false));

  await screen.rerender(<SessionDetail messages={[]} onLatestVisibilityChange={onLatestVisibilityChange} session={twoTurnSession} turnIndex={1} />);
  await waitFor(() => expect(onLatestVisibilityChange).toHaveBeenLastCalledWith(true));

  const conversation = await render(<SessionDetail messages={[]} mode="conversation" onLatestVisibilityChange={onLatestVisibilityChange} session={twoTurnSession} />);
  await waitFor(() => expect(onLatestVisibilityChange).toHaveBeenLastCalledWith(true));
  const list = conversation.getByTestId('session-detail-scroll');
  await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 500 } } });
  await fireEvent(list, 'contentSizeChange', 390, 1_200);
  await fireEvent(list, 'scrollBeginDrag');
  await fireEvent.scroll(list, {
    nativeEvent: {
      contentOffset: { x: 0, y: 300 },
      contentSize: { height: 1_200, width: 390 },
      layoutMeasurement: { height: 500, width: 390 },
    },
  });
  await waitFor(() => expect(onLatestVisibilityChange).toHaveBeenLastCalledWith(false));

  await conversation.unmount();
  await screen.unmount();
});

test('compact mode does not force a scroll to the latest content when switching sessions', async () => {
  const frame = jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0);
    return 1;
  });
  const cancelFrame = jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
  const scrollToEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => undefined);
  const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => undefined);
  const nextSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-2',
    title: 'Next session',
    turns: [{ ...session.turns![0], id: 'turn-2', userPrompt: 'Newest conversation' }],
  });
  const screen = await render(<SessionDetail messages={[]} session={session} />);
  const list = screen.getByTestId('session-detail-scroll');

  await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 500 } } });
  await fireEvent(list, 'contentSizeChange', 390, 1_200);
  await fireEvent(list, 'scrollBeginDrag');
  await fireEvent.scroll(list, {
    nativeEvent: {
      contentOffset: { x: 0, y: 300 },
      contentSize: { height: 1_200, width: 390 },
      layoutMeasurement: { height: 500, width: 390 },
    },
  });
  scrollToEnd.mockClear();
  scrollToOffset.mockClear();

  await screen.rerender(<SessionDetail messages={[]} session={nextSession} />);

  await waitFor(() => expect(screen.getByText('Newest conversation')).toBeTruthy());
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(scrollToOffset).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Scroll to latest message' })).toBeNull();
  await screen.unmount();
  scrollToEnd.mockRestore();
  scrollToOffset.mockRestore();
  frame.mockRestore();
  cancelFrame.mockRestore();
});

test('conversation mode uses chronological data in an end-anchored LegendList', async () => {
  const longSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    status: 'idle',
    subAgents: [],
    turns: Array.from({ length: 50 }, (_, index) => ({
      id: `turn-${index}`,
      lastMessage: `Response ${index}`,
      phase: 'responding',
      revision: index + 1,
      startedAt: session.startedAt,
      status: 'completed',
      updatedAt: session.updatedAt,
      userPrompt: `Prompt ${index}`,
    })),
  });
  const screen = await render(<SessionDetail messages={[]} mode="conversation" session={longSession} />);
  const chronologicalItems = conversationDetailItems(longSession, []);

  expect(conversationListOptions).toEqual({
    alignItemsAtEnd: true,
    contentInsetAdjustmentBehavior: 'automatic',
    initialScrollAtEnd: true,
    maintainScrollAtEnd: true,
    maintainVisibleContentPosition: true,
  });
  expect(chronologicalItems).toHaveLength(150);
  expect(chronologicalItems[0]).toEqual(expect.objectContaining({ role: 'user', text: 'Prompt 0' }));
  expect(chronologicalItems[1]).toEqual(expect.objectContaining({ role: 'history' }));
  expect(chronologicalItems[2]).toEqual(expect.objectContaining({ role: 'assistant', text: 'Response 0' }));
  expect(chronologicalItems.at(-1)).toEqual(expect.objectContaining({ role: 'assistant', text: 'Response 49' }));

  const scrollView = screen.getByTestId('session-detail-scroll');
  await fireEvent(scrollView, 'layout', { nativeEvent: { layout: { height: 500 } } });
  await fireEvent(scrollView, 'contentSizeChange', 390, 1_200);
  await fireEvent(scrollView, 'scrollBeginDrag');
  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 300 },
      contentSize: { height: 1_200, width: 390 },
      layoutMeasurement: { height: 500, width: 390 },
    },
  });
  expect(await screen.findByRole('button', { name: 'Scroll to latest message' })).toBeTruthy();

  await screen.unmount();
});

test('conversation mode relies on automatic native content insets without a header spacer', async () => {
  const originalPlatform = Platform.OS;
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios', writable: true });

    const conversation = await render(<HeaderHeightContext.Provider value={116}>
      <SessionDetail messages={[]} mode="conversation" session={session} />
    </HeaderHeightContext.Provider>);
    const conversationList = conversation.getByTestId('session-detail-scroll');
    expect(conversationList.props.contentInsetAdjustmentBehavior).toBe('automatic');
    expect(StyleSheet.flatten(conversationList.props.contentContainerStyle).paddingBottom).toBe(28);
    await conversation.unmount();

    const compact = await render(<HeaderHeightContext.Provider value={116}>
      <SessionDetail messages={[]} mode="turn" session={session} />
    </HeaderHeightContext.Provider>);
    const compactList = compact.getByTestId('session-detail-scroll');
    expect(compactList.props.contentInsetAdjustmentBehavior).toBe('automatic');
    expect(StyleSheet.flatten(compactList.props.contentContainerStyle).paddingBottom).toBe(28);
    await compact.unmount();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform, writable: true });
  }
});

test('switching to conversation uses the list end anchor without replaying all content', async () => {
  const scrollToEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => undefined);
  const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => undefined);
  const screen = await render(<SessionDetail messages={[]} mode="turn" session={session} />);
  const turnList = screen.getByTestId('session-detail-scroll');

  await fireEvent(turnList, 'layout', { nativeEvent: { layout: { height: 500 } } });
  await fireEvent(turnList, 'contentSizeChange', 390, 1_200);
  await fireEvent(turnList, 'scrollBeginDrag');
  await fireEvent.scroll(turnList, {
    nativeEvent: {
      contentOffset: { x: 0, y: 300 },
      contentSize: { height: 1_200, width: 390 },
      layoutMeasurement: { height: 500, width: 390 },
    },
  });
  scrollToEnd.mockClear();
  scrollToOffset.mockClear();

  await screen.rerender(<SessionDetail messages={[]} mode="conversation" session={session} />);
  expect(conversationListOptions.initialScrollAtEnd).toBe(true);
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(scrollToOffset).not.toHaveBeenCalled();

  await screen.unmount();
  scrollToEnd.mockRestore();
  scrollToOffset.mockRestore();
});

test('conversation keeps native end following enabled when the keyboard viewport settles', async () => {
  const screen = await render(<SessionDetail keyboardViewportRevision={0} messages={[]} mode="conversation" session={session} />);
  await screen.rerender(<SessionDetail keyboardViewportRevision={1} messages={[]} mode="conversation" session={session} />);
  expect(conversationListOptions.maintainScrollAtEnd).toBe(true);
  expect(conversationListOptions.maintainVisibleContentPosition).toBe(true);

  await screen.unmount();
});

test('scroll following uses a bottom tolerance and treats short content as settled', () => {
  expect(isSessionScrollNearBottom({ contentHeight: 400, offsetY: 0, viewportHeight: 500 })).toBe(true);
  expect(isSessionScrollNearBottom({ contentHeight: 1_000, offsetY: 460, viewportHeight: 500 })).toBe(true);
  expect(isSessionScrollNearBottom({ contentHeight: 1_000, offsetY: 498, viewportHeight: 500 }, 2)).toBe(true);
  expect(isSessionScrollNearBottom({ contentHeight: 1_000, offsetY: 497, viewportHeight: 500 }, 2)).toBe(false);
  expect(isSessionScrollNearBottom({ contentHeight: 1_000, offsetY: 300, viewportHeight: 500 })).toBe(false);
});

test('running Turn elapsed time advances from the authoritative start timestamp', () => {
  expect(processedDurationLabel({
    id: 'turn-timed',
    status: 'running',
    startedAt: '2026-08-05T00:00:00.000Z',
    updatedAt: '2026-08-05T00:00:00.000Z',
  }, undefined, Date.parse('2026-08-05T00:00:07.000Z'))).toBe('Processed in 7s');
});

test('terminal Turn without an authoritative completion timestamp shows a dash', () => {
  expect(processedDurationLabel({
    id: 'turn-stopped-without-time',
    status: 'completed',
    startedAt: '2026-08-05T00:00:00.000Z',
    updatedAt: '2026-08-09T00:00:00.000Z',
  }, undefined, Date.parse('2026-08-10T00:00:00.000Z'))).toBe('-');
});

test('terminal Turn duration stays fixed at its authoritative completion timestamp', () => {
  const turn = {
    id: 'turn-completed-with-time',
    status: 'completed' as const,
    startedAt: '2026-08-05T00:00:00.000Z',
    updatedAt: '2026-08-05T00:01:00.000Z',
    completedAt: '2026-08-05T00:01:00.000Z',
  };
  expect(processedDurationLabel(turn, undefined, Date.parse('2026-08-05T00:02:00.000Z'))).toBe('Processed in 1m 0s');
  expect(processedDurationLabel(turn, undefined, Date.parse('2026-08-10T00:00:00.000Z'))).toBe('Processed in 1m 0s');
});

test('active Turn keeps elapsed time separate from recovered current activity', () => {
  const projected = detailItems(session, [], undefined, undefined, {
    'turn-1': {
      status: 'ready',
      items: [
        { id: 'prompt', turnId: 'turn-1', type: 'user-message', text: 'Please **test** this' },
        { id: 'command', turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', input: 'pnpm test' },
      ],
    },
  }, true, true);

  expect(projected.map((item) => item.role)).toEqual(['user', 'history', 'current']);
  expect(projected[2].history?.map((item) => item.role)).toEqual(['activity']);
});

test('active Turn keeps a follow-up adjustment visible before current activity', () => {
  const activeSession = {
    ...session,
    turns: [AiSessionTurnSchema.parse({
      ...session.turns![0],
      userMessages: [
        { id: 'message-first', text: 'Please **test** this', attachments: [] },
        { id: 'message-followup', text: 'Also check the mobile view', attachments: [] },
      ],
    })],
  };
  const projected = detailItems(activeSession, [], undefined, undefined, {
    'turn-1': {
      status: 'ready',
      items: [
        { id: 'message-first', turnId: 'turn-1', type: 'user-message', text: 'Please **test** this' },
        { id: 'message-followup', turnId: 'turn-1', type: 'user-message', text: 'Also check the mobile view' },
        { id: 'command', turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', input: 'pnpm test' },
      ],
    },
  }, true, true);

  expect(projected.map((item) => item.role)).toEqual(['user', 'user', 'history', 'current']);
  expect(projected[1]).toEqual(expect.objectContaining({ adjustment: true, text: 'Also check the mobile view' }));
  expect(projected[3].history?.map((item) => item.role)).toEqual(['activity']);
});

test('turn mode replaces the previous assistant item when a new item starts', () => {
  const messages = [
    { instanceId: 'instance-1', sessionId: 'session-1', turnId: 'turn-1', itemId: 'item-z', receivedText: 'Earlier assistant message', status: 'complete' as const, updatedAt: '2026-08-05T00:01:00.000Z' },
    { instanceId: 'instance-1', sessionId: 'session-1', turnId: 'turn-1', itemId: 'item-a', receivedText: 'New assistant message', status: 'streaming' as const, updatedAt: '2026-08-05T00:02:00.000Z' },
  ];

  expect(detailItems(session, messages)).toEqual([
    expect.objectContaining({ role: 'user', text: 'Please **test** this' }),
    expect.objectContaining({ role: 'assistant', text: 'New assistant message', streamKey: 'turn-1:item-a', streaming: true }),
  ]);
});

test('detail navigates one authoritative turn and applies streaming only to latest', async () => {
  const multiTurn = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    subAgents: [],
    turns: [
      { id: 'turn-1', userPrompt: 'First prompt', lastMessage: 'First response', status: 'completed', phase: 'responding', revision: 1, startedAt: session.startedAt, updatedAt: session.updatedAt },
      { id: 'turn-2', userPrompt: 'Second prompt', lastMessage: 'Snapshot response', status: 'running', phase: 'responding', revision: 2, startedAt: session.startedAt, updatedAt: session.updatedAt },
    ],
  });
  expect(detailItems(multiTurn, [{ instanceId: 'instance', sessionId: multiTurn.id, turnId: 'turn-2', itemId: 'stream', receivedText: 'Live response', status: 'streaming', updatedAt: session.updatedAt }], 0).map((item) => item.role)).toEqual(['user', 'history', 'assistant']);
  const screen = await render(<SessionDetail messages={[]} session={multiTurn} />);
  screen.getByText('Second prompt');
  screen.getByText('2 / 2');
  expect(screen.queryByText('Prompt')).toBeNull();
  expect(screen.queryByText('codex response')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Previous turn' }));
  await waitFor(() => screen.getByText('First prompt'));
  expect(screen.queryByText('Second prompt')).toBeNull();
  expect(screen.queryByText('shell · pnpm test')).toBeNull();
  await screen.rerender(<SessionDetail messages={[]} mode="conversation" session={multiTurn} />);
  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await waitFor(() => screen.getByText('Second prompt'));
  expect(conversationDetailItems(multiTurn, []).map((item) => item.id)).toEqual([
    'turn-1:prompt', 'turn-1:timeline-history', 'turn-1:assistant', 'turn-2:prompt', 'turn-2:assistant',
  ]);
  screen.getByText('First prompt');
  screen.getByText('shell · pnpm test');
  expect(screen.queryByText('Turn 1 of 2')).toBeNull();
  expect(screen.queryByText('Prompt')).toBeNull();
  expect(screen.queryByText('codex response')).toBeNull();
  await screen.unmount();
});

test('compact turn counter opens the complete turn list and jumps to the selected turn', async () => {
  const multiTurn = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    subAgents: [],
    turns: [
      { id: 'turn-1', userPrompt: 'First prompt', lastMessage: 'First response', status: 'completed', phase: 'responding', revision: 1, startedAt: session.startedAt, updatedAt: session.updatedAt },
      { id: 'turn-2', userPrompt: 'Second prompt', lastMessage: 'Second response', status: 'completed', phase: 'responding', revision: 2, startedAt: session.startedAt, updatedAt: session.updatedAt },
      { id: 'turn-3', userPrompt: 'Third prompt', lastMessage: 'Third response', status: 'running', phase: 'responding', revision: 3, startedAt: session.startedAt, updatedAt: session.updatedAt },
    ],
  });
  const screen = await render(<SessionDetail messages={[]} session={multiTurn} />);

  screen.getByText('3 / 3');
  const onSelect = jest.fn();
  const page = sessionTurnPickerPage(multiTurn.turns!, 2, onSelect, (key, params) => key === 'sessions.turnNumber'
    ? `Turn ${params?.index}`
    : key === 'sessions.turnList' ? 'All turns'
      : key === 'sessions.searchTurns' ? 'Search messages'
        : key === 'sessions.noMatchingTurns' ? 'No matching turns' : key);
  expect(page.title).toBeUndefined();
  expect(page.dense).toBe(true);
  expect(page.search).toEqual({ emptyLabel: 'No matching turns', placeholder: 'Search messages' });
  expect(page.blocks.map((block) => block.type === 'item' ? block.item.label : block.type === 'divider' ? '' : block.label)).toEqual([
    'First prompt', 'Second prompt', 'Third prompt',
  ]);
  expect(page.blocks.map((block) => block.type === 'item' ? block.item.subtitle : undefined)).toEqual([
    'First response', 'Second response', 'Third response',
  ]);
  const first = page.blocks[0];
  if (first?.type !== 'item') throw new Error('Expected the first Turn item');
  first.item.onPress?.();
  expect(onSelect).toHaveBeenCalledWith(0);

  const summaryOnlyTurn = { ...multiTurn.turns![0], userPrompt: undefined, summary: 'Earlier response summary' };
  const summaryPage = sessionTurnPickerPage([summaryOnlyTurn], 0, onSelect, (key) => key);
  const summaryItem = summaryPage.blocks[0];
  if (summaryItem?.type !== 'item') throw new Error('Expected the summary Turn item');
  expect(summaryItem.item).toMatchObject({ label: 'sessions.turnNumber', subtitle: 'Earlier response summary' });

  await fireEvent.press(screen.getByRole('button', { name: 'Previous turn' }));
  await waitFor(() => screen.getByText('2 / 3'));
  await fireEvent.press(screen.getByRole('button', { name: 'Previous turn' }));
  await waitFor(() => screen.getByText('1 / 3'));
  screen.getByText('First prompt');
  expect(screen.queryByText('Third prompt')).toBeNull();
  await screen.unmount();
});

test('compact workspace keeps the committed Turn visible and applies only the latest cold-cache selection', async () => {
  const controlPlaneId = 'cp-atomic-turn';
  const instanceId = 'instance-atomic-turn';
  const compact = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-atomic-turn',
    currentTool: undefined,
    detailRevision: 'detail-1',
    turnsRevision: 'turns-1',
    turnCount: 3,
    turns: undefined,
    subAgents: [],
  });
  const indexedTurns = ['First', 'Second', 'Third'].map((name, index) => ({
    id: `turn-${index + 1}`,
    status: 'completed' as const,
    phase: 'responding' as const,
    revision: 1,
    bodyRevision: `body-${index + 1}`,
    startedAt: `2026-08-05T00:0${index}:00.000Z`,
    updatedAt: `2026-08-05T00:0${index}:30.000Z`,
  }));
  const turnBodies = indexedTurns.map((turn, index) => ({
    ...turn,
    bodyRevision: undefined,
    userPrompt: `${['First', 'Second', 'Third'][index]} prompt`,
    lastMessage: `${['First', 'Second', 'Third'][index]} response`,
  }));
  mobileAiSessionStore.replaceSnapshot(controlPlaneId, {
    updatedAt: compact.updatedAt,
    instances: [{
      instanceId,
      streamId: 'stream-atomic-turn',
      revision: 1,
      aiSessions: { runningCount: 0, waitingCount: 0, staleCount: 0, updatedAt: compact.updatedAt, sessions: [compact] },
    }],
  });
  mobileAiSessionStore.setSessionDetail(controlPlaneId, instanceId, compact.detailRevision!, AiSessionDetailSchema.parse({
    id: compact.id,
    queue: compact.queue,
    subAgents: [],
  }));
  mobileAiSessionStore.setSessionTurnIndex(controlPlaneId, instanceId, compact.turnsRevision!, AiSessionTurnIndexSchema.parse({
    sessionId: compact.id,
    revision: compact.turnsRevision,
    turns: indexedTurns,
  }));
  mobileAiSessionStore.setSessionTurn(controlPlaneId, instanceId, compact.id, 'body-3', turnBodies[2]);

  let resolveFirst!: (value: unknown) => void;
  let resolveSecond!: (value: unknown) => void;
  const firstRead = new Promise((resolve) => { resolveFirst = resolve; });
  const secondRead = new Promise((resolve) => { resolveSecond = resolve; });
  const turnBody = jest.fn((_instanceId: string, _sessionId: string, turnId: string) => (
    turnId === 'turn-1' ? firstRead : secondRead
  ));
  const client = { aiSessions: { turnBody } } as unknown as ControlPlaneClient;
  function Harness() {
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, compact.id, rerender), []);
    const view = mobileAiSessionStore.sessionView(controlPlaneId, instanceId, compact.id);
    return <SessionWorkspace client={client} controlPlaneId={controlPlaneId} instanceId={instanceId} messages={[]} session={view.session} />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  screen.getByText('Third prompt');
  screen.getByText('3 / 3');
  await waitFor(() => expect(turnBody).toHaveBeenCalledWith(instanceId, compact.id, 'turn-2', undefined, undefined, true, true, false, true));
  await fireEvent.press(screen.getByRole('button', { name: 'Previous turn' }));
  await waitFor(() => expect(screen.getByTestId('session-turn-loading-indicator')).toBeTruthy());
  expect(screen.getByTestId('session-turn-loading-overlay')).toBeTruthy();
  expect(within(screen.getByTestId('session-turn-navigator')).queryByTestId('session-turn-loading-indicator')).toBeNull();
  screen.getByText('Third prompt');
  screen.getByText('3 / 3');

  await fireEvent.press(screen.getByRole('button', { name: 'Previous turn' }));
  await waitFor(() => expect(turnBody).toHaveBeenCalledWith(instanceId, compact.id, 'turn-1', undefined, undefined, true, true, false, true));
  await act(async () => {
    resolveSecond({ kind: 'updated', revision: 'body-2', body: { sessionId: compact.id, revision: 'body-2', turn: turnBodies[1] } });
    await secondRead;
  });
  screen.getByText('Third prompt');
  expect(screen.queryByText('Second prompt')).toBeNull();

  await act(async () => {
    resolveFirst({ kind: 'updated', revision: 'body-1', body: { sessionId: compact.id, revision: 'body-1', turn: turnBodies[0] } });
    await firstRead;
  });
  await waitFor(() => screen.getByText('First prompt'));
  screen.getByText('1 / 3');
  expect(turnBody.mock.calls.filter((call) => call[2] === 'turn-2')).toHaveLength(1);
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('compact workspace shows the latest running capsule above goal and queue controls while viewing an older Turn', async () => {
  const controlPlaneId = 'cp-latest-running-capsule';
  const instanceId = 'instance-latest-running-capsule';
  const completedTurn = {
    id: 'turn-1', status: 'completed' as const, phase: 'responding' as const,
    revision: 1,
    startedAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:00:30.000Z', completedAt: '2026-08-05T00:00:30.000Z',
  };
  const runningTurn = {
    id: 'turn-2', status: 'running' as const, phase: 'tool' as const,
    revision: 2,
    startedAt: '2026-08-05T00:01:00.000Z', updatedAt: '2026-08-05T00:02:00.000Z',
  };
  const compact = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-latest-running-capsule',
    status: 'running',
    phase: 'tool',
    currentTool: { name: 'shell', inputPreview: 'pnpm test' },
    turnCount: 2,
    detailRevision: 'detail-latest-running-capsule',
    turnsRevision: 'turns-latest-running-capsule',
    goal: { objective: 'Finish the blocked request', status: 'blocked', tokenBudget: null, tokensUsed: 47_661, timeUsedSeconds: 83 },
    subAgents: [],
  });
  mobileAiSessionStore.replaceSnapshot(controlPlaneId, {
    updatedAt: compact.updatedAt,
    instances: [{
      instanceId,
      streamId: 'stream-latest-running-capsule',
      revision: 1,
      aiSessions: { runningCount: 1, waitingCount: 0, staleCount: 0, updatedAt: compact.updatedAt, sessions: [compact] },
    }],
  });
  mobileAiSessionStore.setSessionDetail(controlPlaneId, instanceId, compact.detailRevision!, AiSessionDetailSchema.parse({
    id: compact.id,
    queue: compact.queue,
    subAgents: [],
  }));
  mobileAiSessionStore.setSessionTurnIndex(controlPlaneId, instanceId, compact.turnsRevision!, AiSessionTurnIndexSchema.parse({
    sessionId: compact.id,
    revision: compact.turnsRevision,
    turns: [
      { ...completedTurn, bodyRevision: 'body-1' },
      { ...runningTurn, bodyRevision: 'body-2' },
    ],
  }));
  mobileAiSessionStore.setSessionTurn(controlPlaneId, instanceId, compact.id, 'body-1', {
    ...completedTurn,
    userPrompt: 'First prompt',
    lastMessage: 'First response',
  });
  mobileAiSessionStore.setSessionTurn(controlPlaneId, instanceId, compact.id, 'body-2', {
    ...runningTurn,
    userPrompt: 'Second prompt',
    lastMessage: 'Second response',
  });
  function Harness() {
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, compact.id, rerender), []);
    const view = mobileAiSessionStore.sessionView(controlPlaneId, instanceId, compact.id);
    return <SessionWorkspace controlPlaneId={controlPlaneId} instanceId={instanceId} messages={[]} session={view.session} />;
  }

  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  screen.getByText('Second prompt');
  expect(screen.queryByTestId('session-latest-running-capsule')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Previous turn' }));
  await waitFor(() => screen.getByText('First prompt'));
  const capsule = screen.getByTestId('session-latest-running-capsule');
  expect(within(capsule).getByText('shell · pnpm test')).toBeTruthy();
  expect(within(capsule).getByTestId('session-status-spinner')).toBeTruthy();
  expect(StyleSheet.flatten(within(capsule).getByTestId('session-status-spinner').props.style)).toEqual(expect.objectContaining({ height: 12, width: 12 }));
  const goal = screen.getByTestId('session-goal');
  expect(StyleSheet.flatten(capsule.props.style).backgroundColor).toBe(mobileLightColors.surface);
  expect(StyleSheet.flatten(capsule.props.style).backgroundColor).toBe(StyleSheet.flatten(goal.props.style).backgroundColor);
  type TestNode = string | { children: TestNode[]; props: { testID?: string } };
  const collectTestIds = (node: TestNode): string[] => typeof node === 'string' ? [] : [
    ...(typeof node.props.testID === 'string' ? [node.props.testID] : []),
    ...node.children.flatMap(collectTestIds),
  ];
  const actionOrder = collectTestIds(screen.getByTestId('session-actions') as unknown as TestNode);
  expect(actionOrder.indexOf('session-latest-running-capsule')).toBeLessThan(actionOrder.indexOf('session-goal'));

  await fireEvent.press(capsule);
  await waitFor(() => screen.getByText('Second prompt'));
  expect(screen.queryByTestId('session-latest-running-capsule')).toBeNull();
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('compact workspace does not render the list summary before the initial Turn body is ready', async () => {
  const controlPlaneId = 'cp-initial-turn';
  const instanceId = 'instance-initial-turn';
  const compact = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-initial-turn',
    userPrompt: 'List summary prompt',
    lastMessage: 'List summary response',
    detailRevision: 'detail-1',
    turnsRevision: 'turns-1',
    latestTurnRef: { id: 'turn-initial', bodyRevision: 'body-initial' },
    turnCount: 1,
    turns: undefined,
    subAgents: [],
  });
  mobileAiSessionStore.replaceSnapshot(controlPlaneId, {
    updatedAt: compact.updatedAt,
    instances: [{
      instanceId,
      streamId: 'stream-initial-turn',
      revision: 1,
      aiSessions: { runningCount: 1, waitingCount: 0, staleCount: 0, updatedAt: compact.updatedAt, sessions: [compact] },
    }],
  });
  mobileAiSessionStore.setSessionDetail(controlPlaneId, instanceId, compact.detailRevision!, AiSessionDetailSchema.parse({
    id: compact.id,
    queue: compact.queue,
    subAgents: [],
  }));

  let resolveBody!: (value: unknown) => void;
  const bodyRead = new Promise((resolve) => { resolveBody = resolve; });
  const turnBody = jest.fn().mockReturnValue(bodyRead);
  const client = { aiSessions: { turnBody } } as unknown as ControlPlaneClient;
  function Harness() {
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, compact.id, rerender), []);
    const view = mobileAiSessionStore.sessionView(controlPlaneId, instanceId, compact.id);
    return <SessionWorkspace client={client} controlPlaneId={controlPlaneId} instanceId={instanceId} messages={[]} session={view.session} />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  expect(screen.queryByText('List summary prompt')).toBeNull();
  expect(screen.queryByText('List summary response')).toBeNull();
  expect(screen.queryByText('No messages yet.')).toBeNull();
  screen.getByTestId('session-turn-loading-indicator');

  await act(async () => mobileAiSessionStore.setSessionTurnIndex(controlPlaneId, instanceId, compact.turnsRevision!, AiSessionTurnIndexSchema.parse({
    sessionId: compact.id,
    revision: compact.turnsRevision,
    turns: [{
      id: 'turn-initial',
      status: 'running',
      phase: 'responding',
      revision: 1,
      bodyRevision: 'body-initial',
      startedAt: compact.startedAt,
      updatedAt: compact.updatedAt,
    }],
  })));
  await waitFor(() => expect(turnBody).toHaveBeenCalledWith(instanceId, compact.id, 'turn-initial', undefined, undefined, true, true, false, true));
  expect(screen.queryByText('List summary prompt')).toBeNull();

  await act(async () => {
    resolveBody({
      kind: 'updated',
      revision: 'body-initial',
      body: {
        sessionId: compact.id,
        revision: 'body-initial',
        turn: {
          id: 'turn-initial',
          status: 'running',
          phase: 'responding',
          revision: 1,
          userPrompt: 'Authoritative Turn prompt',
          lastMessage: 'Authoritative Turn response',
          startedAt: compact.startedAt,
          updatedAt: compact.updatedAt,
        },
      },
    });
    await bodyRead;
  });
  await waitFor(() => screen.getByText('Authoritative Turn prompt'));
  screen.getByText('Authoritative Turn response');
  expect(screen.queryByText('List summary response')).toBeNull();
  expect(screen.queryByTestId('session-turn-loading-indicator')).toBeNull();
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test.each(['idle', 'failed'] as const)('terminal %s session folds trailing tools into process history', async (status) => {
  const running = ControlPlaneAiSessionSummarySchema.parse({
    ...session, subAgents: [],
    turns: [{ ...session.turns![0], lastMessage: 'Final answer' }],
  });
  const timelines = {
    'turn-1': {
      status: 'ready' as const,
      items: [
        { id: 'draft', turnId: 'turn-1', type: 'ai-message' as const, text: 'Interim answer' },
        { id: 'tail', turnId: 'turn-1', type: 'activity' as const, activityKind: 'commandExecution', title: 'Command', status: 'completed' as const, input: 'tail-command' },
      ],
    },
  };
  const terminal = ControlPlaneAiSessionSummarySchema.parse({
    ...running, status, error: status === 'failed' ? 'Provider failed' : undefined,
    turns: [{ ...running.turns![0], status: status === 'idle' ? 'completed' : 'failed' }],
  });
  const projected = detailItems(terminal, [], 0, undefined, timelines);
  expect(projected.map((item) => item.role)).toEqual(['user', 'history', 'assistant', ...(status === 'failed' ? ['error'] : [])]);
  expect(projected[1].history?.flatMap((item) => item.activities ?? []).map((item) => item.id)).toEqual(['tail']);
  const screen = await render(<SessionDetail messages={[]} session={running} timelineEnabled timelines={timelines} />);
  expect(screen.getByRole('button', { name: 'shell · pnpm test' })).toBeTruthy();
  await screen.rerender(<SessionDetail messages={[]} session={terminal} timelineEnabled timelines={timelines} />);
  expect(screen.queryByText('shell · pnpm test')).toBeNull();
  expect(screen.queryByText('1 activities')).toBeNull();
  screen.getByText('Final answer');
  await fireEvent.press(screen.getByRole('button', { name: 'Process details' }));
  await waitFor(() => screen.getByText('· tail-command'));
});

test('inactive turns retain tools in history before a final timeline message arrives', () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session, status: 'idle', subAgents: [],
    turns: [{ ...session.turns![0], status: 'completed' }],
  });
  const timelines = {
    'turn-1': {
      status: 'ready' as const,
      items: [{ id: 'tail', turnId: 'turn-1', type: 'activity' as const, activityKind: 'commandExecution', title: 'Command', status: 'completed' as const }],
    },
  };
  const projected = detailItems(completed, [], 0, undefined, timelines);
  expect(projected.map((item) => item.role)).toEqual(['user', 'history']);
  expect(projected[1].history?.[0].activities?.[0].id).toBe('tail');
  const nextTurn = { ...session.turns![0], id: 'turn-2' };
  const nextRunning = { ...session, turns: [...completed.turns!, nextTurn] };
  const conversation = conversationDetailItems(nextRunning, [], undefined, timelines);
  expect(conversation.filter((item) => item.role === 'activity')).toEqual([]);
  expect(conversation.filter((item) => item.role === 'current').map((item) => item.turn?.id)).toEqual(['turn-2']);
});

test('activity group disclosure identity survives replacing the first activity', () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session, status: 'idle', currentTool: undefined, subAgents: [],
    turns: [{ ...session.turns![0], status: 'completed', lastMessage: 'Done' }],
  });
  const group = (firstId: string) => detailItems(completed, [], 0, undefined, {
    'turn-1': {
      status: 'ready',
      items: [
        { id: firstId, turnId: 'turn-1', type: 'activity', activityKind: 'reasoning', title: 'First', status: 'completed' },
        { id: 'reasoning-second', turnId: 'turn-1', type: 'activity', activityKind: 'reasoning', title: 'Second', status: 'completed' },
        { id: 'answer', turnId: 'turn-1', type: 'ai-message', text: 'Done' },
      ],
    },
  }).find((item) => item.role === 'history')?.history?.find((item) => item.role === 'activity');

  expect(group('reasoning-first')?.disclosureKey).toBe('turn-1:activities:start');
  expect(group('reasoning-replacement')?.disclosureKey).toBe('turn-1:activities:start');
});

test('timeline detail follows the Web three-part layout around the final AI response', async () => {
  const timelineSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    subAgents: [],
    status: 'running',
    turns: [{ ...session.turns![0], lastMessage: 'Final answer' }],
  });
  const timelines = {
    'turn-1': {
      status: 'ready' as const,
      items: [
        { id: 'user-1', turnId: 'turn-1', type: 'user-message' as const, text: 'Please **test** this' },
        { id: 'command-old', turnId: 'turn-1', type: 'activity' as const, activityKind: 'commandExecution', title: 'Command', status: 'completed' as const, input: 'pnpm lint' },
        { id: 'draft', turnId: 'turn-1', type: 'ai-message' as const, text: 'Interim answer' },
        { id: 'file-old', turnId: 'turn-1', type: 'activity' as const, activityKind: 'fileChange', title: 'Edited files', paths: ['/workspace/src/app.ts'] },
        { id: 'final', turnId: 'turn-1', type: 'ai-message' as const, text: 'Final answer' },
        { id: 'command-live', turnId: 'turn-1', type: 'activity' as const, activityKind: 'commandExecution', title: 'Command', status: 'running' as const, input: 'pnpm test' },
      ],
    },
  };
  const projected = detailItems(timelineSession, [], 0, undefined, timelines);
  expect(projected.map((item) => item.role)).toEqual(['user', 'history', 'assistant', 'current']);
  expect(projected[0].actions).toEqual({ timestamp: timelineSession.turns![0].startedAt });
  expect(projected[1].history?.map((item) => item.role)).toEqual(['activity', 'assistant', 'activity']);
  expect(projected[3].history?.map((item) => item.role)).toEqual(['activity']);
  const projectedWithoutCurrentItems = detailItems(timelineSession, [], 0, undefined, {
    'turn-1': { status: 'ready', items: timelines['turn-1'].items.slice(0, -1) },
  });
  expect(projectedWithoutCurrentItems.at(-1)).toEqual(expect.objectContaining({ role: 'current', history: [], interactive: true }));

  const screen = await render(<SessionDetail messages={[]} session={timelineSession} timelineEnabled timelines={timelines} />);
  screen.getByText(/^Processed in /);
  screen.getByText('Final answer');
  await fireEvent.press(screen.getByRole('button', { name: 'Thinking…' }));
  await waitFor(() => screen.getByText('Running command'));
  expect(StyleSheet.flatten(screen.getByTestId('session-current-activity-items').props.style).gap).toBe(7);
  expect(screen.queryByText('1 activities')).toBeNull();
  screen.getByText('· pnpm test');
  expect(screen.queryByText('Interim answer')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Process details' }));
  await waitFor(() => screen.getByText('Interim answer'));
  const historyItemsStyle = StyleSheet.flatten(screen.getByTestId('session-timeline-history-items').props.style);
  expect(historyItemsStyle).toEqual(expect.objectContaining({
    borderLeftWidth: StyleSheet.hairlineWidth,
    gap: 14,
    marginLeft: 8,
    paddingLeft: 14,
  }));
  await screen.unmount();
});

test.each(['conversation', 'turn'])('%s archives the previous reply and clears its loaded tool window on the first delta', (mode) => {
  const turn = { ...session.turns![0], providerTurnId: 'provider', lastMessageItemId: 'msg-1', lastMessage: 'Previous' };
  const active = { ...session, turns: [turn], currentTool: undefined, phase: 'responding' as const };
  const command: AiSessionTimelineActivity = { id: 'cmd-1', turnId: 'provider', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'completed' };
  const timelines = { [turn.id]: { status: 'ready' as const, items: [
    { type: 'ai-message' as const, id: 'msg-1', turnId: 'provider', text: 'Previous' }, command,
  ] } };
  const project = (itemId: string, boundaryItemId: string, tool: AiSessionTimelineActivity) => {
    const messages = [{ instanceId: 'instance-1', sessionId: active.id, turnId: 'provider', itemId, receivedText: 'N', status: 'streaming' as const, updatedAt: session.updatedAt }];
    const windows = { [turn.id]: { status: 'ready' as const, boundaryItemId, items: [tool], total: 1, truncated: false } };
    return mode === 'conversation'
      ? conversationDetailItems(active, messages, undefined, timelines, true, true, windows)
      : detailItems(active, messages, 0, undefined, timelines, true, true, windows);
  };
  expect(project('msg-1', 'msg-1', command).at(-1)?.history?.[0].activities).toEqual([command]);
  const rows = project('msg-2', 'msg-1', command);
  expect(rows.map((row) => row.role)).toEqual(['user', 'history', 'assistant', 'current']);
  expect(rows[1].history?.map((item) => item.messageId ?? item.activities?.[0].id)).toEqual(['msg-1', 'cmd-1']);
  expect(rows[2]).toMatchObject({ messageId: 'msg-2', text: 'N' });
  expect(rows[3].history).toEqual([]);
  const next = { ...command, id: 'cmd-2' };
  expect(project('msg-2', 'msg-2', next).at(-1)?.history?.[0].activities).toEqual([next]);
});

test('current tool activity waits for its loaded window before expanding', async () => {
  const load = jest.fn();
  const timelines = { 'turn-1': { status: 'ready' as const, items: [] } };
  const screen = await render(<SessionDetail
    messages={[]}
    onLoadToolActivity={load}
    session={session}
    timelineEnabled
    timelines={timelines}
  />);
  const trigger = screen.getByRole('button', { name: 'shell · pnpm test' });

  await fireEvent.press(trigger);
  expect(load).toHaveBeenCalledWith(expect.objectContaining({ id: 'turn-1' }));
  expect(trigger.props.accessibilityState).toEqual(expect.objectContaining({ busy: true, expanded: true }));
  screen.getByTestId('session-current-activity-loading-content');

  await screen.rerender(<SessionDetail
    messages={[]}
    onLoadToolActivity={load}
    session={session}
    timelineEnabled
    timelines={timelines}
    toolActivityWindows={{ 'turn-1': { status: 'loading', items: [], total: 0, truncated: false } }}
  />);
  expect(screen.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ busy: true, expanded: true }));
  screen.getByTestId('session-current-activity-loading-content');

  await screen.rerender(<SessionDetail
    messages={[]}
    onLoadToolActivity={load}
    session={session}
    timelineEnabled
    timelines={timelines}
    toolActivityWindows={{ 'turn-1': {
      status: 'ready',
      items: [{ id: 'window-command', turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', input: 'pnpm test' }],
      total: 1,
      truncated: false,
    } }}
  />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ busy: false, expanded: true })));
  screen.getByTestId('session-current-activity-items');
  screen.getByText('Running command');
  expect(screen.queryByTestId('session-current-activity-loading-content')).toBeNull();

  await screen.rerender(<SessionDetail
    messages={[]}
    onLoadToolActivity={load}
    session={session}
    timelineEnabled
    timelines={timelines}
    toolActivityWindows={{ 'turn-1': { status: 'loading', items: [], total: 0, truncated: false } }}
  />);
  expect(screen.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ busy: true, expanded: true }));
  screen.getByTestId('session-current-activity-loading-content');
  expect(load).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('current tool activity without the capability opens live content without waiting', async () => {
  const load = jest.fn();
  const screen = await render(<SessionDetail
    messages={[]}
    onLoadToolActivity={load}
    session={session}
    timelineEnabled
    timelines={{ 'turn-1': { status: 'ready', items: [] } }}
    toolActivityEnabled={false}
  />);
  await fireEvent.press(screen.getByRole('button', { name: 'shell · pnpm test' }));
  expect(load).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ busy: false, expanded: true }));
  screen.getByTestId('session-current-activity-items');
  await screen.unmount();
});

test('current tool activity aligns its disclosure and remembers the parent state', async () => {
  const windows = { 'turn-1': {
    status: 'ready' as const,
    items: [{ id: 'window-command', turnId: 'turn-1', type: 'activity' as const, activityKind: 'commandExecution', title: 'Command', status: 'running' as const, input: 'pnpm test' }],
    total: 1,
    truncated: false,
  } };
  const first = await render(<SessionDetail messages={[]} session={session} timelineEnabled timelines={{ 'turn-1': { status: 'ready', items: [] } }} toolActivityWindows={windows} />);
  const firstTrigger = first.getByRole('button', { name: 'shell · pnpm test' });
  expect(firstTrigger.props.accessibilityState).toEqual(expect.objectContaining({ expanded: false }));
  await fireEvent.press(firstTrigger);
  await waitFor(() => expect(first.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ expanded: true })));
  first.getByTestId('session-current-activity-icon');
  expect(StyleSheet.flatten(first.getByTestId('session-current-activity-disclosure-content').props.style).paddingTop).toBe(7);
  expect(StyleSheet.flatten(first.getByTestId('session-current-activity-items').props.style).marginLeft).toBeUndefined();
  await first.unmount();

  const restored = await render(<SessionDetail messages={[]} session={session} timelineEnabled timelines={{ 'turn-1': { status: 'ready', items: [] } }} toolActivityWindows={windows} />);
  expect(restored.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ expanded: true }));
  await fireEvent.press(restored.getByRole('button', { name: 'shell · pnpm test' }));
  await waitFor(() => expect(restored.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ expanded: false })));
  await restored.unmount();

  const collapsed = await render(<SessionDetail messages={[]} session={session} timelineEnabled timelines={{ 'turn-1': { status: 'ready', items: [] } }} toolActivityWindows={windows} />);
  expect(collapsed.getByRole('button', { name: 'shell · pnpm test' }).props.accessibilityState).toEqual(expect.objectContaining({ expanded: false }));
  await collapsed.unmount();
});

test('completed timeline exposes loading, failure retry, and empty history states', async () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    status: 'idle',
    currentTool: undefined,
    subAgents: [],
    turns: [{ ...session.turns![0], status: 'completed', completedAt: '2026-08-05T00:01:00.000Z', lastMessage: 'Done' }],
  });
  const retry = jest.fn();
  expect(detailItems(completed, [], 0, undefined, { 'turn-1': { status: 'loading', items: [] } }, true)).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'history', historyStatus: 'loading' }),
  ]));
  expect(detailItems(completed, [], 0, undefined, { 'turn-1': { status: 'ready', items: [] } }, true)).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'history', historyStatus: 'ready' }),
  ]));
  const loading = await render(<SessionDetail messages={[]} session={completed} timelineEnabled timelines={{ 'turn-1': { status: 'loading', items: [] } }} />);
  expect(loading.getByTestId('session-timeline-loading-indicator').props.animating).toBe(true);
  loading.getByText('Processed in 1m 0s · Loading full activity…');
  await loading.rerender(<SessionDetail messages={[]} session={completed} timelineEnabled timelines={{
    'turn-1': {
      status: 'ready',
      items: [
        { id: 'activity', turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'completed' },
        { id: 'answer', turnId: 'turn-1', type: 'ai-message', text: 'Done' },
      ],
    },
  }} />);
  loading.getByText('Processed in 1m 0s');
  expect(loading.queryByText('-')).toBeNull();
  await loading.unmount();
  const failed = await render(<SessionDetail messages={[]} onRetryTimeline={retry} session={completed} timelineEnabled timelines={{ 'turn-1': { status: 'error', items: [], error: 'offline' } }} />);
  expect(StyleSheet.flatten(failed.getByTestId('session-message-actions-user').props.style).justifyContent).toBe('flex-end');
  expect(StyleSheet.flatten(failed.getByTestId('session-message-actions-assistant').props.style).justifyContent).toBe('flex-start');
  const retryButton = failed.getByRole('button', { name: /Failed to load full activity/ });
  await fireEvent.press(retryButton);
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({ id: 'turn-1' }));
  await failed.unmount();

  const load = jest.fn();
  const idle = await render(<SessionDetail
    messages={[]}
    onLoadTimeline={load}
    session={completed}
    timelineEnabled
    timelines={{ 'turn-1': { status: 'idle', items: [{ id: 'answer', turnId: 'turn-1', type: 'ai-message', text: 'Done' }] } }}
  />);
  await fireEvent.press(idle.getByRole('button', { name: 'Process details' }));
  expect(load).toHaveBeenCalledWith(expect.objectContaining({ id: 'turn-1' }));
  await idle.unmount();
});

test('conversation mode loads a Turn timeline only after its history opens', async () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    status: 'idle',
    currentTool: undefined,
    subAgents: [],
    turns: [{ ...session.turns![0], status: 'completed', lastMessage: 'Done' }],
  });
  const load = jest.fn();
  const screen = await render(<SessionDetail messages={[]} mode="conversation" onLoadTimeline={load} session={completed} timelineEnabled timelines={{ 'turn-1': { status: 'idle', items: [] } }} />);
  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });

  expect(load).not.toHaveBeenCalled();
  const loadButton = screen.getByTestId('session-timeline-load-button');
  await fireEvent(loadButton, 'click');
  expect(load).toHaveBeenCalledWith(expect.objectContaining({ id: 'turn-1' }));
  await screen.unmount();
});

test('workspace loads a Turn timeline on demand and retries a failed request', async () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-load',
    status: 'idle',
    currentTool: undefined,
    subAgents: [],
    turnsRevision: 'turns-timeline-load',
    turns: [{ ...session.turns![0], id: 'turn-timeline-load', status: 'completed', lastMessage: 'Done' }],
  });
  const turnTimeline = jest.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      kind: 'updated',
      revision: 'timeline-r1',
      timeline: {
        sessionId: completed.id,
        turnId: 'turn-timeline-load',
        items: [{ id: 'answer', turnId: 'turn-timeline-load', type: 'ai-message', text: 'Done' }],
        generatedAt: session.updatedAt,
      },
  });
  mobileAiSessionStore.setSessionTurnIndex('cp-timeline-load', 'instance-timeline-load', completed.turnsRevision!, AiSessionTurnIndexSchema.parse({
    sessionId: completed.id,
    revision: completed.turnsRevision,
    turns: [{
      id: completed.turns![0].id,
      providerTurnId: completed.turns![0].providerTurnId,
      status: completed.turns![0].status,
      phase: completed.turns![0].phase,
      revision: completed.turns![0].revision,
      bodyRevision: 'body-timeline-load',
      startedAt: completed.turns![0].startedAt,
      updatedAt: completed.turns![0].updatedAt,
      completedAt: completed.turns![0].completedAt,
    }],
  }));
  mobileAiSessionStore.setSessionTurn('cp-timeline-load', 'instance-timeline-load', completed.id, 'body-timeline-load', completed.turns![0]);
  const client = { aiSessions: { turnTimeline } } as unknown as ControlPlaneClient;
  function Harness() {
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    useEffect(() => mobileAiSessionStore.subscribeSession('cp-timeline-load', 'instance-timeline-load', completed.id, rerender), []);
    return <SessionWorkspace
      client={client}
      controlPlaneId="cp-timeline-load"
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: [], toolActivityAgents: [] } }}
      instanceId="instance-timeline-load"
      messages={[]}
      session={completed}
      timelines={{
        'turn-timeline-load': mobileAiSessionStore.timelineTurnState('cp-timeline-load', 'instance-timeline-load', completed.id, completed.turns![0]),
      }}
    />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  expect(screen.getByTestId('session-timeline-load-button')).toBeTruthy();
  expect(turnTimeline).not.toHaveBeenCalled();
  expect(mobileAiSessionStore.timelineTurnState('cp-timeline-load', 'instance-timeline-load', completed.id, completed.turns![0]).status).toBe('idle');
  await fireEvent.press(screen.getByRole('button', { name: 'Process details' }));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState('cp-timeline-load', 'instance-timeline-load', completed.id, completed.turns![0]).status).toBe('error'));
  expect(screen.getByText(/Failed to load full activity/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: /Failed to load full activity/ }));
  await waitFor(() => expect(turnTimeline).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState('cp-timeline-load', 'instance-timeline-load', completed.id, completed.turns![0]).status).toBe('ready'));
  await screen.unmount();
  mobileAiSessionStore.clearProfile('cp-timeline-load');
});

test('workspace replaces an unavailable initial timeline with a retryable error', async () => {
  const unavailable = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-initial-load-failure',
    subAgents: [],
    status: 'idle',
    turns: [],
    turnCount: 3,
    turnsRevision: 'turns-initial-load-failure',
  });
  const retry = jest.fn();
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <SessionWorkspace
      controlPlaneId="cp-initial-load-failure"
      instanceId="instance-initial-load-failure"
      loadError="Reverse tunnel is offline."
      messages={[]}
      onRetryLoad={retry}
      session={unavailable}
    />
  </SafeAreaProvider>);

  expect(screen.queryByTestId('session-turn-loading-overlay')).toBeNull();
  expect(screen.getByTestId('session-content-load-error')).toBeTruthy();
  screen.getByText('Reverse tunnel is offline.');
  await fireEvent.press(screen.getByRole('button', { name: /Reverse tunnel is offline/ }));
  expect(retry).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test('workspace keeps an in-flight timeline request authoritative across Turn lifecycle updates', async () => {
  const controlPlaneId = 'cp-timeline-lifecycle';
  const instanceId = 'instance-timeline-lifecycle';
  const running = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-lifecycle',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-timeline-lifecycle', status: 'running', lastMessage: 'Done' }],
  });
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...running,
    status: 'idle',
    turns: [{ ...running.turns![0], status: 'completed', completedAt: '2026-08-05T00:01:00.000Z' }],
  });
  let resolveTimeline!: (value: unknown) => void;
  const timelineRead = new Promise((resolve) => { resolveTimeline = resolve; });
  const turnTimeline = jest.fn().mockReturnValue(timelineRead);
  const client = { aiSessions: { turnTimeline } } as unknown as ControlPlaneClient;
  let completeTurn!: () => void;
  function Harness() {
    const [current, complete] = useReducer(() => completed, running);
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    completeTurn = complete;
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, running.id, rerender), []);
    const turn = current.turns![0];
    return <SessionWorkspace
      client={client}
      controlPlaneId={controlPlaneId}
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: [], toolActivityAgents: [] } }}
      instanceId={instanceId}
      messages={[]}
      session={current}
      timelines={{ [turn.id]: mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn) }}
    />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  expect(turnTimeline).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Process details' }));
  await waitFor(() => expect(turnTimeline).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, running.id, running.turns![0]).status).toBe('loading'));
  await act(async () => completeTurn());
  await act(async () => {
    resolveTimeline({
      kind: 'updated',
      revision: 'timeline-lifecycle-r1',
      timeline: {
        sessionId: running.id,
        turnId: running.turns![0].id,
        items: [{ id: 'answer', turnId: running.turns![0].id, type: 'ai-message', text: 'Done' }],
        generatedAt: completed.updatedAt,
      },
    });
    await timelineRead;
  });
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, completed.id, completed.turns![0]).status).toBe('ready'));
  expect(turnTimeline).toHaveBeenCalledTimes(1);
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('live-only capability renders cached live activity without inventing a history load', async () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    status: 'idle',
    currentTool: undefined,
    subAgents: [],
    turns: [{ ...session.turns![0], status: 'completed', lastMessage: 'Done' }],
  });
  const screen = await render(<SessionDetail
    messages={[]}
    session={completed}
    timelineEnabled
    timelineHistoryEnabled={false}
    timelines={{ 'turn-1': { status: 'idle', items: [] } }}
  />);

  expect(screen.queryByText(/Loading full activity/)).toBeNull();
  expect(screen.getByText('-')).toBeTruthy();
  expect(screen.getByText('Done')).toBeTruthy();
  await screen.unmount();
});

test('session-read capability loads a recovery snapshot while live items remain enabled', async () => {
  const running = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-session-read',
    subAgents: [],
    turns: [
      { ...session.turns![0], id: 'turn-old', providerTurnId: 'provider-turn-old', status: 'completed', lastMessage: 'Old answer' },
      { ...session.turns![0], id: 'turn-live', providerTurnId: 'provider-turn-live', status: 'running', lastMessage: undefined },
    ],
  });
  const timeline = jest.fn().mockResolvedValue({
    kind: 'updated',
    revision: 'timeline-session-read-r1',
    timeline: {
      sessionId: running.id,
      items: [{ id: 'old-answer', turnId: 'provider-turn-old', type: 'ai-message', text: 'Old answer' }],
      generatedAt: session.updatedAt,
    },
  });
  const client = { aiSessions: { timeline } } as unknown as ControlPlaneClient;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <SessionWorkspace
      client={client}
      controlPlaneId="cp-session-read-live"
      detailMode="conversation"
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: ['codex'], turnReadAgents: [], liveItemAgents: ['codex'], toolActivityAgents: [] } }}
      instanceId="instance-session-read-live"
      messages={[]}
      session={running}
    />
  </SafeAreaProvider>);

  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  expect(timeline).not.toHaveBeenCalled();
  await fireEvent(screen.getByTestId('session-timeline-load-button'), 'click');
  await waitFor(() => expect(timeline).toHaveBeenCalledWith('instance-session-read-live', running.id));
  await screen.unmount();
  mobileAiSessionStore.clearProfile('cp-session-read-live');
});

test('workspace keeps the latest queued turn timeline unloaded until history opens', async () => {
  const queued = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-queued',
    turns: [{ ...session.turns![0], id: 'turn-timeline-queued', status: 'queued' }],
  });
  const turnTimeline = jest.fn().mockResolvedValue({
    kind: 'updated',
    revision: 'timeline-queued-r1',
    timeline: {
      sessionId: queued.id,
      turnId: 'turn-timeline-queued',
      items: [{ id: 'queued-user', turnId: 'turn-timeline-queued', type: 'user-message', text: 'Queued prompt' }],
      generatedAt: session.updatedAt,
    },
  });
  const client = { aiSessions: { turnTimeline } } as unknown as ControlPlaneClient;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <SessionWorkspace
      client={client}
      controlPlaneId="cp-timeline-queued"
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: ['codex'], toolActivityAgents: [] } }}
      instanceId="instance-timeline-queued"
      messages={[]}
      session={queued}
    />
  </SafeAreaProvider>);

  expect(turnTimeline).not.toHaveBeenCalled();
  expect(mobileAiSessionStore.timelineTurnState('cp-timeline-queued', 'instance-timeline-queued', queued.id, queued.turns![0]).status).toBe('idle');
  await fireEvent.press(screen.getByRole('button', { name: 'Process details' }));
  await waitFor(() => expect(turnTimeline).toHaveBeenCalledWith('instance-timeline-queued', queued.id, 'turn-timeline-queued'));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState('cp-timeline-queued', 'instance-timeline-queued', queued.id, queued.turns![0]).status).toBe('ready'));
  await screen.unmount();
  mobileAiSessionStore.clearProfile('cp-timeline-queued');
});

test('switching sessions and returning conditionally refreshes the cached timeline', async () => {
  const controlPlaneId = 'cp-timeline-switch';
  const instanceId = 'instance-timeline-switch';
  const sessionA = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-switch-a',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-timeline-switch-a', status: 'completed' }],
  });
  const sessionB = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-switch-b',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-timeline-switch-b', status: 'completed' }],
  });
  const calls = new Map<string, number>();
  const turnTimeline = jest.fn(async (_instanceId: string, sessionId: string, turnId: string, revision?: string) => {
    const count = (calls.get(sessionId) || 0) + 1;
    calls.set(sessionId, count);
    const itemId = sessionId === sessionA.id && revision === 'timeline-a-r1' ? 'message-during-b' : `message-${count}`;
    return {
      kind: 'updated' as const,
      revision: sessionId === sessionA.id ? `timeline-a-r${count}` : `timeline-b-r${count}`,
      timeline: {
        sessionId,
        turnId,
        items: [{ id: itemId, turnId, type: 'ai-message' as const, text: itemId }],
        generatedAt: session.updatedAt,
      },
    };
  });
  const client = { aiSessions: { turnTimeline } } as unknown as ControlPlaneClient;
  let selectSession!: (next: typeof sessionA) => void;
  function Harness() {
    const [current, select] = useReducer((_previous: typeof sessionA, next: typeof sessionA) => next, sessionA);
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    selectSession = select;
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, current.id, rerender), [current.id]);
    const turn = current.turns![0];
    return <SessionWorkspace
      client={client}
      controlPlaneId={controlPlaneId}
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: [], toolActivityAgents: [] } }}
      instanceId={instanceId}
      messages={[]}
      session={current}
      timelines={{ [turn.id]: mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn) }}
    />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  expect(turnTimeline).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Process details' }));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]).status).toBe('ready'));
  await act(async () => selectSession(sessionB));
  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await fireEvent(screen.getByTestId('session-timeline-load-button'), 'click');
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionB.id, sessionB.turns![0]).status).toBe('ready'));
  await act(async () => selectSession(sessionA));
  await waitFor(() => expect(turnTimeline.mock.calls.filter((call) => call[1] === sessionA.id)).toHaveLength(2));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]).items.map((item) => item.id)).toContain('message-during-b'));

  const sessionACalls = turnTimeline.mock.calls.filter((call) => call[1] === sessionA.id);
  expect(sessionACalls[0]).toHaveLength(3);
  expect(sessionACalls[1]).toEqual([
    instanceId,
    sessionA.id,
    sessionA.turns![0].id,
    'timeline-a-r1',
  ]);
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('returning to a mobile session applies only changed Timeline items from HTTP sync', async () => {
  const controlPlaneId = 'cp-timeline-sync-switch';
  const instanceId = 'instance-timeline-sync-switch';
  const sessionA = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-sync-a',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-timeline-sync-a', providerTurnId: 'provider-turn-timeline-sync-a', status: 'completed' }],
  });
  const sessionB = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-sync-b',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-timeline-sync-b', providerTurnId: 'provider-turn-timeline-sync-b', status: 'completed' }],
  });
  const syncTurnTimeline = jest.fn(async (_instanceId: string, sessionId: string, _turnId: string, knownItems: Array<{ id: string; revision: string }>) => {
    if (sessionId === sessionB.id) {
      return {
        kind: 'snapshot' as const,
        revision: 'timeline-sync-b-r1',
        items: [{
          revision: 'timeline-sync-b-item-1',
          item: { id: 'message-b1', turnId: 'provider-turn-timeline-sync-b', type: 'ai-message' as const, text: 'Session B' },
        }],
      };
    }
    if (!knownItems.length) {
      return {
        kind: 'snapshot' as const,
        revision: 'timeline-sync-a-r1',
        items: [{
          revision: 'timeline-sync-a-item-1',
          item: { id: 'message-a1', turnId: 'provider-turn-timeline-sync-a', type: 'ai-message' as const, text: 'Before switching' },
        }],
      };
    }
    return {
      kind: 'delta' as const,
      revision: 'timeline-sync-a-r2',
      upserted: [{
        revision: 'timeline-sync-a-item-2',
        item: { id: 'message-a2', turnId: 'provider-turn-timeline-sync-a', type: 'ai-message' as const, text: 'During session B' },
      }],
      removed: [],
    };
  });
  const client = { aiSessions: { syncTurnTimeline } } as unknown as ControlPlaneClient;
  let selectSession!: (next: typeof sessionA) => void;
  function Harness() {
    const [current, select] = useReducer((_previous: typeof sessionA, next: typeof sessionA) => next, sessionA);
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    selectSession = select;
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, current.id, rerender), [current.id]);
    const turn = current.turns![0];
    return <SessionWorkspace
      client={client}
      controlPlaneId={controlPlaneId}
      detailMode="conversation"
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: [], toolActivityAgents: [] } }}
      instanceId={instanceId}
      messages={[]}
      session={current}
      timelines={{ [turn.id]: mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn) }}
    />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  expect(syncTurnTimeline).not.toHaveBeenCalled();
  await fireEvent(screen.getByTestId('session-timeline-load-button'), 'click');
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]).status).toBe('ready'));
  const untouchedItem = mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]).items[0];
  await act(async () => selectSession(sessionB));
  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await fireEvent(screen.getByTestId('session-timeline-load-button'), 'click');
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionB.id, sessionB.turns![0]).status).toBe('ready'));
  await act(async () => selectSession(sessionA));
  await waitFor(() => expect(syncTurnTimeline.mock.calls.filter((call) => call[1] === sessionA.id)).toHaveLength(2));

  const sessionACalls = syncTurnTimeline.mock.calls.filter((call) => call[1] === sessionA.id);
  expect(sessionACalls[1]).toEqual([
    instanceId,
    sessionA.id,
    sessionA.turns![0].id,
    [{ id: 'message-a1', revision: 'timeline-sync-a-item-1' }],
  ]);
  const refreshed = mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]);
  expect(refreshed.items.map((item) => item.id)).toEqual(['message-a1', 'message-a2']);
  expect(refreshed.items[0]).toBe(untouchedItem);
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('refocusing and reconnecting refresh an already cached timeline without expanding it again', async () => {
  const controlPlaneId = 'cp-timeline-auto-recovery';
  const instanceId = 'instance-timeline-auto-recovery';
  const current = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-timeline-auto-recovery',
    status: 'idle',
    turns: [{
      ...session.turns![0],
      id: 'turn-timeline-auto-recovery',
      providerTurnId: 'provider-turn-timeline-auto-recovery',
      status: 'completed',
    }],
  });
  const turn = current.turns![0];
  mobileAiSessionStore.resolveTurnTimeline(controlPlaneId, instanceId, current.id, turn, [
    { id: 'message-before', turnId: turn.providerTurnId!, type: 'ai-message', text: 'Before leaving' },
  ], 'timeline-auto-r1');
  const syncTurnTimeline = jest.fn(async (
    _instanceId: string,
    _sessionId: string,
    _turnId: string,
    _knownItems: Array<{ id: string; revision: string }>,
  ) => ({
    kind: 'delta' as const,
    revision: 'timeline-auto-r2',
    upserted: [{
      revision: 'timeline-auto-item-2',
      item: { id: 'message-after', turnId: turn.providerTurnId!, type: 'ai-message' as const, text: 'While away' },
    }],
    removed: [],
    order: ['message-before', 'message-after'],
  }));
  const client = { aiSessions: { syncTurnTimeline } } as unknown as ControlPlaneClient;
  let toggleFocus!: () => void;
  function Harness() {
    const [focused, toggle] = useReducer((value: boolean) => !value, false);
    toggleFocus = toggle;
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, current.id, rerender), []);
    const currentTurn = current.turns![0];
    return <SessionWorkspace
      client={client}
      controlPlaneId={controlPlaneId}
      detailMode="turn"
      focused={focused}
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: [], toolActivityAgents: [] } }}
      instanceId={instanceId}
      messages={[]}
      session={current}
      timelines={{ [currentTurn.id]: mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, currentTurn) }}
    />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  expect(syncTurnTimeline).not.toHaveBeenCalled();
  await act(async () => toggleFocus());
  await waitFor(() => expect(syncTurnTimeline).toHaveBeenCalledTimes(1));
  expect(syncTurnTimeline).toHaveBeenCalledWith(instanceId, current.id, turn.id, []);
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn).items.map((item) => item.id)).toEqual([
    'message-before',
    'message-after',
  ]));
  await act(async () => toggleFocus());
  expect(syncTurnTimeline).toHaveBeenCalledTimes(1);
  await act(async () => toggleFocus());
  await waitFor(() => expect(syncTurnTimeline).toHaveBeenCalledTimes(2));
  expect(syncTurnTimeline.mock.calls[1]).toEqual([
    instanceId,
    current.id,
    turn.id,
    [{ id: 'message-after', revision: 'timeline-auto-item-2' }],
  ]);
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn).status).toBe('ready'));
  await act(async () => mobileAiSessionStore.recoverTimelines(controlPlaneId));
  await waitFor(() => expect(syncTurnTimeline).toHaveBeenCalledTimes(3));
  expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn).status).toBe('ready');
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('session-read timelines recover content accumulated while another session was open', async () => {
  const controlPlaneId = 'cp-session-read-switch';
  const instanceId = 'instance-session-read-switch';
  const sessionA = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-read-switch-a',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-session-read-switch-a', status: 'completed' }],
  });
  const sessionB = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-read-switch-b',
    subAgents: [],
    turns: [{ ...session.turns![0], id: 'turn-session-read-switch-b', status: 'completed' }],
  });
  const calls = new Map<string, number>();
  const timeline = jest.fn(async (_instanceId: string, sessionId: string, revision?: string) => {
    const count = (calls.get(sessionId) || 0) + 1;
    calls.set(sessionId, count);
    const changed = sessionId === sessionA.id && revision === 'session-read-a-r1';
    const turnId = sessionId === sessionA.id ? 'turn-session-read-switch-a' : 'turn-session-read-switch-b';
    return {
      kind: 'updated' as const,
      revision: sessionId === sessionA.id
        ? `session-read-a-r${changed ? 2 : 1}`
        : `session-read-b-r${count}`,
      timeline: {
        sessionId,
        providerSessionId: `provider-${sessionId}`,
        items: [
          { id: `message-${sessionId}-${count}`, turnId, type: 'ai-message' as const, text: 'Before switching' },
          ...(changed ? [{ id: 'message-during-b', turnId, type: 'ai-message' as const, text: 'During session B' }] : []),
        ],
        generatedAt: session.updatedAt,
      },
    };
  });
  const client = { aiSessions: { timeline } } as unknown as ControlPlaneClient;
  let selectSession!: (next: typeof sessionA) => void;
  function Harness() {
    const [current, select] = useReducer((_previous: typeof sessionA, next: typeof sessionA) => next, sessionA);
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    selectSession = select;
    useEffect(() => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, current.id, rerender), [current.id]);
    const turn = current.turns![0];
    return <SessionWorkspace
      client={client}
      controlPlaneId={controlPlaneId}
      detailMode="conversation"
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: ['codex'], turnReadAgents: [], liveItemAgents: [], toolActivityAgents: [] } }}
      instanceId={instanceId}
      messages={[]}
      session={current}
      timelines={{ [turn.id]: mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, current.id, turn) }}
    />;
  }
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <Harness />
  </SafeAreaProvider>);

  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  expect(timeline).not.toHaveBeenCalled();
  await fireEvent(screen.getByTestId('session-timeline-load-button'), 'click');
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]).status).toBe('ready'));
  await act(async () => selectSession(sessionB));
  await fireEvent(screen.getByTestId('session-detail-scroll'), 'layout', { nativeEvent: { layout: { height: 500, width: 390 } } });
  await fireEvent(screen.getByTestId('session-timeline-load-button'), 'click');
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionB.id, sessionB.turns![0]).status).toBe('ready'));
  await act(async () => selectSession(sessionA));
  await waitFor(() => expect(timeline.mock.calls.filter((call) => call[1] === sessionA.id)).toHaveLength(2));
  await waitFor(() => expect(mobileAiSessionStore.timelineTurnState(controlPlaneId, instanceId, sessionA.id, sessionA.turns![0]).items.map((item) => item.id)).toContain('message-during-b'));

  const sessionACalls = timeline.mock.calls.filter((call) => call[1] === sessionA.id);
  expect(sessionACalls[0]).toHaveLength(2);
  expect(sessionACalls[1]).toEqual([instanceId, sessionA.id, 'session-read-a-r1']);
  await screen.unmount();
  mobileAiSessionStore.clearProfile(controlPlaneId);
});

test('safe markdown normalizes protocol text and rejects executable schemes', () => {
  expect(sanitizeMarkdown('one\r\ntwo\0')).toBe('one\ntwo\uFFFD');
  expect(safeMarkdownLink('javascript:alert(1)')).toBeUndefined();
  expect(safeMarkdownLink('file:///etc/passwd')).toBeUndefined();
  expect(safeMarkdownLink('https://example.com/docs')).toBe('https://example.com/docs');
});

test('mobile markdown targets distinguish external links from local paths', () => {
  expect(mobileMarkdownLinkTarget('https://example.com/docs')).toEqual({ kind: 'web', url: 'https://example.com/docs' });
  expect(mobileMarkdownLinkTarget('knowledge/note.md#L12')).toEqual({ kind: 'file', href: 'knowledge/note.md#L12', path: 'knowledge/note.md' });
  expect(mobileMarkdownLinkTarget('file:///Users/me/note%20one.md')).toEqual({ kind: 'file', href: 'file:///Users/me/note%20one.md', path: '/Users/me/note one.md' });
  expect(mobileMarkdownLinkTarget('javascript:alert(1)')).toBeUndefined();
  expect(mobileMarkdownLinkTarget('#section')).toBeUndefined();
});

test('markdown local file links open the file manager when available', async () => {
  const openFile = jest.fn();
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown onOpenFile={openFile}>{'[note](knowledge/note.md#L12)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  await fireEvent.press(screen.getByRole('link', { name: 'note' }));
  expect(openFile).toHaveBeenCalledWith('knowledge/note.md#L12');
  await screen.unmount();
});

test('markdown local file link menus open the file manager and keep copy path', async () => {
  const openFile = jest.fn();
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown onOpenFile={openFile}>{'[note](knowledge/note.md#L12)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'note' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Open in file manager'));
  expect(screen.getByText('Copy path')).toBeTruthy();
  await fireEvent.press(screen.getByText('Open in file manager'));
  expect(openFile).toHaveBeenCalledWith('knowledge/note.md#L12');
  await screen.unmount();
});

test('markdown web links expose open and copy actions on long press', async () => {
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown>{'[docs](https://example.com/docs)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'docs' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Open in default browser'));
  await fireEvent.press(screen.getByText('Copy link'));
  await waitFor(() => expect(write).toHaveBeenCalledWith('https://example.com/docs'));
  await screen.unmount();
  write.mockRestore();
});

test('markdown web links can open in the embedded browser when available', async () => {
  const openBuiltinBrowser = jest.fn();
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown onOpenBuiltinBrowser={openBuiltinBrowser}>{'[docs](https://example.com/docs)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'docs' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Open in embedded browser'));
  await fireEvent.press(screen.getByText('Open in embedded browser'));
  expect(openBuiltinBrowser).toHaveBeenCalledWith('https://example.com/docs');
  await screen.unmount();
});

test('markdown web links omit the embedded browser action without an opener', async () => {
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown>{'[docs](https://example.com/docs)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'docs' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Open in default browser'));
  expect(screen.queryByText('Open in embedded browser')).toBeNull();
  await screen.unmount();
});

test('markdown mail links do not offer the embedded web browser action', async () => {
  const openBuiltinBrowser = jest.fn();
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown onOpenBuiltinBrowser={openBuiltinBrowser}>{'[mail](mailto:test@example.com)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'mail' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Open in default browser'));
  expect(screen.queryByText('Open in embedded browser')).toBeNull();
  await screen.unmount();
});

test('session markdown forwards the embedded browser action', async () => {
  const openBuiltinBrowser = jest.fn();
  const linkedSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    subAgents: [],
    turns: [{ ...session.turns![0], lastMessage: 'Done.', status: 'completed', userPrompt: '[docs](https://example.com/docs)' }],
  });
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SessionDetail messages={[]} onOpenBuiltinBrowser={openBuiltinBrowser} session={linkedSession} />
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'docs' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Open in embedded browser'));
  await fireEvent.press(screen.getByText('Open in embedded browser'));
  expect(openBuiltinBrowser).toHaveBeenCalledWith('https://example.com/docs');
  await screen.unmount();
});

test('markdown link menus still open when iOS omits long-press coordinates', async () => {
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown>{'[docs](https://example.com/docs)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  await fireEvent(screen.getByRole('link', { name: 'docs' }), 'longPress', { nativeEvent: { target: 2 } });
  await waitFor(() => screen.getByText('Open in default browser'));
  await screen.unmount();
});

test('markdown local file links expose copy path on long press', async () => {
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SafeMarkdown>{'[note](knowledge/note.md#L12)'}</SafeMarkdown>
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  fireEvent(screen.getByRole('link', { name: 'note' }), 'longPress', { nativeEvent: { pageX: 120, pageY: 240 } });
  await waitFor(() => screen.getByText('Copy path'));
  expect(screen.queryByText('Open link')).toBeNull();
  await fireEvent.press(screen.getByText('Copy path'));
  await waitFor(() => expect(write).toHaveBeenCalledWith('knowledge/note.md'));
  await screen.unmount();
  write.mockRestore();
});

test('session markdown forwards local file links into the file manager', async () => {
  const openFile = jest.fn();
  const linkedSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    subAgents: [],
    turns: [{ ...session.turns![0], lastMessage: 'Done.', status: 'completed', userPrompt: '[note](knowledge/note.md#L12)' }],
  });
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SessionDetail messages={[]} onOpenFile={openFile} session={linkedSession} />
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  await fireEvent.press(screen.getByRole('link', { name: 'note' }));
  expect(openFile).toHaveBeenCalledWith('knowledge/note.md#L12');
  await screen.unmount();
});

test('streaming fence detection follows CommonMark marker and closing-length rules', () => {
  expect(hasUnclosedMarkdownFence('```ts\nconst ok = true;')).toBe(true);
  expect(hasUnclosedMarkdownFence('```ts\nconst ok = true;\n```')).toBe(false);
  expect(hasUnclosedMarkdownFence('~~~~js\nconst ok = true;\n~~~')).toBe(true);
  expect(hasUnclosedMarkdownFence('~~~~js\nconst ok = true;\n~~~~')).toBe(false);
  expect(hasUnclosedMarkdownFence('``` bad`info\nplain text')).toBe(false);
});

test('streaming markdown freezes completed parser blocks and retains one mutable tail', () => {
  expect(streamingMarkdownStableCutoff('first\n\nsecond')).toBe('first\n\n'.length);
  expect(streamingMarkdownStableCutoff('- first\n\n- second')).toBe(0);
  expect(streamingMarkdownStableCutoff('[label]\n\nnext')).toBe(0);

  const initial = advanceStreamingMarkdownBlocks({
    nextId: 1,
    source: '',
    stable: [],
    tail: { id: 0, source: '' },
  }, 'first\n\nsecond');
  expect(initial).toEqual({
    nextId: 2,
    source: 'first\n\nsecond',
    stable: [{ id: 0, source: 'first\n\n' }],
    tail: { id: 1, source: 'second' },
  });
  const appended = advanceStreamingMarkdownBlocks(initial, 'first\n\nsecond\n\nthird');
  expect(appended).toEqual({
    nextId: 3,
    source: 'first\n\nsecond\n\nthird',
    stable: [{ id: 0, source: 'first\n\n' }, { id: 1, source: 'second\n\n' }],
    tail: { id: 2, source: 'third' },
  });
});

test('safe markdown renders semantic headings, emphasis, lists, and code', async () => {
  const screen = await render(
    <SafeMarkdown>{'# Result\n\n**Ready**\n\n- first\n- second\n\n`inline`\n\n```ts\nconst ok = true;\n```\n\n| Item | Status |\n| --- | --- |\n| Typecheck | Pass |'}</SafeMarkdown>,
  );
  const selectableAncestor = (node: ReturnType<typeof screen.getByText>) => {
    let current: typeof node | null = node;
    while (current && !current.props.uiTextView) current = current.parent;
    return current;
  };
  expect(selectableAncestor(screen.getByText('Result'))?.props.selectable).toBe(true);
  expect(selectableAncestor(screen.getByText('Ready'))?.props.selectable).toBe(true);
  screen.getByText('first');
  screen.getByText('second');
  screen.getByText('inline');
  screen.getByText(/const ok = true/);
  expect(screen.getByTestId('markdown-code-scroll')).toBeTruthy();
  screen.getByText('ts');
  expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByTestId('markdown-code-toolbar').parent?.props.style).backgroundColor).toBe(mobileLightColors.surface);
  expect(screen.getByTestId('markdown-table-scroll')).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByText('const').props.style).color).toBe('#cf222e');
  expect(screen.getAllByTestId('markdown-list-item-content').every((item) => StyleSheet.flatten(item.props.style).flex === 0)).toBe(true);
});

test('fenced code copies raw source and confirms the action', async () => {
  const write = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  const screen = await render(<SafeMarkdown>{'```typescript\nconst ok = true;\n```'}</SafeMarkdown>);

  await fireEvent.press(screen.getByRole('button', { name: 'Copy' }));
  await waitFor(() => expect(write).toHaveBeenCalledWith('const ok = true;'));
  await waitFor(() => screen.getByRole('button', { name: 'Copied' }));
  await screen.unmount();
  write.mockRestore();
});

test('untyped fenced code exposes a plain text language label', async () => {
  const screen = await render(<SafeMarkdown>{'```\nplain\n```'}</SafeMarkdown>);
  screen.getByText('Plain text');
  await screen.unmount();
});

test('fenced code constrains its cross-axis height without flexing its message bubble', async () => {
  const screen = await render(<SafeMarkdown>{'```\nline one\nline two\nline three\n```'}</SafeMarkdown>);
  expect(StyleSheet.flatten(screen.getByTestId('markdown-code-scroll').props.style)).toEqual(expect.objectContaining({
    flexGrow: 0,
    flexShrink: 0,
    height: Math.ceil(75 * PixelRatio.getFontScale() + 28),
  }));
  await screen.unmount();
});

test('markdown tables do not flex their scroll container beyond their content', async () => {
  const screen = await render(<SafeMarkdown>{'| Path | Auth |\n| --- | --- |\n| reverse-wss | node-agent connects to the control plane |'}</SafeMarkdown>);
  expect(StyleSheet.flatten(screen.getByTestId('markdown-table-scroll').props.style)).toEqual(expect.objectContaining({
    flexGrow: 0,
    flexShrink: 0,
  }));
  await screen.unmount();
});

test('fenced code height follows the accessibility font scale', async () => {
  const fontScale = jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.5);
  const screen = await render(<SafeMarkdown>{'```\nline one\nline two\nline three\n```'}</SafeMarkdown>);
  expect(StyleSheet.flatten(screen.getByTestId('markdown-code-scroll').props.style).height).toBe(141);
  await screen.unmount();
  fontScale.mockRestore();
});

test('inline code remains in the paragraph text flow and wraps long values without overlapping its label', async () => {
  const digest = 'ab7758bcfdac82bc26b7e78bceaf377740a4fbe20da613b62eee32eddc115638';
  const screen = await render(<SafeMarkdown>{`- SHA-256: \`${digest}\``}</SafeMarkdown>);
  const inlineCode = screen.getByTestId('markdown-inline-code');
  const inlineCodeStyle = StyleSheet.flatten(inlineCode.props.style);
  expect(inlineCodeStyle).toEqual(expect.objectContaining({ color: '#9a6700', fontSize: 15, lineHeight: 24 }));
  expect(inlineCodeStyle.backgroundColor).toBeUndefined();
  expect(inlineCodeStyle.borderRadius).toBeUndefined();
  expect(inlineCodeStyle.paddingHorizontal).toBeUndefined();
  expect(inlineCode.props.children).toBe(digest);
  expect(inlineCode.props.selectable).toBe(true);
  expect(inlineCode.parent?.type).toBe('Text');
  const paragraphStyle = StyleSheet.flatten(inlineCode.parent?.props.style);
  expect(paragraphStyle.flexDirection).toBeUndefined();
  expect(paragraphStyle.flexWrap).toBeUndefined();
  await screen.unmount();
});

test('safe markdown can remove the final paragraph spacing inside message bubbles', async () => {
  const screen = await render(<SafeMarkdown trimEnd>One paragraph</SafeMarkdown>);
  const paragraph = screen.getByTestId('markdown-selectable-text');
  expect(StyleSheet.flatten(paragraph?.props.style).marginBottom).toBe(0);
});

test('assistant markdown trims its end spacing when message actions are visible', async () => {
  const completed = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    phase: 'responding',
    status: 'idle',
    subAgents: [],
    turns: [{ ...session.turns![0], completedAt: '2026-08-05T00:01:00.000Z', lastMessage: 'Done', status: 'completed' }],
  });
  const screen = await render(<SessionDetail messages={[]} session={completed} />);
  const paragraphs = screen.getAllByTestId('markdown-selectable-text');
  expect(StyleSheet.flatten(paragraphs.at(-1)?.props.style).marginBottom).toBe(0);
  await screen.unmount();
});

test('streaming text uses the Web fade duration while tables and reduced motion disable character fades', () => {
  expect(CHARACTER_FADE_MS).toBe(240);
  expect(shouldAnimateMarkdownText(true, false, ['paragraph'])).toBe(true);
  expect(shouldAnimateMarkdownText(true, false, ['td', 'tr', 'table'])).toBe(false);
  expect(shouldAnimateMarkdownText(true, true, ['paragraph'])).toBe(false);
});

test('new text nodes created during streaming run the 240ms character fade', async () => {
  const timing = jest.spyOn(Animated, 'timing').mockImplementation((_value, config) => ({
    reset: () => undefined,
    start: () => undefined,
    stop: () => undefined,
  }));
  const screen = await render(<StreamingMarkdownText animate content="World" />);

  await waitFor(() => expect(timing).toHaveBeenCalled());
  expect(timing.mock.calls.some(([, config]) => config.duration === CHARACTER_FADE_MS && config.toValue === 1 && config.useNativeDriver === false)).toBe(true);
  await screen.unmount();
  timing.mockRestore();
});

test('iOS streaming Markdown keeps generated text inside a native text child boundary', async () => {
  const screen = await render(<StreamingMarkdownText animate={false} content="Visible native text" nativeSelectable />);

  expect(screen.getByTestId('markdown-streaming-native-text').props.children).toBe('Visible native text');
  await screen.unmount();
});

test('active iOS Markdown keeps the animated RN text tree until the response settles', async () => {
  const screen = await render(<SafeMarkdown streamKey="active-turn" streaming>Animated response</SafeMarkdown>);

  const paragraph = screen.getByTestId('markdown-selectable-text');
  expect(paragraph.props.selectable).toBe(true);
  expect(paragraph.props.uiTextView).toBeUndefined();
  await screen.unmount();
});

test('settling multi-paragraph Markdown does not fade already visible text again', async () => {
  const timing = jest.spyOn(Animated, 'timing');
  jest.useFakeTimers();
  try {
    const content = 'First paragraph\n\nSecond paragraph';
    const screen = await render(<SafeMarkdown streamKey="turn:item" streaming nativeSelectable={false}>{content}</SafeMarkdown>);
    await screen.rerender(<SafeMarkdown streamKey="turn:item" streaming nativeSelectable={false}>{content + '!'}</SafeMarkdown>);
    await act(() => jest.advanceTimersByTime(500));
    expect(timing).toHaveBeenCalled();
    timing.mockClear();
    await screen.rerender(<SafeMarkdown streamKey="turn:item" nativeSelectable={false}>{content + '!'}</SafeMarkdown>);
    expect(timing).not.toHaveBeenCalled();
    screen.getByText('Second paragraph!');
    await screen.unmount();
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test('independent character animations coalesce their completed state into one frame', async () => {
  const completions: Array<(result: { finished: boolean }) => void> = [];
  const timing = jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    reset: () => undefined,
    start: (callback) => { if (callback) completions.push(callback); },
    stop: () => undefined,
  }));
  let flush: FrameRequestCallback | undefined;
  const frame = jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    flush = callback;
    return 1;
  });
  const cancelFrame = jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
  const screen = await render(<Text><StreamingMarkdownText animate content="ABC" /></Text>);

  await waitFor(() => expect(completions).toHaveLength(3));
  completions.forEach((complete) => complete({ finished: true }));
  expect(timing).toHaveBeenCalledTimes(3);
  expect(frame).toHaveBeenCalledTimes(1);
  await act(async () => { flush?.(0); });
  screen.getByText('ABC');

  await screen.unmount();
  timing.mockRestore();
  frame.mockRestore();
  cancelFrame.mockRestore();
});

test('streaming text resumes from persisted Markdown node content after a remount', () => {
  expect(initialStreamingText('Hello!', true, 'Hello')).toBe('Hello');
  expect(initialStreamingText('Rewritten', true, 'Old')).toBe('');
  expect(initialStreamingText('Snapshot', false, undefined)).toBe('Snapshot');
});

test('streaming markdown commits whole graphemes and resets rewrites atomically', () => {
  const target = `A👨‍👩‍👧‍👦B${'x'.repeat(100)}`;
  const first = nextStreamingMarkdownCommit('', target);
  expect(first).not.toContain('�');
  expect(first.length).toBeLessThan(target.length);
  expect(nextStreamingMarkdownCommit('old', 'replacement')).toBe('replacement');
});

test('detail renders active tool and expands active sub-agents within the protocol bound', async () => {
  const screen = await render(<SessionDetail messages={[]} session={session} />);
  screen.getByText('shell · pnpm test');
  screen.getByText('Sub-agents');
  screen.getByText('50 running');
  screen.getByText('root/worker-0');
  screen.getByText('root/worker-49');
  screen.getByTestId('session-sub-agents-toggle');
});

test('sub-agent footer disappears when the last active child closes', async () => {
  const threadId = '01a2b139-baa2-7df1-a440-b75f3c92ac9f';
  const updatedAt = '2026-08-05T00:01:00.000Z';
  const active = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    subAgents: [{ threadId, status: 'running', updatedAt }, { threadId: 'old', status: 'interrupted', updatedAt }],
  });
  const screen = await render(<SessionDetail messages={[]} session={active} />);
  screen.getByText('1 running');
  screen.getByText('01a2b1…92ac9f');
  expect(screen.queryByText(threadId)).toBeNull();
  const closed = ControlPlaneAiSessionSummarySchema.parse({
    ...session, subAgents: [{ threadId, status: 'shutdown', updatedAt }],
  });
  await screen.rerender(<SessionDetail messages={[]} session={closed} />);
  expect(screen.queryByTestId('session-sub-agents-toggle')).toBeNull();
  expect(screen.queryByText('Sub-agents')).toBeNull();
});

test('sub-agent disclosure persists the instance and session scope across remounts', async () => {
  const scoped = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    id: 'session-sub-agent-disclosure',
    subAgents: [{ threadId: 'thread-persisted', path: 'root/persisted', status: 'running', updatedAt: '2026-12-08T00:00:00.000Z' }],
  });
  const first = await render(<SessionDetail instanceId="instance-disclosure" messages={[]} session={scoped} />);
  expect(first.getByTestId('session-sub-agents-toggle').props.accessibilityState.expanded).toBe(true);
  await fireEvent.press(first.getByTestId('session-sub-agents-toggle'));
  expect(first.getByTestId('session-sub-agents-toggle').props.accessibilityState.expanded).toBe(false);
  await first.unmount();

  const second = await render(<SessionDetail instanceId="instance-disclosure" messages={[]} session={scoped} />);
  expect(second.getByTestId('session-sub-agents-toggle').props.accessibilityState.expanded).toBe(false);
});

test('idle detail renders session triggers after the sub-agent footer', async () => {
  const timestamp = '2026-12-08T00:00:00.000Z';
  const idle = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    phase: 'thinking',
    status: 'idle',
    subAgents: [{ threadId: 'thread-running', path: 'root/worker', status: 'running', updatedAt: timestamp }],
  });
  const trigger = SessionTriggerSchema.parse({
    sessionTriggerId: 'stg_reminder',
    definitionHash: 'trg_0123456789abcdef',
    name: 'Reminder',
    source: { type: 'schedule', scheduleKind: 'once', at: '2026-12-08T01:00:00.000Z' },
    action: { promptTemplate: 'Remind me' },
    policy: { maxConcurrentRuns: 1, whenBusy: 'skip' },
    target: { type: 'ai-session', aiSessionId: session.id },
    lifecycle: 'temporary',
    state: 'active',
    nextRunAt: '2026-12-08T01:00:00.000Z',
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const screen = await render(<SessionDetail instanceId="instance-1" messages={[]} session={idle} sessionTriggers={[trigger]} />);
  screen.getByText('Session triggers');
  screen.getByText('Triggers attached to this session. Active ones keep running while it is idle.');
  screen.getByText('Reminder');
  screen.getByText(/Active · Next run/);
  screen.getByTestId('session-trigger-stg_reminder');
});

test('idle detail renders active script runtime output without showing stale output for paused scripts', async () => {
  const timestamp = '2026-12-08T00:00:00.000Z';
  const idle = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    currentTool: undefined,
    phase: 'thinking',
    status: 'idle',
    subAgents: [],
  });
  const base = {
    definitionHash: 'trg_0123456789abcdef',
    source: { type: 'script', path: 'scripts/check.sh', args: [], runWithInstance: true },
    action: { promptTemplate: 'Watch files' },
    policy: { maxConcurrentRuns: 1, whenBusy: 'skip' },
    target: { type: 'ai-session', aiSessionId: session.id },
    lifecycle: 'temporary',
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const triggers = [
    SessionTriggerViewSchema.parse({
      ...base,
      sessionTriggerId: 'stg_script_active',
      name: 'File watcher',
      state: 'active',
      scriptRuntime: { revision: 2, status: 'running', lastOutputLine: 'watching files' },
    }),
    SessionTriggerViewSchema.parse({
      ...base,
      sessionTriggerId: 'stg_script_paused',
      name: 'Retired watcher',
      state: 'paused',
      scriptRuntime: { revision: 3, status: 'running', lastOutputLine: 'stale output' },
    }),
  ];

  const screen = await render(<SessionDetail instanceId="instance-1" messages={[]} session={idle} sessionTriggers={triggers} />);
  screen.getByText('File watcher');
  screen.getByText('Running');
  const output = screen.getByText('watching files');
  expect(output.props.numberOfLines).toBe(1);
  expect(output.props.ellipsizeMode).toBe('tail');
  screen.getByText('Retired watcher');
  screen.getByText('Paused');
  expect(screen.queryByText('stale output')).toBeNull();
  screen.getByTestId('session-trigger-stg_script_active');
  screen.getByTestId('session-trigger-stg_script_paused');
});

test('session triggers stay out of the footer while the session is active', async () => {
  const timestamp = '2026-12-08T00:00:00.000Z';
  const trigger = SessionTriggerSchema.parse({
    sessionTriggerId: 'stg_reminder',
    definitionHash: 'trg_0123456789abcdef',
    name: 'Reminder',
    source: { type: 'schedule', scheduleKind: 'once', at: '2026-12-08T01:00:00.000Z' },
    action: { promptTemplate: 'Remind me' },
    policy: { maxConcurrentRuns: 1, whenBusy: 'skip' },
    target: { type: 'ai-session', aiSessionId: session.id },
    lifecycle: 'temporary',
    state: 'active',
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const screen = await render(<SessionDetail messages={[]} session={ControlPlaneAiSessionSummarySchema.parse({ ...session, subAgents: [] })} sessionTriggers={[trigger]} />);
  expect(screen.queryByText('Session triggers')).toBeNull();
});

test('offline detail keeps cached content visible but disables authoritative actions', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    actions: { send: true, interrupt: true, approval: true },
    queue: {
      pendingCount: 2,
      items: [
        { id: 'queue-1', message: 'queued work', attachments: [], references: [], status: 'failed', createdAt: session.startedAt, updatedAt: session.updatedAt, error: 'provider unavailable' },
        { id: 'queue-2', message: 'another queued message', attachments: [], references: [], status: 'queued', createdAt: session.startedAt, updatedAt: session.updatedAt },
      ],
    },
  });
  const actions = {
    subscribe: () => () => undefined,
    state: () => ({ phase: 'idle' as const }),
    approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn(),
  } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <SessionWorkspace actions={actions} controlPlaneId="cp" instanceCapabilities={codexPermissionCapabilities} instanceId="instance" messages={[]} session={actionable} syncPhase="offline" />
    </SafeAreaProvider>,
  );
  expect(screen.queryByText('Live state is unavailable. Actions are disabled until the Control Plane snapshot recovers.')).toBeNull();
  await waitFor(
    () => screen.getByText('Live state is unavailable. Actions are disabled until the Control Plane snapshot recovers.'),
    { timeout: OFFLINE_NOTICE_DELAY_MS + 1_000 },
  );
  expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'retry' })).toBeDisabled();
  screen.getByLabelText('Queued messages');
  screen.getByText('queued work');
  screen.getByText('another queued message');
  expect(screen.getAllByRole('button', { name: 'remove' })).toHaveLength(2);
  screen.getByText('Needs attention');
  screen.getByText('Ask for approval');
  screen.getByText('provider unavailable');
  await screen.unmount();
});

test('file manager inserts paths into the matching draft and rejects duplicate or out-of-workspace attachments', async () => {
  const ref = createRef<RepositoryComposer>();
  const screen = await render(<SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: 0 }}>
    <SessionWorkspace repositoryComposerRef={ref} controlPlaneId="cp" instanceId="instance" messages={[]} session={{ ...session, cwd: '/work' }} />
  </SafeAreaInsetsContext.Provider>);
  const input = { instanceId: 'instance', sessionId: session.id, path: '/work/notes.txt' };
  const file = { name: 'notes.txt', size: 15 };
  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'original  ');
  expect(ref.current?.({ ...input, sessionId: 'different' })).toBe(false);
  expect(ref.current?.({ ...input, file, path: '/outside/notes.txt' })).toBe(false);
  await act(async () => { expect(ref.current?.(input)).toBe(true); });
  expect(screen.getByTestId('session-message-input').props.value).toBe('original  \n/work/notes.txt');
  await act(async () => { expect(ref.current?.({ ...input, file })).toBe(true); });
  expect(ref.current?.({ ...input, file })).toBe(false);
  expect(screen.getByTestId('composer-attachments')).toBeTruthy();
});

test('queued messages expose edit controls and a drag handle that reorders with the authoritative revision', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    actions: { send: true, interrupt: true },
    queue: {
      revision: 4,
      pendingCount: 2,
      items: [
        { id: 'queue-1', message: 'first queued message', attachments: [], references: [], status: 'queued', createdAt: session.startedAt, updatedAt: session.updatedAt },
        { id: 'queue-2', messageId: 'message-2', message: 'second queued message', attachments: [{ id: 'attachment-2', kind: 'image', name: 'queued.png', mime: 'image/png', size: 42, sourceType: 'inline' }], references: [], status: 'queued', createdAt: session.startedAt, updatedAt: session.updatedAt },
      ],
    },
  });
  const reorderQueue = jest.fn().mockResolvedValue({ disposition: 'accepted' });
  const editQueue = jest.fn().mockResolvedValue({ disposition: 'accepted' });
  const actions = {
    subscribe: () => () => undefined,
    state: () => ({ phase: 'idle' as const }),
    approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn(), editQueue, reorderQueue,
  } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} />
    </SafeAreaProvider>,
  );

  const handles = screen.getAllByTestId('queue-drag-handle');
  expect(handles).toHaveLength(2);
  const queueTitle = screen.getByText('first queued message');
  expect(queueTitle.props.numberOfLines).toBe(1);
  expect(queueTitle.props.ellipsizeMode).toBe('tail');
  expect(queueListScrollEnabled('queue-1')).toBe(false);
  expect(queueListScrollEnabled()).toBe(true);
  await fireEvent(handles[0], 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
  expect(reorderQueue).toHaveBeenCalledWith('instance', session.id, 4, ['queue-2', 'queue-1']);
  expect(screen.getAllByRole('button', { name: 'edit' })).toHaveLength(2);
  const composer = screen.getByTestId('session-message-input');
  await fireEvent.changeText(composer, 'preserved draft');
  await fireEvent.press(screen.getAllByRole('button', { name: 'edit' })[0]);
  await waitFor(() => expect(screen.getByTestId('session-message-input').props.value).toBe('second queued message'));
  screen.getByText('Edit queued message');
  screen.getByText('queued.png');
  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'updated queued message');
  await waitFor(() => expect(screen.getByTestId('session-message-input').props.value).toBe('updated queued message'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save queued message' })).toBeEnabled());
  await fireEvent.press(screen.getByRole('button', { name: 'Save queued message' }));
  await waitFor(() => expect(editQueue).toHaveBeenCalledWith('instance', session.id, 'queue-2', 4, 'updated queued message', [{ id: 'attachment-2', source: { type: 'retained' } }]));
  await waitFor(() => expect(screen.getByTestId('session-message-input').props.value).toBe('preserved draft'));
  expect(editQueue).toHaveBeenCalledTimes(1);
});

test('failed queue reorder restores authoritative order and reports the failure with a toast', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    actions: { send: true, interrupt: true },
    subAgents: [],
    queue: {
      revision: 4,
      pendingCount: 2,
      items: [
        { id: 'queue-1', message: 'first queued message', attachments: [], references: [], status: 'queued', createdAt: session.startedAt, updatedAt: session.updatedAt },
        { id: 'queue-2', message: 'second queued message', attachments: [], references: [], status: 'queued', createdAt: session.startedAt, updatedAt: session.updatedAt },
      ],
    },
  });
  const error = 'Control Plane request failed with HTTP 404.';
  const reorderQueue = jest.fn().mockResolvedValue({ disposition: 'failed', error });
  const actions = {
    subscribe: () => () => undefined,
    state: () => ({ phase: 'idle' as const }),
    approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn(), editQueue: jest.fn(), reorderQueue,
  } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <MobileToastProvider>
        <SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} />
      </MobileToastProvider>
    </SafeAreaProvider>,
  );

  await fireEvent(screen.getAllByTestId('queue-drag-handle')[0], 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });

  await waitFor(() => screen.getByText('Reorder queued message failed'));
  screen.getByText(error);
  expect(screen.getByTestId('queued-message-list').props.data.map((item: { id: string }) => item.id)).toEqual(['queue-1', 'queue-2']);
  expect(within(screen.getByTestId('session-actions')).queryByText(error)).toBeNull();
  await screen.unmount();
});

test('queue drag preview reorders queued items without moving the normalized failed group', () => {
  const items = [
    { id: 'queue-1', status: 'queued' },
    { id: 'queue-2', status: 'queued' },
    { id: 'failed-1', status: 'failed' },
  ];
  const reordered = moveQueueId(['queue-1', 'queue-2'], 0, 1);
  expect(queueItemsWithQueuedOrder(items, reordered).map((item) => item.id)).toEqual(['queue-2', 'queue-1', 'failed-1']);
});

test('queue drag preview keeps the dragged row under the pointer after crossing a target', () => {
  expect(queueDragPreview(
    ['queue-1', 'queue-2'],
    'queue-1',
    26,
    [{ index: 0, center: 26 }, { index: 1, center: 79 }],
    60,
  )).toEqual({ queueIds: ['queue-2', 'queue-1'], offsetY: 7 });
});

test('running composer sends in auto mode so the authoritative runtime queues the message', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const send = jest.fn().mockReturnValue(new Promise(() => undefined));
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);
  screen.getByRole('button', { name: 'Stop' });
  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'Change direction');
  await waitFor(() => screen.getByRole('button', { name: 'Send' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith('instance', 'session-1', 'Change direction', undefined, [], 'auto', { idempotent: false }));
  await screen.unmount();
});

test('composer uploads images received from the native input paste action', async () => {
  const fileInfo = jest.spyOn(File.prototype, 'info').mockReturnValue({ exists: true, size: 5 });
  const closeFile = jest.fn();
  const fileOpen = jest.spyOn(File.prototype, 'open').mockReturnValue({
    size: 5,
    readBytes: jest.fn(() => new Uint8Array([104, 101, 108, 108, 111])),
    close: closeFile,
  } as never);
  const fileDelete = jest.spyOn(File.prototype, 'delete').mockImplementation(() => undefined);
  let resolveUpload!: (value: unknown) => void;
  const uploadAttachment = jest.fn().mockReturnValue(new Promise((resolve) => { resolveUpload = resolve; }));
  const client = { aiSessions: { uploadAttachment } } as unknown as ControlPlaneClient;
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true }, subAgents: [] });
  const actions = {
    subscribe: () => () => undefined,
    state: () => ({ phase: 'idle' as const }),
    approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn(),
  } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <SessionWorkspace actions={actions} client={client} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} />
    </SafeAreaProvider>,
  );

  expect(screen.getByRole('button', { name: 'Add attachment' })).toBeTruthy();

  await fireEvent(screen.getByTestId('session-message-paste-input'), 'paste', {
    nativeEvent: { type: 'images', uris: ['file:///cache/pasted-image.png'] },
  });

  await waitFor(() => expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({
    size: 5,
    chunks: expect.anything(),
    instanceId: 'instance',
    kind: 'image',
    mime: 'image/png',
    sessionId: session.id,
  }), expect.any(Function)));
  await waitFor(() => screen.getByText('5 B · uploading'));
  expect(screen.getByRole('button', { name: 'Send' }).props.accessibilityState.disabled).toBe(true);
  resolveUpload({ id: 'attachment-1', kind: 'image', mime: 'image/png', name: 'clipboard.png', size: 5 });
  await waitFor(() => screen.getByText('clipboard.png'));
  await screen.unmount();
  fileInfo.mockRestore();
  fileOpen.mockRestore();
  fileDelete.mockRestore();
});

test('composer shows authoritative send loading and locks mutable controls until accepted', async () => {
  let resolveRequest!: (value: unknown) => void;
  const request = new Promise((resolve) => { resolveRequest = resolve; });
  const sendMessage = jest.fn().mockReturnValue(request);
  const actions = new MobileAiSessionActionCoordinator('cp', actionClient(sendMessage), new MobileAiSessionStore());
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" instanceCapabilities={codexPermissionCapabilities} instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);

  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'Wait for the backend');
  await fireEvent.press(await waitFor(() => screen.getByRole('button', { name: 'Send' })));

  await waitFor(() => screen.getByRole('button', { name: 'Sending…' }));
  expect(screen.getByTestId('session-composer-action-loading')).toBeTruthy();
  expect(screen.getByTestId('session-message-input').props.editable).toBe(false);
  expect(screen.getByRole('button', { name: 'Add attachment' }).props.accessibilityState.disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Permission mode: Ask for approval' }).props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Sending…' }));
  expect(sendMessage).toHaveBeenCalledTimes(1);

  await act(async () => { resolveRequest({}); await request; });
  await waitFor(() => expect(screen.getByTestId('session-message-input').props.value).toBe(''));
  expect(screen.queryByTestId('session-composer-action-loading')).toBeNull();
  await screen.unmount();
});

test('composer stops loading and preserves the draft after a failed send', async () => {
  let rejectRequest!: (cause: unknown) => void;
  const request = new Promise((_resolve, reject) => { rejectRequest = reject; });
  const actions = new MobileAiSessionActionCoordinator('cp', actionClient(jest.fn().mockReturnValue(request)), new MobileAiSessionStore());
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true }, subAgents: [] });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><MobileToastProvider><SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></MobileToastProvider></SafeAreaProvider>);

  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'Keep this draft');
  await fireEvent.press(await waitFor(() => screen.getByRole('button', { name: 'Send' })));
  await waitFor(() => screen.getByRole('button', { name: 'Sending…' }));
  await act(async () => { rejectRequest(Object.assign(new Error('Request rejected'), { status: 400 })); await request.catch(() => undefined); });

  await waitFor(() => screen.getByRole('button', { name: 'Send' }));
  expect(screen.getByTestId('session-message-input').props.value).toBe('Keep this draft');
  expect(screen.getByTestId('session-message-input').props.editable).toBe(true);
  await waitFor(() => screen.getByText('Send failed'));
  screen.getByText('Request rejected');
  expect(within(screen.getByTestId('session-actions')).queryByText('Request rejected')).toBeNull();
  expect(screen.queryByTestId('session-composer-action-loading')).toBeNull();
  await screen.unmount();
});

test('composer uses the configured command trigger, selects without sending, and retains failed commands', async () => {
  const sendMessage = jest.fn();
  const executeCommand = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error('Command rejected'), { status: 400 }))
    .mockResolvedValueOnce({ command: 'rename' });
  const base = actionClient(sendMessage);
  const getSettings = jest.fn().mockResolvedValue({ commandTrigger: '!' });
  const client = { ...base, admin: { getSettings }, aiSessions: { ...base.aiSessions, executeCommand } } as unknown as ControlPlaneClient;
  const actions = new MobileAiSessionActionCoordinator('cp', client, new MobileAiSessionStore());
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true }, subAgents: [] });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><MobileToastProvider><SessionWorkspace actions={actions} client={client} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></MobileToastProvider></SafeAreaProvider>);
  const input = () => screen.getByTestId('session-message-input');
  await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(1));
  await fireEvent(input(), 'focus');
  await fireEvent.changeText(input(), '!ren');
  await fireEvent(input(), 'selectionChange', { nativeEvent: { selection: { start: 4, end: 4 } } });
  await fireEvent.press(screen.getByTestId('session-composer-command-rename'));
  expect(input().props.value).toBe('!rename ');
  expect(screen.queryByTestId('session-composer-commands')).toBeNull();
  expect(screen.getByRole('button', { name: 'Run command' }).props.accessibilityState.disabled).toBe(true);
  expect(executeCommand).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();

  await fireEvent.changeText(input(), '!rename New thread');
  await fireEvent.press(screen.getByRole('button', { name: 'Run command' }));
  await waitFor(() => screen.getByText('Command rejected'));
  expect(input().props.value).toBe('!rename New thread');
  await fireEvent.press(screen.getByRole('button', { name: 'Run command' }));
  await waitFor(() => expect(input().props.value).toBe(''));
  expect(executeCommand).toHaveBeenCalledTimes(2);
  expect(executeCommand).toHaveBeenLastCalledWith('instance', session.id, { command: 'rename', argument: 'New thread' });
  expect(sendMessage).not.toHaveBeenCalled();
  await screen.unmount();
});

test('busy sessions block idle-only commands and keep ordinary slash paths as messages', async () => {
  const sendMessage = jest.fn().mockResolvedValue({});
  const executeCommand = jest.fn();
  const base = actionClient(sendMessage);
  const client = {
    ...base, admin: { getSettings: jest.fn().mockResolvedValue({ commandTrigger: '/' }) },
    aiSessions: { ...base.aiSessions, executeCommand },
  } as unknown as ControlPlaneClient;
  const actions = new MobileAiSessionActionCoordinator('cp', client, new MobileAiSessionStore());
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true }, subAgents: [] });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} client={client} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);
  const input = () => screen.getByTestId('session-message-input');
  await fireEvent(input(), 'focus');
  await fireEvent.changeText(input(), '/');
  await fireEvent(input(), 'selectionChange', { nativeEvent: { selection: { start: 1, end: 1 } } });
  expect((await screen.findByTestId('session-composer-command-review')).props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('session-composer-command-compact').props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId('session-composer-command-goal').props.accessibilityState.disabled).toBe(false);

  await fireEvent.changeText(input(), '/compact');
  const blockedCommand = screen.getByRole('button', { name: 'Run command' });
  expect(blockedCommand.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(blockedCommand);
  expect(executeCommand).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();

  await fireEvent.changeText(input(), '/review/notes.md');
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('instance', session.id, expect.objectContaining({ message: '/review/notes.md' })));
  expect(executeCommand).not.toHaveBeenCalled();
  await screen.unmount();
});

test('result-unknown keeps the draft retryable with the same request on idempotent instances', async () => {
  let rejectRequest!: (cause: unknown) => void;
  const request = new Promise((_resolve, reject) => { rejectRequest = reject; });
  const sendMessage = jest.fn()
    .mockReturnValueOnce(request)
    .mockResolvedValueOnce({});
  const actions = new MobileAiSessionActionCoordinator('cp', actionClient(sendMessage), new MobileAiSessionStore(), () => 'send-request-1');
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true }, subAgents: [] });
  const capabilities = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({ ...codexPermissionCapabilities, aiSessionSendIdempotency: true });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><MobileToastProvider><SessionWorkspace actions={actions} controlPlaneId="cp" instanceCapabilities={capabilities} instanceId="instance" messages={[]} session={actionable} /></MobileToastProvider></SafeAreaProvider>);

  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'Uncertain draft');
  await fireEvent.press(await waitFor(() => screen.getByRole('button', { name: 'Send' })));
  await waitFor(() => screen.getByRole('button', { name: 'Sending…' }));
  await act(async () => { rejectRequest(Object.assign(new Error('Connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true })); await request.catch(() => undefined); });

  const sendButton = await waitFor(() => screen.getByRole('button', { name: 'Send' }));
  expect(sendButton.props.accessibilityState).toEqual(expect.objectContaining({ busy: false, disabled: false }));
  expect(screen.getByTestId('session-message-input').props.value).toBe('Uncertain draft');
  expect(screen.queryByTestId('session-composer-action-loading')).toBeNull();
  await waitFor(() => screen.getByText('Send failed'));
  screen.getByText(/retry to confirm/i);

  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[0][2].clientRequestId).toBe('send-request-1');
  expect(sendMessage.mock.calls[1][2].clientRequestId).toBe(sendMessage.mock.calls[0][2].clientRequestId);
  await waitFor(() => expect(screen.getByTestId('session-message-input').props.value).toBe(''));
  await screen.unmount();
});

test('session composer restores its persisted permission mode before falling back to the instance default', async () => {
  const values = new Map<string, string>();
  const storage: ValueStore = {
    available: async () => true,
    get: async (key) => values.get(key),
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
  const permissions = new MobileAiSessionPermissionStore(storage);
  await permissions.write('cp', 'instance', session.id, 'auto-review');
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn() } as unknown as MobileAiSessionActionCoordinator;

  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <SessionWorkspace actions={actions} controlPlaneId="cp" defaultPermissionMode="full-access" instanceCapabilities={codexPermissionCapabilities} instanceId="instance" messages={[]} permissions={permissions} session={session} />
    </SafeAreaProvider>,
  );

  await waitFor(() => screen.getByRole('button', { name: 'Permission mode: Approve for me' }));
  await screen.unmount();
});

test('session composer lets the server apply its authoritative permission default while the directory is still loading', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const send = jest.fn().mockResolvedValue({ disposition: 'accepted' });
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);

  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'Use the instance default');
  await waitFor(() => screen.getByRole('button', { name: 'Send' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith('instance', 'session-1', 'Use the instance default', undefined, [], 'auto', { idempotent: false }));
  await screen.unmount();
});

test('OpenCode composer sends the advertised full-access permission mode', async () => {
  const opencodeSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    agent: 'opencode',
    actions: { send: true, interrupt: true },
  });
  const send = jest.fn().mockResolvedValue({ disposition: 'accepted' });
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" defaultPermissionMode="full-access" instanceCapabilities={opencodePermissionCapabilities} instanceId="instance" messages={[]} session={opencodeSession} /></SafeAreaProvider>);

  await waitFor(() => screen.getByRole('button', { name: 'Permission mode: Full access' }));
  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'Run without approval prompts');
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith('instance', 'session-1', 'Run without approval prompts', 'full-access', [], 'auto', { idempotent: false }));
  await screen.unmount();
});

test('composer expands to a multiline editor while focused', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn() } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" instanceCapabilities={codexPermissionCapabilities} instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);
  const input = screen.getByTestId('session-message-input');
  expect(input.props.textAlignVertical).toBe('center');

  const blur = screen.getByTestId('session-composer-blur');
  expect(blur.props.pointerEvents).toBe('none');
  expect(StyleSheet.flatten(screen.getByTestId('session-composer-material').props.style).backgroundColor).toBe('rgba(255, 255, 255, 0.44)');
  expect(StyleSheet.flatten(screen.getByTestId('session-composer').props.style).backgroundColor).toBeUndefined();
  expect(screen.getByTestId('session-composer').props.accessibilityState.expanded).toBe(false);
  const permissionButton = screen.getByRole('button', { name: 'Permission mode: Ask for approval' });
  within(permissionButton).getByText('Ask for approval');
  expect(screen.getByTestId('session-permission-chevron')).toBeTruthy();
  const permissionFrameStyle = StyleSheet.flatten(screen.getByTestId('session-permission-button-frame').props.style);
  const permissionTriggerStyle = StyleSheet.flatten(screen.getByTestId('session-permission-menu-trigger-frame').props.style);
  expect(permissionTriggerStyle.height).toBe(38);
  expect(permissionTriggerStyle.width).toBe(permissionFrameStyle.width);
  expect(screen.getByTestId('session-permission-label-measurement').props.pointerEvents).toBe('none');
  await fireEvent(input, 'focus');
  await waitFor(() => expect(screen.getByTestId('session-composer').props.accessibilityState.expanded).toBe(true));
  expect(input.props.textAlignVertical).toBe('top');
  within(screen.getByRole('button', { name: 'Permission mode: Ask for approval' })).getByText('Ask for approval');
  await fireEvent(screen.getByTestId('session-message-input'), 'blur');
  await waitFor(() => expect(screen.getByTestId('session-composer').props.accessibilityState.expanded).toBe(false));
  expect(screen.getByTestId('session-message-input').props.textAlignVertical).toBe('center');
});

test('touching outside the composer dismisses the keyboard', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn() } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);

  await fireEvent(screen.getByTestId('session-content'), 'touchStart');
  expect(dismiss).toHaveBeenCalledTimes(1);
  dismiss.mockRestore();
});

test('starting a session content drag dismisses the composer keyboard', async () => {
  const dismiss = jest.fn();
  const screen = await render(<SessionDetail messages={[]} onScrollBeginDrag={dismiss} session={session} />);
  const list = screen.getByTestId('session-detail-scroll');

  await fireEvent(list, 'scrollBeginDrag');

  expect(dismiss).toHaveBeenCalledTimes(1);
});

test('floating composer follows the keyboard without creating an opaque layout section', async () => {
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn() } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}><SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} /></SafeAreaProvider>);

  const actionsStyle = StyleSheet.flatten(screen.getByTestId('session-actions').props.style);
  const detailContentStyle = StyleSheet.flatten(screen.getByTestId('session-detail-scroll').props.contentContainerStyle);
  const workspaceBackgroundStyle = StyleSheet.flatten(screen.getByTestId('session-workspace-background').props.style);
  const workspaceStyle = StyleSheet.flatten(screen.getByTestId('session-workspace').props.style);
  expect(sessionKeyboardAvoidingBehavior('ios')).toBe('height');
  expect(sessionKeyboardAvoidingBehavior('android')).toBeUndefined();
  expect(actionsStyle.position).toBe('absolute');
  expect(detailContentStyle.paddingBottom).toBe(122);
  expect(workspaceStyle.backgroundColor).toBe('#f8f8fa');
  expect(workspaceBackgroundStyle.backgroundColor).toBe(workspaceStyle.backgroundColor);
  await screen.unmount();
});

test.each([
  { indicator: undefined, left: 0, right: 84, width: 466 },
  { indicator: { bottom: 0, left: 43.5, right: 43.5, top: 0 }, left: 43.5, right: 127.5, width: 951 },
])('aligns SessionWorkspace overlays with the reading column at $width points', async ({ indicator, left, right, width }) => {
  await act(async () => { setViewportWidth(width); });
  const actionable = ControlPlaneAiSessionSummarySchema.parse({ ...session, actions: { send: true, interrupt: true } });
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' as const }), approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn() } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(
    <SafeAreaInsetsContext.Provider value={{ bottom: 34, left: 0, right: 84, top: 47 }}>
      <SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} />
    </SafeAreaInsetsContext.Provider>,
  );

  try {
    const contentViewportStyle = StyleSheet.flatten(screen.getByTestId('session-content').props.style);
    const scrollViewportStyle = StyleSheet.flatten(screen.getByTestId('session-detail-scroll').props.style);
    const scrollContentStyle = StyleSheet.flatten(screen.getByTestId('session-detail-scroll').props.contentContainerStyle);
    expect(contentViewportStyle.marginLeft).toBeUndefined();
    expect(contentViewportStyle.marginRight).toBeUndefined();
    expect(scrollViewportStyle.marginLeft).toBeUndefined();
    expect(scrollViewportStyle.marginRight).toBeUndefined();
    expect(scrollContentStyle).toEqual(expect.objectContaining({
      paddingLeft: left + 16,
      paddingRight: right + 16,
    }));
    expect(screen.getByTestId('session-detail-scroll').props.scrollIndicatorInsets).toEqual(indicator);
    for (const testID of [
      'session-actions',
      'session-composer-fade-backdrop',
      'session-composer-backdrop',
      'session-composer-bottom-backdrop',
    ]) {
      expect(StyleSheet.flatten(screen.getByTestId(testID).props.style)).toEqual(expect.objectContaining({ left, right }));
    }
  } finally {
    await screen.unmount();
    await act(async () => {
      Dimensions.set({ screen: initialScreenMetrics, window: initialWindowMetrics });
    });
  }
});

test('composer backdrop fades from 16px above the input through the safe-area bottom', () => {
  expect(COMPOSER_BACKDROP_OPACITIES).toEqual({ fade: [0, 0.8], composer: 0.8, bottom: [0.8, 1, 1] });
  expect(composerBottomBackdropGeometry(34)).toEqual({ height: 34, locations: [0, 26 / 34, 1] });
});

test('blurring the mobile composer cancels a queued message edit and restores the prior draft', async () => {
  jest.useFakeTimers();
  const actionable = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    actions: { send: true, interrupt: true },
    queue: {
      revision: 4,
      pendingCount: 1,
      items: [
        { id: 'queue-1', message: 'queued message', attachments: [], references: [], status: 'queued', createdAt: session.startedAt, updatedAt: session.updatedAt },
      ],
    },
  });
  const editQueue = jest.fn();
  const actions = {
    subscribe: () => () => undefined,
    state: () => ({ phase: 'idle' as const }),
    approval: jest.fn(), interrupt: jest.fn(), queue: jest.fn(), send: jest.fn(), editQueue, reorderQueue: jest.fn(),
  } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
      <SessionWorkspace actions={actions} controlPlaneId="cp" instanceId="instance" messages={[]} session={actionable} />
    </SafeAreaProvider>,
  );

  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'preserved draft');
  await fireEvent.press(screen.getByRole('button', { name: 'edit' }));
  expect(screen.getByTestId('session-message-input').props.value).toBe('queued message');
  await fireEvent.changeText(screen.getByTestId('session-message-input'), 'discard this edit');
  await fireEvent(screen.getByTestId('session-message-input'), 'blur');
  expect(screen.getByTestId('session-message-input').props.value).toBe('preserved draft');
  expect(screen.queryByText('Edit queued message')).toBeNull();
  expect(editQueue).not.toHaveBeenCalled();

  await act(async () => { await jest.runOnlyPendingTimersAsync(); });
  await screen.unmount();
  jest.useRealTimers();
});

test('activity disclosure reads its bounded window without requesting full timeline history', async () => {
  const running = ControlPlaneAiSessionSummarySchema.parse({ ...session, subAgents: [] });
  const toolActivity = jest.fn().mockResolvedValue({
    sessionId: running.id, turnId: running.turns![0].id, revision: 'activity-r1',
    items: [{ id: 'window-command', turnId: running.turns![0].id, type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', input: 'bounded-window-command' }],
    total: 80, truncated: true, generatedAt: running.updatedAt,
  });
  const turnTimeline = jest.fn();
  const syncTurnTimeline = jest.fn();
  const client = { aiSessions: { toolActivity, turnTimeline, syncTurnTimeline } } as unknown as ControlPlaneClient;
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } }}>
    <SessionWorkspace
      client={client}
      controlPlaneId="cp-activity-window-integration"
      instanceCapabilities={{ aiSessionTimeline: { sessionReadAgents: [], turnReadAgents: ['codex'], liveItemAgents: ['codex'], toolActivityAgents: ['codex'] } }}
      instanceId="instance-activity-window"
      messages={[]}
      session={running}
    />
  </SafeAreaProvider>);
  expect(toolActivity).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'shell · pnpm test' }));
  await waitFor(() => screen.getByText('· bounded-window-command'));
  expect(toolActivity).toHaveBeenCalledWith('instance-activity-window', running.id, running.turns![0].id);
  expect(turnTimeline).not.toHaveBeenCalled();
  expect(syncTurnTimeline).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'shell · pnpm test' }));
  await fireEvent.press(screen.getByRole('button', { name: 'shell · pnpm test' }));
  expect(toolActivity).toHaveBeenCalledTimes(1);
  await screen.unmount();
});
