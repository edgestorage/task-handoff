import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronUp, Maximize2, Minus } from 'lucide-react-native';
import { PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, ReduceMotion, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { markdownPlainText } from '../components/SafeMarkdown';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import { ToolActivityText } from './ToolActivityText';

export type ResourceDockMode = 'composer' | 'expanded' | 'minimized';

export const ResourceDockContext = createContext<{
  mode: ResourceDockMode;
  setMode(mode: ResourceDockMode): void;
  compactHeight: number;
  setCompactHeight(height: number): void;
  onClose(): void;
  topInset: number;
} | undefined>(undefined);

export function ResourceDockAccessories({ children, dragging }: { children: ReactNode; dragging: boolean }) {
  const dock = useContext(ResourceDockContext);
  if (!dock) return <>{children}</>;
  return <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled scrollEnabled={!dragging}
    style={[styles.accessories, dock.mode === 'composer' && styles.compactAccessories]} contentContainerStyle={styles.stack}>
    {children}
  </ScrollView>;
}

export function SessionResourceDock({ children, detail, onDetailTouchStart, title, lastMessage, activity, running, queueCount }: {
  children: ReactNode;
  detail: ReactNode;
  onDetailTouchStart(): void;
  title: string;
  lastMessage?: string;
  activity?: string;
  running: boolean;
  queueCount: number;
}) {
  const dock = useContext(ResourceDockContext);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const expanded = dock?.mode === 'expanded';
  const preview = useMemo(() => lastMessage ? markdownPlainText(lastMessage).trim() : '', [lastMessage]);
  const [available, setAvailable] = useState(0);
  const [fraction, setFraction] = useState(0.72);
  const drag = useSharedValue(0);
  const progress = useSharedValue(expanded ? 1 : 0);
  const [keepDetail, setKeepDetail] = useState(expanded);
  const mode = dock?.mode;
  const revealing = expanded || (mode === 'composer' && keepDetail);
  if (keepDetail !== revealing) setKeepDetail(revealing);
  const compactHeight = dock?.compactHeight ?? 0;
  useLayoutEffect(() => {
    if (!revealing) {
      progress.value = 0;
      drag.value = 0;
      return;
    }
    const timing = {
      duration: expanded ? 220 : 180,
      easing: expanded ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    };
    if (expanded) drag.value = withTiming(0, timing);
    progress.value = withTiming(expanded ? 1 : 0, timing, (finished) => {
      if (finished && !expanded) runOnJS(setKeepDetail)(false);
    });
  }, [drag, expanded, progress, revealing]);
  const frameStyle = useAnimatedStyle(() => {
    if (!revealing) return { height: 'auto' };
    if (!available) return { height: '72%' };
    const target = Math.min(available, Math.max(300, available * fraction - drag.value));
    return { height: compactHeight ? compactHeight + (target - compactHeight) * progress.value : target };
  });
  const detailStyle = useAnimatedStyle(() => ({
    opacity: mode ? progress.value : 1,
    minHeight: mode ? `${16 * progress.value}%` as const : undefined,
  }));
  const toggleStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${180 * progress.value}deg` }] }));
  const resize = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
    onPanResponderMove: (_, gesture) => { if (expanded) drag.set(gesture.dy); },
    onPanResponderTerminate: () => drag.set(0),
    onPanResponderRelease: (_, gesture) => {
      if (!dock || !available) return;
      if (!expanded) {
        if (gesture.dy < -24) dock.setMode('expanded');
        else if (gesture.dy > 32) dock.setMode('minimized');
        return;
      }
      const next = fraction - gesture.dy / available;
      if (next < 0.4 || gesture.vy > 1.2) dock.setMode('composer');
      else {
        drag.set(0);
        setFraction(Math.max(0.45, Math.min(1, next)));
      }
    },
  }), [available, dock, drag, expanded, fraction]);
  const label = expanded ? title : preview || title;
  return <View pointerEvents="box-none" style={[styles.fill, dock && {
    paddingTop: dock.topInset + 8, paddingBottom: Math.max(insets.bottom, 8),
  }]}>
    <View pointerEvents="box-none" style={styles.anchor} onLayout={dock ? (event) => setAvailable(event.nativeEvent.layout.height) : undefined}>
      <Animated.View
        testID={dock ? 'session-resource-dock' : undefined}
        onLayout={dock?.mode === 'composer' && !revealing ? (event) => dock.setCompactHeight(event.nativeEvent.layout.height) : undefined}
        style={dock ? [styles.frame, { backgroundColor: colors.surface, borderColor: colors.workbenchCardBorder, shadowColor: colors.text },
          frameStyle, dock.mode === 'minimized' && styles.hidden] : [styles.fill, frameStyle]}
      >
        {dock ? <View style={[styles.header, { borderBottomColor: colors.border }]} {...resize.panHandlers}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={t(expanded ? 'sessionResources.collapseDock' : 'sessionResources.expandDock')}
            accessibilityValue={{ text: [
              !expanded && preview ? `${t('sessionResources.lastAiMessage')}: ${preview}` : label,
              activity ? `${t('sessionResources.activity')}: ${activity}` : '',
              queueCount ? `${t('workspace.queuedMessages')}: ${queueCount}` : '',
            ].filter(Boolean).join('\n') }}
            testID="session-resource-activity" onPress={() => dock.setMode(expanded ? 'composer' : 'expanded')}
            style={({ pressed }) => [styles.summary, pressed && styles.pressed]}>
            <Animated.View style={toggleStyle}><ChevronUp color={colors.textMuted} size={18} /></Animated.View>
            <View style={styles.fill}>
              <Text numberOfLines={1} testID="session-resource-last-message" style={[styles.title, { color: colors.text }]}>{label}</Text>
              {activity ? <ToolActivityText running={running} textStyle={styles.activity}>{activity}</ToolActivityText> : null}
            </View>
            {queueCount ? <Text style={[styles.count, { backgroundColor: colors.primarySoft, color: colors.primary }]}>{queueCount}</Text> : null}
          </Pressable>
          {!expanded ? <Pressable accessibilityRole="button" accessibilityLabel={t('sessionResources.minimizeDock')} onPress={() => dock.setMode('minimized')}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}><Minus color={colors.textMuted} size={18} /></Pressable> : null}
          <Pressable accessibilityRole="button" accessibilityLabel={t('sessionResources.backToSession')} onPress={dock.onClose}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}><Maximize2 color={colors.textMuted} size={16} /></Pressable>
        </View> : null}
        <Animated.View onTouchStart={onDetailTouchStart} testID="session-content"
          pointerEvents={dock && !expanded ? 'none' : 'auto'} accessibilityElementsHidden={Boolean(dock && !expanded)}
          importantForAccessibility={dock && !expanded ? 'no-hide-descendants' : 'auto'}
          style={[styles.fill, { backgroundColor: colors.background }, dock && styles.detail, dock && !revealing && styles.hidden, detailStyle]}>
          {detail}
        </Animated.View>
        {children}
      </Animated.View>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  anchor: { flex: 1, justifyContent: 'flex-end' },
  detail: { flexShrink: 1, overflow: 'hidden' },
  accessories: { flexGrow: 0, flexShrink: 1, maxHeight: 208 },
  compactAccessories: { maxHeight: 82 },
  stack: { gap: 6, paddingHorizontal: 4 },
  frame: { borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, elevation: 4, maxHeight: '100%', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.1, shadowRadius: 10 },
  hidden: { display: 'none' },
  header: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, paddingLeft: 16, paddingRight: 6 },
  summary: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  title: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  activity: { fontSize: 12, lineHeight: 16 },
  count: { fontSize: 12, borderRadius: 10, paddingHorizontal: 6, lineHeight: 20, overflow: 'hidden' },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
});
