import {
  aiSessionStatusGroup,
  isAiSessionApprovalPending,
  type ControlPlaneAiSessions,
  type ControlPlaneAiSessionSummary,
} from '@task-handoff/control-plane-client';

import type { Translate } from '../i18n';
import { activityCandidate, activityExcerpt, compareActivityCandidates } from '@task-handoff/protocol/node-notifications';
import type { MobileStreamingMessage } from '../ai-sessions/store';

export type TaskStatusKind = 'active' | 'waiting' | 'problem' | 'idle';

export type TaskStatusProps = {
  activeCount: number;
  detail: string;
  message: string;
  problemCount: number;
  status: TaskStatusKind;
  statusLabel: string;
  title: string;
  waitingCount: number;
  unreadCount?: number;
  unreadLabel?: string;
};

export type TaskStatusProjection = {
  props: TaskStatusProps;
  shouldShowLiveActivity: boolean;
};

export type TaskStatusSurfacesState = {
  controlPlaneId?: string;
  remote?: boolean;
  endLiveActivity?: boolean;
  liveActivity?: TaskStatusProps;
  widget: TaskStatusProps;
};

function candidate(instanceId: string, session: ControlPlaneAiSessionSummary, messages: readonly MobileStreamingMessage[]) {
  const turnId = session.activeTurnId ?? session.turns?.at(-1)?.id;
  const stream = session.status === 'running' && turnId ? messages.filter((item) => item.instanceId === instanceId
    && item.sessionId === session.id && item.turnId === turnId && item.status === 'streaming' && item.receivedText.trim())
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0] : undefined;
  return activityCandidate(instanceId, session, stream && { text: stream.receivedText, updatedAt: stream.updatedAt });
}

export function projectTaskStatus(
  snapshot: ControlPlaneAiSessions | undefined,
  instanceNames: ReadonlyMap<string, string>,
  t: Translate,
  messages: readonly MobileStreamingMessage[] = [],
): TaskStatusProjection {
  const candidates = (snapshot?.instances ?? []).flatMap((entry) => entry.aiSessions.sessions.map((session) =>
    candidate(entry.instanceId, session, messages)));
  const unreadCount = candidates.filter(({ session }) => session.unread).length;
  const counts = candidates.reduce((result, candidate) => {
    const status = aiSessionStatusGroup(candidate.session);
    result[status] += 1;
    return result;
  }, { active: 0, idle: 0, problem: 0, waiting: 0 });
  const selected = candidates.sort(compareActivityCandidates)[0];
  const status = selected ? aiSessionStatusGroup(selected.session) : 'idle';
  const title = selected?.session.title?.trim() || t('sessions.untitled');
  const detail = selected
    ? instanceNames.get(selected.instanceId) || selected.instanceId
    : t('sessions.empty');

  return {
    props: {
      activeCount: counts.active,
      detail,
      message: activityExcerpt(selected?.message || t('sessions.noResponse'), status === 'active'),
      ...(unreadCount && { unreadCount, unreadLabel: t('sessions.unread') }),
      problemCount: counts.problem,
      status,
      statusLabel: selected && isAiSessionApprovalPending(selected.session)
        ? t('sessions.approvalNeeded')
        : status === 'idle' && unreadCount ? t('sessions.unread') : statusLabel(status, t),
      title: title.slice(0, 160),
      waitingCount: counts.waiting,
    },
    shouldShowLiveActivity: counts.active + counts.waiting + unreadCount > 0,
  };
}

export function projectSessionTaskStatus(
  session: ControlPlaneAiSessionSummary,
  instanceName: string,
  t: Translate,
  messages: readonly MobileStreamingMessage[] = [],
  instanceId = instanceName,
): TaskStatusProjection {
  const status = aiSessionStatusGroup(session);
  return {
    props: {
      activeCount: status === 'active' ? 1 : 0,
      detail: instanceName,
      message: activityExcerpt(candidate(instanceId, session, messages).message || t('sessions.noResponse'), status === 'active'),
      ...(session.unread && { unreadCount: 1, unreadLabel: t('sessions.unread') }),
      problemCount: status === 'problem' ? 1 : 0,
      status,
      statusLabel: isAiSessionApprovalPending(session) ? t('sessions.approvalNeeded')
        : status === 'idle' && session.unread ? t('sessions.unread') : statusLabel(status, t),
      title: (session.title?.trim() || t('sessions.untitled')).slice(0, 160),
      waitingCount: status === 'waiting' ? 1 : 0,
    },
    shouldShowLiveActivity: status === 'active' || status === 'waiting' || !!session.unread,
  };
}

function statusLabel(status: TaskStatusKind, t: Translate) {
  if (status === 'active') return t('sessions.filterActive');
  if (status === 'waiting') return t('sessions.filterWaiting');
  if (status === 'problem') return t('sessions.filterProblem');
  return t('sessions.filterIdle');
}
