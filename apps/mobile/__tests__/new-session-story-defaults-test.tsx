import * as SecureStore from 'expo-secure-store';
import { render, waitFor } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { NewSessionFormProps } from '../src/ai-sessions/new-session-types';

import NewAiSessionRoute from '../app/sessions/new';
import { clearAiSessionCreationPreferences } from '../src/ai-sessions/creation-preferences';
import { mobileSessionCreationInstanceStore } from '../src/session-creation/instance-selection';

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => { store.set(key, value); }),
    deleteItemAsync: jest.fn(async (key: string) => { store.delete(key); }),
  };
});

const mockParams: Record<string, string | undefined> = {};
const mockStoryState: {
  stories: { id: string; ownerNodeId: string }[];
  unavailableNodeIds: string[];
  phase: string;
  localAssistant?: unknown;
  localAssistantPhase: string;
} = { stories: [], unavailableNodeIds: [], phase: 'ready', localAssistantPhase: 'ready' };

const baseInstance = {
  runtime: { type: 'local' },
  workspace: { path: '/projects' },
  config: {},
  ready: true,
  connectionStatus: 'online',
  capabilities: {},
  modelSelection: {},
};
const mockInstances = [
  { ...baseInstance, id: 'local', nodeId: 'node-1', name: 'Local', availableAgents: [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude' }] },
  { ...baseInstance, id: 'docker', nodeId: 'node-1', name: 'Docker', availableAgents: [{ id: 'codex', name: 'Codex' }] },
  { ...baseInstance, id: 'other', nodeId: 'node-2', name: 'Other node', availableAgents: [{ id: 'codex', name: 'Codex' }] },
];
const mockDirectory = { controlPlaneId: 'cp-1', state: { nodes: [], instances: mockInstances } };
const mockFolders = ['root', 'last', 'bound', 'one'].map((id) => ({
  id, name: id, path: id === 'root' ? '/projects' : `/projects/${id}`, origin: 'user',
}));
const mockApi = {
  resources: {
    nodeLocalFolders: jest.fn(async () => mockFolders),
    instanceWorkspaceSource: jest.fn(async () => ({ type: 'local-folder', path: '/projects', localFolderId: 'root' })),
    models: jest.fn(async () => ({ models: [] })),
  },
  aiSessions: { workspace: jest.fn(async () => ({ availability: 'not-worktree' })) },
};

jest.mock('expo-router', () => ({ router: { replace: jest.fn() }, useLocalSearchParams: () => mockParams }));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: () => mockDirectory }));
jest.mock('../src/stories/use-active-stories', () => ({ useActiveStories: () => ({ state: mockStoryState }) }));
jest.mock('../src/instance-scope/use-instance-scope', () => ({ useInstanceScope: () => ({ scope: { kind: 'all' } }) }));
jest.mock('../src/components/MobileToast', () => ({ useMobileToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/components/ThAssistantPortrait', () => ({ ThAssistantPortrait: () => null, useAssistantPortraitFollow: () => ({ follow: false, touchHandlers: {} }) }));
jest.mock('../src/ai-sessions/use-story-session-folders', () => ({ useStorySessionFolders: (folders: unknown[]) => folders }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => ({ api: mockApi, coordinator: { register: jest.fn(() => () => undefined) } }),
  useOptionalMobileControlPlaneRuntime: () => ({ api: mockApi, coordinator: { register: jest.fn(() => () => undefined) } }),
}));
jest.mock('../src/control-plane/client', () => ({ createMobileControlPlaneClient: () => ({ api: mockApi }) }));
jest.mock('../src/control-plane/runtime', () => ({
  mobileProfileStore: { active: async () => ({ identity: { controlPlaneId: 'cp-1' } }) },
  mobileSecureStore: {},
}));
jest.mock('../src/ai-sessions/NewSessionForm', () => ({ NewSessionForm: (props: NewSessionFormProps) => {
  const { View } = jest.requireActual('react-native');
  return <View {...props} testID="form" />;
} }));

beforeEach(async () => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockStoryState.stories = [];
  mockStoryState.localAssistant = undefined;
  mockStoryState.localAssistantPhase = 'ready';
  (SecureStore as unknown as { __store: Map<string, string> }).__store.clear();
  mobileSessionCreationInstanceStore.clearProfile('cp-1');
  await clearAiSessionCreationPreferences('cp-1');
});

async function openComposer() {
  const screen = await render(<SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: 0 }}>
    <NewAiSessionRoute />
  </SafeAreaInsetsContext.Provider>);
  const form = () => screen.getByTestId('form');
  const props = () => form().props as NewSessionFormProps;
  return { screen, form, props };
}

function bindAssistantStory(cwdFolderId: string) {
  mockStoryState.localAssistant = {
    status: 'available',
    snapshot: {
      story: { id: 'story-assistant', ownerNodeId: 'node-1', title: 'Assistant' },
      assistant: { storyId: 'story-assistant', targetInstanceId: 'docker', cwdFolderId, revision: 1 },
    },
  };
}

test('assistant Story creation locks the bound instance, folder, and workspace', async () => {
  bindAssistantStory('bound');
  Object.assign(mockParams, { storyId: 'story-assistant', instanceId: 'local' });
  const { props } = await openComposer();

  await waitFor(() => expect(props().selectedFolderId).toBe('bound'));
  expect(props().instances.map((instance) => instance.id)).toEqual(['docker']);
  expect(props().selectedInstanceId).toBe('docker');
  expect(props().folders.map((folder) => folder.id)).toEqual(['bound']);
  expect(props().workspaceModeLocked).toBe(true);
  expect(props().workspaceMode).toBe('current-folder');
  expect(props().workspace).toBeUndefined();
  expect(props().selectedBranch).toBeUndefined();
  expect(mockApi.aiSessions.workspace).not.toHaveBeenCalled();
});

test.each([undefined, 'last'])('a missing assistant folder blocks creation with requested folder %s', async (cwdFolderId) => {
  bindAssistantStory('missing');
  Object.assign(mockParams, { storyId: 'story-assistant', instanceId: 'docker', cwdFolderId, message: 'hello' });
  const { props } = await openComposer();

  await waitFor(() => expect(mockApi.resources.nodeLocalFolders).toHaveBeenCalled());
  expect(props().folders).toEqual([]);
  expect(props().selectedFolderId).toBeUndefined();
  expect(props().disabled).toBe(true);
  expect(props().error).toBeTruthy();
  expect(mockApi.aiSessions.workspace).not.toHaveBeenCalled();
});
