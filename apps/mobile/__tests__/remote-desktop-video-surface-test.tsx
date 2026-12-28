import { fireEvent, render } from '@testing-library/react-native';

import { RemoteDesktopVideoSurface } from '../src/remote-desktop/RemoteDesktopVideoSurface';
import { emptyRemoteDesktopSnapshot } from '../src/remote-desktop/types';

jest.mock('react-native-webrtc', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { RTCView: (props: object) => <View {...props} testID="rtc-view" /> };
});
jest.mock('../modules/task-handoff-remote-desktop/src/RemoteDesktopSurface', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return function FallbackView() { return <View testID="fallback-view" />; };
});

test('iOS keeps the same RTC renderer under fallback and ignores its synthetic clearing frame', async () => {
  const onSize = jest.fn();
  const surface = (path: 'p2p' | 'websocket') => <RemoteDesktopVideoSurface
    snapshot={{ ...emptyRemoteDesktopSnapshot, phase: 'connected', streamURL: 'rtc-video', path }}
    onStreamSizeChange={onSize}
  />;
  const screen = await render(surface('p2p'));
  const renderer = screen.getByTestId('rtc-view');
  await fireEvent(renderer, 'dimensionsChange', { nativeEvent: { width: 2, height: 2 } });
  expect(onSize).not.toHaveBeenCalled();
  await screen.rerender(surface('websocket'));
  expect(screen.getByTestId('rtc-view')).toBe(renderer);
  expect(screen.getByTestId('fallback-view')).toBeTruthy();
  await fireEvent(renderer, 'dimensionsChange', { nativeEvent: { width: 1920, height: 810 } });
  expect(onSize).toHaveBeenCalledWith({ width: 1920, height: 810 });
  await screen.rerender(surface('p2p'));
  expect(screen.getByTestId('rtc-view')).toBe(renderer);
  expect(screen.queryByTestId('fallback-view')).toBeNull();
  await screen.unmount();
});
