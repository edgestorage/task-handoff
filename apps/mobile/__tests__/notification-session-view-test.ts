import { renderHook, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';

import {
  currentNotificationSessionView,
  setNotificationSessionView,
  useNotificationSessionView,
} from '../src/notifications/session-view';

const originalState = AppState.currentState;

beforeEach(() => {
  AppState.currentState = 'active';
  setNotificationSessionView(undefined);
});

afterEach(() => {
  setNotificationSessionView(undefined);
  AppState.currentState = originalState;
});

test('registers the focused viewed session and updates whether its latest reply is readable', async () => {
  const initial = { controlPlaneId: 'cp', instanceId: 'instance', sessionId: 'session', focused: true, latestVisible: false };
  const hook = await renderHook((props: typeof initial) => useNotificationSessionView(props), { initialProps: initial });
  await waitFor(() => expect(currentNotificationSessionView()).toEqual({
    controlPlaneId: 'cp', instanceId: 'instance', sessionId: 'session', canRead: false,
  }));

  await hook.rerender({ ...initial, latestVisible: true });
  await waitFor(() => expect(currentNotificationSessionView()).toEqual({
    controlPlaneId: 'cp', instanceId: 'instance', sessionId: 'session', canRead: true,
  }));

  await hook.rerender({ ...initial, latestVisible: true, focused: false });
  await waitFor(() => expect(currentNotificationSessionView()).toBeUndefined());

  await hook.rerender({ ...initial, instanceId: 'other-instance', latestVisible: true });
  await waitFor(() => expect(currentNotificationSessionView()).toEqual({
    controlPlaneId: 'cp', instanceId: 'other-instance', sessionId: 'session', canRead: true,
  }));

  await hook.unmount();
  await waitFor(() => expect(currentNotificationSessionView()).toBeUndefined());
});

test('does not register before the active Control Plane is known', async () => {
  const initial: { controlPlaneId?: string; instanceId: string; sessionId: string; focused: boolean; latestVisible: boolean } = {
    controlPlaneId: undefined, instanceId: 'instance', sessionId: 'session', focused: true, latestVisible: true,
  };
  const hook = await renderHook((props: typeof initial) => useNotificationSessionView(props), { initialProps: initial });
  expect(currentNotificationSessionView()).toBeUndefined();
  await hook.rerender({ ...initial, controlPlaneId: 'cp' });
  await waitFor(() => expect(currentNotificationSessionView()).toEqual({
    controlPlaneId: 'cp', instanceId: 'instance', sessionId: 'session', canRead: true,
  }));
  await hook.unmount();
});
