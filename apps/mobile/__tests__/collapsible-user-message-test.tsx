import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Dimensions, StyleSheet } from 'react-native';
import { getAnimatedStyle } from 'react-native-reanimated';
import * as Clipboard from 'expo-clipboard';
import { ControlPlaneAiSessionSummarySchema } from '@task-handoff/control-plane-client';

import { SessionDetail } from '../src/ai-sessions/SessionDetail';
import { SAFE_MARKDOWN_BODY_LINE_HEIGHT } from '../src/components/SafeMarkdown';

const collapsedHeight = SAFE_MARKDOWN_BODY_LINE_HEIGHT * Dimensions.get('window').fontScale * 4;

const text = 'First line\nSecond line\nThird line\nFourth line\nFifth line';
const session = ControlPlaneAiSessionSummarySchema.parse({
  id: 'session', agent: 'codex', status: 'idle',
  startedAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:01Z',
  turns: [{ id: 'turn', userPrompt: text, lastMessage: 'Assistant reply', status: 'completed' }],
});

test('long user messages start collapsed, expand on demand, and can be collapsed again', async () => {
  const screen = await render(<SessionDetail messages={[]} mode="turn" session={session} />);
  const viewport = () => screen.getByTestId('user-message-viewport', { includeHiddenElements: true });
  const viewportStyle = () => getAnimatedStyle(viewport());
  const fullHeight = collapsedHeight + 48;
  const fadeView = () => screen.getByTestId('user-message-fade', { includeHiddenElements: true });
  const fade = () => getAnimatedStyle(fadeView());
  await fireEvent(screen.getByTestId('user-message-full-content', { includeHiddenElements: true }), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 280, height: fullHeight } } });
  const measuredCollapsedHeight = Number(viewportStyle().maxHeight);
  expect(measuredCollapsedHeight).toBeGreaterThan(0);
  expect(measuredCollapsedHeight).toBeLessThan(fullHeight);
  const expand = screen.getByRole('button', { name: 'Expand' });
  expect(expand.props.accessibilityState.expanded).toBe(false);
  expect(expand.props.hitSlop).toBe(11);
  expect(StyleSheet.flatten(expand.props.style).minHeight).toBe(22);
  expect(fade().opacity).toBe(1);
  expect(fadeView().props.pointerEvents).toBe('none');
  await fireEvent.press(screen.getByRole('button', { name: 'Expand' }));
  await waitFor(() => {
    expect(viewportStyle().maxHeight).toBe(fullHeight);
    expect(fade().opacity).toBe(0);
  });
  expect(screen.getByRole('button', { name: 'Collapse' }).props.accessibilityState.expanded).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Collapse' }));
  await waitFor(() => {
    expect(viewportStyle().maxHeight).toBe(measuredCollapsedHeight);
    expect(fade().opacity).toBe(1);
  });

  // A second tap during expansion must settle at the latest requested state.
  await fireEvent.press(screen.getByRole('button', { name: 'Expand' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Collapse' }));
  await waitFor(() => expect(viewportStyle().maxHeight).toBe(measuredCollapsedHeight));

  // Folding is purely visual: copying still uses the complete original message.
  const copy = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  await fireEvent.press(screen.getAllByRole('button', { name: 'Copy' })[0]);
  expect(copy).toHaveBeenCalledWith(text);
  copy.mockRestore();
  expect(screen.getByText('Assistant reply')).toBeTruthy();
  expect(screen.getAllByTestId('user-message-viewport')).toHaveLength(1);
});

test('four lines stay fully visible and a width change rechecks whether expansion is needed', async () => {
  const screen = await render(<SessionDetail messages={[]} mode="turn" session={session} />);
  const height = collapsedHeight;
  const measure = async (width: number, contentHeight: number) => {
    await fireEvent(screen.getByTestId('user-message-full-content', { includeHiddenElements: true }), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height: contentHeight } } });
    // A width change first invalidates the previous measurement. The next
    // unconstrained layout pass supplies the replacement natural height.
    await fireEvent(screen.getByTestId('user-message-full-content', { includeHiddenElements: true }), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height: contentHeight } } });
  };
  await measure(400, height);
  expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
  expect(screen.queryByTestId('user-message-fade', { includeHiddenElements: true })).toBeNull();
  await measure(240, height + 24);
  expect(screen.getByRole('button', { name: 'Expand' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Expand' }));
  await measure(200, height + 48);
  await waitFor(() => expect(getAnimatedStyle(screen.getByTestId('user-message-viewport')).maxHeight).toBe(height + 48));
  await measure(600, height - 24);
  expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull();
  expect(screen.queryByTestId('user-message-fade', { includeHiddenElements: true })).toBeNull();
});

test('a wrapped paragraph is measured without the four-line viewport clip', async () => {
  const wrapped = 'Single long paragraph without explicit line breaks that still wraps across several visual lines.';
  const wrappedSession = ControlPlaneAiSessionSummarySchema.parse({
    ...session,
    turns: [{ ...session.turns![0], userPrompt: wrapped }],
  });
  const screen = await render(<SessionDetail messages={[]} mode="turn" session={wrappedSession} />);
  const measuringViewport = screen.getByTestId('user-message-viewport', { includeHiddenElements: true });
  expect(StyleSheet.flatten(measuringViewport.props.style).maxHeight).toBeUndefined();
  expect(StyleSheet.flatten(measuringViewport.props.style).opacity).toBe(0);

  await fireEvent(screen.getByTestId('user-message-full-content', { includeHiddenElements: true }), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 280, height: collapsedHeight + SAFE_MARKDOWN_BODY_LINE_HEIGHT * Dimensions.get('window').fontScale } },
  });

  expect(screen.getByRole('button', { name: 'Expand' }).props.accessibilityState.expanded).toBe(false);
  expect(Number(getAnimatedStyle(screen.getByTestId('user-message-viewport')).maxHeight)).toBe(collapsedHeight);

  // Applying the four-line viewport triggers another layout event with the clipped height.
  // It must not replace the natural measurement and remove the toggle.
  await fireEvent(screen.getByTestId('user-message-full-content', { includeHiddenElements: true }), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 280, height: collapsedHeight } },
  });
  expect(screen.getByRole('button', { name: 'Expand' })).toBeTruthy();
});
