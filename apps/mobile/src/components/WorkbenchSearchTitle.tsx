import { router } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useI18n } from '../i18n';
import { useMobileTheme } from './theme';

const OPEN_DISTANCE = 64;

function openWorkbenchSearch() {
  router.navigate('/workbench-search');
}

function WorkbenchSearchTitle({ title }: { title: string }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const progress = useSharedValue(0);
  const gesture = useMemo(() => Gesture.Pan().withTestId('workbench-search-pull')
    .activeOffsetY(12)
    .failOffsetY(-12)
    .failOffsetX([-18, 18])
    .maxPointers(1)
    .onTouchesDown((event, manager) => { if (event.numberOfTouches > 1) manager.fail(); })
    .onUpdate(({ translationY }) => { progress.set(Math.min(1, Math.max(0, translationY) / OPEN_DISTANCE)); })
    .onEnd(({ translationX, translationY }, success) => {
      if (success && translationY >= OPEN_DISTANCE && translationY > Math.abs(translationX)) {
        scheduleOnRN(openWorkbenchSearch);
      }
    })
    .onFinalize(() => { progress.set(withTiming(0, { duration: 140 })); }), [progress]);
  const titleAnimation = useAnimatedStyle(() => ({ opacity: 1 - progress.get() }));
  const previewAnimation = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: 8 * (progress.get() - 1) }],
  }));

  return <GestureDetector gesture={gesture}>
    <View
      accessible
      accessibilityActions={[{ name: 'search', label: t('workbenchSearch.title') }]}
      accessibilityLabel={title}
      accessibilityRole="header"
      collapsable={false}
      onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'search') openWorkbenchSearch(); }}
      style={styles.target}
    >
      <Animated.Text numberOfLines={1} style={[styles.title, { color: colors.text }, titleAnimation]}>{title}</Animated.Text>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden pointerEvents="none" style={[StyleSheet.absoluteFill, styles.preview]}>
        <Animated.Text adjustsFontSizeToFit minimumFontScale={0.8} numberOfLines={1} style={[styles.title, { color: colors.primary }, previewAnimation]}>{t('workbenchSearch.title')}</Animated.Text>
      </View>
    </View>
  </GestureDetector>;
}

export function workbenchSearchHeaderOptions(title: string) {
  return { headerLargeTitle: false, headerTitle: () => <WorkbenchSearchTitle title={title} /> };
}

const styles = StyleSheet.create({
  target: { justifyContent: 'center', minHeight: 44, minWidth: 94 },
  title: { fontSize: 17, fontWeight: '600' },
  preview: { justifyContent: 'center' },
});
