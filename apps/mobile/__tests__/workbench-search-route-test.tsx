import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import WorkbenchSearchRoute from '../app/workbench-search';

const mockRuntime = { api: {}, aiSessionsCapability: true, storyCapability: true, phase: 'ready' };
const mockSearchHistory = jest.fn();
const mockAiRuntime = { client: { aiSessions: { searchHistory: mockSearchHistory } }, controlPlaneId: 'control-plane' };

jest.mock('expo-router', () => ({ router: { back: jest.fn(), canGoBack: () => true, replace: jest.fn() } }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({ useMobileControlPlaneRuntime: () => mockRuntime }));
jest.mock('../src/ai-sessions/use-active-sessions', () => ({
  useActiveAiSessions: () => ({ state: mockAiSessions }),
  useActiveAiSessionsRuntime: () => mockAiRuntime,
}));
jest.mock('../src/app-sessions/use-active-app-sessions', () => ({ useActiveAppSessions: () => ({ state: mockAppSessions }) }));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: () => ({ state: mockDirectory }) }));
jest.mock('../src/stories/use-active-stories', () => ({ useActiveStories: () => ({ state: mockStories }) }));

const mockAiSessions = {
  sync: { phase: 'ready' },
  snapshot: { instances: [
    { instanceId: 'old-instance', aiSessions: { sessions: [{ id: 'same-id', title: 'Release review', updatedAt: '2026-01-01' }] } },
    { instanceId: 'new-instance', aiSessions: { sessions: [
      { id: 'same-id', title: 'Release review', updatedAt: '2026-01-02' },
      { id: 'private-side-chat', title: 'Release side chat', lineage: { kind: 'side-chat' } },
    ] } },
  ] },
};
const mockAppSessions = {
  sync: { phase: 'ready' },
  snapshot: { instances: [{ instanceId: 'new-instance', appSessions: { sessions: [{ id: 'terminal-id', title: 'Release terminal' }] } }] },
};
const mockDirectory = { phase: 'ready', nodes: [], instances: [
  { id: 'old-instance', name: 'Archive runner', nodeId: 'node' },
  { id: 'new-instance', name: 'Release runner', nodeId: 'node' },
] };
const mockStories = { phase: 'ready', stories: [
  { id: 'release-story', title: 'Release checklist', ownerNodeId: 'node' },
  { id: 'archive-story', title: 'Release archived', ownerNodeId: 'node', archivedAt: '2026-01-01' },
] };

function SearchScreen() {
  return <SafeAreaProvider initialMetrics={{ frame: { height: 800, width: 400, x: 0, y: 0 }, insets: { top: 20, bottom: 10, left: 0, right: 0 } }}>
    <WorkbenchSearchRoute />
  </SafeAreaProvider>;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSearchHistory.mockReset();
  Object.assign(mockRuntime, { api: {}, aiSessionsCapability: true, storyCapability: true });
});

test('keeps the search header and results inside the safe area', async () => {
  const screen = await render(<SearchScreen />);
  const safeArea = StyleSheet.flatten(screen.getByTestId('workbench-search-safe-area').props.style);

  expect(safeArea).toEqual(expect.objectContaining({
    paddingBottom: 10,
    paddingLeft: 0,
    paddingRight: 0,
    paddingTop: 20,
  }));
  expect(screen.getByLabelText('Global search')).toBeTruthy();
});

test('searches all four groups by title and opens the exact same-title result', async () => {
  const screen = await render(<SearchScreen />);
  const input = screen.getByLabelText('Global search');
  expect(input.props.autoFocus).toBe(true);
  expect(screen.getByText('Recent')).toBeTruthy();
  const recent = screen.getAllByRole('button', { name: /^Release review / });
  expect(recent).toEqual([
    screen.getByRole('button', { name: 'Release review Release runner' }),
    screen.getByRole('button', { name: 'Release review Archive runner' }),
  ]);
  await fireEvent.changeText(input, ' RELEASE ');
  expect(screen.getAllByText('Release review')).toHaveLength(2);
  expect(mockSearchHistory).not.toHaveBeenCalled();
  expect(screen.getByText('Release checklist')).toBeTruthy();
  expect(screen.getByText('Release terminal')).toBeTruthy();
  expect(screen.queryByText('Release side chat')).toBeNull();
  expect(screen.queryByText('Release archived')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Release review Archive runner' }));
  expect(router.replace).toHaveBeenCalledWith({ pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId: 'old-instance', sessionId: 'same-id' } });
});

test('matches an instance name without treating session subtitles as titles', async () => {
  const screen = await render(<SearchScreen />);
  await fireEvent.changeText(screen.getByLabelText('Global search'), 'release runner');
  expect(screen.getByText('Instances')).toBeTruthy();
  expect(screen.queryByText('Release review')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Release runner node' }));
  expect(router.replace).toHaveBeenCalledWith({ pathname: '/instances/[instanceId]', params: { instanceId: 'new-instance' } });
});

test('cancels without replacing the underlying tab', async () => {
  const screen = await render(<SearchScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();
});

test('hides unsupported groups and drops the old results on Control Plane change', async () => {
  mockRuntime.storyCapability = false;
  const screen = await render(<SearchScreen />);
  expect(screen.queryByText('Release checklist')).toBeNull();
  mockRuntime.api = {};
  await screen.rerender(<SearchScreen />);
  expect(screen.queryByLabelText('Global search')).toBeNull();
  await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
});

test('keeps an explicit history search and opens the matched archived turn', async () => {
  mockSearchHistory.mockResolvedValue({
    hits: [{ archived: true, instanceId: 'new-instance', sessionId: 'archived-release', snippet: '…needle in history…', title: 'Archived release', turnId: 'turn-release', updatedAt: '2026-12-01T00:00:00.000Z' }],
    coverage: { failed: 0, limited: false, offline: 0, searched: 1, timedOut: 0, unsupported: 0 },
  });
  const screen = await render(<SearchScreen />);
  await fireEvent.changeText(screen.getByLabelText('Global search'), 'Release');
  expect(screen.getAllByText('Release review')).toHaveLength(2);
  await fireEvent.press(screen.getByRole('button', { name: 'Search message history' }));
  expect(mockSearchHistory).toHaveBeenCalledWith('Release', expect.any(AbortSignal));
  await waitFor(() => expect(screen.getByText('Archived release')).toBeTruthy());
  await fireEvent.press(screen.getByRole('button', { name: /Archived release/ }));
  expect(router.replace).toHaveBeenCalledWith({
    pathname: '/history/[instanceId]/[historyId]',
    params: { historyId: 'archived-release', instanceId: 'new-instance', turnId: 'turn-release' },
  });
});

test('opens an active history hit at its matched turn', async () => {
  mockSearchHistory.mockResolvedValue({
    hits: [{ archived: false, instanceId: 'new-instance', sessionId: 'active-release', snippet: '…needle in active reply…', title: 'Active release', turnId: 'turn-active', updatedAt: '2026-12-02T00:00:00.000Z' }],
    coverage: { failed: 0, limited: false, offline: 0, searched: 1, timedOut: 0, unsupported: 0 },
  });
  const screen = await render(<SearchScreen />);
  await fireEvent.changeText(screen.getByLabelText('Global search'), 'needle');
  await fireEvent.press(screen.getByRole('button', { name: 'Search message history' }));
  await waitFor(() => expect(screen.getByText('Active release')).toBeTruthy());
  await fireEvent.press(screen.getByRole('button', { name: /Active release/ }));
  expect(router.replace).toHaveBeenCalledWith({
    pathname: '/sessions/[instanceId]/[sessionId]',
    params: { instanceId: 'new-instance', sessionId: 'active-release', turnId: 'turn-active' },
  });
});
