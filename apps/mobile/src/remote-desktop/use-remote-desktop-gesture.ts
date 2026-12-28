import { useCallback, useMemo } from 'react';
import { Gesture, type TouchData } from 'react-native-gesture-handler';
import { useAnimatedReaction, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import {
  remoteDesktopContainRect,
  remoteDesktopTrackpadMove,
  type RemoteDesktopPoint,
  type RemoteDesktopSize,
  type RemoteDesktopTransform,
} from './geometry';

export type TrackpadMotion = ReturnType<typeof remoteDesktopTrackpadMove> & { moved: boolean };

type Options = {
  cursor: SharedValue<RemoteDesktopPoint>;
  trackpad: boolean;
  inputReady: boolean;
  viewport: RemoteDesktopSize;
  content: RemoteDesktopSize;
  transform: RemoteDesktopTransform;
  onDown(touches: TouchData[]): void;
  onMove(touches: TouchData[]): void;
  onMotion(motion: TrackpadMotion): void;
  onFinish(cancelled: boolean): void;
};

export function useRemoteDesktopGesture({ cursor, trackpad, inputReady, viewport, content, transform, onDown, onMove, onMotion, onFinish }: Options) {
  const active = useSharedValue(false);
  const previous = useSharedValue<RemoteDesktopPoint | null>(null);
  const pending = useSharedValue<TrackpadMotion | null>(null);
  const sending = useSharedValue(false);
  const deliver = useCallback((motion: TrackpadMotion) => {
    try {
      onMotion(motion);
    } finally {
      sending.set(false);
    }
  }, [onMotion, sending]);

  useAnimatedReaction(() => sending.get() ? null : pending.get(), (motion) => {
    if (!motion) return;
    sending.set(true);
    pending.set(null);
    scheduleOnRN(deliver, motion);
  });

  return useMemo(() => {
    const flush = () => {
      'worklet';
      const motion = pending.get();
      pending.set(null);
      if (motion) scheduleOnRN(onMotion, motion);
    };
    const finish = (cancelled: boolean) => {
      'worklet';
      if (!active.get()) return;
      active.set(false);
      previous.set(null);
      flush();
      scheduleOnRN(onFinish, cancelled);
    };
    return Gesture.Manual().withTestId('remote-desktop-touch')
      .onTouchesDown((event, manager) => {
        if (!active.get()) {
          active.set(true);
          manager.activate();
          previous.set(trackpad && inputReady && event.allTouches.length === 1 ? event.allTouches[0] : null);
        } else {
          previous.set(null);
          flush();
        }
        scheduleOnRN(onDown, event.allTouches);
      })
      .onTouchesMove((event) => {
        if (!active.get()) return;
        if (!trackpad || event.allTouches.length > 1) {
          scheduleOnRN(onMove, event.allTouches);
          return;
        }
        const touch = event.allTouches[0];
        const last = previous.get();
        if (!touch || !last || !inputReady) return;
        previous.set(touch);
        const rect = remoteDesktopContainRect(viewport, content);
        if (!rect.width || !rect.height) return;
        const deltaX = (touch.x - last.x) / (rect.width * transform.scale);
        const deltaY = (touch.y - last.y) / (rect.height * transform.scale);
        const motion = remoteDesktopTrackpadMove(cursor.get(), { x: deltaX * 1.35, y: deltaY * 1.35 }, transform, viewport, content);
        cursor.set(motion.cursor);
        pending.set({ ...motion, moved: Boolean(pending.get()?.moved) || Math.abs(deltaX) + Math.abs(deltaY) > 0.0015 });
      })
      .onTouchesUp((event, manager) => {
        if (event.numberOfTouches !== 0) return;
        finish(false);
        manager.end();
      })
      .onTouchesCancelled((_event, manager) => {
        finish(true);
        manager.fail();
      })
      .onFinalize(() => finish(true));
  }, [active, content, cursor, inputReady, onDown, onFinish, onMotion, onMove, pending, previous, trackpad, transform, viewport]);
}
