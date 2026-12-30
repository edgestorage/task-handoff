import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import type { ControlPlaneAiSessions, ControlPlaneClient } from '@task-handoff/control-plane-client';
import { normalizeAiSessionMentionCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import type { ComposerSpan } from '@task-handoff/control-plane-client';

import { ComposerMentionMenu, NativeComposerInput, useComposerMentionPicker, useNativeComposerInput } from '../src/ai-sessions/NativeComposerInput';
import { useComposerMentions, type ComposerMentionContext } from '../src/ai-sessions/use-composer-mentions';
import { SessionComposer } from '../src/ai-sessions/SessionComposer';
import { mobileSessionInputs } from '../src/th-mini-apps/session-input';
import { useSharedValue } from 'react-native-reanimated';

const mockReplace = jest.fn().mockResolvedValue(true);
const mockIsCurrent = jest.fn().mockResolvedValue(true);
const mockBlur = jest.fn().mockResolvedValue(undefined);
const mockFocus = jest.fn().mockResolvedValue(undefined);
jest.mock('../modules/task-handoff-composer', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { NativeComposer: React.forwardRef(function MockNativeComposer(props: object, ref) {
    React.useImperativeHandle(ref, () => ({ blurInput: mockBlur, focusInput: mockFocus, replaceRange: mockReplace, isCurrent: mockIsCurrent }));
    return <View {...props} />;
  }) };
});

const skill = { kind: 'skill' as const, name: 'review', path: '/workspace/.agents/skills/review/SKILL.md' };
const file = { kind: 'file' as const, name: 'review', path: 'docs/review' };
const capabilities = normalizeAiSessionMentionCapabilities({ agent: 'codex', actions: {}, timeline: {}, mentions: { files: true, skills: true, references: { files: true } } });
const resourceCapabilities = normalizeAiSessionMentionCapabilities({
  agent: 'codex',
  actions: {},
  timeline: {},
  mentions: { terminal: true, aiSessions: true, references: { terminal: true, aiSessions: true } },
});
const terminal = {
  kind: 'terminal' as const,
  name: 'Build shell',
  description: 'running',
  path: 'terminal://ins_0000000000001/app_0000000000001',
  status: 'running' as const,
  cwd: '/workspace',
};
const aiSession = {
  kind: 'ai-session' as const,
  name: 'Planner',
  description: 'Builder · codex',
  path: 'session://ins_0000000000001/ses_0000000000001',
  status: 'waiting' as const,
  cwd: '/workspace',
};

function fixture() {
  const mentionCatalog = jest.fn().mockResolvedValue({ candidates: [skill], diagnostics: [] });
  const searchMentionFiles = jest.fn().mockImplementation((_instance, _session, query) => Promise.resolve({ query, candidates: [file] }));
  const creationMentionFiles = jest.fn().mockImplementation((_instance, input) => Promise.resolve({ query: input.query, candidates: [file] }));
  const resourceMentionCatalog = jest.fn().mockImplementation((_instance, _session, query) => Promise.resolve({ query, candidates: [terminal, aiSession] }));
  const client = { aiSessions: { mentionCatalog, searchMentionFiles, creationMentionFiles, resourceMentionCatalog } } as unknown as ControlPlaneClient;
  return { mentionCatalog, searchMentionFiles, creationMentionFiles, resourceMentionCatalog, client };
}

beforeEach(() => jest.clearAllMocks());

test('native editor fills the measured input frame with explicit dimensions', async () => {
  const editor = await renderHook(() => useNativeComposerInput({ enabled: true, text: '', onChange: () => undefined }));
  const screen = await render(<NativeComposerInput
    registerInput={editor.result.current.registerInput}
    document={editor.result.current.document}
    onSnapshot={editor.result.current.onSnapshot}
    editable
    inputLabel="Prompt"
    placeholder="Prompt"
    verticalAlignment="center"
    onFocusChange={() => undefined}
    testID="native"
  />);
  await fireEvent(screen.getByTestId('native-frame'), 'layout', { nativeEvent: { layout: { height: 67, width: 311, x: 0, y: 0 } } });
  expect(StyleSheet.flatten(screen.getByTestId('native').props.style)).toMatchObject({ height: 67, width: 311 });
  expect(screen.getByTestId('native').props.verticalAlignment).toBe('center');
});

test('native editor can release its native first responder', async () => {
  const editor = await renderHook(() => useNativeComposerInput({ enabled: true, text: '', onChange: () => undefined }));
  const screen = await render(<NativeComposerInput
    registerInput={editor.result.current.registerInput}
    document={editor.result.current.document}
    onSnapshot={editor.result.current.onSnapshot}
    editable
    inputLabel="Prompt"
    placeholder="Prompt"
    onFocusChange={() => undefined}
    testID="native"
  />);
  await fireEvent(screen.getByTestId('native-frame'), 'layout', { nativeEvent: { layout: { height: 67, width: 311, x: 0, y: 0 } } });

  await act(async () => { editor.result.current.blur(); });

  expect(mockBlur).toHaveBeenCalledTimes(1);
});

test('native editor receives the exact selection and target, without echoing edits or submitting', async () => {
  const { client, mentionCatalog, searchMentionFiles } = fixture();
  const submit = jest.fn();
  const initialText = '\u{1f600} @re @review';
  const context = { client, instanceId: 'i', sessionId: 's', cwd: '/workspace', capabilities };
  function Editor() {
    const [draft, setDraft] = useState<{ text: string; mentions?: ComposerSpan[] }>({ text: initialText });
    const editor = useNativeComposerInput({ enabled: true, ...draft, onChange: (text, mentions) => setDraft({ text, mentions }) });
    const mentions = useComposerMentionPicker({ context, editor, enabled: true, trigger: '@' });
    return <>
      <ComposerMentionMenu mentions={mentions} />
      <NativeComposerInput registerInput={editor.registerInput} document={editor.document} onSnapshot={editor.onSnapshot} editable inputLabel="Prompt" placeholder="Prompt" onMenuKey={mentions.onKey} onFocusChange={() => undefined} testID="native" />
      <Pressable onPress={() => editor.runWhenCurrent(() => submit(draft))}><Text>Submit</Text></Pressable>
      <Pressable onPress={() => setDraft({ text: initialText })}><Text>Reset</Text></Pressable>
    </>;
  }
  const screen = await render(<Editor />);
  await fireEvent(screen.getByTestId('native-frame'), 'layout', { nativeEvent: { layout: { height: 67, width: 311, x: 0, y: 0 } } });
  const publish = (snapshot: object) => fireEvent(screen.getByTestId('native'), 'snapshot', { nativeEvent: snapshot });
  const initial = { generation: 0, revision: 1, text: initialText, start: 6, end: 6, mentions: [], composing: false };
  await publish({ ...initial, composing: true });
  expect(screen.queryByTestId('session-composer-mentions')).toBeNull();
  await fireEvent.press(screen.getByText('Submit'));
  expect(mockIsCurrent).not.toHaveBeenCalled();
  await publish({ ...initial, revision: 2 });
  await waitFor(() => expect(screen.getByRole('button', { name: `review, ${skill.path}` })).toBeTruthy());
  await waitFor(() => expect(screen.getByRole('button', { name: `review, ${file.path}` })).toBeTruthy());
  expect(mentionCatalog).toHaveBeenCalledWith('i', 's', expect.anything());
  expect(searchMentionFiles).toHaveBeenCalledWith('i', 's', 're', expect.anything());
  expect((client.aiSessions as unknown as { resourceMentionCatalog: jest.Mock }).resourceMentionCatalog).not.toHaveBeenCalled();
  await fireEvent(screen.getByTestId('native'), 'menuKey', { nativeEvent: { key: 'next' } });
  expect(screen.getByRole('button', { name: `review, ${skill.path}`, selected: true })).toBeTruthy();
  await fireEvent(screen.getByTestId('native'), 'menuKey', { nativeEvent: { key: 'select' } });
  const [revision, start, end, replacement] = mockReplace.mock.lastCall!;
  expect([revision, start, end]).toEqual([2, 3, 6]);
  expect(JSON.parse(replacement)).toEqual({ text: '@review', mentions: [{ start: 0, end: 7, reference: skill }] });
  expect(submit).not.toHaveBeenCalled();

  const annotated = { ...initial, revision: 3, text: '\u{1f600} @review @review', start: 10, end: 10, mentions: [{ start: 3, end: 10, reference: skill }] };
  await publish(annotated);
  expect(screen.queryByTestId('session-composer-mentions')).toBeNull();
  expect(JSON.parse(screen.getByTestId('native').props.document)).toMatchObject({ text: initialText, generation: 0 });
  await fireEvent.press(screen.getByText('Submit'));
  expect(submit).toHaveBeenLastCalledWith({ text: annotated.text, mentions: annotated.mentions });

  await fireEvent.press(screen.getByText('Reset'));
  expect(JSON.parse(screen.getByTestId('native').props.document)).toMatchObject({ text: initialText, generation: 1 });
  await publish({ ...annotated, revision: 4 });
  await fireEvent.press(screen.getByText('Submit'));
  expect(submit).toHaveBeenCalledTimes(1);
});

test('stale catalog and file results cannot cross into a different workspace', async () => {
  const { client, mentionCatalog, searchMentionFiles, creationMentionFiles } = fixture();
  let resolveCatalog: (value: object) => void = () => undefined;
  let resolveFiles: (value: object) => void = () => undefined;
  mentionCatalog.mockReturnValueOnce(new Promise((resolve) => { resolveCatalog = resolve; }));
  searchMentionFiles.mockReturnValueOnce(new Promise((resolve) => { resolveFiles = resolve; }));
  const live: ComposerMentionContext = { client, instanceId: 'i', sessionId: 'old', cwd: '/old', capabilities };
  const create: ComposerMentionContext = { client, instanceId: 'i', cwd: '/new', capabilities, creation: { workspaceSelection: { type: 'worktree', repositoryContextId: 'repo', worktreeId: 'tree' } } };
  const hook = await renderHook((context: ComposerMentionContext) => useComposerMentions(context, ''), { initialProps: live as ComposerMentionContext });
  await waitFor(() => expect(searchMentionFiles).toHaveBeenCalledTimes(1));
  await hook.rerender(create);
  expect(mentionCatalog.mock.calls[0][2].aborted).toBe(true);
  expect(searchMentionFiles.mock.calls[0][3].aborted).toBe(true);
  await act(async () => { resolveCatalog({ candidates: [skill] }); resolveFiles({ query: '', candidates: [{ ...file, path: 'old/file' }] }); });
  await waitFor(() => expect(hook.result.current.candidates).toEqual([file]));
  expect(creationMentionFiles).toHaveBeenCalledWith('i', { query: '', workspaceSelection: { type: 'worktree', repositoryContextId: 'repo', worktreeId: 'tree' } }, expect.anything());
});

test('TH App selection edits the bound native revision and focuses only on return', async () => {
  const scope = ['plane', 'instance', 'owner'] as const;
  const send = jest.fn();
  const noop = () => undefined;
  function Input({ visible }: { visible: boolean }) {
    const height = useSharedValue(60);
    const expansion = useSharedValue(0);
    return <SessionComposer action="send" actionBusy={false} actionDisabled={false} editable focused={false}
      expandedHeight={height} expansion={expansion} inputScope={scope} screenFocused={visible} value="给旧人发消息"
      fileDisabled imageDisabled runtimeFileDisabled permissionMode="ask" permissionModes={['ask']}
      onAction={send} onAddCamera={noop} onAddFile={noop} onAddImage={noop} onAddRuntimeFile={noop}
      onPasteImages={noop} onPasteText={noop} onExpandedHeightChange={noop} onFocusChange={noop}
      onPermissionModeChange={noop} onValueChange={noop} />;
  }
  const screen = await render(<Input visible={false} />);
  await fireEvent(screen.getByTestId('session-message-input-frame'), 'layout', { nativeEvent: { layout: { width: 320, height: 60 } } });
  await fireEvent(screen.getByTestId('session-message-input'), 'snapshot', { nativeEvent: {
    generation: 0, revision: 7, text: '给旧人发消息', start: 1, end: 3, mentions: [], composing: false,
  } });
  const edit = { mode: 'insert' as const, text: '张三', focus: true, app: { id: 'contacts', name: '通讯录' } };
  expect(await mobileSessionInputs.write(scope, edit)).toBe(true);
  const [revision, start, end, replacement] = mockReplace.mock.lastCall!;
  expect([revision, start, end]).toEqual([7, 1, 3]);
  expect(JSON.parse(replacement).mentions[0].reference).toEqual({ kind: 'th-mini-app', name: '通讯录', path: 'contacts' });
  expect(mockFocus).not.toHaveBeenCalled();
  await screen.rerender(<Input visible />);
  expect(mockFocus).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

test('TH App mentions use active apps independently of provider connectors', async () => {
  const context: ComposerMentionContext = {
    instanceId: 'instance', sessionId: 'session', cwd: '/work', client: {} as ControlPlaneClient,
    capabilities: normalizeAiSessionMentionCapabilities({ agent: 'codex', actions: {}, timeline: {}, mentions: {} }),
    miniApps: [{ id: 'contacts', name: 'Contacts', status: 'active' }, { id: 'other', name: 'Projects', status: 'active' }],
  };
  const { result } = await renderHook(() => useComposerMentions(context, 'contact'));
  expect(result.current.candidates).toEqual([expect.objectContaining({ kind: 'th-mini-app', path: 'contacts', name: 'Contacts' })]);
});

test('instance mentions use directory nodes for discovery without fetching a session catalog', async () => {
  const { client, resourceMentionCatalog } = fixture();
  const context: ComposerMentionContext = {
    client, instanceId: 'i', cwd: '/workspace', creation: {},
    capabilities: normalizeAiSessionMentionCapabilities({ agent: 'codex', actions: {}, timeline: {}, mentions: { references: { instances: true } } }),
    directory: {
      nodes: [{ id: 'node_1', name: 'Build host' }],
      instances: [{ id: 'inst_2', nodeId: 'node_1', name: 'Linux', status: 'stopped', connectionStatus: 'offline' }],
    },
  };
  const hook = await renderHook(() => useComposerMentions(context, 'build'));
  expect(hook.result.current.candidates).toMatchObject([{ kind: 'instance', name: 'Linux', path: 'instance://inst_2' }]);
  expect(resourceMentionCatalog).not.toHaveBeenCalled();
});

test('resource candidates merge behind composer capabilities with stable ordering', async () => {
  const { client, resourceMentionCatalog } = fixture();
  const context: ComposerMentionContext = { client, instanceId: 'i', sessionId: 's', cwd: '/workspace', capabilities: resourceCapabilities };
  const hook = await renderHook(() => useComposerMentions(context, 'build'));

  await waitFor(() => expect(resourceMentionCatalog).toHaveBeenCalledWith('i', 's', 'build', expect.anything()));
  await waitFor(() => expect(hook.result.current.candidates.map((candidate) => candidate.kind)).toEqual(['terminal', 'ai-session']));
  expect(hook.result.current.resourcesFailed).toBe(false);
});

test('native Terminal selection replaces only its token and keeps surrounding text in the draft', async () => {
  const { client, resourceMentionCatalog } = fixture();
  const context: ComposerMentionContext = { client, instanceId: 'i', sessionId: 's', cwd: '/workspace', capabilities: resourceCapabilities };
  function Editor() {
    const [draft, setDraft] = useState<{ text: string; mentions?: ComposerSpan[] }>({ text: 'prefix @bu suffix' });
    const editor = useNativeComposerInput({ enabled: true, ...draft, onChange: (text, mentions) => setDraft({ text, mentions }) });
    const mentions = useComposerMentionPicker({ context, editor, enabled: true, trigger: '@' });
    return <>
      <ComposerMentionMenu mentions={mentions} />
      <NativeComposerInput registerInput={editor.registerInput} document={editor.document} onSnapshot={editor.onSnapshot} editable inputLabel="Prompt" placeholder="Prompt" onMenuKey={mentions.onKey} onFocusChange={() => undefined} testID="native" />
      <Text testID="draft">{JSON.stringify(draft)}</Text>
    </>;
  }
  const screen = await render(<Editor />);
  await fireEvent(screen.getByTestId('native-frame'), 'layout', { nativeEvent: { layout: { height: 67, width: 311, x: 0, y: 0 } } });
  const snapshot = { generation: 0, revision: 1, text: 'prefix @bu suffix', start: 10, end: 10, mentions: [], composing: false };
  await fireEvent(screen.getByTestId('native'), 'snapshot', { nativeEvent: snapshot });
  await waitFor(() => expect(resourceMentionCatalog).toHaveBeenCalledWith('i', 's', 'bu', expect.anything()));
  await waitFor(() => expect(screen.getByRole('button', { name: `Build shell, ${terminal.path}` })).toBeTruthy());
  await fireEvent.press(screen.getByRole('button', { name: `Build shell, ${terminal.path}` }));

  const [revision, start, end, replacement] = mockReplace.mock.lastCall!;
  expect([revision, start, end]).toEqual([1, 7, 10]);
  expect(JSON.parse(replacement)).toEqual({
    text: '@Build-shell',
    mentions: [{ start: 0, end: 12, reference: { kind: 'terminal', name: 'Build shell', path: terminal.path } }],
  });

  const annotated = {
    ...snapshot,
    revision: 2,
    text: 'prefix @Build-shell suffix',
    start: 19,
    end: 19,
    mentions: [{ start: 7, end: 19, reference: { kind: 'terminal', name: 'Build shell', path: terminal.path } }],
  };
  await fireEvent(screen.getByTestId('native'), 'snapshot', { nativeEvent: annotated });
  await waitFor(() => expect(JSON.parse(screen.getByTestId('draft').props.children)).toEqual({
    text: annotated.text,
    mentions: annotated.mentions,
  }));
});

function creationContext(client: ControlPlaneClient): ComposerMentionContext {
  const instanceId = 'ins_0000000000001';
  const session = { id: 'ses_0000000000001', agent: 'codex', title: 'Planner', cwd: '/workspace', status: 'waiting', updatedAt: '2026-12-27T00:00:00Z' };
  return {
    client, instanceId, creation: {}, cwd: '/workspace', capabilities: resourceCapabilities,
    directory: { nodes: [], instances: [{ id: instanceId, name: 'Builder', nodeId: 'node', status: 'running', connectionStatus: 'online' }] },
    sessions: { instances: [
      { instanceId, aiSessions: { sessions: [session, { ...session, id: 'no-cwd', cwd: undefined }] } },
      { instanceId: 'hidden', aiSessions: { sessions: [{ ...session, title: 'Hidden planner' }] } },
    ] } as ControlPlaneAiSessions,
  };
}

test('creation shows recent visible sessions before files and drops removed sessions', async () => {
  const { client, resourceMentionCatalog } = fixture();
  const context = { ...creationContext(client), capabilities: { ...resourceCapabilities, files: true } };
  const hook = await renderHook((value: ComposerMentionContext) => useComposerMentions(value, ''), { initialProps: context });
  await waitFor(() => expect(hook.result.current.candidates).toEqual([aiSession, file]));
  await hook.rerender({ ...context, directory: { nodes: [], instances: [] } });
  expect(hook.result.current.candidates).toEqual([file]);
  expect(resourceMentionCatalog).not.toHaveBeenCalled();
});

test.each([true, false])('native AI Session selection preserves its canonical reference and surrounding text (creation: %s)', async (creating) => {
  const { client, resourceMentionCatalog } = fixture();
  const context: ComposerMentionContext = creating ? creationContext(client) : { client, instanceId: 'i', sessionId: 's', cwd: '/workspace', capabilities: resourceCapabilities };
  function Editor() {
    const [draft, setDraft] = useState<{ text: string; mentions?: ComposerSpan[] }>({ text: 'prefix @pl suffix' });
    const editor = useNativeComposerInput({ enabled: true, ...draft, onChange: (text, mentions) => setDraft({ text, mentions }) });
    const mentions = useComposerMentionPicker({ context, editor, enabled: true, trigger: '@' });
    return <>
      <ComposerMentionMenu mentions={mentions} />
      <NativeComposerInput registerInput={editor.registerInput} document={editor.document} onSnapshot={editor.onSnapshot} editable inputLabel="Prompt" placeholder="Prompt" onMenuKey={mentions.onKey} onFocusChange={() => undefined} testID="native" />
      <Text testID="draft">{JSON.stringify(draft)}</Text>
    </>;
  }
  const screen = await render(<Editor />);
  await fireEvent(screen.getByTestId('native-frame'), 'layout', { nativeEvent: { layout: { height: 67, width: 311, x: 0, y: 0 } } });
  const snapshot = { generation: 0, revision: 1, text: 'prefix @pl suffix', start: 10, end: 10, mentions: [], composing: false };
  await fireEvent(screen.getByTestId('native'), 'snapshot', { nativeEvent: snapshot });
  if (creating) expect(resourceMentionCatalog).not.toHaveBeenCalled();
  else await waitFor(() => expect(resourceMentionCatalog).toHaveBeenCalledWith('i', 's', 'pl', expect.anything()));
  const option = await screen.findByRole('button', { name: 'Planner, Builder · codex · Waiting · /workspace' });
  await fireEvent.press(option);

  const [revision, start, end, replacement] = mockReplace.mock.lastCall!;
  expect([revision, start, end]).toEqual([1, 7, 10]);
  expect(JSON.parse(replacement)).toEqual({
    text: '@Planner',
    mentions: [{ start: 0, end: 8, reference: { kind: 'ai-session', name: 'Planner', path: aiSession.path } }],
  });

  const annotated = {
    ...snapshot,
    revision: 2,
    text: 'prefix @Planner suffix',
    start: 15,
    end: 15,
    mentions: [{ start: 7, end: 15, reference: { kind: 'ai-session', name: 'Planner', path: aiSession.path } }],
  };
  await fireEvent(screen.getByTestId('native'), 'snapshot', { nativeEvent: annotated });
  await waitFor(() => expect(JSON.parse(screen.getByTestId('draft').props.children)).toEqual({
    text: annotated.text,
    mentions: annotated.mentions,
  }));
});

test('stale resource results cannot replace the current session catalog', async () => {
  const { client, resourceMentionCatalog } = fixture();
  let resolveOld: (value: object) => void = () => undefined;
  resourceMentionCatalog.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
  resourceMentionCatalog.mockResolvedValueOnce({ query: '', candidates: [aiSession] });
  const oldContext: ComposerMentionContext = { client, instanceId: 'i', sessionId: 'old', cwd: '/old', capabilities: resourceCapabilities };
  const currentContext: ComposerMentionContext = { client, instanceId: 'i', sessionId: 'current', cwd: '/current', capabilities: resourceCapabilities };
  const hook = await renderHook((context: ComposerMentionContext) => useComposerMentions(context, ''), { initialProps: oldContext });

  await waitFor(() => expect(resourceMentionCatalog).toHaveBeenCalledTimes(1));
  await hook.rerender(currentContext);
  expect(resourceMentionCatalog.mock.calls[0][3].aborted).toBe(true);
  await act(async () => { resolveOld({ query: '', candidates: [terminal] }); });
  await waitFor(() => expect(resourceMentionCatalog).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(hook.result.current.candidates).toEqual([aiSession]));
  expect(hook.result.current.candidates).not.toContainEqual(terminal);
});
