import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import { normalizeAiSessionMentionCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import type { AiSessionMentionSpan } from '@task-handoff/protocol/ai-sessions';

import { ComposerMentionMenu, NativeComposerInput, useComposerMentionPicker, useNativeComposerInput } from '../src/ai-sessions/NativeComposerInput';
import { useComposerMentions, type ComposerMentionContext } from '../src/ai-sessions/use-composer-mentions';

const mockReplace = jest.fn().mockResolvedValue(true);
const mockIsCurrent = jest.fn().mockResolvedValue(true);
jest.mock('../modules/task-handoff-composer', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { NativeComposer: React.forwardRef((props: object, ref) => {
    React.useImperativeHandle(ref, () => ({ replaceRange: mockReplace, isCurrent: mockIsCurrent }));
    return <View {...props} />;
  }) };
});

const skill = { kind: 'skill' as const, name: 'review', path: '/workspace/.agents/skills/review/SKILL.md' };
const file = { kind: 'file' as const, name: 'review', path: 'docs/review' };
const capabilities = normalizeAiSessionMentionCapabilities({ agent: 'codex', actions: {}, timeline: {}, mentions: { files: true, skills: true, references: { files: true } } });

function fixture() {
  const mentionCatalog = jest.fn().mockResolvedValue({ candidates: [skill], diagnostics: [] });
  const searchMentionFiles = jest.fn().mockImplementation((_instance, _session, query) => Promise.resolve({ query, candidates: [file] }));
  const creationMentionFiles = jest.fn().mockImplementation((_instance, input) => Promise.resolve({ query: input.query, candidates: [file] }));
  const client = { aiSessions: { mentionCatalog, searchMentionFiles, creationMentionFiles } } as unknown as ControlPlaneClient;
  return { mentionCatalog, searchMentionFiles, creationMentionFiles, client };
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

test('native editor receives the exact selection and target, without echoing edits or submitting', async () => {
  const { client, mentionCatalog, searchMentionFiles } = fixture();
  const submit = jest.fn();
  const initialText = '\u{1f600} @re @review';
  const context = { client, instanceId: 'i', sessionId: 's', cwd: '/workspace', capabilities };
  function Editor() {
    const [draft, setDraft] = useState<{ text: string; mentions?: AiSessionMentionSpan[] }>({ text: initialText });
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
