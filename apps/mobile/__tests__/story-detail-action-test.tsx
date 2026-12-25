import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { ControlPlaneAiSessionsSchema } from '@task-handoff/control-plane-client';
import { AiSessionHistoryItemSchema } from '@task-handoff/protocol/ai-sessions';
import { ControlPlaneInstanceDirectoryEntrySchema } from '@task-handoff/protocol/control-plane-directory';
import { StoryAutomationStatusSchema, StoryDecisionSchema, StorySchema } from '@task-handoff/protocol/stories';
import { router } from 'expo-router';

import { layoutFromEvent, StoryDetail } from '../src/stories/StoryDetail';
import { useMobileControlPlaneRuntime } from '../src/control-plane/use-mobile-control-plane-runtime';
import type { MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import { useActiveDirectories } from '../src/directories/use-directories';
import { useActiveAiSessions, useActiveAiSessionsSnapshot } from '../src/ai-sessions/use-active-sessions';
import { useActiveStories } from '../src/stories/use-active-stories';
import { sessionTriggerPresenceKey } from '../src/triggers/presence';

jest.mock('expo-crypto', () => ({ randomUUID: () => 'action-request-1' }));
jest.mock('@expo/ui/community/menu', () => ({
  MenuView: ({ actions, children, onPressAction }: { actions: unknown[]; children: unknown; onPressAction: (event: unknown) => void }) => require('react').createElement(require('react-native').View, { actions, onPressAction, testID: 'story-detail-menu' }, children),
}));
jest.mock('@react-native-menu/menu', () => ({
  MenuView: ({ actions, children, onPressAction }: { actions: unknown[]; children: unknown; onPressAction: (event: unknown) => void }) => require('react').createElement(require('react-native').View, { actions, onPressAction, testID: 'story-detail-session-menu' }, children),
}));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  Stack: { Screen: ({ options }: { options: { headerRight?: () => unknown } }) => options.headerRight?.() ?? null },
  useFocusEffect: (callback: () => void | (() => void)) => require('react').useEffect(callback, [callback]),
}));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => { const useMobileControlPlaneRuntime = jest.fn(); return { useMobileControlPlaneRuntime, useOptionalMobileControlPlaneRuntime: useMobileControlPlaneRuntime }; });
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: jest.fn() }));
jest.mock('../src/ai-sessions/use-active-sessions', () => ({ useActiveAiSessions: jest.fn(), useActiveAiSessionsSnapshot: jest.fn() }));
jest.mock('../src/stories/use-active-stories', () => ({ useActiveStories: jest.fn() }));

const instance = ControlPlaneInstanceDirectoryEntrySchema.parse({
  id: 'instance-1',
  name: 'Instance',
  nodeId: 'node-1',
  status: 'running',
  health: 'ok',
  connectionStatus: 'online',
  ready: true,
  config: { defaultCodexPermissionMode: 'ask' },
  capabilities: { aiSessionProviders: [{ agent: 'codex', actions: {}, permissionModes: ['ask', 'auto-review', 'full-access'], timeline: {} }] },
  observedAt: '2026-09-05T00:00:00.000Z',
  runtime: { id: 'runtime-1', name: 'Docker', type: 'docker' },
  workspace: { status: 'ready', path: '/workspace' },
  protocol: { version: '2026-09-03', compatible: true },
  aiSessions: { runningCount: 0, waitingCount: 0, staleCount: 0, idleCount: 0, problemCount: 0, updatedAt: '2026-09-05T00:00:00.000Z' },
  availableAgents: [{ id: 'codex', name: 'Codex', kind: 'tty', supportsCwdSelection: true }],
});

const story = StorySchema.parse({
  id: 'story-1',
  ownerNodeId: 'node-1',
  title: 'Release',
  actions: [{
    id: 'deploy',
    title: 'Deploy staging',
    promptTemplate: 'Deploy to staging',
    targetInstanceId: instance.id,
    sessionPreset: { agent: 'codex', mode: 'queue', permissionMode: 'auto-review' },
  }],
  documents: [],
  createdAt: '2026-09-05T00:00:00.000Z',
  updatedAt: '2026-09-05T00:00:00.000Z',
});

const mockRuntime = jest.mocked(useMobileControlPlaneRuntime);
const mockDirectories = jest.mocked(useActiveDirectories);
const mockSessions = jest.mocked(useActiveAiSessionsSnapshot);
const mockActiveSessions = jest.mocked(useActiveAiSessions);
const mockActiveStories = jest.mocked(useActiveStories);

test('ignores null native layout events from iOS transitions', () => {
  expect(layoutFromEvent(null)).toBeUndefined();
  expect(layoutFromEvent({ nativeEvent: null } as never)).toBeUndefined();
  expect(layoutFromEvent({ nativeEvent: { layout: { height: 42, width: 100, x: 0, y: 0 } } } as never)).toEqual({ height: 42, width: 100, x: 0, y: 0 });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockActiveSessions.mockReturnValue({ actions: { close: jest.fn() }, refresh: jest.fn().mockResolvedValue(undefined) } as unknown as ReturnType<typeof useActiveAiSessions>);
  mockActiveStories.mockReturnValue({
    controller: undefined,
    state: { stories: [], unavailableNodeIds: [], phase: 'ready', localAssistantPhase: 'ready' },
  } as unknown as ReturnType<typeof useActiveStories>);
});

test('Story history loads on demand from owner instances and opens the archived detail', async () => {
  const secondInstance = { ...instance, id: 'instance-2', name: 'Second Instance' };
  const otherNodeInstance = { ...instance, id: 'instance-3', nodeId: 'node-other' };
  const ownerNode = { id: story.ownerNodeId, name: 'Owner node', status: 'online' };
  const archived = (id: string, title: string, storyId = story.id) => AiSessionHistoryItemSchema.parse({
    id, title, storyId, agent: 'codex', creationSource: 'ai-session', providerSessionId: id,
    cwd: '/workspace', lastActiveAt: '2026-09-05T00:00:00.000Z', archivedAt: '2026-09-05T00:01:00.000Z',
  });
  const history = jest.fn()
    .mockResolvedValueOnce({ items: [archived('archived-1', 'Story history item'), archived('unrelated', 'Unrelated archive', 'story-other')] })
    .mockRejectedValueOnce(new Error('The other instance is unavailable'))
    .mockResolvedValueOnce({ items: [archived('archived-1', 'Story history item')] })
    .mockResolvedValueOnce({ items: [archived('archived-2', 'Recovered archive')] });
  mockRuntime.mockReturnValue({ api: {
    aiSessions: { history },
    stories: { get: jest.fn().mockResolvedValue(story), listAutomations: jest.fn().mockResolvedValue({ automations: [] }) },
  } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance, secondInstance, otherNodeInstance], nodes: [ownerNode] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue(undefined);

  const screen = await render(<StoryDetail nodeId={story.ownerNodeId} onOpenSession={jest.fn()} storyId={story.id} />);
  await screen.findByText('No linked AI Sessions');
  expect(history).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('tab', { name: 'Session History' }));

  expect(await screen.findByText('Story history item')).toBeTruthy();
  expect(history.mock.calls.map(([instanceId]) => instanceId)).toEqual([instance.id, secondInstance.id]);
  expect(screen.queryByText('Unrelated archive')).toBeNull();
  expect(screen.getByText('Some session history could not be loaded.')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await fireEvent.press(await screen.findByRole('button', { name: /Recovered archive/ }));
  expect(screen.queryByText('Some session history could not be loaded.')).toBeNull();
  expect(router.push).toHaveBeenCalledWith({ pathname: '/history/[instanceId]/[historyId]', params: { instanceId: secondInstance.id, historyId: 'archived-2' } });
  await fireEvent.press(screen.getByRole('tab', { name: 'Current Sessions' }));
  expect(screen.queryByText('Recovered archive')).toBeNull();
  expect(screen.getByText('No linked AI Sessions')).toBeTruthy();
});

test('keeps linked session marks at the right edge of Story current session rows', async () => {
  mockRuntime.mockReturnValue({ api: {
    stories: { get: jest.fn().mockResolvedValue(story), listAutomations: jest.fn().mockResolvedValue({ automations: [] }) },
  } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({
    updatedAt: '2026-09-05T00:00:00.000Z',
    instances: [{ instanceId: instance.id, streamId: 'stream-1', aiSessions: {
      updatedAt: '2026-09-05T00:00:00.000Z',
      sessions: [{
        id: 'session-linked', agent: 'codex', storyId: story.id, title: 'Linked marked session', status: 'idle',
        startedAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z',
        pinned: true, colorTags: ['red', 'green'], unread: true,
      }],
    } }],
  }));

  const screen = await render(<StoryDetail
    activeSessionTriggerKeys={new Set([sessionTriggerPresenceKey(instance.id, 'session-linked')])}
    nodeId={story.ownerNodeId}
    onOpenSession={jest.fn()}
    storyId={story.id}
  />);

  expect(await screen.findByText('Linked marked session')).toBeTruthy();
  const row = screen.getByRole('button', { name: /Linked marked session/ });
  const order = row.queryAll((node) => node.props.testID === 'story-detail-session-copy' || node.props.testID === 'session-marks')
    .map((node) => node.props.testID);
  expect(order).toEqual(['story-detail-session-copy', 'session-marks']);
  const lastChild = row.children[row.children.length - 1];
  expect(typeof lastChild === 'string' ? undefined : lastChild.props.testID).toBe('session-marks');

  const marks = within(row).getByTestId('session-marks');
  expect(within(marks).getByTestId('session-pin-mark')).toBeTruthy();
  expect(within(marks).getByTestId('session-trigger-mark')).toBeTruthy();
  expect(within(marks).getByTestId('session-color-marks')).toBeTruthy();
  expect(within(marks).getByTestId('session-unread-mark')).toBeTruthy();
});

test('keeps archived history marks at the right edge without a trailing chevron', async () => {
  const archived = AiSessionHistoryItemSchema.parse({
    id: 'archived-marks', title: 'History marked session', storyId: story.id, agent: 'codex', creationSource: 'ai-session', providerSessionId: 'archived-marks',
    cwd: '/workspace', lastActiveAt: '2026-09-05T00:00:00.000Z', archivedAt: '2026-09-05T00:01:00.000Z',
    pinned: true, colorTags: ['red', 'green'],
  });
  mockRuntime.mockReturnValue({ api: {
    aiSessions: { history: jest.fn().mockResolvedValue({ items: [archived] }) },
    stories: { get: jest.fn().mockResolvedValue(story), listAutomations: jest.fn().mockResolvedValue({ automations: [] }) },
  } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [{ id: story.ownerNodeId, name: 'Owner node', status: 'online' }] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue(undefined);

  const screen = await render(<StoryDetail nodeId={story.ownerNodeId} onOpenSession={jest.fn()} storyId={story.id} />);
  await screen.findByText('No linked AI Sessions');
  await fireEvent.press(screen.getByRole('tab', { name: 'Session History' }));
  expect(await screen.findByText('History marked session')).toBeTruthy();

  const row = screen.getByRole('button', { name: /History marked session/ });
  const order = row.queryAll((node) => node.props.testID === 'story-history-session-copy' || node.props.testID === 'session-marks')
    .map((node) => node.props.testID);
  expect(order).toEqual(['story-history-session-copy', 'session-marks']);
  const lastChild = row.children[row.children.length - 1];
  expect(typeof lastChild === 'string' ? undefined : lastChild.props.testID).toBe('session-marks');
  const marks = within(row).getByTestId('session-marks');
  expect(within(marks).getByTestId('session-pin-mark')).toBeTruthy();
  expect(within(marks).getByTestId('session-color-marks')).toBeTruthy();
  expect(within(marks).queryByTestId('session-trigger-mark')).toBeNull();
});

test('Story history skips offline instances and ignores directory heartbeat updates', async () => {
  const offlineInstance = { ...instance, id: 'instance-offline', name: 'Offline Instance', connectionStatus: 'offline' as const };
  const ownerNode = { id: story.ownerNodeId, name: 'Owner node', status: 'online' };
  const archived = (id: string, title: string) => AiSessionHistoryItemSchema.parse({
    id, title, storyId: story.id, agent: 'codex', creationSource: 'ai-session', providerSessionId: id,
    cwd: '/workspace', lastActiveAt: '2026-09-05T00:00:00.000Z', archivedAt: '2026-09-05T00:01:00.000Z',
  });
  const history = jest.fn(async (instanceId: string) => ({
    items: instanceId === offlineInstance.id
      ? [archived('archived-offline', 'Recovered offline history')]
      : [archived('archived-online', 'Online history')],
  }));
  mockRuntime.mockReturnValue({ api: {
    aiSessions: { history },
    stories: { get: jest.fn().mockResolvedValue(story), listAutomations: jest.fn().mockResolvedValue({ automations: [] }) },
  } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  const directory = (instances: unknown[]) => ({ controlPlaneId: 'cp-1', state: { instances, nodes: [ownerNode] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockDirectories.mockReturnValue(directory([instance, offlineInstance]));
  mockSessions.mockReturnValue(undefined);

  const screen = await render(<StoryDetail nodeId={story.ownerNodeId} onOpenSession={jest.fn()} storyId={story.id} />);
  await screen.findByText('No linked AI Sessions');
  await fireEvent.press(screen.getByRole('tab', { name: 'Session History' }));

  expect(await screen.findByText('Online history')).toBeTruthy();
  expect(history.mock.calls.map(([instanceId]) => instanceId)).toEqual([instance.id]);
  expect(screen.queryByText('Some session history could not be loaded.')).toBeNull();

  mockDirectories.mockReturnValue(directory([
    { ...instance, observedAt: '2026-09-05T00:00:20.000Z', lastHeartbeatAt: '2026-09-05T00:00:20.000Z' },
    { ...offlineInstance, observedAt: '2026-09-05T00:00:20.000Z', lastHeartbeatAt: '2026-09-05T00:00:20.000Z' },
  ]));
  await screen.rerender(<StoryDetail nodeId={story.ownerNodeId} onOpenSession={jest.fn()} storyId={story.id} />);
  expect(history).toHaveBeenCalledTimes(1);

  mockDirectories.mockReturnValue(directory([
    { ...instance, observedAt: '2026-09-05T00:00:30.000Z', lastHeartbeatAt: '2026-09-05T00:00:30.000Z' },
    { ...offlineInstance, connectionStatus: 'online', observedAt: '2026-09-05T00:00:30.000Z', lastHeartbeatAt: '2026-09-05T00:00:30.000Z' },
  ]));
  await screen.rerender(<StoryDetail nodeId={story.ownerNodeId} onOpenSession={jest.fn()} storyId={story.id} />);

  expect(await screen.findByText('Recovered offline history')).toBeTruthy();
  expect(history.mock.calls.map(([instanceId]) => instanceId)).toEqual([instance.id, instance.id, offlineInstance.id]);
});

test('a failed Story detail recovers on its owner node event without reopening the screen', async () => {
  let domain!: MobileControlPlaneDomain;
  const get = jest.fn().mockRejectedValueOnce(new Error('Node unavailable')).mockResolvedValue(story);
  mockRuntime.mockReturnValue({
    api: { stories: { get, listAutomations: jest.fn().mockResolvedValue({ automations: [] }) } },
    coordinator: { register: (value: MobileControlPlaneDomain) => { domain = value; return value.stop; } },
  } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ state: { instances: [], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId={story.ownerNodeId} onOpenSession={jest.fn()} storyId={story.id} />);
  expect(domain.scope).toBe('page');
  await act(async () => { await domain.start(new AbortController().signal); });
  expect(screen.getByText('Node unavailable')).toBeTruthy();

  const event = (nodeId: string) => ({ type: 'node.proxy-state.updated', topic: 'node.state', scope: { nodeId },
    payload: { nodeId, status: 'online', health: 'ok', lastSeenAt: null, connectionPhase: 'healthy', connectionDiagnostics: null, proxyState: null } });
  jest.useFakeTimers();
  try {
    await act(async () => {
      domain.onEvent(event('node-other'));
      await jest.advanceTimersByTimeAsync(100);
    });
    expect(get).toHaveBeenCalledTimes(1);

    await act(async () => {
      domain.onEvent(event(story.ownerNodeId));
      await jest.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText('Deploy staging')).toBeTruthy();
    expect(screen.queryByText('Node unavailable')).toBeNull();
    expect(domain.topics).toContain('node.state');
    expect(get.mock.calls).toEqual([[story.id, story.ownerNodeId], [story.id, story.ownerNodeId]]);
  } finally { jest.useRealTimers(); }
});

test('a preset action confirms before using the authoritative Story Action runner', async () => {
  const runAction = jest.fn().mockResolvedValue({ targetInstanceId: instance.id, aiSessionId: 'session-1' });
  const get = jest.fn().mockResolvedValue(story);
  const onOpenSession = jest.fn();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockRuntime.mockReturnValue({ api: { stories: { get, listAutomations: jest.fn().mockResolvedValue({ automations: [] }), runAction } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={onOpenSession} storyId={story.id} />);
  await act(async () => { fireEvent.press(await screen.findByText('Deploy staging')); });

  expect(runAction).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Run Deploy staging?',
    'This immediately creates a new AI Session using this preset action.',
    expect.any(Array),
  );
  const buttons = jest.mocked(Alert.alert).mock.calls[0][2]!;
  await act(async () => {
    buttons[1].onPress?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  expect(onOpenSession).toHaveBeenCalledWith(instance.id, 'session-1');
  expect(runAction).toHaveBeenCalledWith(story.id, 'deploy', story.ownerNodeId, 'story-action-action-request-1');
});

test('lists Story decisions, answers them, and opens the linked AI Session', async () => {
  const decision = StoryDecisionSchema.parse({
    id: 'decision-1',
    storyId: story.id,
    sessionId: 'session-1',
    question: 'Approve deployment?',
    options: [{ id: 'approve', label: 'Approve' }],
    allowFreeText: false,
    status: 'pending',
    revision: 2,
    createdAt: '2026-09-05T00:00:00.000Z',
    updatedAt: '2026-09-05T00:00:00.000Z',
  });
  const get = jest.fn().mockResolvedValue(story);
  const listDecisions = jest.fn().mockResolvedValue({ decisions: [decision] });
  const decideStory = jest.fn().mockResolvedValue({ ...decision, status: 'decided', selectedOptionId: 'approve', revision: 3 });
  const onOpenSession = jest.fn();
  mockRuntime.mockReturnValue({ api: {
    resources: { node: jest.fn().mockResolvedValue({ capabilities: { agent: { capabilities: { stories: { enabled: true, agentTools: true, agentToolCapabilities: { decisions: true } } } } } }) },
    stories: { get, listAutomations: jest.fn().mockResolvedValue({ automations: [] }), listDecisions, decideStory, cancelDecision: jest.fn() },
  } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [{ instanceId: instance.id, aiSessions: { sessions: [{ id: 'session-1', storyId: story.id }] } }] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={onOpenSession} storyId={story.id} />);
  expect(await screen.findByText('Approve deployment?')).toBeTruthy();
  screen.getByRole('tab', { name: 'Decisions' });

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Open in AI Session' })); });
  expect(onOpenSession).toHaveBeenCalledWith(instance.id, 'session-1');

  await act(async () => { fireEvent.press(screen.getByRole('radio', { name: 'Approve' })); });
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Submit decision' })); });
  await waitFor(() => expect(decideStory).toHaveBeenCalledWith(story.id, 'decision-1', story.ownerNodeId, { expectedRevision: 2, optionId: 'approve' }));
  await waitFor(() => expect(screen.getByText('Decided')).toBeTruthy());
});

test('hides the Story decision section when the owner node does not declare the capability', async () => {
  const get = jest.fn().mockResolvedValue(story);
  const listDecisions = jest.fn().mockResolvedValue({ decisions: [] });
  mockRuntime.mockReturnValue({ api: {
    resources: { node: jest.fn().mockResolvedValue({ capabilities: { agent: { capabilities: { stories: { enabled: true, agentTools: true, agentToolCapabilities: { decisions: false } } } } } }) },
    stories: { get, listAutomations: jest.fn().mockResolvedValue({ automations: [] }), listDecisions },
  } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={jest.fn()} storyId={story.id} />);
  await screen.findByText('Release');
  await waitFor(() => expect(listDecisions).not.toHaveBeenCalled());
  expect(screen.queryByRole('tab', { name: 'Decisions' })).toBeNull();
});

test('an archived Story cannot run a preset action', async () => {
  const archivedStory = { ...story, archivedAt: '2026-09-06T00:00:00.000Z' };
  const runAction = jest.fn();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockRuntime.mockReturnValue({ api: { stories: { get: jest.fn().mockResolvedValue(archivedStory), listAutomations: jest.fn().mockResolvedValue({ automations: [] }), runAction } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={jest.fn()} storyId={story.id} />);
  const action = await screen.findByRole('button', { name: 'Deploy staging' });
  expect(action).toBeDisabled();
  await act(async () => { fireEvent.press(action); });

  expect(Alert.alert).not.toHaveBeenCalled();
  expect(runAction).not.toHaveBeenCalled();
});

test('shows authoritative automations and can run one manually', async () => {
  const automation = StoryAutomationStatusSchema.parse({
    automation: {
      id: 'automation-1', storyId: story.id, actionId: 'deploy',
      schedule: { scheduleKind: 'interval', intervalMs: 3_600_000 },
      enabled: true, policy: { maxConcurrentRuns: 1, whenBusy: 'skip' },
      createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z',
    },
    effectiveStatus: 'scheduled', nextRunAt: '2026-09-05T01:00:00.000Z', currentRuns: [],
  });
  const get = jest.fn().mockResolvedValue(story);
  const listAutomations = jest.fn().mockResolvedValue({ automations: [automation] });
  const automationRuns = jest.fn().mockResolvedValue({ runs: [] });
  const runAutomation = jest.fn().mockResolvedValue({ id: 'run-1' });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockRuntime.mockReturnValue({ api: { stories: { get, listAutomations, automationRuns, runAutomation } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={jest.fn()} storyId={story.id} />);
  expect(await screen.findByText('Every 60 minutes')).toBeTruthy();
  expect(screen.getByText('Scheduled')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Actions' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Documents' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Sessions' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Automations' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Actions' }).props.accessibilityState.selected).toBe(true);
  expect(listAutomations).toHaveBeenCalledWith(story.id, story.ownerNodeId);
  expect(automationRuns).toHaveBeenCalledWith(story.id, automation.automation.id, story.ownerNodeId);

  fireEvent.press(screen.getByLabelText('Run now'));
  const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]!;
  await act(async () => { buttons[1].onPress?.(); await new Promise<void>((resolve) => setImmediate(resolve)); });
  expect(runAutomation).toHaveBeenCalledWith(story.id, automation.automation.id, story.ownerNodeId, { clientRequestId: 'story-automation-action-request-1' });

  fireEvent.press(screen.getByLabelText('Add Automation'));
  expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: `/stories/${story.id}/automations/new` }));
});

test('exposes the Web Story detail actions from the navigation menu', async () => {
  const archive = jest.fn().mockResolvedValue({ ...story, archivedAt: '2026-09-06T00:00:00.000Z' });
  mockRuntime.mockReturnValue({ api: { stories: { get: jest.fn().mockResolvedValue(story), listAutomations: jest.fn().mockResolvedValue({ automations: [] }), archive } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp-1', state: { instances: [instance], nodes: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockSessions.mockReturnValue({ instances: [{ instanceId: instance.id, aiSessions: { sessions: [{ id: 'available', status: 'idle', startedAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z', unread: false }] } }] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={jest.fn()} storyId={story.id} />);
  const menu = await screen.findByTestId('story-detail-menu');
  expect(menu.props.actions.map((action: { id: string }) => action.id)).toEqual(['new-session', 'add-existing', 'add-action', 'add-automation', 'close-sessions', 'archive', 'delete']);

  await act(async () => {
    menu.props.onPressAction({ nativeEvent: { event: 'archive' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  expect(archive).toHaveBeenCalledWith(story.id, story.ownerNodeId);
});
