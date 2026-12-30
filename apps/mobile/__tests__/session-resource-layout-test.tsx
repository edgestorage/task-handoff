import { act, fireEvent, render } from '@testing-library/react-native';
import { createRef, useEffect, useState } from 'react';
import { ControlPlaneAiSessionSummarySchema } from '@task-handoff/control-plane-client';
import { BackHandler, Platform, Pressable, StyleSheet, Text } from 'react-native';
import { getAnimatedStyle } from 'react-native-reanimated';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { useResourceBack } from '../src/components/resource-back';
import { mobileDarkColors, mobileLightColors } from '../src/components/theme';
import { SessionResourceLayout } from '../src/ai-sessions/SessionResourceLayout';
import { SessionWorkspace, type RepositoryComposer } from '../src/ai-sessions/SessionWorkspace';
import type { MobileAiSessionActionCoordinator } from '../src/ai-sessions/actions';

const insets = { left: 0, right: 0, top: 0, bottom: 0 };
let mockDarkTheme = false;
jest.mock('../src/components/theme', () => {
  const actual = jest.requireActual('../src/components/theme');
  return { ...actual, useMobileTheme: () => ({ dark: mockDarkTheme, colors: mockDarkTheme ? actual.mobileDarkColors : actual.mobileLightColors }) };
});

test('open, collapse and overlay/inline changes preserve the conversation and resource trees', async () => {
  const mounted = { conversation: 0, resource: 0 };
  function Stateful({ kind }: { kind: keyof typeof mounted }) {
    const [count, setCount] = useState(0);
    useEffect(() => { mounted[kind] += 1; }, [kind]);
    return <Pressable testID={kind} onPress={() => setCount((value) => value + 1)}><Text>{`${kind}:${count}`}</Text></Pressable>;
  }
  const props = { fraction: 0.4, onClose: jest.fn(), onFractionChange: jest.fn() };
  const content = (expanded: boolean) => <SafeAreaInsetsContext.Provider value={insets}><SessionResourceLayout {...props} expanded={expanded} panel={<Stateful kind="resource" />}><Stateful kind="conversation" /></SessionResourceLayout></SafeAreaInsetsContext.Provider>;
  const screen = await render(content(false));
  await fireEvent.press(screen.getByTestId('conversation'));
  await screen.rerender(content(true));
  await fireEvent(screen.getByTestId('session-resource-layout'), 'layout', { nativeEvent: { layout: { width: 390, height: 800 } } });
  expect(screen.getByTestId('session-resource-panel').props.accessibilityViewIsModal).toBe(true);
  await fireEvent.press(screen.getByTestId('resource'));
  await fireEvent(screen.getByTestId('session-resource-layout'), 'layout', { nativeEvent: { layout: { width: 1100, height: 800 } } });
  expect(screen.getByTestId('session-resource-panel').props.accessibilityViewIsModal).toBe(false);
  await screen.rerender(content(false));
  await screen.rerender(content(true));
  expect(screen.getByText('conversation:1')).toBeTruthy();
  expect(screen.getByText('resource:1')).toBeTruthy();
  expect(mounted).toEqual({ conversation: 1, resource: 1 });
  await act(async () => { await screen.unmount(); });
});


test('Android Back collapses the dock, then leaves the nested resource before closing the overlay', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
  const listener = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    handlers.push(handler);
    return { remove: () => { const index = handlers.indexOf(handler); if (index >= 0) handlers.splice(index, 1); } };
  });
  const close = jest.fn();
  const nestedBack = jest.fn(() => true);
  function Nested() { useResourceBack(true, nestedBack); return <Text>nested resource</Text>; }
  try {
    const screen = await render(<SafeAreaInsetsContext.Provider value={insets}><SessionResourceLayout dockKey={session.id} expanded fraction={0.4} onClose={close} onFractionChange={jest.fn()} panel={<Nested />}>
      <SessionWorkspace controlPlaneId="cp" instanceId="instance" messages={[]} session={session} />
    </SessionResourceLayout></SafeAreaInsetsContext.Provider>);
    await fireEvent.press(screen.getByRole('button', { name: 'Expand conversation' }));
    await act(async () => { expect(handlers[0]({} as Parameters<Parameters<typeof BackHandler.addEventListener>[1]>[0])).toBe(true); });
    expect(screen.getByRole('button', { name: 'Expand conversation' })).toBeTruthy();
    expect(nestedBack).not.toHaveBeenCalled();
    expect(handlers).toHaveLength(1);
    expect(handlers[0]({} as Parameters<Parameters<typeof BackHandler.addEventListener>[1]>[0])).toBe(true);
    expect(nestedBack).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    nestedBack.mockReturnValue(false);
    expect(handlers[0]({} as Parameters<Parameters<typeof BackHandler.addEventListener>[1]>[0])).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    await screen.unmount();
  } finally { listener.mockRestore(); platform.restore(); }
});

const session = ControlPlaneAiSessionSummarySchema.parse({
  id: 'session-1', agent: 'codex', title: 'Resource review', cwd: '/work', status: 'running', phase: 'responding',
  lastMessage: 'The **repository** is now accessible.', actions: { send: true, interrupt: true },
  queue: { revision: 4, pendingCount: 1, items: [{ id: 'queue-1', message: 'follow up', attachments: [], references: [], status: 'queued', createdAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:01:00.000Z' }] },
  startedAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:01:00.000Z',
});

test('the dock animates both ways, reverses mid-collapse and only reserves its compact height', async () => {
  jest.useFakeTimers();
  try {
    const screen = await render(<SafeAreaInsetsContext.Provider value={insets}>
      <SessionResourceLayout dockKey={session.id} expanded fraction={0.4} onClose={jest.fn()} onFractionChange={jest.fn()} panel={<Text>Files</Text>}>
        <SessionWorkspace controlPlaneId="cp" instanceId="instance" messages={[]} session={session} />
      </SessionResourceLayout>
    </SafeAreaInsetsContext.Provider>);
    const frame = screen.getByTestId('session-resource-dock');
    const height = () => Number(getAnimatedStyle(frame).height);
    const toggle = () => fireEvent.press(screen.getByTestId('session-resource-activity'));
    const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    await fireEvent(frame.parent!, 'layout', { nativeEvent: { layout: { height: 800 } } });
    await fireEvent(frame, 'layout', { nativeEvent: { layout: { height: 114 } } });
    await toggle();
    await advance(80);
    expect(height()).toBeGreaterThan(114);
    expect(height()).toBeLessThan(576);
    const detail = screen.getByTestId('session-content');
    expect(getAnimatedStyle(detail).opacity).toBeGreaterThan(0);
    expect(getAnimatedStyle(detail).opacity).toBeLessThan(1);
    await advance(250);
    expect(height()).toBe(576);
    expect(getAnimatedStyle(detail).opacity).toBe(1);
    await toggle();
    await advance(80);
    expect(height()).toBeGreaterThan(114);
    expect(height()).toBeLessThan(576);
    expect(detail.props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(detail.props.style).display).not.toBe('none');
    expect(getAnimatedStyle(detail).opacity).toBeGreaterThan(0);
    expect(getAnimatedStyle(detail).opacity).toBeLessThan(1);
    expect(frame.props.onLayout).toBeUndefined();
    expect(StyleSheet.flatten(screen.getByTestId('session-resource-panel').props.style).paddingBottom).toBe(122);
    await toggle();
    await advance(300);
    expect(height()).toBe(576);
    await fireEvent(screen.getByTestId('session-resource-panel'), 'touchStart');
    await advance(300);
    expect(frame.props.onLayout).toBeDefined();
    await advance(32);
    expect(getAnimatedStyle(frame).height).toBe('auto');
    expect(StyleSheet.flatten(detail.props.style).display).toBe('none');
    await fireEvent(frame, 'layout', { nativeEvent: { layout: { height: 144 } } });
    expect(StyleSheet.flatten(screen.getByTestId('session-resource-panel').props.style).paddingBottom).toBe(152);
    await screen.unmount();
  } finally { jest.useRealTimers(); }
});

test.each([false, true])('a session without messages still offers the themed composer (dark: %s)', async (dark) => {
  mockDarkTheme = dark;
  const colors = dark ? mobileDarkColors : mobileLightColors;
  const content = (id: string) => <SafeAreaInsetsContext.Provider value={{ ...insets, bottom: 34 }}>
    <SessionResourceLayout dockKey={id} expanded fraction={0.4} onClose={jest.fn()} onFractionChange={jest.fn()} panel={<Text>Files</Text>}>
      <SessionWorkspace controlPlaneId="cp" instanceId="instance" messages={[]} session={{ ...session, id, status: 'idle', lastMessage: undefined }} />
    </SessionResourceLayout>
  </SafeAreaInsetsContext.Provider>;
  try {
    const screen = await render(content('empty'));
    const frame = screen.getByTestId('session-resource-dock');
    expect(StyleSheet.flatten(frame.props.style)).toMatchObject({ backgroundColor: colors.surface, borderColor: colors.workbenchCardBorder });
    const expectEmbeddedComposer = () => {
      const style = StyleSheet.flatten(screen.getByTestId('session-composer').props.style);
      expect(style.borderWidth).toBeUndefined();
      expect(style.shadowOpacity).toBeUndefined();
      expect(screen.queryByTestId('session-composer-blur')).toBeNull();
      expect(screen.queryByTestId('session-composer-material')).toBeNull();
    };
    expectEmbeddedComposer();
    expect(screen.getByText('Resource review')).toBeTruthy();
    await fireEvent(frame, 'layout', { nativeEvent: { layout: { height: 114 } } });
    expect(StyleSheet.flatten(screen.getByTestId('session-resource-panel').props.style).paddingBottom).toBe(148);
    await fireEvent.press(screen.getByRole('button', { name: 'Expand conversation' }));
    expectEmbeddedComposer();
    await fireEvent.press(screen.getByRole('button', { name: 'Collapse conversation' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Minimize composer' }));
    expect(StyleSheet.flatten(screen.getByTestId('session-resource-panel').props.style).paddingBottom).toBe(34);
    await screen.rerender(content('another'));
    expect(screen.getByTestId('session-message-input')).toBeTruthy();
    await screen.unmount();
  } finally { mockDarkTheme = false; }
});

test('compact resources keep one interactive composer and expand the conversation without closing the resource', async () => {
  const close = jest.fn();
  const visibility = jest.fn();
  const repository = createRef<RepositoryComposer>();
  const send = jest.fn().mockReturnValue(new Promise(() => undefined));
  const actions = { subscribe: () => () => undefined, state: () => ({ phase: 'idle' }), send } as unknown as MobileAiSessionActionCoordinator;
  const screen = await render(<SafeAreaInsetsContext.Provider value={insets}>
    <SessionResourceLayout
      dockKey={session.id}
      expanded
      fraction={0.4}
      onClose={close}
      onFractionChange={jest.fn()}
      panel={<Text>resource page</Text>}
      topInset={92}
    ><SessionWorkspace actions={actions} onLatestVisibilityChange={visibility} repositoryComposerRef={repository} controlPlaneId="cp" instanceId="instance" messages={[]} session={session} /></SessionResourceLayout>
  </SafeAreaInsetsContext.Provider>);

  await fireEvent(screen.getByTestId('session-resource-layout'), 'layout', { nativeEvent: { layout: { width: 390, height: 800 } } });
  const panel = StyleSheet.flatten(screen.getByTestId('session-resource-panel').props.style);
  expect(panel.width).toBe(390);
  expect(panel.top).toBe(0);
  expect(panel.paddingTop).toBe(92);
  expect(panel.borderLeftWidth).toBe(0);
  expect(screen.getByTestId('session-resource-top-backdrop').props.style).toEqual(expect.arrayContaining([expect.objectContaining({ height: 92 })]));
  expect(screen.getByText('resource page')).toBeTruthy();
  expect(screen.getByTestId('session-resource-panel').props.accessibilityViewIsModal).toBe(false);
  expect(visibility).toHaveBeenLastCalledWith(false);
  expect(screen.getByTestId('session-resource-last-message').props.children).toBe('The repository is now accessible.');
  expect(screen.getByTestId('tool-activity-label')).toBeTruthy();
  const input = screen.getByTestId('session-message-input');
  await fireEvent(input, 'focus');
  expect(visibility).toHaveBeenLastCalledWith(true);
  await fireEvent.changeText(input, 'draft');
  expect(screen.getByText('follow up')).toBeTruthy();
  await fireEvent(input, 'blur');
  await fireEvent(screen.getByTestId('session-content'), 'touchStart');
  expect(screen.getByRole('button', { name: 'Collapse conversation' })).toBeTruthy();
  await fireEvent(screen.getByTestId('session-resource-panel'), 'touchStart');
  expect(visibility).toHaveBeenLastCalledWith(false);
  expect(screen.queryByText('follow up')).toBeNull();
  expect(screen.getByTestId('session-message-input').props.value).toBe('draft');
  expect(close).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Minimize composer' }));
  expect(screen.queryByTestId('session-message-input')).toBeNull();
  await act(async () => { expect(repository.current?.({ instanceId: 'instance', sessionId: session.id, path: '/work/file.txt' })).toBe(true); });
  expect(screen.getByTestId('session-message-input').props.value).toBe('draft\n/work/file.txt');
  expect(screen.getByText('follow up')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('session-resource-activity'));
  expect(screen.queryByText('follow up')).toBeNull();
  await fireEvent.press(screen.getByTestId('session-resource-activity'));
  expect(screen.getByText('follow up')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to session' }));
  expect(close).toHaveBeenCalledTimes(1);

  await fireEvent(screen.getByTestId('session-resource-layout'), 'layout', { nativeEvent: { layout: { width: 1100, height: 800 } } });
  const inlinePanel = StyleSheet.flatten(screen.getByTestId('session-resource-panel').props.style);
  expect(inlinePanel.width).toBeLessThan(1100);
  expect(screen.queryByTestId('session-resource-activity')).toBeNull();
  expect(screen.getByTestId('session-composer-material')).toBeTruthy();
  expect(screen.getByTestId('session-composer-blur')).toBeTruthy();
  expect(screen.getByTestId('session-message-input').props.value).toBe('draft\n/work/file.txt');
  await fireEvent(screen.getByTestId('session-resource-layout'), 'layout', { nativeEvent: { layout: { width: 390, height: 800 } } });
  expect(screen.queryByTestId('session-composer-material')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  expect(send).toHaveBeenCalledWith('instance', session.id, 'draft\n/work/file.txt', undefined, [], 'auto', { idempotent: false });
  await screen.unmount();
});
