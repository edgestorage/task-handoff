import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useMobileTheme } from '../components/theme';
import { mobileWebMetric, mobileWebType } from '../components/mobile-web-typography';
import { AnimatedDisclosure, DisclosureChevron } from './AnimatedDisclosure';

export function SessionEndInlineList({
  children,
  expanded,
  icon,
  onToggle,
  summary,
  testID,
  title,
}: {
  children: ReactNode;
  expanded?: boolean;
  icon: ReactNode;
  onToggle?(): void;
  summary: string;
  testID: string;
  title: string;
}) {
  const { colors } = useMobileTheme();
  const collapsible = expanded !== undefined;
  const heading = <>
    <View style={styles.icon}>{icon}</View>
    <View style={styles.heading}>
      <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
      <Text style={[styles.summary, { color: colors.textMuted }]}>{summary}</Text>
    </View>
    {collapsible ? <DisclosureChevron color={colors.textMuted} expanded={expanded === true} size={mobileWebMetric(14)} style={styles.chevron} /> : null}
  </>;

  return <View
    style={[styles.container, { backgroundColor: colors.surfaceRaised, borderColor: colors.workbenchCardBorder }]}
    testID={testID}
  >
    {collapsible ? <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: expanded === true }}
      hitSlop={12}
      onPress={onToggle}
      style={({ pressed }) => [styles.head, pressed && styles.headPressed]}
      testID={`${testID}-toggle`}
    >
      {heading}
    </Pressable> : <View style={styles.head}>{heading}</View>}
    {collapsible ? <AnimatedDisclosure expanded={expanded === true} spacing={mobileWebMetric(8)} testID={`${testID}-disclosure`}>
      <View style={styles.items}>{children}</View>
    </AnimatedDisclosure> : <View style={[styles.items, styles.itemsStatic]}>{children}</View>}
  </View>;
}

const styles = StyleSheet.create({
  container: {
    borderRadius: mobileWebMetric(10),
    borderWidth: StyleSheet.hairlineWidth,
    minWidth: 0,
    paddingHorizontal: mobileWebMetric(10),
    paddingVertical: mobileWebMetric(8),
  },
  head: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: mobileWebMetric(6),
    minHeight: mobileWebMetric(20),
    minWidth: 0,
  },
  headPressed: { opacity: 0.68 },
  icon: { flexShrink: 0, marginTop: mobileWebMetric(2) },
  heading: {
    alignItems: 'baseline',
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: mobileWebMetric(2),
    minWidth: 0,
  },
  title: { fontSize: mobileWebType.small, fontWeight: '500', lineHeight: mobileWebType.smallLine },
  summary: { flexShrink: 1, fontSize: mobileWebType.small, fontWeight: '400', lineHeight: mobileWebType.smallLine },
  chevron: { flexShrink: 0, marginTop: mobileWebMetric(2) },
  items: { minWidth: 0 },
  itemsStatic: { paddingTop: mobileWebMetric(8) },
});
