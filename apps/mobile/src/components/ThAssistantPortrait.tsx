import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Pressable, StyleSheet, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';
import { Canvas, Group, Path, Skia, type SkPath } from '@shopify/react-native-skia';
import Animated, { useAnimatedStyle, useDerivedValue, useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated';
import {
  ASSISTANT_PORTRAIT_ASPECT_RATIO,
  ASSISTANT_PORTRAIT_SHADOW_COLOR,
  assistantPortraitActiveAction,
  assistantPortraitLookTarget,
  assistantPortraitScene,
  pickAssistantPortraitAction,
  type AssistantPortraitActionId,
  type AssistantPortraitDirection,
  type AssistantPortraitFrame,
  type AssistantPortraitRect,
  type AssistantPortraitReducedCue,
} from '@task-handoff/assistant-portrait';

import { useI18n } from '../i18n';

const EMPTY_ACTION = '' as const;
const ENTRANCE_DURATION = 760;

export type AssistantPortraitFollow = {
  active: SharedValue<boolean>;
  pageX: SharedValue<number>;
  pageY: SharedValue<number>;
};

export function useAssistantPortraitFollow() {
  const active = useSharedValue(false);
  const pageX = useSharedValue(0);
  const pageY = useSharedValue(0);
  const update = (event: GestureResponderEvent) => {
    pageX.set(event.nativeEvent.pageX);
    pageY.set(event.nativeEvent.pageY);
    active.set(true);
  };
  return {
    follow: { active, pageX, pageY },
    touchHandlers: {
      onTouchMove: update,
      onTouchStart: update,
    },
  };
}

export function assistantPortraitWidth(windowWidth: number) {
  return Math.min(176, Math.max(132, Math.round(windowWidth * 0.44)));
}

export function ThAssistantPortrait({ follow, testID = 'th-assistant-portrait' }: { follow?: AssistantPortraitFollow; testID?: string }) {
  const { t } = useI18n();
  const { width: windowWidth } = useWindowDimensions();
  const width = assistantPortraitWidth(windowWidth);
  const height = width / ASSISTANT_PORTRAIT_ASPECT_RATIO;
  const [reduceMotion, setReduceMotion] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const cueTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const portraitRef = useRef<View>(null);

  const frameTime = useSharedValue(0);
  const entranceStarted = useSharedValue(-1);
  const lastFrameTime = useSharedValue(0);
  const blinkScale = useSharedValue(1);
  const nextBlink = useSharedValue(0);
  const blinkStarted = useSharedValue(-1);
  const targetX = useSharedValue(0);
  const targetY = useSharedValue(0);
  const currentX = useSharedValue(0);
  const currentY = useSharedValue(0);
  const portraitFrame = useSharedValue<AssistantPortraitFrame>({ x: 0, y: 0, width: 1, height: 1 });
  const activeActionId = useSharedValue<AssistantPortraitActionId | typeof EMPTY_ACTION>(EMPTY_ACTION);
  const activeDirection = useSharedValue<AssistantPortraitDirection>(1);
  const activeStartedAt = useSharedValue(0);
  const activeDuration = useSharedValue(0);
  const queuedActionId = useSharedValue<AssistantPortraitActionId | typeof EMPTY_ACTION>(EMPTY_ACTION);
  const queuedDirection = useSharedValue<AssistantPortraitDirection>(1);
  const lastActionId = useSharedValue<AssistantPortraitActionId | typeof EMPTY_ACTION>(EMPTY_ACTION);
  const reducedCue = useSharedValue<AssistantPortraitReducedCue | typeof EMPTY_ACTION>(EMPTY_ACTION);
  const reduceMotionValue = useSharedValue(false);

  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (live) setReduceMotion(enabled);
    }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setAppActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    reduceMotionValue.set(reduceMotion);
    if (!reduceMotion) return;
    activeActionId.set(EMPTY_ACTION);
    activeDirection.set(1);
    activeStartedAt.set(0);
    activeDuration.set(0);
    targetX.set(0);
    targetY.set(0);
    currentX.set(0);
    currentY.set(0);
    lastFrameTime.set(0);
    queuedActionId.set(EMPTY_ACTION);
    queuedDirection.set(1);
    reducedCue.set(EMPTY_ACTION);
    if (cueTimer.current) clearTimeout(cueTimer.current);
    cueTimer.current = undefined;
  }, [activeActionId, activeDirection, activeDuration, activeStartedAt, currentX, currentY, lastFrameTime, queuedActionId, queuedDirection, reduceMotion, reduceMotionValue, reducedCue, targetX, targetY]);

  useEffect(() => () => {
    if (cueTimer.current) clearTimeout(cueTimer.current);
  }, []);

  const frameCallback = useFrameCallback(({ timestamp }) => {
    'worklet';
    if (entranceStarted.value < 0) entranceStarted.set(timestamp);
    if (!nextBlink.value) nextBlink.set(timestamp + 2600);

    if (follow) {
      const target = follow.active.value
        ? assistantPortraitLookTarget(follow.pageX.value, follow.pageY.value, portraitFrame.value)
        : { x: 0, y: 0 };
      targetX.set(target.x);
      targetY.set(target.y);
    }
    const delta = lastFrameTime.value ? Math.min(48, timestamp - lastFrameTime.value) : 16;
    const followEase = 1 - Math.exp(-delta / 90);
    lastFrameTime.set(timestamp);
    currentX.set(currentX.value + (targetX.value - currentX.value) * followEase);
    currentY.set(currentY.value + (targetY.value - currentY.value) * followEase);

    if (blinkStarted.value < 0 && timestamp >= nextBlink.value) blinkStarted.set(timestamp);
    if (blinkStarted.value >= 0) {
      const progress = Math.min(1, (timestamp - blinkStarted.value) / 170);
      blinkScale.set(1 - Math.sin(progress * Math.PI) * .91);
      if (progress === 1) {
        blinkStarted.set(-1);
        nextBlink.set(timestamp + 3000 + Math.random() * 1800);
      }
    }

    if (activeActionId.value && timestamp - activeStartedAt.value >= activeDuration.value) {
      const nextId = queuedActionId.value;
      const nextDirection = queuedDirection.value;
      activeActionId.set(EMPTY_ACTION);
      queuedActionId.set(EMPTY_ACTION);
      if (nextId) {
        const duration = assistantPortraitActiveAction(nextId, nextDirection, timestamp).duration;
        activeActionId.set(nextId);
        activeDirection.set(nextDirection);
        activeStartedAt.set(timestamp);
        activeDuration.set(duration);
        lastActionId.set(nextId);
      }
    }
    frameTime.set(timestamp);
  }, false);

  useEffect(() => {
    frameCallback.setActive(!reduceMotion && appActive);
  }, [appActive, frameCallback, reduceMotion]);

  const entranceStyle = useAnimatedStyle(() => {
    if (reduceMotionValue.value) return { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] };
    if (entranceStarted.value < 0) return { opacity: 0, transform: [{ translateY: 8 }, { scale: .7 }] };
    const progress = Math.min(1, (frameTime.value - entranceStarted.value) / ENTRANCE_DURATION);
    const translateY = progress < .36
      ? 8 - 24 * easeOutCubic(progress / .36)
      : -16 * (1 - easeInOutCubic((progress - .36) / .64));
    return {
      opacity: Math.min(1, progress / (200 / ENTRANCE_DURATION)),
      transform: [{ translateY }, { scale: .7 + .3 * easeOutCubic(progress) }],
    };
  });

  const scene = useDerivedValue(() => {
    const id = activeActionId.value;
    return assistantPortraitScene({
      width,
      height,
      now: frameTime.value,
      entranceStarted: entranceStarted.value < 0 ? undefined : entranceStarted.value,
      currentX: currentX.value,
      currentY: currentY.value,
      blinkScale: blinkScale.value,
      activeAction: id ? {
        id,
        direction: activeDirection.value,
        startedAt: activeStartedAt.value,
        duration: activeDuration.value,
      } : undefined,
      reducedCue: reducedCue.value || undefined,
      reduceMotion: reduceMotionValue.value,
    });
  });

  const shadowPath = useDerivedValue(() => {
    const shadow = scene.value.shadow;
    return Skia.Path.Make().addOval(Skia.XYWHRect(
      shadow.cx - shadow.rx,
      shadow.cy - shadow.ry,
      shadow.rx * 2,
      shadow.ry * 2,
    ));
  });
  const bodyPath = useDerivedValue(() => {
    const path = Skia.Path.Make();
    for (const wall of scene.value.walls) addPolygon(path, wall);
    return path;
  });
  const facePath = useDerivedValue(() => addPolygon(Skia.Path.Make(), scene.value.face));
  const detailPath = useDerivedValue(() => addRoundedRect(Skia.Path.Make(), scene.value.detailBar));
  const cheekPath = useDerivedValue(() => {
    const path = Skia.Path.Make();
    const cheeks = scene.value.cheeks;
    for (const center of cheeks.centers) addRoundedRect(path, cheeks.rect, center, -2.7, cheeks.scale, cheeks.scale);
    return path;
  });
  const darkFeaturePath = useDerivedValue(() => {
    const path = Skia.Path.Make();
    const { eyes, mouth } = scene.value;
    for (const center of eyes.centers) {
      addRoundedRect(path, eyes.rect, center + eyes.shiftX, 3.5 + eyes.shiftY, 1, eyes.scaleY);
    }
    addRoundedRect(path, mouth, 0, -4.1, 1, mouth.scaleY);
    return path;
  });
  const highlightPath = useDerivedValue(() => {
    const path = Skia.Path.Make();
    const { eyes } = scene.value;
    for (const center of eyes.centers) {
      addRoundedRect(path, eyes.highlight, center + eyes.shiftX, 3.5 + eyes.shiftY, 1, eyes.scaleY);
    }
    return path;
  });
  const faceMatrix = useDerivedValue(() => [...scene.value.faceMatrix3]);
  const shadowOpacity = useDerivedValue(() => scene.value.shadow.opacity);
  const bodyOpacity = useDerivedValue(() => scene.value.bodyOpacity);
  const cheekColor = useDerivedValue(() => scene.value.cheeks.rect.color);

  const interact = (locationX: number) => {
    if (reduceMotion) {
      const id = pickAssistantPortraitAction(Math.random, lastActionId.get() || undefined);
      lastActionId.set(id);
      reducedCue.set(id === 'blush' ? 'blush' : 'blink');
      if (cueTimer.current) clearTimeout(cueTimer.current);
      cueTimer.current = setTimeout(() => {
        reducedCue.set(EMPTY_ACTION);
        cueTimer.current = undefined;
      }, id === 'blush' ? 700 : 220);
      return;
    }
    const direction: AssistantPortraitDirection = locationX < width / 2 ? -1 : 1;
    const id = pickAssistantPortraitAction(Math.random, activeActionId.get() || lastActionId.get() || undefined);
    if (activeActionId.get()) {
      queuedActionId.set(id);
      queuedDirection.set(direction);
      return;
    }
    const action = assistantPortraitActiveAction(id, direction, frameTime.get());
    activeActionId.set(action.id);
    activeDirection.set(action.direction);
    activeStartedAt.set(action.startedAt);
    activeDuration.set(action.duration);
    lastActionId.set(id);
  };

  const accessibilityHint = t('stories.assistant.interact');
  const measurePortrait = () => {
    portraitRef.current?.measureInWindow((x, y, measuredWidth, measuredHeight) => {
      portraitFrame.set({
        x,
        y,
        width: Math.max(1, measuredWidth),
        height: Math.max(1, measuredHeight),
      });
    });
  };

  return (
    <View onLayout={measurePortrait} ref={portraitRef} style={[styles.container, { height, width }]} testID={testID}>
      <Pressable
        accessibilityHint={accessibilityHint}
        accessibilityLabel={t('stories.assistant.interact')}
        accessibilityRole="button"
        onPress={(event) => interact(event.nativeEvent.locationX)}
        style={({ pressed }) => [styles.pressable, pressed && styles.pressed, { borderRadius: 8 }]}
        testID={`${testID}-button`}
      >
        <Animated.View pointerEvents="none" style={[styles.canvas, entranceStyle]}>
          <Canvas style={styles.canvas}>
          <Path color={ASSISTANT_PORTRAIT_SHADOW_COLOR} opacity={shadowOpacity} path={shadowPath} style="fill" />
          <Path color={scene.value.wallColor} opacity={bodyOpacity} path={bodyPath} style="fill" />
          <Path color={scene.value.wallColor} opacity={bodyOpacity} path={bodyPath} style="stroke" strokeWidth={scene.value.wallStrokeWidth} />
          <Path color={scene.value.bodyColor} opacity={bodyOpacity} path={facePath} style="fill" />
          <Group matrix={faceMatrix} opacity={bodyOpacity}>
            <Path color={scene.value.detailBar.color} path={detailPath} style="fill" />
            <Path color={cheekColor} path={cheekPath} style="fill" />
            <Path color={scene.value.eyes.rect.color} path={darkFeaturePath} style="fill" />
            <Path color={scene.value.eyes.highlight.color} path={highlightPath} style="fill" />
          </Group>
          </Canvas>
        </Animated.View>
      </Pressable>
    </View>
  );
}

function easeOutCubic(value: number) {
  'worklet';
  const inverse = 1 - Math.max(0, Math.min(1, value));
  return 1 - inverse ** 3;
}

function easeInOutCubic(value: number) {
  'worklet';
  const progress = Math.max(0, Math.min(1, value));
  return progress < .5
    ? 4 * progress ** 3
    : 1 - (-2 * progress + 2) ** 3 / 2;
}

function addPolygon(path: SkPath, points: readonly { x: number; y: number }[]) {
  'worklet';
  if (!points.length) return path;
  path.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index++) path.lineTo(points[index].x, points[index].y);
  path.close();
  return path;
}

function addRoundedRect(
  path: SkPath,
  rect: AssistantPortraitRect,
  translateX = 0,
  translateY = 0,
  scaleX = 1,
  scaleY = 1,
) {
  'worklet';
  const x = translateX + rect.x * scaleX;
  const y = translateY + rect.y * scaleY;
  const width = rect.width * scaleX;
  const height = rect.height * scaleY;
  path.addRRect(Skia.RRectXY(
    Skia.XYWHRect(x, y, width, height),
    rect.radius * scaleX,
    rect.radius * scaleY,
  ));
  return path;
}

const styles = StyleSheet.create({
  container: { alignSelf: 'center', position: 'relative' },
  pressable: { flex: 1 },
  canvas: { flex: 1 },
  pressed: { opacity: 0.82 },
});
