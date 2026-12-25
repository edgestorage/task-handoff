import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  activityBackgroundTint,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  monospacedDigit,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';

import type { TaskStatusProps } from '../src/task-status/model';

const TaskStatusActivity = (props: TaskStatusProps, environment: LiveActivityEnvironment) => {
  'widget';
  const unread = props.unreadCount ?? 0;
  const stale = environment.isStale;
  const running = props.status === 'active';
  const waiting = props.status === 'waiting';
  const replies = props.status === 'idle' && unread > 0;
  const activeColor = '#64D2FF';
  const waitingColor = '#FFB340';
  const unreadColor = '#63E68A';
  const secondary = '#C5C7CE';
  const accent = stale ? secondary : running ? activeColor : waiting ? waitingColor
    : replies ? unreadColor : props.status === 'problem' ? '#FF6961' : secondary;
  const symbol = stale ? 'clock.arrow.circlepath' : running ? 'waveform' : waiting ? 'hand.raised.fill'
    : replies ? 'bubble.left.fill' : props.status === 'problem' ? 'exclamationmark.triangle.fill' : 'checkmark.circle.fill';
  const primaryCount = stale ? 0 : running ? props.activeCount : waiting ? props.waitingCount : replies ? unread : 0;
  const heading = primaryCount ? `${props.statusLabel}  ${primaryCount}` : props.statusLabel;
  const label = [font({ weight: 'medium', size: 13 }), monospacedDigit(), lineLimit(1)];
  const leading = (
    <HStack spacing={6}>
      <Image systemName={symbol} size={15} color={accent} />
      <Text modifiers={[...label, foregroundStyle(accent)]}>{heading}</Text>
    </HStack>
  );
  const counters = (
    <HStack spacing={12} modifiers={[layoutPriority(1)]}>
      {props.activeCount > 0 && (!running || stale) ? (
        <HStack spacing={4}>
          <Image systemName="waveform" size={13} color={activeColor} />
          <Text modifiers={[...label, foregroundStyle(activeColor)]}>{props.activeCount}</Text>
        </HStack>
      ) : null}
      {props.waitingCount > 0 && (!waiting || stale) ? (
        <HStack spacing={4}>
          <Image systemName="hand.raised.fill" size={13} color={waitingColor} />
          <Text modifiers={[...label, foregroundStyle(waitingColor)]}>{props.waitingCount}</Text>
        </HStack>
      ) : null}
      {unread > 0 && (!replies || stale) ? (
        <HStack spacing={4}>
          <Image systemName="bubble.left.fill" size={12} color={unreadColor} />
          <Text modifiers={[...label, foregroundStyle(unreadColor)]}>{props.unreadLabel ? `${props.unreadLabel} ${unread}` : unread}</Text>
        </HStack>
      ) : null}
    </HStack>
  );
  const content = (
    <VStack alignment="leading" spacing={4} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>
      <HStack spacing={8}>
        <Text modifiers={[font({ weight: 'semibold', size: 16 }), foregroundStyle('#FFFFFF'), lineLimit(1), layoutPriority(1)]}>{props.title}</Text>
        {props.detail ? <Text modifiers={[font({ size: 12 }), foregroundStyle(secondary), lineLimit(1)]}>{props.detail}</Text> : null}
      </HStack>
      {props.message ? (
        <Text modifiers={[font({ size: 14 }), foregroundStyle('#E1E3E8'), lineLimit(2)]}>{props.message}</Text>
      ) : null}
    </VStack>
  );

  return {
    banner: (
      <VStack alignment="leading" spacing={9} modifiers={[padding({ horizontal: 16, vertical: 14 }), activityBackgroundTint('#111318')]}>
        <HStack spacing={8}>{leading}<Spacer />{counters}</HStack>
        {content}
      </VStack>
    ),
    bannerSmall: (
      <VStack alignment="leading" spacing={4} modifiers={[padding({ all: 10 }), activityBackgroundTint('#111318')]}>
        <HStack spacing={6}>
          {leading}
          <Spacer />
          {unread && !replies ? <Text modifiers={[...label, foregroundStyle(unreadColor)]}>{unread}</Text> : null}
        </HStack>
        <Text modifiers={[font({ size: 13 }), foregroundStyle('#FFFFFF'), lineLimit(2)]}>{props.message || props.title}</Text>
      </VStack>
    ),
    compactLeading: <Image systemName={symbol} size={15} color={accent} />,
    compactTrailing: stale ? <Image systemName="ellipsis" size={14} color={secondary} /> : (
      <HStack spacing={3}>
        {unread && !replies ? <Image systemName="bubble.left.fill" size={10} color={unreadColor} /> : null}
        <Text modifiers={[...label, foregroundStyle(unread ? unreadColor : accent)]}>{unread || primaryCount || '✓'}</Text>
      </HStack>
    ),
    minimal: <Image systemName={symbol} size={15} color={accent} />,
    expandedLeading: <HStack modifiers={[padding({ leading: 6 })]}>{leading}</HStack>,
    expandedTrailing: <HStack modifiers={[padding({ trailing: 6 })]}>{counters}</HStack>,
    expandedBottom: <VStack modifiers={[padding({ top: 6, horizontal: 6 })]}>{content}</VStack>,
  };
};

export default createLiveActivity<TaskStatusProps>('TaskStatusActivity', TaskStatusActivity);
