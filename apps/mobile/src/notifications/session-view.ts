import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { subscribeToAppLifecycle } from '../platform/lifecycle';

export type NotificationSessionView = {
  controlPlaneId: string;
  instanceId: string;
  sessionId: string;
  canRead: boolean;
};

let current: NotificationSessionView | undefined;
const listeners = new Set<() => void>();

function sameView(left: NotificationSessionView | undefined, right: NotificationSessionView | undefined) {
  return left?.controlPlaneId === right?.controlPlaneId
    && left?.instanceId === right?.instanceId
    && left?.sessionId === right?.sessionId
    && left?.canRead === right?.canRead;
}

export function currentNotificationSessionView() {
  return current;
}

export function subscribeNotificationSessionView(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setNotificationSessionView(view: NotificationSessionView | undefined) {
  if (sameView(current, view)) return;
  current = view;
  for (const listener of listeners) listener();
}

export function useNotificationSessionView(view: {
  controlPlaneId?: string;
  instanceId: string;
  sessionId: string;
  focused: boolean;
  latestVisible: boolean;
}) {
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  useEffect(() => subscribeToAppLifecycle((phase) => setAppActive(phase === 'active')), []);
  const controlPlaneId = view.controlPlaneId;
  const active = view.focused && appActive && Boolean(controlPlaneId);
  useEffect(() => {
    if (!active || !controlPlaneId) return;
    setNotificationSessionView({
      controlPlaneId,
      instanceId: view.instanceId,
      sessionId: view.sessionId,
      canRead: view.latestVisible,
    });
    return () => {
      const registered = currentNotificationSessionView();
      if (registered?.controlPlaneId === controlPlaneId
        && registered.instanceId === view.instanceId
        && registered.sessionId === view.sessionId) {
        setNotificationSessionView(undefined);
      }
    };
  }, [active, controlPlaneId, view.instanceId, view.latestVisible, view.sessionId]);
}
