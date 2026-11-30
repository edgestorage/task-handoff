import { act, render } from '@testing-library/react-native';
import { ControlPlaneInstanceDirectoryEntrySchema } from '@task-handoff/protocol/control-plane-directory';
import { ASSISTANT_STORY_TITLE, AssistantStorySnapshotSchema } from '@task-handoff/protocol/assistant-stories';
import { StorySchema } from '@task-handoff/protocol/stories';
import { router } from 'expo-router';

import { StoryDetail } from '../src/stories/StoryDetail';
import { useMobileControlPlaneRuntime } from '../src/control-plane/use-mobile-control-plane-runtime';
import { useActiveDirectories } from '../src/directories/use-directories';
import { useActiveAiSessions, useActiveAiSessionsSnapshot } from '../src/ai-sessions/use-active-sessions';
import { useActiveStories } from '../src/stories/use-active-stories';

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
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => {
  const useMobileControlPlaneRuntime = jest.fn();
  return { useMobileControlPlaneRuntime, useOptionalMobileControlPlaneRuntime: useMobileControlPlaneRuntime };
});
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: jest.fn() }));
jest.mock('../src/ai-sessions/use-active-sessions', () => ({
  useActiveAiSessions: jest.fn(),
  useActiveAiSessionsSnapshot: jest.fn(),
}));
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
  id: 'story-assistant',
  ownerNodeId: 'node-1',
  title: 'Persisted Assistant Title',
  actions: [],
  documents: [],
  createdAt: '2026-09-05T00:00:00.000Z',
  updatedAt: '2026-09-05T00:00:00.000Z',
});
const snapshot = AssistantStorySnapshotSchema.parse({
  protocolVersion: '2026-11-29',
  nodeId: story.ownerNodeId,
  story,
  assistant: {
    storyId: story.id,
    targetInstanceId: instance.id,
    cwdFolderId: 'folder-assistant',
    revision: 2,
    createdAt: '2026-09-05T00:00:00.000Z',
    updatedAt: '2026-09-05T00:00:00.000Z',
  },
});

test('uses the assistant binding for new Sessions and replaces archive/delete with hide', async () => {
  const hiddenSnapshot = {
    ...snapshot,
    assistant: { ...snapshot.assistant, hiddenAt: '2026-09-06T00:00:00.000Z', revision: 3 },
  };
  const hideLocalAssistant = jest.fn().mockResolvedValue(hiddenSnapshot);
  const replaceLocalAssistant = jest.fn();
  jest.mocked(useActiveStories).mockReturnValue({
    controller: { replaceLocalAssistant },
    state: {
      stories: [],
      unavailableNodeIds: [],
      phase: 'ready',
      localAssistant: { status: 'available', snapshot },
      localAssistantPhase: 'ready',
    },
  } as unknown as ReturnType<typeof useActiveStories>);
  jest.mocked(useMobileControlPlaneRuntime).mockReturnValue({
    api: {
      stories: {
        get: jest.fn().mockResolvedValue(story),
        listAutomations: jest.fn().mockResolvedValue({ automations: [] }),
        hideLocalAssistant,
      },
    },
    storyCapability: true,
  } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  jest.mocked(useActiveDirectories).mockReturnValue({
    controlPlaneId: 'cp-1',
    state: { instances: [instance], nodes: [] },
  } as unknown as ReturnType<typeof useActiveDirectories>);
  jest.mocked(useActiveAiSessionsSnapshot).mockReturnValue({ instances: [] } as unknown as ReturnType<typeof useActiveAiSessionsSnapshot>);
  jest.mocked(useActiveAiSessions).mockReturnValue({
    actions: { close: jest.fn() },
    refresh: jest.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useActiveAiSessions>);

  const screen = await render(<StoryDetail nodeId="node-1" onOpenSession={jest.fn()} storyId={story.id} />);
  expect(await screen.findByText(ASSISTANT_STORY_TITLE)).toBeTruthy();
  expect(screen.queryByText('Persisted Assistant Title')).toBeNull();
  const menu = await screen.findByTestId('story-detail-menu');
  expect(menu.props.actions.map((action: { id: string }) => action.id)).toEqual([
    'new-session', 'add-existing', 'add-action', 'add-automation', 'close-sessions', 'hide-assistant',
  ]);

  await act(async () => {
    menu.props.onPressAction({ nativeEvent: { event: 'new-session' } });
  });
  expect(router.push).toHaveBeenCalledWith(expect.objectContaining({
    pathname: '/sessions/new',
    params: expect.objectContaining({
      instanceId: instance.id,
      storyId: story.id,
      cwdFolderId: 'folder-assistant',
    }),
  }));
  const sessionRoute = jest.mocked(router.push).mock.calls.at(-1)?.[0] as { params: Record<string, string> };
  expect(sessionRoute.params).not.toHaveProperty('worktreeSessionId');

  await act(async () => {
    menu.props.onPressAction({ nativeEvent: { event: 'hide-assistant' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  expect(hideLocalAssistant).toHaveBeenCalledWith({ expectedRevision: 2 });
  expect(replaceLocalAssistant).toHaveBeenCalledWith(hiddenSnapshot);
  expect(router.back).toHaveBeenCalled();
});
