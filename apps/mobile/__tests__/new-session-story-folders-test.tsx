import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { NewSessionFormProps } from '../src/ai-sessions/new-session-types';
import NewAiSessionRoute from '../app/sessions/new';

const mockParams: { instanceId: string; storyId?: string; cwdFolderId: string } = { instanceId: 'local', cwdFolderId: 'last' };
const mockStory = { id: 'story', ownerNodeId: 'node' };
const mockLocal = {
  id: 'local', nodeId: 'node', runtime: { type: 'local' }, workspace: { path: '/projects' }, config: {},
  ready: true, connectionStatus: 'online', availableAgents: [{ id: 'codex' }], capabilities: {}, modelSelection: {},
};
const mockDirectory = { controlPlaneId: 'cp', state: { nodes: [], instances: [
  mockLocal,
  { ...mockLocal, id: 'docker', runtime: { type: 'docker' } },
  { ...mockLocal, id: 'other', nodeId: 'other-node' },
] } };
const mockFolders = ['root', 'last', 'one', 'two', 'builtin'].map((id) => ({
  id, name: id, path: id === 'root' ? '/projects' : id === 'two' ? '/outside' : `/projects/${id}`,
  origin: id === 'builtin' ? 'builtin' : 'user',
}));
const mockApi = {
  resources: {
    node: jest.fn(),
    nodeLocalFolders: async () => mockFolders,
    instanceWorkspaceSource: async () => ({ type: 'local-folder', path: '/projects', localFolderId: 'root' }),
    models: async () => ({ models: [] }),
  },
  stories: { contextSettings: jest.fn() },
  aiSessions: { workspace: async () => ({ availability: 'not-worktree' }) },
};
const mockRuntime = { api: mockApi, storyCapability: true, coordinator: { register: jest.fn() } };

jest.mock('expo-router', () => ({ useLocalSearchParams: () => mockParams }));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: () => mockDirectory }));
jest.mock('../src/ai-sessions/use-active-sessions', () => ({ useActiveAiSessionsSnapshot: () => undefined }));
jest.mock('../src/stories/use-active-stories', () => ({ useActiveStories: () => ({ state: { stories: [mockStory] } }) }));
jest.mock('../src/instance-scope/use-instance-scope', () => ({ useInstanceScope: () => ({ scope: { kind: 'all' } }) }));
jest.mock('../src/components/MobileToast', () => ({ useMobileToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/components/ThAssistantPortrait', () => ({ useAssistantPortraitFollow: () => ({}) }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime, useOptionalMobileControlPlaneRuntime: () => mockRuntime,
}));
jest.mock('../src/control-plane/client', () => ({ createMobileControlPlaneClient: () => ({ api: mockApi }) }));
jest.mock('../src/control-plane/runtime', () => ({ mobileProfileStore: { active: async () => ({ identity: { controlPlaneId: 'cp' } }) }, mobileSecureStore: {} }));
jest.mock('../src/ai-sessions/NewSessionForm', () => ({ NewSessionForm: (props: NewSessionFormProps) => {
  const { View } = jest.requireActual('react-native');
  return <View {...props} testID="form" />;
} }));

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.storyId = 'story';
  mockRuntime.coordinator.register.mockImplementation((domain) => { void domain.start(); return domain.stop; });
  mockApi.resources.node.mockResolvedValue({ capabilities: { agent: { capabilities: { stories: { contextSettings: { settings: true, projects: true } } } } } });
  mockApi.stories.contextSettings.mockResolvedValue({ storyId: 'story', projectFolderIds: ['two', 'missing', 'one', 'two'] });
});

async function openComposer() {
  const screen = await render(<SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: 0 }}>
    <NewAiSessionRoute />
  </SafeAreaInsetsContext.Provider>);
  const form = () => screen.getByTestId('form');
  const ids = () => (form().props as NewSessionFormProps).folders.map((folder) => folder.id);
  await waitFor(() => expect(form().props.selectedFolderId).toBe('last'));
  return { form, ids };
}

test('Story order updates only the picker, including when settings arrive after a manual choice', async () => {
  let resolveSettings!: (settings: unknown) => void;
  mockApi.stories.contextSettings.mockReturnValueOnce(new Promise((resolve) => { resolveSettings = resolve; }));
  const { form, ids } = await openComposer();
  expect(mockApi.stories.contextSettings).toHaveBeenCalledWith('story', 'node', expect.anything());
  await fireEvent(form(), 'folderChange', 'root');
  await act(async () => resolveSettings({ storyId: 'story', projectFolderIds: ['two', 'missing', 'one', 'two'] }));
  expect(ids()).toEqual(['two', 'one', 'builtin', 'root', 'last']);
  expect(form().props.selectedFolderId).toBe('root');

  mockApi.stories.contextSettings.mockResolvedValueOnce({ storyId: 'story', projectFolderIds: ['one'] });
  const domain = mockRuntime.coordinator.register.mock.calls[0][0];
  domain.onEvent({ topic: 'stories', type: 'story.changed', scope: { nodeId: 'node' }, payload: { nodeId: 'node', storyId: 'story', change: 'updated' } });
  await waitFor(() => expect(ids()).toEqual(['one', 'builtin', 'root', 'last', 'two']));
  expect(form().props.selectedFolderId).toBe('root');
});

test('only offers instances on the Story owner node and keeps Story folder ordering', async () => {
  const { form, ids } = await openComposer();
  expect(ids()).toEqual(['two', 'one', 'builtin', 'root', 'last']);
  expect((form().props as NewSessionFormProps).instances.map((instance) => instance.id)).toEqual(['local', 'docker']);
  await fireEvent(form(), 'instanceChange', 'docker');
  await waitFor(() => expect(ids()).toEqual(['one', 'builtin', 'root', 'last']));
  expect(form().props.selectedFolderId).toBe('root');
  await fireEvent(form(), 'instanceChange', 'other');
  await waitFor(() => expect((form().props as NewSessionFormProps).selectedInstanceId).toBe('local'));
  await waitFor(() => expect(ids()).toEqual(['two', 'one', 'builtin', 'root', 'last']));
  expect(mockApi.resources.node).not.toHaveBeenCalledWith('other-node', expect.anything());
});

test('missing project capability keeps the original choices without requesting settings', async () => {
  mockApi.resources.node.mockResolvedValueOnce({ capabilities: {} });
  const { ids } = await openComposer();
  expect(ids()).toEqual(mockFolders.map((folder) => folder.id));
  expect(mockApi.stories.contextSettings).not.toHaveBeenCalled();
});

test('ordinary sessions do not subscribe to Story changes or read project settings', async () => {
  mockParams.storyId = undefined;
  const { ids } = await openComposer();
  expect(ids()).toEqual(mockFolders.map((folder) => folder.id));
  expect(mockRuntime.coordinator.register).not.toHaveBeenCalled();
  expect(mockApi.resources.node).not.toHaveBeenCalled();
  expect(mockApi.stories.contextSettings).not.toHaveBeenCalled();
});

test('the folder picker remains usable if Story settings fail to load', async () => {
  mockApi.stories.contextSettings.mockRejectedValueOnce(new Error('offline'));
  const { form, ids } = await openComposer();
  expect(ids()).toEqual(mockFolders.map((folder) => folder.id));
  await fireEvent(form(), 'folderChange', 'one');
  expect(form().props.selectedFolderId).toBe('one');
});
