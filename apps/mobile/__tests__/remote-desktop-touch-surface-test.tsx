import 'react-native-gesture-handler/jestSetup';
import { act, render, waitFor } from '@testing-library/react-native';
import type { GestureTouchEvent } from 'react-native-gesture-handler';
import { getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { getAnimatedStyle } from 'react-native-reanimated';
import * as worklets from 'react-native-worklets';

import type { RemoteDesktopController } from '../src/remote-desktop/controller';
import { RemoteDesktopTouchSurface } from '../src/remote-desktop/RemoteDesktopTouchSurface';
import { emptyRemoteDesktopSnapshot } from '../src/remote-desktop/types';

const mockVideo = jest.fn(() => null);
jest.mock('../src/remote-desktop/RemoteDesktopVideoSurface', () => ({ RemoteDesktopVideoSurface: () => mockVideo() }));
jest.mock('../src/components/theme', () => ({ useMobileTheme: () => ({ colors: { primary: '#111' } }) }));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
jest.mock('../src/observability/diagnostic-logs', () => ({ diagnosticLog: { info: jest.fn() } }));

const snapshot = { ...emptyRemoteDesktopSnapshot, path: 'websocket' as const, videoWidth: 400, videoHeight: 200, inputEnabled: true, isController: true };

const manager = { activate: jest.fn(), begin: jest.fn(), end: jest.fn(), fail: jest.fn(), handlerTag: 1 };
const touch = (horizontal: number, id = 1) => ({ x: horizontal, y: 50, id, absoluteX: horizontal, absoluteY: 50 });

async function fire(kind: 'onTouchesDown' | 'onTouchesMove' | 'onTouchesUp' | 'onTouchesCancelled', positions: number[], remaining = positions.length) {
  const handlers = getByGestureTestId('remote-desktop-touch').handlers;
  const allTouches = positions.map((horizontal, index) => touch(horizontal, index + 1));
  const event = { allTouches, numberOfTouches: remaining, changedTouches: allTouches.slice(remaining) } as GestureTouchEvent;
  await act(async () => handlers[kind]!(event, manager));
}

async function setup(mode: 'trackpad' | 'direct' = 'trackpad') {
  const sendPointer = jest.fn();
  const sendButton = jest.fn();
  const controller = { sendPointer, sendButton, enableInput: jest.fn(), requestKeyframe: jest.fn() } as unknown as RemoteDesktopController;
  const screen = await render(<RemoteDesktopTouchSurface controller={controller} mouseMode={mode} snapshot={snapshot} />);
  await act(() => screen.root!.props.onLayout({ nativeEvent: { layout: { width: 400, height: 200 } } }));
  return { screen, controller, sendButton, sendPointer };
}

beforeEach(() => {
  jest.spyOn(worklets, 'scheduleOnRN').mockImplementation((callback, ...args) => { callback(...args); });
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

test('the cursor moves without waiting for JS or rendering video, and clicks at the final point', async () => {
  const { screen, sendButton, sendPointer } = await setup();
  await fire('onTouchesDown', [100]);
  const deferred: (() => void)[] = [];
  const bridge = jest.mocked(worklets.scheduleOnRN).mockImplementation((callback, ...args) => {
    deferred.push(() => callback(...args));
  });
  mockVideo.mockClear();
  for (let step = 1; step <= 12; step++) {
    await fire('onTouchesMove', [100 + step * 4]);
  }
  await waitFor(() => expect(getAnimatedStyle(screen.getByTestId('remote-desktop-cursor')).transform)
    .toEqual([{ translateX: expect.closeTo(264.8) }, { translateY: 100 }]));
  expect(mockVideo).not.toHaveBeenCalled();
  expect(sendPointer).not.toHaveBeenCalled();
  expect(deferred.length).toBeLessThanOrEqual(1);
  await fire('onTouchesUp', [148], 0);
  bridge.mockImplementation((callback, ...args) => { callback(...args); });
  await act(async () => { for (const callback of deferred) callback(); });
  expect(sendPointer).toHaveBeenLastCalledWith(expect.closeTo(0.662, 5), 0.5);
  expect(sendButton).not.toHaveBeenCalled();
  await fire('onTouchesDown', [10]);
  await fire('onTouchesUp', [10], 0);
  expect(sendButton.mock.calls).toEqual([[expect.closeTo(0.662, 5), 0.5, 0, true], [expect.closeTo(0.662, 5), 0.5, 0, false]]);
  await screen.unmount();
});

test('a two-finger tap right clicks once; a pinch, a remaining finger and cancellation never click', async () => {
  const { screen, sendButton, sendPointer } = await setup();
  await fire('onTouchesDown', [150]);
  await fire('onTouchesDown', [150, 250]);
  await fire('onTouchesUp', [150, 250], 1);
  await fire('onTouchesMove', [170]);
  await fire('onTouchesUp', [170], 0);
  expect(sendButton.mock.calls).toEqual([[0.5, 0.5, 2, true], [0.5, 0.5, 2, false]]);
  expect(sendPointer).not.toHaveBeenCalled();
  sendButton.mockClear();
  await fire('onTouchesDown', [150, 250]);
  await fire('onTouchesMove', [100, 300]);
  await fire('onTouchesUp', [100, 300], 0);
  expect(screen.getByText('2.0×')).toBeTruthy();
  await fire('onTouchesDown', [100]);
  await fire('onTouchesCancelled', [100], 0);
  expect(sendButton).not.toHaveBeenCalled();
  await screen.unmount();
});

test('drag releases at the latest cursor position on cancellation', async () => {
  jest.useFakeTimers();
  const { screen, sendButton } = await setup();
  await fire('onTouchesDown', [100]);
  await act(async () => { jest.advanceTimersByTime(420); });
  await fire('onTouchesMove', [140]);
  await fire('onTouchesCancelled', [140], 0);
  expect(sendButton.mock.calls).toEqual([[0.5, 0.5, 0, true], [expect.closeTo(0.635), 0.5, 0, false]]);
  await screen.unmount();
});

test('loss of input control hides the cursor and cancels the tap', async () => {
  const { screen, controller, sendButton, sendPointer } = await setup();
  await fire('onTouchesDown', [100]);
  await screen.rerender(<RemoteDesktopTouchSurface controller={controller} mouseMode="trackpad" snapshot={{ ...snapshot, isController: false }} />);
  await fire('onTouchesMove', [130]);
  await fire('onTouchesUp', [130], 0);
  expect(screen.queryByTestId('remote-desktop-cursor')).toBeNull();
  expect(sendButton).not.toHaveBeenCalled();
  expect(sendPointer).not.toHaveBeenCalled();
  await screen.unmount();
});

test('a handoff keeps the arrow visible without accepting input before the new lease', async () => {
  const { screen, controller, sendButton, sendPointer } = await setup();
  const cursor = screen.getByTestId('remote-desktop-cursor');
  const switching = { ...snapshot, inputEnabled: false, inputPending: true };
  await screen.rerender(<RemoteDesktopTouchSurface controller={controller} mouseMode="trackpad" snapshot={switching} />);
  expect(screen.getByTestId('remote-desktop-cursor')).toBe(cursor);
  await fire('onTouchesDown', [100]);
  await fire('onTouchesMove', [120]);
  await fire('onTouchesUp', [120], 0);
  expect(sendButton).not.toHaveBeenCalled();
  expect(sendPointer).not.toHaveBeenCalled();
  await screen.unmount();
});

test('direct touch still clicks at the mapped finger position', async () => {
  const { screen, sendButton } = await setup('direct');
  await fire('onTouchesDown', [100]);
  await fire('onTouchesUp', [100], 0);
  expect(sendButton.mock.calls).toEqual([[0.25, 0.25, 0, true], [0.25, 0.25, 0, false]]);
  await screen.unmount();
});
