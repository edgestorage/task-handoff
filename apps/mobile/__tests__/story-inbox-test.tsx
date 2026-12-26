import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { getAnimatedStyle } from 'react-native-reanimated';
import { StyleSheet } from 'react-native';
import { ControlPlaneAiSessionsSchema } from '@task-handoff/control-plane-client';
import { ASSISTANT_STORY_TITLE } from '@task-handoff/protocol/assistant-stories';
import type { Story } from '@task-handoff/protocol/stories';

import { StoryInbox } from '../src/stories/StoryInbox';
import { useActiveAiSessionsSnapshot } from '../src/ai-sessions/use-active-sessions';
import { mobileLightColors } from '../src/components/theme';
import { useMobileControlPlaneRuntime, type MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import { useActiveDirectories } from '../src/directories/use-directories';
import { isMobileFeatureEnabled } from '../src/platform/build-variant';
import { useStoryNodeFilter } from '../src/stories/use-story-node-filter';
import { toggleExpandedStoryKey } from '../src/stories/story-expansion-preferences';
import { updateStoryViewPreferences } from '../src/stories/story-view-preferences';
import { sessionTriggerPresenceKey } from '../src/triggers/presence';

jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => { const useMobileControlPlaneRuntime = jest.fn(); return { useMobileControlPlaneRuntime, useOptionalMobileControlPlaneRuntime: useMobileControlPlaneRuntime }; });
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: jest.fn() }));
jest.mock('../src/ai-sessions/use-active-sessions', () => ({ useActiveAiSessionsRuntime: () => ({}), useActiveAiSessionsSnapshot: jest.fn() }));
jest.mock('../src/stories/use-story-node-filter', () => ({ useStoryNodeFilter: jest.fn() }));
jest.mock('../src/platform/build-variant', () => ({ isMobileFeatureEnabled: jest.fn(() => true) }));
jest.mock('@react-native-menu/menu', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { MenuView: ({ actions, children, onPressAction }: { actions: { id: string; title: string }[]; children: React.ReactNode; onPressAction(event: { nativeEvent: { event: string } }): void }) => React.createElement(
    React.Fragment,
    null,
    children,
    ...actions.map((action) => React.createElement(Pressable, {
      accessibilityLabel: `menu-${action.id}`,
      key: action.id,
      onPress: () => onPressAction({ nativeEvent: { event: action.id } }),
    }, React.createElement(Text, null, action.title))),
  ) };
});
jest.mock('../src/ai-sessions/SessionStatusIndicator', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SessionStatusIndicator: () => React.createElement(View, { testID: 'session-status' }) };
});
jest.mock('../src/components/ReorderDragHandle', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { ReorderDragHandle: ({ disabled, label, moveDownLabel, moveUpLabel, onDragCancel, onDragEnd, onDragMove, onDragStart, onMoveDown, onMoveUp, testID = 'reorder-drag-handle' }: {
    disabled?: boolean;
    label: string;
    moveDownLabel: string;
    moveUpLabel: string;
    onDragCancel(): void;
    onDragEnd(): void;
    onDragMove(dy: number): void;
    onDragStart(): void;
    onMoveDown(): void;
    onMoveUp(): void;
    testID?: string;
  }) => React.createElement(View as React.ComponentType<Record<string, unknown>>, {
    accessibilityActions: [{ name: 'decrement', label: moveUpLabel }, { name: 'increment', label: moveDownLabel }],
    accessibilityLabel: label,
    accessibilityRole: 'adjustable',
    accessibilityState: { disabled: Boolean(disabled) },
    onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => {
      if (disabled) return;
      if (event.nativeEvent.actionName === 'decrement') onMoveUp();
      if (event.nativeEvent.actionName === 'increment') onMoveDown();
    },
    onDragCancel,
    onDragEnd,
    onDragMove,
    onDragStart,
    testID,
  }) };
});

const mockRuntime = jest.mocked(useMobileControlPlaneRuntime);
const mockDirectories = jest.mocked(useActiveDirectories);
const mockSessions = jest.mocked(useActiveAiSessionsSnapshot);
const mockNodeFilter = jest.mocked(useStoryNodeFilter);
const mockFeatureEnabled = jest.mocked(isMobileFeatureEnabled);

beforeEach(() => {
  mockFeatureEnabled.mockReturnValue(true);
  mockNodeFilter.mockReturnValue({ filter: { kind: 'all' }, setFilter: jest.fn() });
  updateStoryViewPreferences({ manualKeys: [], sortMode: 'name', viewMode: 'compact' });
});

describe('<StoryInbox />', () => {
  test('shows the shared initial sync state before the Story snapshot arrives', async () => {
    let resolveInitial!: (value: { stories: Story[]; unavailableNodeIds: string[] }) => void;
    const list = jest.fn(() => new Promise<{ stories: Story[]; unavailableNodeIds: string[] }>((resolve) => { resolveInitial = resolve; }));
    mockRuntime.mockReturnValue({
      api: { stories: { list } },
      phase: 'verifying',
      profile: { access: { kind: 'cloud-relay' } },
    } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [], instances: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByLabelText('Loading Stories')).toBeTruthy());
    expect(screen.getByTestId('story-inbox-loading').props.accessibilityState).toEqual({ busy: true });
    expect(screen.getByText('Connecting to Cloud Relay')).toBeTruthy();
    expect(screen.getByText('Establishing a secure connection before syncing Stories')).toBeTruthy();
    expect(screen.queryByTestId('story-list')).toBeNull();
    expect(screen.queryByText('No Stories yet')).toBeNull();

    await act(async () => { resolveInitial({ stories: [], unavailableNodeIds: [] }); });
    await waitFor(() => expect(screen.getByText('No Stories yet')).toBeTruthy());
    expect(screen.getByTestId('story-list')).toBeTruthy();
    await screen.unmount();
  });

  test('subscribes to Story events and refreshes from the authoritative snapshot', async () => {
    const initial: Story = {
      id: 'story-1', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const updated = { ...initial, title: 'Beta', updatedAt: '2026-09-04T00:01:00.000Z' };
    const list = jest.fn()
      .mockResolvedValueOnce({ stories: [initial], unavailableNodeIds: [] })
      .mockResolvedValue({ stories: [updated], unavailableNodeIds: [] });
    let storyDomain: MobileControlPlaneDomain | undefined;
    const register = jest.fn((domain: MobileControlPlaneDomain) => {
      storyDomain = domain;
      void domain.start(new AbortController().signal);
      return jest.fn();
    });
    mockRuntime.mockReturnValue({
      api: { stories: { list } },
      coordinator: { register },
    } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }], instances: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());

    expect(register).toHaveBeenCalledWith(expect.objectContaining({ topics: ['stories', 'node.state'], snapshotTopics: ['stories'] }));
    storyDomain!.onEvent({
      type: 'story.changed',
      topic: 'stories',
      payload: { storyId: initial.id, nodeId: initial.ownerNodeId, change: 'updated' },
    });

    await waitFor(() => expect(screen.getByText('Beta')).toBeTruthy());
    expect(list).toHaveBeenCalledTimes(2);
    await screen.unmount();
  });

  test('keeps automatic Story refreshes silent and shows the indicator only for manual refresh', async () => {
    const initial: Story = {
      id: 'story-1', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const updated = { ...initial, title: 'Beta', updatedAt: '2026-09-04T00:01:00.000Z' };
    let resolveAutomatic!: (value: { stories: Story[]; unavailableNodeIds: string[] }) => void;
    let resolveManual!: (value: { stories: Story[]; unavailableNodeIds: string[] }) => void;
    const list = jest.fn()
      .mockResolvedValueOnce({ stories: [initial], unavailableNodeIds: [] })
      .mockImplementationOnce(() => new Promise<{ stories: Story[]; unavailableNodeIds: string[] }>((resolve) => { resolveAutomatic = resolve; }))
      .mockImplementationOnce(() => new Promise<{ stories: Story[]; unavailableNodeIds: string[] }>((resolve) => { resolveManual = resolve; }));
    let storyDomain: MobileControlPlaneDomain | undefined;
    const register = jest.fn((domain: MobileControlPlaneDomain) => {
      storyDomain = domain;
      void domain.start(new AbortController().signal);
      return jest.fn();
    });
    mockRuntime.mockReturnValue({
      api: { stories: { list } },
      coordinator: { register },
    } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }], instances: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(screen.getByTestId('story-list').props.refreshing).toBe(false);

    storyDomain!.onEvent({
      type: 'story.changed',
      topic: 'stories',
      payload: { storyId: initial.id, nodeId: initial.ownerNodeId, change: 'updated' },
    });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('story-list').props.refreshing).toBe(false);

    await act(async () => { resolveAutomatic({ stories: [updated], unavailableNodeIds: [] }); });
    await waitFor(() => expect(screen.getByText('Beta')).toBeTruthy());
    expect(screen.getByTestId('story-list').props.refreshing).toBe(false);

    await fireEvent(screen.getByTestId('story-list'), 'refresh');
    expect(list).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('story-list').props.refreshing).toBe(true);

    await act(async () => { resolveManual({ stories: [updated], unavailableNodeIds: [] }); });
    await waitFor(() => expect(screen.getByTestId('story-list').props.refreshing).toBe(false));
    await screen.unmount();
  });

  test('shows an unavailable error in a compact empty state when nodes cannot return Stories', async () => {
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [], unavailableNodeIds: ['node-a'] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }], instances: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Stories could not be loaded.')).toBeTruthy());
    expect(screen.queryByText('No Stories yet.')).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId('story-list').props.contentContainerStyle).flexGrow).toBeUndefined();
    await screen.unmount();
  });

  test('derives the visible Story list and unavailable state from the selected nodes', async () => {
    const alpha: Story = {
      id: 'story-a', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const beta: Story = { ...alpha, id: 'story-b', ownerNodeId: 'node-b', title: 'Beta' };
    const list = jest.fn().mockResolvedValue({ stories: [alpha, beta], unavailableNodeIds: ['node-b'] });
    mockRuntime.mockReturnValue({ api: { stories: { list } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }, { id: 'node-b', name: 'Node B', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    mockNodeFilter.mockReturnValue({ filter: { kind: 'selected', nodeIds: ['node-a'] }, setFilter: jest.fn() });

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(screen.queryByText('Beta')).toBeNull();
    expect(screen.queryByText('Stories could not be loaded.')).toBeNull();
    expect(list).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
    await screen.unmount();
  });

  test('dims and disables a Story when its owner node is offline', async () => {
    const story: Story = {
      id: 'story-offline', ownerNodeId: 'node-a', title: 'Offline Story', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'offline', health: 'unknown' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    const onOpen = jest.fn();

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={onOpen} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Offline Story')).toBeTruthy());
    expect(StyleSheet.flatten(screen.getByTestId('story-row-node-a:story-offline').props.style).opacity).toBe(0.5);
    expect(StyleSheet.flatten(screen.getByText('Offline Story').props.style).color).toBe(mobileLightColors.textMuted);
    expect((screen.getByTestId('story-icon-node-a:story-offline', { includeHiddenElements: true }).children[0] as unknown as { props: { stroke: string } }).props.stroke).toBe(mobileLightColors.textMuted);
    await fireEvent.press(screen.getByText('Offline Story'));
    expect(onOpen).not.toHaveBeenCalled();
    await screen.unmount();
  });

  test('highlights a Story node without selecting its expanded container in the wide master-detail pane', async () => {
    const story: Story = {
      id: 'story-selected', ownerNodeId: 'node-a', title: 'Selected Story', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox selected={{ nodeId: 'node-a', storyId: 'story-selected' }} onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Selected Story')).toBeTruthy());
    expect((screen.getByTestId('story-icon-node-a:story-selected', { includeHiddenElements: true }).children[0] as unknown as { props: { stroke: string } }).props.stroke).toBe(StyleSheet.flatten(screen.getByText('Selected Story').props.style).color);
    expect(StyleSheet.flatten(screen.getByTestId('story-row-node-a:story-selected').props.style)).toEqual(expect.objectContaining({
      backgroundColor: mobileLightColors.surface,
      borderColor: mobileLightColors.workbenchCardBorder,
    }));
    expect(StyleSheet.flatten(screen.getByTestId('story-node-node-a:story-selected').props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);
    await screen.unmount();
  });

  test('expands Story press feedback across the full row', async () => {
    const story: Story = {
      id: 'story-pressed', ownerNodeId: 'node-a', title: 'Pressed Story', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox selected={{ nodeId: 'node-a', storyId: story.id }} onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Pressed Story')).toBeTruthy());
    const row = screen.getByTestId('story-node-node-a:story-pressed');
    expect(StyleSheet.flatten(row.props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);
    await fireEvent(screen.getByText('Pressed Story'), 'pressIn');
    expect(StyleSheet.flatten(row.props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);
    await fireEvent(screen.getByText('Pressed Story'), 'pressOut');
    expect(StyleSheet.flatten(row.props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);
    await screen.unmount();
  });

  test('highlights only the linked AI Session node when a Story session is selected', async () => {
    const story: Story = {
      id: 'story-selected-session', ownerNodeId: 'node-a', title: 'Selected Session Story', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [{ id: 'instance-a', nodeId: 'node-a', name: 'Instance A' }],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({
      updatedAt: '2026-09-04T00:00:00.000Z',
      instances: [{ instanceId: 'instance-a', streamId: 'stream-a', aiSessions: {
        updatedAt: '2026-09-04T00:00:00.000Z',
        sessions: [{ id: 'session-a', agent: 'codex', storyId: story.id, title: 'Linked session', status: 'idle', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z', unread: false }],
      } }],
    }));

    const screen = await render(<StoryInbox selected={{ nodeId: 'node-a', storyId: story.id, instanceId: 'instance-a', sessionId: 'session-a' }} onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Selected Session Story')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Expand Selected Session Story'));
    await waitFor(() => expect(screen.getByText('Linked session')).toBeTruthy());
    expect(StyleSheet.flatten(screen.getByTestId('story-node-node-a:story-selected-session').props.style).backgroundColor).toBe('transparent');
    expect(StyleSheet.flatten(screen.getByTestId('story-session-node-a:story-selected-session:instance-a:session-a').props.style)).toEqual(expect.objectContaining({
      backgroundColor: mobileLightColors.workbenchSelectionBackground,
      borderRadius: 12,
      minHeight: 38,
      paddingLeft: 30,
      width: '100%',
    }));
    await screen.unmount();
  });

  test('keeps pinned, trigger, color, and unread marks at the end of Story session rows', async () => {
    const story: Story = {
      id: 'story-marks', ownerNodeId: 'node-a', title: 'Marked Session Story', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [{ id: 'instance-a', nodeId: 'node-a', name: 'Instance A' }],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({
      updatedAt: '2026-09-04T00:00:00.000Z',
      instances: [{ instanceId: 'instance-a', streamId: 'stream-a', aiSessions: {
        updatedAt: '2026-09-04T00:00:00.000Z',
        sessions: [{
          id: 'session-a', agent: 'codex', storyId: story.id, title: 'Marked session', status: 'idle',
          startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
          pinned: true, colorTags: ['red', 'green'], unread: true,
        }],
      } }],
    }));

    const screen = await render(<StoryInbox
      activeSessionTriggerKeys={new Set([sessionTriggerPresenceKey('instance-a', 'session-a')])}
      onEdit={jest.fn()}
      onNewSession={jest.fn()}
      onOpen={jest.fn()}
      onOpenDocument={jest.fn()}
      onOpenSession={jest.fn()}
    />);

    await waitFor(() => expect(screen.getByText('Marked Session Story')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Expand Marked Session Story'));
    await waitFor(() => expect(screen.getByText('Marked session')).toBeTruthy());
    const row = screen.getByTestId('story-session-node-a:story-marks:instance-a:session-a');
    const order = row.queryAll((node) => node.props.testID === 'story-session-copy' || node.props.testID === 'session-marks')
      .map((node) => node.props.testID);
    expect(order).toEqual(['story-session-copy', 'session-marks']);
    const lastChild = row.children[row.children.length - 1];
    expect(typeof lastChild === 'string' ? undefined : lastChild.props.testID).toBe('session-marks');

    const marks = within(row).getByTestId('session-marks');
    expect(within(marks).getByTestId('session-pin-mark')).toBeTruthy();
    expect(within(marks).getByTestId('session-trigger-mark')).toBeTruthy();
    expect(within(marks).getByTestId('session-color-marks')).toBeTruthy();
    expect(within(marks).getByTestId('session-unread-mark')).toBeTruthy();
    await screen.unmount();
  });

  test('mutes an archived Story title while keeping the Story selectable', async () => {
    const story: Story = {
      id: 'story-archived', ownerNodeId: 'node-a', title: 'Archived Story', actions: [], documents: [],
      archivedAt: '2026-09-05T00:00:00.000Z',
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    const onOpen = jest.fn();

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={onOpen} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Archived Story')).toBeTruthy());
    const titleStyle = StyleSheet.flatten(screen.getByText('Archived Story').props.style);
    expect(titleStyle.color).toBe(mobileLightColors.textMuted);
    expect(titleStyle.fontWeight).toBe('400');
    await fireEvent.press(screen.getByText('Archived Story'));
    expect(onOpen).toHaveBeenCalledWith(story);
    await screen.unmount();
  });

  test('manual mode exposes reorder handles and updates the rendered Story order', async () => {
    const alpha: Story = {
      id: 'story-a', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const beta: Story = { ...alpha, id: 'story-b', title: 'Beta' };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [alpha, beta], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }], instances: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    updateStoryViewPreferences({ manualKeys: ['node-a:story-a', 'node-a:story-b'], sortMode: 'manual' });

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('story-drag-handle')).toHaveLength(2));
    expect(screen.getAllByTestId(/^story-row-/).map((row) => row.props.testID)).toEqual(['story-row-node-a:story-a', 'story-row-node-a:story-b']);

    await fireEvent(screen.getAllByTestId('story-drag-handle')[0], 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });

    await waitFor(() => expect(screen.getAllByTestId(/^story-row-/).map((row) => row.props.testID)).toEqual(['story-row-node-a:story-b', 'story-row-node-a:story-a']));
    await screen.unmount();
  });

  test('pins the local assistant first, filters duplicate assistant Stories, and replaces archive/delete with hide', async () => {
    const ordinary: Story = {
      id: 'story-a', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const assistantStory: Story = { ...ordinary, id: 'story-assistant', title: 'Persisted Assistant Title' };
    const snapshot = {
      protocolVersion: '2026-11-29',
      nodeId: 'node-a',
      story: assistantStory,
      assistant: {
        storyId: assistantStory.id,
        targetInstanceId: 'instance-a',
        cwdFolderId: 'folder-assistant',
        revision: 3,
        createdAt: '2026-11-29T00:00:00.000Z',
        updatedAt: '2026-11-29T00:00:00.000Z',
      },
    };
    const hiddenSnapshot = {
      ...snapshot,
      assistant: { ...snapshot.assistant, revision: 4, hiddenAt: '2026-11-29T00:00:00.000Z' },
    };
    const hideLocalAssistant = jest.fn().mockResolvedValue(hiddenSnapshot);
    mockRuntime.mockReturnValue({ api: { stories: {
      list: jest.fn().mockResolvedValue({ stories: [assistantStory, ordinary], unavailableNodeIds: [] }),
      localAssistant: jest.fn().mockResolvedValue({ status: 'available', snapshot }),
      hideLocalAssistant,
    } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [{ id: 'instance-a', nodeId: 'node-a', name: 'Instance A' }],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    const onNewSession = jest.fn();

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={onNewSession} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getAllByText(ASSISTANT_STORY_TITLE)).toHaveLength(1));
    expect(screen.queryByText('Persisted Assistant Title')).toBeNull();
    expect(screen.getAllByTestId(/^story-row-/).map((row) => row.props.testID)).toEqual([
      'story-row-node-a:story-assistant',
      'story-row-node-a:story-a',
    ]);
    const assistantRow = within(screen.getByTestId('story-row-node-a:story-assistant'));
    expect(assistantRow.getByTestId('th-assistant-icon', { includeHiddenElements: true })).toBeTruthy();
    expect(assistantRow.getByLabelText('menu-hide-assistant')).toBeTruthy();
    expect(assistantRow.queryByLabelText('menu-archive')).toBeNull();
    expect(assistantRow.queryByLabelText('menu-delete')).toBeNull();

    await fireEvent.press(assistantRow.getByLabelText('menu-new-session'));
    expect(onNewSession).toHaveBeenCalledWith(assistantStory, { instanceId: 'instance-a', cwdFolderId: 'folder-assistant' });

    await fireEvent.press(assistantRow.getByLabelText('menu-hide-assistant'));
    await waitFor(() => expect(screen.queryByText(ASSISTANT_STORY_TITLE)).toBeNull());
    expect(hideLocalAssistant).toHaveBeenCalledWith({ expectedRevision: 3 });
    expect(screen.getByText('Alpha')).toBeTruthy();
    await screen.unmount();
  });

  test('does not pin a hidden local assistant while still excluding its Story', async () => {
    const assistantStory: Story = {
      id: 'story-assistant', ownerNodeId: 'node-a', title: 'Persisted Assistant Title', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const ordinary: Story = { ...assistantStory, id: 'story-a', title: 'Alpha' };
    const hiddenSnapshot = {
      protocolVersion: '2026-11-29',
      nodeId: 'node-a',
      story: assistantStory,
      assistant: {
        storyId: assistantStory.id,
        targetInstanceId: 'instance-a',
        cwdFolderId: 'folder-assistant',
        revision: 4,
        hiddenAt: '2026-11-29T00:00:00.000Z',
        createdAt: '2026-11-29T00:00:00.000Z',
        updatedAt: '2026-11-29T00:00:00.000Z',
      },
    };
    mockRuntime.mockReturnValue({ api: { stories: {
      list: jest.fn().mockResolvedValue({ stories: [assistantStory, ordinary], unavailableNodeIds: [] }),
      localAssistant: jest.fn().mockResolvedValue({ status: 'available', snapshot: hiddenSnapshot }),
    } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(screen.queryByText(ASSISTANT_STORY_TITLE)).toBeNull();
    await screen.unmount();
  });

  test('keeps a pinned unavailable assistant row when the local node is offline', async () => {
    mockRuntime.mockReturnValue({ api: { stories: {
      list: jest.fn().mockResolvedValue({ stories: [], unavailableNodeIds: [] }),
      localAssistant: jest.fn().mockResolvedValue({ status: 'unavailable', reason: 'local-node-offline', nodeId: 'node-a' }),
    } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'offline', health: 'unknown' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByTestId('story-assistant-unavailable')).toBeTruthy());
    expect(screen.getByText('Assistant is unavailable')).toBeTruthy();
    expect(within(screen.getByTestId('story-assistant-unavailable')).getByTestId('th-assistant-icon', { includeHiddenElements: true })).toBeTruthy();
    await screen.unmount();
  });

  test('hides the local assistant entry when the TH Assistant UI flag is disabled', async () => {
    const assistantStory: Story = {
      id: 'story-assistant', ownerNodeId: 'node-a', title: 'Persisted Assistant Title', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const ordinary: Story = { ...assistantStory, id: 'story-a', title: 'Alpha' };
    const snapshot = {
      protocolVersion: '2026-11-29',
      nodeId: 'node-a',
      story: assistantStory,
      assistant: {
        storyId: assistantStory.id,
        targetInstanceId: 'instance-a',
        cwdFolderId: 'folder-assistant',
        revision: 3,
        createdAt: '2026-11-29T00:00:00.000Z',
        updatedAt: '2026-11-29T00:00:00.000Z',
      },
    };
    mockFeatureEnabled.mockImplementation((flag) => flag !== 'thAssistant');
    mockRuntime.mockReturnValue({ api: { stories: {
      list: jest.fn().mockResolvedValue({ stories: [assistantStory, ordinary], unavailableNodeIds: [] }),
      localAssistant: jest.fn().mockResolvedValue({ status: 'available', snapshot }),
    } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));

    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(screen.queryByText(ASSISTANT_STORY_TITLE)).toBeNull();
    expect(screen.queryByTestId('story-row-node-a:story-assistant')).toBeNull();
    await screen.unmount();
  });

  test('commits a Story drag immediately in manual order', async () => {
    const alpha: Story = {
      id: 'story-a', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    const beta: Story = { ...alpha, id: 'story-b', title: 'Beta' };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [alpha, beta], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }], instances: [] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    updateStoryViewPreferences({ manualKeys: ['node-a:story-a', 'node-a:story-b'], sortMode: 'manual' });
    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('story-drag-handle')).toHaveLength(2));
    const handle = screen.getAllByTestId('story-drag-handle')[0];
    await act(async () => {
      const setHeight = (testID: string, height: number) => screen.getByTestId(testID).props.onLayout({ nativeEvent: { layout: { height } } });
      setHeight('story-row-node-a:story-a', 50);
      setHeight('story-node-node-a:story-a', 48);
      setHeight('story-row-node-a:story-b', 50);
      setHeight('story-node-node-a:story-b', 48);
      handle.props.onDragStart();
      handle.props.onDragMove(70);
    });

    expect(screen.getAllByTestId(/^story-row-/).map((row) => row.props.testID)).toEqual(['story-row-node-a:story-a', 'story-row-node-a:story-b']);

    try {
      await act(async () => { handle.props.onDragEnd(); });

      await waitFor(() => expect(screen.getAllByTestId(/^story-row-/).map((row) => row.props.testID)).toEqual(['story-row-node-a:story-b', 'story-row-node-a:story-a']));
      expect(screen.getAllByTestId(/^story-row-/).map((row) => row.props.testID)).toEqual(['story-row-node-a:story-b', 'story-row-node-a:story-a']);
    } finally {
      await screen.unmount();
    }
  });

  test('expands a Story into document and node-scoped AI Session rows', async () => {
    const story: Story = {
      id: 'story-1', ownerNodeId: 'node-a', title: 'Alpha', actions: [],
      documents: [{ title: 'Plan', storyPath: 'plan.md', revision: 'r1' }],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [{ id: 'instance-a', nodeId: 'node-a', name: 'Instance A' }],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({
      updatedAt: '2026-09-04T00:00:00.000Z',
      instances: [{ instanceId: 'instance-a', streamId: 'stream-a', aiSessions: {
        updatedAt: '2026-09-04T00:00:00.000Z',
        sessions: [
          { id: 'session-a', agent: 'codex', providerSessionId: 'provider-a', storyId: 'story-1', title: 'Build it', status: 'idle', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z', unread: false },
          { id: 'session-child', agent: 'codex', providerSessionId: 'provider-child', lineage: { kind: 'subagent', parentProviderSessionId: 'provider-a' }, title: 'Sub task', status: 'running', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:01:00.000Z', unread: false },
        ],
      } }],
    }));
    const onOpen = jest.fn();
    const onOpenDocument = jest.fn();
    const onOpenSession = jest.fn();
    const inbox = <StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={onOpen} onOpenDocument={onOpenDocument} onOpenSession={onOpenSession} />;
    const screen = await render(inbox);

    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(screen.queryByText('Plan')).toBeNull();
    expect(screen.queryByText('Build it')).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId('story-attention-node-a:story-1').props.style).backgroundColor).toBe(mobileLightColors.surface);
    expect(StyleSheet.flatten(screen.getByTestId('story-attention-ring-node-a:story-1').props.style).borderColor).toBe(mobileLightColors.primary);
    expect(screen.getByRole('button', { name: 'Alpha, Running' })).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Expand Alpha'));
    await waitFor(() => expect(screen.getByText('Plan')).toBeTruthy());
    expect(screen.queryByTestId('session-status')).toBeNull();
    expect(screen.queryByText('Sub task')).toBeNull();
    await fireEvent.press(screen.getByTestId('story-session-disclosure'));
    await waitFor(() => expect(screen.getByText('Sub task')).toBeTruthy());
    expect(screen.getByTestId('session-status')).toBeTruthy();
    await fireEvent.press(screen.getByText('Plan'));
    await fireEvent.press(screen.getByText('Build it'));
    await fireEvent.press(screen.getByText('Alpha'));

    expect(onOpenDocument).toHaveBeenCalledWith(story, story.documents[0]);
    expect(onOpenSession).toHaveBeenCalledWith(story, 'instance-a', 'session-a');
    expect(onOpen).toHaveBeenCalledWith(story);

    await screen.unmount();

    const reopened = await render(inbox);
    try {
      await waitFor(() => expect(reopened.getByText('Plan')).toBeTruthy());
      await fireEvent.press(reopened.getByLabelText('Collapse Alpha'));
      await waitFor(() => expect(reopened.queryByText('Plan')).toBeNull());
    } finally {
      await reopened.unmount();
    }
  });

  test('tracks the measured height of a default-expanded Story without clipping', async () => {
    const story: Story = {
      id: 'story-expanded', ownerNodeId: 'node-a', title: 'Expanded', actions: [],
      documents: [{ title: 'Plan', storyPath: 'plan.md', revision: 'r1' }],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({ updatedAt: '2026-09-04T00:00:00.000Z', instances: [] }));
    const inbox = <StoryInbox onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />;
    await toggleExpandedStoryKey('node-a:story-expanded');
    try {
      const screen = await render(inbox);
      await waitFor(() => expect(screen.getByText('Plan')).toBeTruthy());
      const content = screen.getByTestId('story-children-node-a:story-expanded-content');
      const height = () => getAnimatedStyle(screen.getByTestId('story-children-node-a:story-expanded')).height;

      await fireEvent(content, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 130 } } });
      await screen.rerender(inbox);
      expect(height()).toBe(130);

      await fireEvent(content, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 174 } } });
      await screen.rerender(inbox);
      expect(height()).toBe(174);
      await screen.unmount();
    } finally {
      await toggleExpandedStoryKey('node-a:story-expanded');
    }
  });

  test('starts a Story session with the latest linked session instance and folder', async () => {
    const story: Story = {
      id: 'story-1', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: {
      nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }],
      instances: [
        { id: 'instance-a', nodeId: 'node-a', name: 'Instance A', ready: true },
        { id: 'instance-b', nodeId: 'node-a', name: 'Instance B', ready: true },
      ],
    } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({
      updatedAt: '2026-09-04T00:03:00.000Z',
      instances: [
        { instanceId: 'instance-a', streamId: 'stream-a', aiSessions: { updatedAt: '2026-09-04T00:01:00.000Z', sessions: [
          { id: 'older', agent: 'codex', storyId: 'story-1', status: 'idle', cwd: '/workspace/old', cwdFolderId: 'folder-old', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:01:00.000Z', lastUserMessageAt: '2026-09-04T00:01:00.000Z', unread: false },
        ] } },
        { instanceId: 'instance-b', streamId: 'stream-b', aiSessions: { updatedAt: '2026-09-04T00:02:00.000Z', sessions: [
          { id: 'latest', agent: 'claude', storyId: 'story-1', status: 'idle', cwd: '/workspace/latest', cwdFolderId: 'folder-latest', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:02:00.000Z', lastUserMessageAt: '2026-09-04T00:02:00.000Z', unread: false },
        ] } },
      ],
    }));
    const onNewSession = jest.fn();
    const screen = await render(<StoryInbox onEdit={jest.fn()} onNewSession={onNewSession} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('menu-new-session'));

    expect(onNewSession).toHaveBeenCalledWith(story, {
      instanceId: 'instance-b',
      sessionId: 'latest',
      cwd: '/workspace/latest',
      cwdFolderId: 'folder-latest',
      agent: 'claude',
    });
    await screen.unmount();
  });

  test('exposes Story shortcuts for existing sessions, actions, and automations', async () => {
    const story: Story = {
      id: 'story-1', ownerNodeId: 'node-a', title: 'Alpha', actions: [], documents: [],
      createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    };
    mockRuntime.mockReturnValue({ api: { stories: { list: jest.fn().mockResolvedValue({ stories: [story], unavailableNodeIds: [] }) } } } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
    mockDirectories.mockReturnValue({ state: { nodes: [{ id: 'node-a', name: 'Node A', status: 'online', health: 'ok' }], instances: [{ id: 'instance-a', nodeId: 'node-a', name: 'Instance A' }] } } as unknown as ReturnType<typeof useActiveDirectories>);
    mockSessions.mockReturnValue(ControlPlaneAiSessionsSchema.parse({
      updatedAt: '2026-09-04T00:00:00.000Z', instances: [{ instanceId: 'instance-a', streamId: 'stream-a', aiSessions: {
        updatedAt: '2026-09-04T00:00:00.000Z', sessions: [{ id: 'session-a', agent: 'codex', status: 'idle', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z', unread: false }],
      } }],
    }));
    const onAddExisting = jest.fn();
    const onAddAction = jest.fn();
    const onAddAutomation = jest.fn();
    const screen = await render(<StoryInbox onAddAction={onAddAction} onAddAutomation={onAddAutomation} onAddExisting={onAddExisting} onEdit={jest.fn()} onNewSession={jest.fn()} onOpen={jest.fn()} onOpenDocument={jest.fn()} onOpenSession={jest.fn()} />);

    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('menu-add-existing'));
    await fireEvent.press(screen.getByLabelText('menu-add-action'));
    await fireEvent.press(screen.getByLabelText('menu-add-automation'));

    expect(onAddExisting).toHaveBeenCalledWith(story);
    expect(onAddAction).toHaveBeenCalledWith(story);
    expect(onAddAutomation).toHaveBeenCalledWith(story);
    await screen.unmount();
  });
});
