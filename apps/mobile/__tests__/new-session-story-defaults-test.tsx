import * as SecureStore from 'expo-secure-store';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { NewSessionFormProps } from '../src/ai-sessions/new-session-types';

import NewAiSessionRoute from '../app/sessions/new';
import { aiSessionCreationAgentFor, clearAiSessionCreationPreferences, getAiSessionCreationPreferences, rememberAiSessionCreationAgent } from '../src/ai-sessions/creation-preferences';
import { localAssistantSessionDefaults } from '../src/stories/local-assistant-story';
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
  admin: { getSettings: jest.fn(async () => ({ mentionTrigger: '@' })) },
  resources: {
    nodeLocalFolders: jest.fn(async () => mockFolders),
    instanceWorkspaceSource: jest.fn(async (): Promise<{ type: string; path?: string; localFolderId?: string }> => ({ type: 'local-folder', path: '/projects', localFolderId: 'root' })),
    models: jest.fn(async () => ({ models: [] })),
  },
  aiSessions: {
    workspace: jest.fn(async () => ({ availability: 'not-worktree' })),
    create: jest.fn(async () => ({ aiSessionId: 'created' })),
  },
};

jest.mock('expo-router', () => ({ router: { replace: jest.fn() }, useLocalSearchParams: () => mockParams }));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: () => mockDirectory }));
const mockSessions = { instances: [] };
jest.mock('../src/ai-sessions/use-active-sessions', () => ({ useActiveAiSessionsSnapshot: () => mockSessions }));
jest.mock('../src/stories/use-active-stories', () => ({ useActiveStories: () => ({ state: mockStoryState }) }));
jest.mock('../src/instance-scope/use-instance-scope', () => ({ useInstanceScope: () => ({ scope: { kind: 'all' } }) }));
jest.mock('../src/components/MobileToast', () => ({ useMobileToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/components/ThAssistantPortrait', () => ({ ThAssistantPortrait: () => null, useAssistantPortraitFollow: () => ({ follow: false, touchHandlers: {} }) }));
jest.mock('../src/ai-sessions/use-story-session-folders', () => ({ useStorySessionFolders: (folders: unknown[]) => folders }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => ({ api: mockApi, controlPlaneId: 'cp-1', phase: 'connected', coordinator: { register: jest.fn(() => () => undefined) } }),
  useOptionalMobileControlPlaneRuntime: () => ({ api: mockApi, coordinator: { register: jest.fn(() => () => undefined) } }),
}));
jest.mock('../src/control-plane/client', () => ({ createMobileControlPlaneClient: () => ({ api: mockApi }) }));
jest.mock('../src/control-plane/runtime', () => ({
  mobileCreateRequestStore: { getOrCreate: async () => 'request', clear: jest.fn() },
  mobileProfileStore: { active: async () => ({ identity: { controlPlaneId: 'cp-1' } }) },
  mobileSecureStore: {},
}));
jest.mock('../src/ai-sessions/NewSessionForm', () => ({ NewSessionForm: (props: NewSessionFormProps) => {
  const { View } = jest.requireActual('react-native');
  return <View {...props} testID="form" />;
} }));

beforeEach(async () => {
  jest.clearAllMocks();
  mockInstances[0].capabilities = {};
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

test.each([true, false])('new session allows session mentions independently of workspace file support (%s)', async (files) => {
  mockInstances[0].capabilities = {
    aiSessionCreationMentions: files, aiSessionResourceMentions: true,
    aiSessionProviders: [{ agent: 'codex', actions: {}, timeline: {}, mentions: { files: true, aiSessions: true, references: { aiSessions: true } } }],
  };
  mockApi.resources.instanceWorkspaceSource.mockResolvedValueOnce({ type: 'local-folder' });
  Object.assign(mockParams, { instanceId: 'local', message: '@' });
  const { form, props } = await openComposer();
  await waitFor(() => expect(props().folders.map((folder) => folder.id)).toEqual(mockFolders.map((folder) => folder.id)));
  expect(props().selectedFolderId).toBeUndefined();
  await fireEvent(form(), 'folderChange', 'root');
  await waitFor(() => expect(props().mentionContext?.cwd).toBe('/projects'));
  expect(props().mentionTrigger).toBe('@');
  expect(props().mentionContext).toMatchObject({
    capabilities: { files, aiSessions: true }, sessions: mockSessions,
    creation: { workspaceSelection: { type: 'current' } },
  });
  expect(props().busy).toBe(false);
  expect(props().disabled).toBe(false);
  expect(props().selectedFolderId).toBe('root');
});

test.each(['managed', 'unavailable'])('v0.0.84 local workspace never sends a project id when the source is %s', async (source) => {
  if (source === 'managed') mockApi.resources.instanceWorkspaceSource.mockResolvedValueOnce({ type: 'managed' });
  else mockApi.resources.instanceWorkspaceSource.mockRejectedValueOnce(new Error('no local folder source'));
  Object.assign(mockParams, { instanceId: 'local' });
  const { props } = await openComposer();
  await waitFor(() => expect(props().selectedFolderId).toBe('__instance_workspace__'));
  expect(props().folders).toHaveLength(1);
  expect(props().folders[0]?.cwdFolderId).toBeUndefined();
});

test('a removed primary folder does not select a different project at the same path', async () => {
  mockApi.resources.instanceWorkspaceSource.mockResolvedValueOnce({ type: 'local-folder', path: '/projects', localFolderId: 'removed' });
  Object.assign(mockParams, { instanceId: 'local' });
  const { props } = await openComposer();
  await waitFor(() => expect(props().folders).toHaveLength(mockFolders.length));
  expect(props().selectedFolderId).toBeUndefined();
});

test('first message sends the selected session reference and its trimmed text range', async () => {
  mockInstances[0].capabilities = {
    aiSessionMessageMentions: true, aiSessionResourceMentions: true,
    aiSessionProviders: [{ agent: 'codex', actions: {}, timeline: {}, mentions: { aiSessions: true, references: { aiSessions: true } } }],
  };
  Object.assign(mockParams, { instanceId: 'local' });
  const { form, props } = await openComposer();
  await waitFor(() => expect(props().selectedFolderId).toBe('root'));
  await waitFor(() => expect(props().busy).toBe(false));
  const reference = { kind: 'ai-session', name: 'Planner', path: 'session://ins_0000000000001/ses_0000000000001' };
  await fireEvent(form(), 'messageChange', '  @Planner follow up', [{ start: 2, end: 10, reference }]);
  await fireEvent(form(), 'create');
  await waitFor(() => expect(mockApi.aiSessions.create).toHaveBeenCalledWith('local', expect.objectContaining({
    message: '@Planner follow up', references: [reference], mentions: [{ start: 0, end: 8, reference }],
  })));
});

test('Story new session restores the inherited agent and only offers instances on the Story owner node', async () => {
  mockStoryState.stories = [{ id: 'story-1', ownerNodeId: 'node-1' }];
  await rememberAiSessionCreationAgent('cp-1', 'codex');
  Object.assign(mockParams, { storyId: 'story-1', instanceId: 'local', cwdFolderId: 'last', agent: 'claude' });

  const { props } = await openComposer();

  await waitFor(() => expect(props().selectedFolderId).toBe('last'));
  expect(props().selectedAgent).toBe('claude');
  expect(props().instances.map((instance) => instance.id)).toEqual(['local', 'docker']);
  expect(props().selectedInstanceId).toBe('local');
});

test('remembered creation agent is restored and updated when selecting another agent', async () => {
  await rememberAiSessionCreationAgent('cp-1', 'claude');
  Object.assign(mockParams, { instanceId: 'local' });
  const { form, props } = await openComposer();

  await waitFor(() => expect(props().selectedAgent).toBe('claude'));
  await fireEvent(form(), 'agentChange', 'codex');

  await waitFor(() => expect(props().selectedAgent).toBe('codex'));
  expect(aiSessionCreationAgentFor(getAiSessionCreationPreferences(), 'cp-1')).toBe('codex');
});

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

test('assistant defaults inherit agent and cwd only when the newest session matches the binding', () => {
  const snapshot = {
    story: { id: 'story-assistant', ownerNodeId: 'node-1', title: 'Assistant' },
    assistant: { storyId: 'story-assistant', targetInstanceId: 'docker', cwdFolderId: 'bound', revision: 1 },
  } as Parameters<typeof localAssistantSessionDefaults>[0];
  const sessionsForFolder = (cwdFolderId: string) => ({
    updatedAt: '2026-09-04T00:03:00.000Z',
    instances: [{
      instanceId: 'docker',
      streamId: 'stream-docker',
      aiSessions: {
        updatedAt: '2026-09-04T00:03:00.000Z',
        sessions: [
          { id: 'old', agent: 'codex', storyId: 'story-assistant', cwd: '/workspace/old', cwdFolderId: 'other', status: 'idle', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:01:00.000Z', lastUserMessageAt: '2026-09-04T00:01:00.000Z', unread: false },
          { id: 'latest', agent: 'claude', storyId: 'story-assistant', cwd: '/workspace/bound', cwdFolderId, status: 'idle', startedAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:02:00.000Z', lastUserMessageAt: '2026-09-04T00:02:00.000Z', unread: false },
        ],
      },
    }],
  }) as unknown as Parameters<typeof localAssistantSessionDefaults>[3];

  expect(localAssistantSessionDefaults(snapshot, mockInstances, 'node-1', sessionsForFolder('bound'))).toEqual({
    instanceId: 'docker',
    cwdFolderId: 'bound',
    agent: 'claude',
    cwd: '/workspace/bound',
  });
  expect(localAssistantSessionDefaults(snapshot, mockInstances, 'node-1', sessionsForFolder('stale-folder'))).toEqual({
    instanceId: 'docker',
    cwdFolderId: 'bound',
  });
});
