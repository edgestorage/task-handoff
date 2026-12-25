import { act, render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { MarkdownPlaybackContext, useStreamingMarkdown } from '../src/components/useStreamingMarkdown';

function Playback({ content, streaming }: { content: string; streaming: boolean }) {
  const { visible, revealEnabled } = useStreamingMarkdown(content, streaming, 'message');
  return <Text testID={revealEnabled ? 'playing' : 'settled'}>{visible}</Text>;
}

function message(content: string, active = true, streaming = true) {
  return <MarkdownPlaybackContext.Provider value={active}>
    <Playback content={content} streaming={streaming} />
  </MarkdownPlaybackContext.Provider>;
}

afterEach(() => jest.useRealTimers());

test('returning to a mounted session discards the queue and animates only new text', async () => {
  jest.useFakeTimers();
  const screen = await render(message('old'));
  expect(screen.getByTestId('settled')).toHaveTextContent('old');
  await screen.rerender(message('old queued'));
  expect(screen.getByTestId('playing').props.children).toBe('old');
  await screen.rerender(message('old queued', false));
  await screen.rerender(message('old queued while away', false));
  await screen.rerender(message('old queued while away!'));
  await act(() => jest.advanceTimersByTime(1000));
  expect(screen.getByTestId('settled').props.children).toBe('old queued while away!');
  await screen.rerender(message('old queued while away! new'));
  expect(screen.getByTestId('playing').props.children).toBe('old queued while away!');
  await act(() => jest.advanceTimersByTime(1000));
  expect(screen.getByTestId('playing').props.children).toBe('old queued while away! new');
});

test('remounted and completed messages never replay received content', async () => {
  const screen = await render(message('restored'));
  await screen.rerender(message('restored and done', false, false));
  await screen.rerender(message('restored and done', true, false));
  expect(screen.getByTestId('settled').props.children).toBe('restored and done');
  await screen.unmount();
  const reopened = await render(message('restored and done'));
  expect(reopened.getByTestId('settled').props.children).toBe('restored and done');
  const burst = 'restored and done' + 'x'.repeat(2000);
  await reopened.rerender(message(burst));
  expect(reopened.getByTestId('settled').props.children).toBe(burst);
});
