import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, type TouchData } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { Hand } from 'lucide-react-native';
import { RemoteDesktopWheelPump } from '@task-handoff/control-plane-client';

import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { diagnosticLog } from '../observability/diagnostic-logs';
import { remoteDesktopControlHint, type RemoteDesktopControlHint } from './control-presentation';
import type { RemoteDesktopController } from './controller';
import { RemoteDesktopCursor } from './RemoteDesktopCursor';
import {
  IDENTITY_REMOTE_DESKTOP_TRANSFORM,
  constrainRemoteDesktopTransform,
  keepRemoteDesktopCursorVisible,
  remoteDesktopContainRect,
  remoteDesktopPinchTransform,
  remoteDesktopMultiTouchIntent,
  remoteDesktopMultiTouchInTapDeadZone,
  remoteDesktopPointForTouch,
  remoteDesktopScrollAnchor,
  remoteDesktopTouchDistance,
  remoteDesktopTouchMidpoint,
  type RemoteDesktopPoint,
  type RemoteDesktopSize,
  type RemoteDesktopTransform,
} from './geometry';
import type { RemoteDesktopMouseMode } from './preferences';
import {
  EMPTY_REMOTE_DESKTOP_TOUCH_SEQUENCE,
  canCommitRemoteDesktopMultiTouchTap,
  startRemoteDesktopTouchSequence,
  suppressRemoteDesktopTap,
  updateRemoteDesktopTouchSequence,
  type RemoteDesktopMultiTouchTapCandidate,
  type RemoteDesktopTouchSequence,
} from './touch-sequence';
import type { RemoteDesktopSnapshot } from './types';
import { useLatestRef } from './use-latest-ref';
import { useRemoteDesktopGesture, type TrackpadMotion } from './use-remote-desktop-gesture';
import { RemoteDesktopVideoSurface } from './RemoteDesktopVideoSurface';

const TRACKPAD_DRAG_DELAY_MS = 420;
const DIRECT_PRESS_DELAY_MS = 180;
const DIRECT_MOVE_THRESHOLD = 3;
const RIGHT_MOUSE_BUTTON = 2;

type Props = {
  controller?: RemoteDesktopController;
  mouseMode: RemoteDesktopMouseMode;
  snapshot: RemoteDesktopSnapshot;
};

type GestureMode = 'none' | 'direct-pending' | 'direct' | 'trackpad' | 'multi';
type ZoomState = { targetKey: string; transform: RemoteDesktopTransform };
type MultiTouchTap = RemoteDesktopMultiTouchTapCandidate & {
  mode: RemoteDesktopMouseMode;
  point?: RemoteDesktopPoint;
};

export function RemoteDesktopTouchSurface({ controller, mouseMode, snapshot }: Props) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [viewport, setViewport] = useState<RemoteDesktopSize>({ width: 0, height: 0 });
  const [streamSize, setStreamSize] = useState<RemoteDesktopSize>({ width: 0, height: 0 });
  const [controlHint, setControlHint] = useState<RemoteDesktopControlHint>();
  const targetKey = snapshot.target.sourceRef
    ? `${snapshot.target.kind}:${snapshot.target.sourceRef}`
    : `${snapshot.target.kind}:visible`;
  const [zoom, setZoom] = useState<ZoomState>({ targetKey, transform: IDENTITY_REMOTE_DESKTOP_TRANSFORM });
  const cursor = useSharedValue<RemoteDesktopPoint>({ x: 0.5, y: 0.5 });
  const cursorRef = useRef({ x: 0.5, y: 0.5 });
  const controllerRef = useLatestRef(controller);
  const snapshotRef = useLatestRef(snapshot);
  const viewportRef = useLatestRef(viewport);
  const streamSizeRef = useLatestRef(streamSize);
  const contentSize = useMemo(
    () => snapshot.path === 'websocket' && snapshot.videoWidth > 0 && snapshot.videoHeight > 0
      ? { width: snapshot.videoWidth, height: snapshot.videoHeight }
      : streamSize,
    [snapshot.path, snapshot.videoHeight, snapshot.videoWidth, streamSize],
  );
  const contentSizeRef = useLatestRef(contentSize);
  const mouseModeRef = useLatestRef(mouseMode);
  const gestureRef = useRef<GestureMode>('none');
  const lastMappedRef = useRef<RemoteDesktopPoint | undefined>(undefined);
  const lastTouchRef = useRef<RemoteDesktopPoint | undefined>(undefined);
  const trackpadMovedRef = useRef(false);
  const trackpadDraggingRef = useRef(false);
  const trackpadDragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const directPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const directPressPointRef = useRef<RemoteDesktopPoint | undefined>(undefined);
  const wheelPumpRef = useRef(new RemoteDesktopWheelPump());
  const wheelFrameRef = useRef<number | null>(null);
  const wheelAnchorRef = useRef<RemoteDesktopPoint | undefined>(undefined);
  const flushWheelFrameRef = useRef<() => void>(() => undefined);
  const [trackpadDragging, setTrackpadDragging] = useState(false);
  const multiTouchRef = useRef<{
    start: RemoteDesktopTransform;
    firstIdentifier: number;
    secondIdentifier: number;
    startFirst: RemoteDesktopPoint;
    startSecond: RemoteDesktopPoint;
    startMidpoint: RemoteDesktopPoint;
    startDistance: number;
    lastMidpoint: RemoteDesktopPoint;
    scrollPoint: RemoteDesktopPoint;
    intent: 'pending' | 'scroll' | 'pinch';
  } | undefined>(undefined);
  const multiTouchTapRef = useRef<MultiTouchTap | undefined>(undefined);
  const controlHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchSequenceRef = useRef<RemoteDesktopTouchSequence>(EMPTY_REMOTE_DESKTOP_TOUCH_SEQUENCE);

  const inputReady = snapshot.inputEnabled && snapshot.isController && !snapshot.paused;
  const showCursor = mouseMode === 'trackpad' && snapshot.isController && !snapshot.paused
    && (inputReady || (snapshot.inputRequested && (snapshot.inputPending || snapshot.transportStates.websocket === 'pending')));
  const inputReadyRef = useLatestRef(inputReady);
  const contentRect = remoteDesktopContainRect(viewport, contentSize);
  const transform = zoom.targetKey === targetKey
    ? constrainRemoteDesktopTransform(zoom.transform, viewport, contentRect)
    : IDENTITY_REMOTE_DESKTOP_TRANSFORM;
  const transformRef = useLatestRef(transform);

  const showControlHint = useCallback(() => {
    const hint = remoteDesktopControlHint(snapshotRef.current);
    if (!hint) return;
    if (controlHintTimerRef.current !== null) clearTimeout(controlHintTimerRef.current);
    setControlHint(hint);
    controlHintTimerRef.current = setTimeout(() => {
      controlHintTimerRef.current = null;
      setControlHint(undefined);
    }, 2_600);
  }, [snapshotRef]);

  const mapViewportPoint = useCallback((point: RemoteDesktopPoint, clampToContent = false) => remoteDesktopPointForTouch(
    point,
    viewportRef.current,
    contentSizeRef.current,
    transformRef.current,
    clampToContent,
  ), [contentSizeRef, transformRef, viewportRef]);

  const updateTransform = useCallback((next: RemoteDesktopTransform) => {
    const constrained = constrainRemoteDesktopTransform(
      next,
      viewportRef.current,
      remoteDesktopContainRect(viewportRef.current, contentSizeRef.current),
    );
    if (constrained.scale === transformRef.current.scale
      && constrained.translateX === transformRef.current.translateX
      && constrained.translateY === transformRef.current.translateY) return;
    transformRef.current = constrained;
    setZoom({ targetKey, transform: constrained });
  }, [contentSizeRef, targetKey, transformRef, viewportRef]);

  const clearTrackpadDragTimer = useCallback(() => {
    if (trackpadDragTimerRef.current === null) return;
    clearTimeout(trackpadDragTimerRef.current);
    trackpadDragTimerRef.current = null;
  }, []);

  const clearDirectPressTimer = useCallback(() => {
    if (directPressTimerRef.current === null) return;
    clearTimeout(directPressTimerRef.current);
    directPressTimerRef.current = null;
  }, []);

  const clearWheelPump = useCallback(() => {
    wheelPumpRef.current.clear();
    wheelAnchorRef.current = undefined;
    if (wheelFrameRef.current === null) return;
    cancelAnimationFrame(wheelFrameRef.current);
    wheelFrameRef.current = null;
  }, []);

  const flushWheelFrame = useCallback(() => {
    wheelFrameRef.current = null;
    const step = wheelPumpRef.current.take();
    const anchor = wheelAnchorRef.current;
    if (step && anchor && inputReadyRef.current) {
      controllerRef.current?.sendWheel(anchor.x, anchor.y, step.x, step.y);
    }
    if (!wheelPumpRef.current.idle && inputReadyRef.current) {
      wheelFrameRef.current = requestAnimationFrame(() => flushWheelFrameRef.current());
    }
  }, [controllerRef, inputReadyRef]);

  useEffect(() => {
    flushWheelFrameRef.current = flushWheelFrame;
  }, [flushWheelFrame]);

  const queueWheel = useCallback((anchor: RemoteDesktopPoint, deltaX: number, deltaY: number) => {
    wheelAnchorRef.current = anchor;
    wheelPumpRef.current.add(deltaX, deltaY);
    if (wheelFrameRef.current !== null || wheelPumpRef.current.idle) return;
    wheelFrameRef.current = requestAnimationFrame(flushWheelFrame);
  }, [flushWheelFrame]);

  const finishTrackpadDrag = useCallback((releaseButton: boolean) => {
    clearTrackpadDragTimer();
    if (!trackpadDraggingRef.current) return;
    if (releaseButton) {
      const point = cursorRef.current;
      controllerRef.current?.sendButton(point.x, point.y, 0, false);
    }
    trackpadDraggingRef.current = false;
    setTrackpadDragging(false);
  }, [clearTrackpadDragTimer, controllerRef]);

  const commitMultiTouchTap = useCallback(() => {
    const candidate = multiTouchTapRef.current;
    multiTouchTapRef.current = undefined;
    if (!candidate || !inputReadyRef.current || !canCommitRemoteDesktopMultiTouchTap(candidate, Date.now())) return;
    const point = candidate.mode === 'trackpad'
      ? candidate.point ?? cursorRef.current
      : candidate.point;
    if (!point) return;
    controllerRef.current?.sendButton(point.x, point.y, RIGHT_MOUSE_BUTTON, true);
    controllerRef.current?.sendButton(point.x, point.y, RIGHT_MOUSE_BUTTON, false);
  }, [controllerRef, inputReadyRef]);

  const beginMultiTouch = useCallback((touches: readonly TouchData[]) => {
    if (gestureRef.current === 'multi') return;
    const interruptedPrimaryGesture = gestureRef.current === 'direct' || trackpadDraggingRef.current;
    clearDirectPressTimer();
    directPressPointRef.current = undefined;
    if (gestureRef.current === 'direct' && lastMappedRef.current) {
      controllerRef.current?.sendButton(lastMappedRef.current.x, lastMappedRef.current.y, 0, false);
    }
    finishTrackpadDrag(true);
    clearWheelPump();
    gestureRef.current = 'multi';
    const [first, second] = touches;
    if (!first || !second) return;
    const firstPoint = first;
    const secondPoint = second;
    const midpoint = remoteDesktopTouchMidpoint(firstPoint, secondPoint);
    const directPoint = mapViewportPoint(midpoint, true);
    multiTouchRef.current = {
      start: transformRef.current,
      firstIdentifier: first.id,
      secondIdentifier: second.id,
      startFirst: firstPoint,
      startSecond: secondPoint,
      startMidpoint: midpoint,
      startDistance: remoteDesktopTouchDistance(firstPoint, secondPoint),
      lastMidpoint: midpoint,
      scrollPoint: remoteDesktopScrollAnchor(mouseModeRef.current, cursorRef.current, lastMappedRef.current),
      intent: 'pending',
    };
    multiTouchTapRef.current = {
      eligible: touches.length === 2
        && !interruptedPrimaryGesture
        && inputReadyRef.current
        && directPoint !== undefined,
      intent: 'pending',
      mode: mouseModeRef.current,
      point: mouseModeRef.current === 'trackpad' ? cursorRef.current : directPoint,
      startedAt: Date.now(),
    };
  }, [clearDirectPressTimer, clearWheelPump, controllerRef, finishTrackpadDrag, inputReadyRef, mapViewportPoint, mouseModeRef, transformRef]);

  const updateMultiTouch = useCallback((touches: readonly TouchData[]) => {
    const multiTouch = multiTouchRef.current;
    if (!multiTouch) return;
    const firstPoint = touches.find((touch) => touch.id === multiTouch.firstIdentifier);
    const secondPoint = touches.find((touch) => touch.id === multiTouch.secondIdentifier);
    if (!firstPoint || !secondPoint) return;
    const midpoint = remoteDesktopTouchMidpoint(firstPoint, secondPoint);
    const distance = remoteDesktopTouchDistance(firstPoint, secondPoint);
    if (multiTouch.intent === 'pending') {
      multiTouch.intent = remoteDesktopMultiTouchIntent(
        multiTouch.startFirst,
        multiTouch.startSecond,
        firstPoint,
        secondPoint,
      );
    }
    const tapCandidate = multiTouchTapRef.current;
    if (tapCandidate) {
      tapCandidate.intent = multiTouch.intent;
      if (touches.length !== 2 || !remoteDesktopMultiTouchInTapDeadZone(
        multiTouch.startMidpoint,
        midpoint,
        multiTouch.startDistance,
        distance,
      )) tapCandidate.eligible = false;
    }
    if (multiTouch.intent === 'pinch') {
      const nextTransform = remoteDesktopPinchTransform(
        multiTouch.start,
        multiTouch.startMidpoint,
        midpoint,
        multiTouch.startDistance,
        distance,
        viewportRef.current,
        contentSizeRef.current,
      );
      updateTransform(nextTransform);
      if (mouseModeRef.current === 'trackpad') {
        const nextCursor = keepRemoteDesktopCursorVisible(
          cursorRef.current,
          nextTransform,
          viewportRef.current,
          contentSizeRef.current,
        );
        if (nextCursor.x !== cursorRef.current.x || nextCursor.y !== cursorRef.current.y) {
          cursorRef.current = nextCursor;
          cursor.set(nextCursor);
          if (inputReadyRef.current) controllerRef.current?.sendPointer(nextCursor.x, nextCursor.y);
        }
      }
    } else if (multiTouch.intent === 'scroll') {
      const rect = remoteDesktopContainRect(viewportRef.current, contentSizeRef.current);
      const transformedWidth = rect.width * transformRef.current.scale;
      const transformedHeight = rect.height * transformRef.current.scale;
      if (transformedWidth > 0 && transformedHeight > 0) {
        const deltaX = (multiTouch.lastMidpoint.x - midpoint.x) / transformedWidth * 2_000;
        const deltaY = (multiTouch.lastMidpoint.y - midpoint.y) / transformedHeight * 2_000;
        if (Math.abs(deltaX) + Math.abs(deltaY) >= 1) queueWheel(multiTouch.scrollPoint, deltaX, deltaY);
      }
    }
    multiTouch.lastMidpoint = midpoint;
  }, [contentSizeRef, controllerRef, cursor, inputReadyRef, mouseModeRef, queueWheel, transformRef, updateTransform, viewportRef]);

  const commitDirectPress = useCallback(() => {
    clearDirectPressTimer();
    if (gestureRef.current !== 'direct-pending') return;
    const point = directPressPointRef.current;
    if (!point || !inputReadyRef.current) return;
    gestureRef.current = 'direct';
    controllerRef.current?.sendButton(point.x, point.y, 0, true);
  }, [clearDirectPressTimer, controllerRef, inputReadyRef]);

  const finishGesture = useCallback((cancelled: boolean) => {
    clearTrackpadDragTimer();
    clearDirectPressTimer();
    touchSequenceRef.current = updateRemoteDesktopTouchSequence(touchSequenceRef.current, 0);
    if (cancelled) multiTouchTapRef.current = undefined;
    else commitMultiTouchTap();
    const tapSuppressed = cancelled || !inputReadyRef.current || suppressRemoteDesktopTap(touchSequenceRef.current);
    const mode = gestureRef.current;
    diagnosticLog.info('remote.desktop.touch.end', {
      mode,
      touchCount: 0,
      cancelled,
      tapSuppressed,
      inputReady: inputReadyRef.current,
      trackpadMoved: trackpadMovedRef.current,
      trackpadDragging: trackpadDraggingRef.current,
      inputRequested: snapshotRef.current.inputRequested,
      isController: snapshotRef.current.isController,
      paused: snapshotRef.current.paused,
    });
    gestureRef.current = 'none';
    if (mode === 'direct-pending' && !tapSuppressed && lastMappedRef.current) {
      const releasePoint = lastMappedRef.current;
      controllerRef.current?.sendButton(releasePoint.x, releasePoint.y, 0, true);
      controllerRef.current?.sendButton(releasePoint.x, releasePoint.y, 0, false);
    } else if (mode === 'direct' && lastMappedRef.current) {
      controllerRef.current?.sendButton(lastMappedRef.current.x, lastMappedRef.current.y, 0, false);
    } else if (mode === 'trackpad' && !trackpadMovedRef.current && !tapSuppressed) {
      if (trackpadDraggingRef.current) finishTrackpadDrag(true);
      else {
        const point = cursorRef.current;
        controllerRef.current?.sendButton(point.x, point.y, 0, true);
        controllerRef.current?.sendButton(point.x, point.y, 0, false);
      }
    } else if (mode === 'trackpad') {
      finishTrackpadDrag(true);
    }
    directPressPointRef.current = undefined;
    multiTouchRef.current = undefined;
    lastTouchRef.current = undefined;
    trackpadMovedRef.current = false;
  }, [clearDirectPressTimer, clearTrackpadDragTimer, commitMultiTouchTap, controllerRef, finishTrackpadDrag, inputReadyRef, snapshotRef]);

  const onDown = useCallback((touches: TouchData[]) => {
    touchSequenceRef.current = startRemoteDesktopTouchSequence(touchSequenceRef.current, touches.length);
    diagnosticLog.info('remote.desktop.touch.start', {
      touchCount: touches.length,
      mouseMode: mouseModeRef.current,
      inputReady: inputReadyRef.current,
      inputRequested: snapshotRef.current.inputRequested,
      isController: snapshotRef.current.isController,
      paused: snapshotRef.current.paused,
    });
    clearWheelPump();
    if (touches.length > 1) {
      beginMultiTouch(touches);
      if (touches.length > 2 && multiTouchTapRef.current) multiTouchTapRef.current.eligible = false;
      return;
    }
    if (suppressRemoteDesktopTap(touchSequenceRef.current)) {
      gestureRef.current = 'multi';
      multiTouchRef.current = undefined;
      return;
    }
    if (!inputReadyRef.current) {
      gestureRef.current = 'none';
      const current = snapshotRef.current;
      if (current.inputRequested && current.isController && !current.paused) {
        controllerRef.current?.enableInput();
      } else {
        showControlHint();
      }
      return;
    }
    const touch = touches[0];
    if (!touch) return;
    const point = mapViewportPoint(touch, true);
    lastMappedRef.current = point;
    lastTouchRef.current = touch;
    if (mouseModeRef.current === 'trackpad') {
      gestureRef.current = 'trackpad';
      trackpadMovedRef.current = false;
      trackpadDraggingRef.current = false;
      clearTrackpadDragTimer();
      trackpadDragTimerRef.current = setTimeout(() => {
        trackpadDragTimerRef.current = null;
        if (gestureRef.current !== 'trackpad' || trackpadMovedRef.current || !inputReadyRef.current) return;
        trackpadDraggingRef.current = true;
        setTrackpadDragging(true);
        const cursorPoint = cursorRef.current;
        controllerRef.current?.sendButton(cursorPoint.x, cursorPoint.y, 0, true);
      }, TRACKPAD_DRAG_DELAY_MS);
      return;
    }
    gestureRef.current = 'direct-pending';
    directPressPointRef.current = point;
    if (!point) return;
    controllerRef.current?.sendPointer(point.x, point.y);
    clearDirectPressTimer();
    directPressTimerRef.current = setTimeout(commitDirectPress, DIRECT_PRESS_DELAY_MS);
  }, [beginMultiTouch, clearDirectPressTimer, clearTrackpadDragTimer, clearWheelPump, commitDirectPress, controllerRef, inputReadyRef, mapViewportPoint, mouseModeRef, showControlHint, snapshotRef]);

  const onMotion = useCallback((motion: TrackpadMotion) => {
    if (gestureRef.current !== 'trackpad' || !inputReadyRef.current) return;
    clearTrackpadDragTimer();
    trackpadMovedRef.current ||= motion.moved;
    cursorRef.current = motion.cursor;
    updateTransform(motion.transform);
    controllerRef.current?.sendPointer(motion.cursor.x, motion.cursor.y);
  }, [clearTrackpadDragTimer, controllerRef, inputReadyRef, updateTransform]);

  const onMove = useCallback((touches: TouchData[]) => {
    touchSequenceRef.current = updateRemoteDesktopTouchSequence(touchSequenceRef.current, touches.length);
    if (touches.length > 1) {
      if (gestureRef.current !== 'multi') beginMultiTouch(touches);
      else updateMultiTouch(touches);
      return;
    }
    if (gestureRef.current === 'multi') return;
    if (!inputReadyRef.current) return;
    const touch = touches[0];
    if (!touch) return;
    const point = mapViewportPoint(touch, true);
    if (!point) return;
    lastMappedRef.current = point;
    if (gestureRef.current === 'direct-pending') {
      directPressPointRef.current = point;
      const startTouch = lastTouchRef.current;
      const moved = startTouch ? Math.hypot(touch.x - startTouch.x, touch.y - startTouch.y) : 0;
      if (moved >= DIRECT_MOVE_THRESHOLD) commitDirectPress();
    }
    if (gestureRef.current === 'direct') {
      controllerRef.current?.sendPointer(point.x, point.y);
    }
  }, [beginMultiTouch, commitDirectPress, controllerRef, inputReadyRef, mapViewportPoint, updateMultiTouch]);

  const gesture = useRemoteDesktopGesture({
    cursor, trackpad: mouseMode === 'trackpad', inputReady, viewport, content: contentSize, transform,
    onDown, onMove, onMotion, onFinish: finishGesture,
  });

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    const next = { width, height };
    if (next.width !== viewportRef.current.width || next.height !== viewportRef.current.height) {
      viewportRef.current = next;
      setViewport(next);
    }
  };

  useEffect(() => {
    if (inputReady) return;
    gestureRef.current = 'none';
    multiTouchTapRef.current = undefined;
    clearTrackpadDragTimer();
    clearDirectPressTimer();
    clearWheelPump();
    trackpadDraggingRef.current = false;
    const timer = setTimeout(() => setTrackpadDragging(false), 0);
    return () => clearTimeout(timer);
  }, [clearDirectPressTimer, clearTrackpadDragTimer, clearWheelPump, inputReady]);

  useEffect(() => {
    clearWheelPump();
  }, [clearWheelPump, targetKey]);

  useEffect(() => () => {
    if (controlHintTimerRef.current !== null) clearTimeout(controlHintTimerRef.current);
  }, []);

  useEffect(() => () => {
    clearTrackpadDragTimer();
    clearDirectPressTimer();
    clearWheelPump();
    if (!trackpadDraggingRef.current) return;
    const point = cursorRef.current;
    controllerRef.current?.sendButton(point.x, point.y, 0, false);
    trackpadDraggingRef.current = false;
  }, [clearDirectPressTimer, clearTrackpadDragTimer, clearWheelPump, controllerRef]);

  useEffect(() => {
    if (snapshot.path !== 'websocket') return;
    // The native surface may mount after the first fallback keyframe was
    // requested. Retry after layout so a decoder attached late still paints.
    const timers = [0, 350, 1_100].map((delay) => setTimeout(() => controller?.requestKeyframe(), delay));
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, [controller, snapshot.path, snapshot.transportStates.websocket, snapshot.videoHeight, snapshot.videoWidth]);

  const scale = transform.scale;
  const activeControlHint = controlHint === remoteDesktopControlHint(snapshot) ? controlHint : undefined;
  const mediaFrame = contentRect.width > 0 && contentRect.height > 0
    ? {
        height: contentRect.height * scale,
        left: viewport.width / 2 + transform.translateX - contentRect.width * scale / 2,
        position: 'absolute' as const,
        top: viewport.height / 2 + transform.translateY - contentRect.height * scale / 2,
        width: contentRect.width * scale,
      }
    : StyleSheet.absoluteFill;

  return <View onLayout={onLayout} style={styles.root}>
    <View pointerEvents="none" style={[styles.media, mediaFrame]}>
      <RemoteDesktopVideoSurface
        onStreamSizeChange={(next) => {
          controllerRef.current?.setVideoDimensions(next.width, next.height);
          if (next.width === streamSizeRef.current.width && next.height === streamSizeRef.current.height) return;
          streamSizeRef.current = next;
          setStreamSize(next);
        }}
        snapshot={snapshot}
      />
      {showCursor ? <RemoteDesktopCursor accentColor={colors.primary} dragging={trackpadDragging} point={cursor} width={contentRect.width * scale} height={contentRect.height * scale} /> : null}
    </View>
    <GestureDetector gesture={gesture}><View style={StyleSheet.absoluteFill} /></GestureDetector>
    {activeControlHint ? <View pointerEvents="box-none" style={styles.controlHintHost}>
      <View accessibilityLiveRegion="polite" style={[styles.controlHint, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Hand color={colors.text} size={18} strokeWidth={1.9} />
        <Text style={[styles.controlHintText, { color: colors.text }]}>{activeControlHint === 'another-viewer' ? t('remoteDesktop.anotherViewerControls') : t('remoteDesktop.controlAvailable')}</Text>
        <Pressable
          accessibilityLabel={t('remoteDesktop.requestControl')}
          accessibilityRole="button"
          disabled={snapshot.controlRequestPending}
          onPress={() => controllerRef.current?.requestControl()}
          style={({ pressed }) => [styles.controlHintAction, pressed && styles.pressed]}
        >
          <Text style={[styles.controlHintActionText, { color: colors.primary }]}>{snapshot.controlRequestPending ? t('remoteDesktop.requestingControl') : t('remoteDesktop.requestControl')}</Text>
        </Pressable>
      </View>
    </View> : null}
    {scale > 1.01 ? <View pointerEvents="none" style={[styles.zoomBadge, { backgroundColor: colors.surface, borderColor: colors.border }]}><Text style={[styles.zoomText, { color: colors.text }]}>{scale.toFixed(1)}×</Text></View> : null}
  </View>;
}

const styles = StyleSheet.create({
  root: { backgroundColor: '#000', flex: 1, overflow: 'hidden' },
  media: { backgroundColor: '#000', overflow: 'hidden' },
  controlHintHost: { bottom: 104, left: 14, position: 'absolute', right: 14 },
  controlHint: { alignItems: 'center', alignSelf: 'center', borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 9, maxWidth: 420, paddingHorizontal: 12, paddingVertical: 9, shadowColor: '#000', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.25, shadowRadius: 12 },
  controlHintText: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
  controlHintAction: { borderRadius: 8, paddingHorizontal: 6, paddingVertical: 4 },
  controlHintActionText: { fontSize: 13, fontWeight: '500', lineHeight: 18 },
  zoomBadge: { alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, height: 30, justifyContent: 'center', minWidth: 46, paddingHorizontal: 8, position: 'absolute', right: 14, top: 14 },
  zoomText: { fontSize: 12, fontWeight: '500' },
  pressed: { opacity: 0.58 },
});
