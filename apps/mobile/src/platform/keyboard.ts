import { useEffect, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions, type KeyboardEvent } from 'react-native';
import { Easing, useAnimatedStyle, withTiming } from 'react-native-reanimated';

export function useIosKeyboardInsetStyle(bottomInset: number | undefined) {
  const active = bottomInset !== undefined && Platform.OS === 'ios';
  const { height } = useWindowDimensions();
  const [frame, setFrame] = useState<{ top?: number; duration: number; easing: MobileKeyboardEasing }>(() => ({
    top: active ? Keyboard.metrics()?.screenY : undefined, duration: 0, easing: 'keyboard',
  }));

  useEffect(() => {
    if (!active) return;
    const update = (event: KeyboardEvent, visible: boolean) => {
      const top = visible && event.endCoordinates.screenY > 0 ? event.endCoordinates.screenY : undefined;
      setFrame((current) => current.top === top ? current : { top, duration: event.duration, easing: event.easing });
    };
    const show = Keyboard.addListener('keyboardWillShow', (event) => update(event, true));
    const change = Keyboard.addListener('keyboardWillChangeFrame', (event) => update(event, true));
    const hide = Keyboard.addListener('keyboardWillHide', (event) => update(event, false));
    return () => {
      show.remove();
      change.remove();
      hide.remove();
    };
  }, [active]);

  const overlap = active && frame.top !== undefined && frame.top > 0 ? Math.max(0, height - frame.top) : 0;
  const paddingBottom = overlap > 0 ? overlap + 8 : Math.max(bottomInset ?? 0, 8);
  const { duration, easing } = frame;
  return useAnimatedStyle(() => ({
    paddingBottom: duration > 0 ? withTiming(paddingBottom, { duration, easing: keyboardEasing(easing) }) : paddingBottom,
  }));
}

export type MobileKeyboardEasing = 'easeIn' | 'easeInEaseOut' | 'easeOut' | 'linear' | 'keyboard';

function keyboardEasing(easing: MobileKeyboardEasing) {
  'worklet';
  switch (easing) {
    case 'linear': return Easing.linear;
    case 'easeIn': return Easing.in(Easing.ease);
    case 'easeOut': return Easing.out(Easing.ease);
    case 'easeInEaseOut': return Easing.inOut(Easing.ease);
    default: return Easing.bezier(0.17, 0.59, 0.4, 0.99);
  }
}
export type MobileKeyboardState = { visible: boolean; height: number; duration: number; easing: MobileKeyboardEasing };

const DEFAULT_KEYBOARD_DURATION_MS = 250;

function keyboardState(event: KeyboardEvent, visible: boolean): MobileKeyboardState {
  return {
    visible,
    height: visible ? event.endCoordinates.height : 0,
    duration: event.duration > 0 ? event.duration : DEFAULT_KEYBOARD_DURATION_MS,
    easing: event.easing ?? 'keyboard',
  };
}

export function subscribeToKeyboardState(listener: (state: MobileKeyboardState) => void) {
  const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
  const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
  const show = Keyboard.addListener(showEvent, (event) => {
    listener(keyboardState(event, true));
  });
  const hide = Keyboard.addListener(hideEvent, (event) => {
    listener(keyboardState(event, false));
  });
  const change = Platform.OS === 'ios' ? Keyboard.addListener('keyboardWillChangeFrame', (event) => {
    const height = Math.max(0, event.endCoordinates.height);
    listener(keyboardState(event, height > 0));
  }) : undefined;
  return () => {
    show.remove();
    hide.remove();
    change?.remove();
  };
}
