import type {
  ControlPlaneAiSessionSummary,
  ControlPlaneAiSessions,
} from '@task-handoff/control-plane-client';
import {
  AiSessionTerminalTurnAuthorityStore,
  AiSessionPositionedMessage,
  aiSessionActiveMessageDisposition,
  aiSessionMessageMatchesTurn,
  aiSessionAuthoritativeMessageStatus,
  aiSessionMessageKey,
  appendAiSessionMessageDelta,
  applyControlPlaneAiSessionStreamEvent,
  AiSessionConversationCache,
  aiSessionTurnsCacheRevision,
  reconcileAiSessionMessageDelta,
} from '@task-handoff/control-plane-client';
import {
  AiSessionEventType,
  mergeAiSessionTimelineItems,
  type AiSessionDetail,
  type AiSessionActiveMessageRead,
  type AiSessionMessageDeltaEvent,
  type AiSessionMessagePosition,
  type AiSessionStreamApplyResult,
  type AiSessionStreamEvent,
  type AiSessionTimelineItem,
  type AiSessionTimelineItemDeltaEvent,
  type AiSessionTimelineItemEvent,
  type AiSessionTimelineItemRevision,
  type AiSessionTimelineSyncRead,
  type AiSessionTimelineVersionedItem,
  type AiSessionTurn,
  type AiSessionTurnIndex,
} from '@task-handoff/protocol/ai-sessions';

export const mobileControlPlaneQueryKeys = {
  profile(controlPlaneId: string) {
    return ['control-plane', controlPlaneId] as const;
  },
  aiSessions(controlPlaneId: string) {
    return [...this.profile(controlPlaneId), 'ai-sessions'] as const;
  },
  aiSession(controlPlaneId: string, instanceId: string, sessionId: string) {
    return [...this.aiSessions(controlPlaneId), instanceId, sessionId] as const;
  },
};

export type MobileAiSessionProfileState = {
  controlPlaneId: string;
  snapshot?: ControlPlaneAiSessions;
  messages: Readonly<Record<string, MobileStreamingMessage>>;
  scope?: AiSessionScope;
  sync: {
    phase: 'idle' | 'loading' | 'ready' | 'stale' | 'offline' | 'error';
    lastSyncedAt?: string;
    error?: string;
  };
};

export type AiSessionScope =
  | { kind: 'all' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'instance'; instanceId: string };

export type MobileStreamingMessage = {
  instanceId: string;
  sessionId: string;
  turnId: string;
  itemId: string;
  receivedText: string;
  authoritativeText?: string;
  status: 'streaming' | 'complete' | 'waiting' | 'failed' | 'interrupted';
  updatedAt: string;
  receivedAt?: string;
  settledAt?: string;
};

export type MobileAiSessionViewState = {
  session?: ControlPlaneAiSessionSummary;
  messages: readonly MobileStreamingMessage[];
  timelines: Readonly<Record<string, MobileTurnTimelineState>>;
  syncPhase: MobileAiSessionProfileState['sync']['phase'];
};

export type MobileTurnTimelineState = {
  status: 'idle' | 'loading' | 'ready' | 'stale' | 'error';
  items: readonly AiSessionTimelineItem[];
  error?: string;
  revision?: string;
};

type StoredTurnTimelineState = MobileTurnTimelineState & {
  controlPlaneId: string;
  instanceId: string;
  sessionId: string;
  authoritativeItemIds: readonly string[];
};

export const MOBILE_MESSAGE_TURN_LIMIT = 50;
const MOBILE_TERMINAL_TURN_WILDCARD = '__terminal__';
export const MOBILE_TIMELINE_TURN_LIMIT = 500;
export const MOBILE_TIMELINE_ITEMS_PER_TURN = 500;
const MOBILE_TIMELINE_ACTIVITY_OUTPUT_LIMIT = 1_000_000;
const MOBILE_PENDING_TIMELINE_DELTA_LIMIT = 500;

export function activeMobileStreamingMessage(
  messages: readonly MobileStreamingMessage[],
  turn: string | Pick<AiSessionTurn, 'id' | 'providerTurnId'>,
) {
  // Message entries retain their creation order in the profile projection. Like
  // the Web active-message ref, a delta for an older item must not reactivate it.
  return messages.filter((message) => aiSessionMessageMatchesTurn(message, typeof turn === 'string' ? { id: turn } : turn)).at(-1);
}

type Listener = () => void;
type ActiveMessage = NonNullable<AiSessionActiveMessageRead['message']>;

export class MobileAiSessionStore {
  private readonly profiles = new Map<string, MobileAiSessionProfileState>();
  private readonly conversations = new AiSessionConversationCache(80);
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly snapshotListeners = new Map<string, Set<Listener>>();
  private readonly sessionListeners = new Map<string, Set<Listener>>();
  private readonly sessionKeysByControlPlane = new Map<string, Set<string>>();
  private readonly sessionViewCache = new Map<string, MobileAiSessionViewState>();
  private readonly sessionViewKeysByControlPlane = new Map<string, Set<string>>();
  private readonly messageTurnsByControlPlane = new Map<string, Set<string>>();
  private readonly terminalTurnAuthorities = new AiSessionTerminalTurnAuthorityStore();
  private readonly positionedMessages = new Map<string, { streamId: string; head: AiSessionPositionedMessage; at: string }>();
  private readonly timelineStates = new Map<string, StoredTurnTimelineState>();
  private readonly timelineSessionRevisions = new Map<string, string>();
  private readonly timelineSessionOrder = new Map<string, string[]>();
  private readonly timelineItemRevisions = new Map<string, Map<string, string>>();
  private readonly liveTimelineItems = new Map<string, Map<string, AiSessionTimelineItem>>();
  private readonly evictedTimelineItemIds = new Map<string, Set<string>>();
  private readonly pendingTimelineDeltas = new Map<string, AiSessionTimelineItemDeltaEvent>();
  private readonly timelineRecoveryRevisions = new Map<string, number>();
  private readonly generations = new Map<string, number>();

  generation(controlPlaneId: string) { return this.generations.get(controlPlaneId) ?? 0; }
  timelineRecoveryRevision(controlPlaneId: string) { return this.timelineRecoveryRevisions.get(controlPlaneId) ?? 0; }
  isGeneration(controlPlaneId: string, generation: number) { return this.generation(controlPlaneId) === generation; }
  hasProfile(controlPlaneId: string) { return this.profiles.has(controlPlaneId); }

  profile(controlPlaneId: string): MobileAiSessionProfileState {
    const existing = this.profiles.get(controlPlaneId);
    if (existing) return existing;
    const initial: MobileAiSessionProfileState = { controlPlaneId, messages: {}, sync: { phase: 'idle' } };
    this.profiles.set(controlPlaneId, initial);
    return initial;
  }

  snapshot(controlPlaneId: string) {
    return this.profile(controlPlaneId).snapshot;
  }

  messageStreamId(controlPlaneId: string, instanceId: string) {
    return this.snapshot(controlPlaneId)?.instances.find((instance) => instance.instanceId === instanceId)?.streamId;
  }

  sessionSummary(controlPlaneId: string, instanceId: string, sessionId: string) {
    return this.profile(controlPlaneId).snapshot?.instances
      .find((instance) => instance.instanceId === instanceId)
      ?.aiSessions.sessions.find((session) => session.id === sessionId);
  }

  session(controlPlaneId: string, instanceId: string, sessionId: string): ControlPlaneAiSessionSummary | undefined {
    const summary = this.sessionSummary(controlPlaneId, instanceId, sessionId);
    if (!summary) return undefined;
    return this.conversations.projection(mobileConversationInstanceKey(controlPlaneId, instanceId), summary);
  }

  sessionView(controlPlaneId: string, instanceId: string, sessionId: string): MobileAiSessionViewState {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    const cached = this.sessionViewCache.get(key);
    if (cached) return cached;
    const profile = this.profiles.get(controlPlaneId);
    const session = this.session(controlPlaneId, instanceId, sessionId);
    const view: MobileAiSessionViewState = {
      session,
      messages: Object.values(profile?.messages ?? {}).filter((message) => (
        message.instanceId === instanceId && message.sessionId === sessionId
      )),
      timelines: Object.fromEntries((session?.turns ?? []).map((turn) => [
        turn.id,
        this.timelineTurnState(controlPlaneId, instanceId, sessionId, turn),
      ])),
      syncPhase: profile?.sync.phase ?? 'idle',
    };
    this.sessionViewCache.set(key, view);
    addIndex(this.sessionViewKeysByControlPlane, controlPlaneId, key);
    return view;
  }

  hasSessionDetail(controlPlaneId: string, instanceId: string, summary: ControlPlaneAiSessionSummary) {
    return this.conversations.hasDetail(mobileConversationInstanceKey(controlPlaneId, instanceId), summary);
  }

  hasSessionTurnIndex(controlPlaneId: string, instanceId: string, summary: ControlPlaneAiSessionSummary) {
    return this.conversations.hasTurnIndex(mobileConversationInstanceKey(controlPlaneId, instanceId), summary);
  }

  sessionDetailRevision(controlPlaneId: string, instanceId: string, sessionId: string) {
    return this.conversations.detailRevision(mobileConversationInstanceKey(controlPlaneId, instanceId), sessionId);
  }

  sessionTurnsRevision(controlPlaneId: string, instanceId: string, sessionId: string) {
    return this.conversations.turnsRevision(mobileConversationInstanceKey(controlPlaneId, instanceId), sessionId);
  }

  sessionTurnIndex(controlPlaneId: string, instanceId: string, sessionId: string) {
    const summary = this.sessionSummary(controlPlaneId, instanceId, sessionId);
    return this.conversations.turnIndex(
      mobileConversationInstanceKey(controlPlaneId, instanceId),
      sessionId,
      summary ? aiSessionTurnsCacheRevision(summary) : undefined,
    );
  }

  neededSessionTurn(controlPlaneId: string, instanceId: string, sessionId: string, turnId: string) {
    return this.conversations.needsTurn(mobileConversationInstanceKey(controlPlaneId, instanceId), sessionId, turnId);
  }

  sessionTurnRevision(controlPlaneId: string, instanceId: string, sessionId: string, turnId: string) {
    return this.conversations.turnRevision(mobileConversationInstanceKey(controlPlaneId, instanceId), sessionId, turnId);
  }

  setSessionDetail(controlPlaneId: string, instanceId: string, revision: string, detail: AiSessionDetail) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, detail.id);
    this.conversations.setDetail(mobileConversationInstanceKey(controlPlaneId, instanceId), revision, detail);
    this.sessionViewCache.delete(key);
    for (const listener of this.sessionListeners.get(key) ?? []) listener();
  }

  setSessionTurnIndex(controlPlaneId: string, instanceId: string, revision: string, index: AiSessionTurnIndex) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, index.sessionId);
    this.conversations.setTurnIndex(mobileConversationInstanceKey(controlPlaneId, instanceId), revision, index);
    this.sessionViewCache.delete(key);
    for (const listener of this.sessionListeners.get(key) ?? []) listener();
  }

  setSessionTurn(controlPlaneId: string, instanceId: string, sessionId: string, revision: string, turn: AiSessionTurn, authoritativeRevision?: string) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    if (!this.conversations.setTurn(mobileConversationInstanceKey(controlPlaneId, instanceId), sessionId, revision, turn, authoritativeRevision)) return false;
    const terminal = turn.status === 'completed' || turn.status === 'failed';
    if (terminal) {
      this.terminalTurnAuthorities.record(
        mobileTerminalAuthorityKey(controlPlaneId, instanceId, sessionId),
        [turn.id, turn.providerTurnId],
        turn.lastMessageItemId,
        turn.revision,
        turn.completedAt ?? turn.updatedAt,
      );
      const head = this.positionedMessages.get(key)?.head;
      if (head && aiSessionMessageMatchesTurn(head.identity, turn)) head.settle();
      this.removeTurnMessages(controlPlaneId, instanceId, sessionId, turn);
    } else {
      this.reconcileRunningTurnBody(controlPlaneId, instanceId, sessionId, turn);
    }
    this.sessionViewCache.delete(key);
    for (const listener of this.sessionListeners.get(key) ?? []) listener();
    return true;
  }

  private removeTurnMessages(controlPlaneId: string, instanceId: string, sessionId: string, turn: AiSessionTurn, before?: ReadonlySet<string>) {
    const current = this.profile(controlPlaneId);
    const messages = Object.fromEntries(Object.entries(current.messages).filter(([, message]) => (
      message.instanceId !== instanceId || message.sessionId !== sessionId || !aiSessionMessageMatchesTurn(message, turn)
      || (before !== undefined && !before.has(message.itemId))
    )));
    this.profiles.set(controlPlaneId, { ...current, messages });
    this.messageTurnsByControlPlane.set(controlPlaneId, indexMessageTurns(messages));
  }

  private reconcileRunningTurnBody(controlPlaneId: string, instanceId: string, sessionId: string, turn: AiSessionTurn) {
    if ((turn.status !== 'running' && turn.status !== 'waiting') || !turn.lastMessageItemId || turn.lastMessage === undefined) return;
    const order = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn)?.authoritativeItemIds ?? [];
    const index = order.indexOf(turn.lastMessageItemId);
    if (index < 1) return;
    const earlierItems = new Set(order.slice(0, index));
    const head = this.positionedMessages.get(mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId))?.head;
    if (head && aiSessionMessageMatchesTurn(head.identity, turn) && earlierItems.has(head.identity.itemId)) head.settle();
    this.removeTurnMessages(controlPlaneId, instanceId, sessionId, turn, earlierItems);
  }

  clearSessionDetail(controlPlaneId: string, instanceId: string, sessionId: string) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    if (!this.conversations.clear(mobileConversationInstanceKey(controlPlaneId, instanceId), sessionId)) return false;
    this.sessionViewCache.delete(key);
    for (const listener of this.sessionListeners.get(key) ?? []) listener();
    return true;
  }

  replaceSnapshot(
    controlPlaneId: string,
    snapshot: ControlPlaneAiSessions,
    affectedSessionKeys?: ReadonlySet<string>,
    recordAuthorities = true,
  ) {
    const current = this.profile(controlPlaneId);
    const authoritativeSnapshot = preserveNewerAiSessionEntries(current.snapshot, snapshot);
    if (recordAuthorities) {
      this.terminalTurnAuthorities.deleteWhere((key) => terminalAuthorityKeyOwner(key) === controlPlaneId);
      this.recordSnapshotTerminalAuthorities(controlPlaneId, authoritativeSnapshot);
    }
    const messages = reconcileStreamingMessages(current.messages, authoritativeSnapshot, current.snapshot, (session, message) => {
      const latest = session.latestTurnRef;
      if (!latest || session.turns || (session.lastMessageItemId && session.lastMessageItemId !== message.itemId)) return false;
      const owner = mobileConversationInstanceKey(controlPlaneId, message.instanceId);
      const indexed = this.conversations.turnEntry(owner, session.id, latest.id);
      return aiSessionMessageMatchesTurn(message, indexed ?? latest)
        && this.conversations.turnRevision(owner, session.id, latest.id) !== latest.bodyRevision;
    });
    for (const [key, positioned] of this.positionedMessages) {
      const [owner, instanceId, sessionId] = JSON.parse(key) as [string, string, string];
      if (owner !== controlPlaneId) continue;
      const instance = authoritativeSnapshot.instances.find((entry) => entry.instanceId === instanceId);
      const session = instance?.aiSessions.sessions.find((entry) => entry.id === sessionId);
      if (!session || instance?.streamId !== positioned.streamId) {
        this.positionedMessages.delete(key);
        continue;
      }
      const { head, at } = positioned;
      const disposition = aiSessionActiveMessageDisposition(session, head.identity);
      if (disposition === 'discard') head.settle();
      if (disposition !== 'apply' || !head.text) continue;
      const messageKey = aiSessionMessageKey(head.identity);
      const message = positionedMessageValue(head, at, messages[messageKey]);
      delete messages[messageKey];
      messages[messageKey] = message;
    }
    const next = {
      ...current,
      controlPlaneId,
      snapshot: authoritativeSnapshot,
      messages: trimMobileStreamingMessages(messages),
      sync: { phase: 'ready' as const, lastSyncedAt: authoritativeSnapshot.updatedAt },
    };
    this.profiles.set(controlPlaneId, next);
    this.messageTurnsByControlPlane.set(controlPlaneId, indexMessageTurns(next.messages));
    if (affectedSessionKeys) this.invalidateSessions(affectedSessionKeys);
    else this.invalidateControlPlaneSessions(controlPlaneId);
    this.emit(controlPlaneId);
    this.emitSnapshot(controlPlaneId);
    if (affectedSessionKeys) this.emitSessions(affectedSessionKeys);
    else this.emitControlPlaneSessions(controlPlaneId);
    return next;
  }

  // Reconnect sync applies only the instances the Control Plane reported as moved:
  // snapshot entries replace the stored instance wholesale, deltas are applied through
  // applyStreamEvent by the caller, and removed instance ids disappear from the profile.
  replaceInstances(
    controlPlaneId: string,
    entries: ReadonlyArray<ControlPlaneAiSessions['instances'][number]>,
    removedInstanceIds: readonly string[],
    updatedAt: string,
  ) {
    const current = this.profile(controlPlaneId);
    let instances = current.snapshot?.instances ?? [];
    if (removedInstanceIds.length) {
      const removed = new Set(removedInstanceIds);
      instances = instances.filter((entry) => !removed.has(entry.instanceId));
    }
    for (const entry of entries) {
      const index = instances.findIndex((candidate) => candidate.instanceId === entry.instanceId);
      instances = index < 0
        ? [...instances, entry]
        : instances.map((candidate, candidateIndex) => (candidateIndex === index ? entry : candidate));
    }
    if (!entries.length && !removedInstanceIds.length) {
      this.setSyncState(controlPlaneId, { phase: 'ready', lastSyncedAt: updatedAt });
      return current.snapshot;
    }
    return this.replaceSnapshot(controlPlaneId, { updatedAt, instances });
  }

  setSyncState(controlPlaneId: string, sync: MobileAiSessionProfileState['sync']) {
    const current = this.profile(controlPlaneId);
    this.profiles.set(controlPlaneId, { ...current, sync });
    this.invalidateControlPlaneSessions(controlPlaneId);
    this.emit(controlPlaneId);
    this.emitControlPlaneSessions(controlPlaneId);
  }

  setScope(controlPlaneId: string, scope: AiSessionScope = { kind: 'all' }) {
    const current = this.profile(controlPlaneId);
    this.profiles.set(controlPlaneId, { ...current, scope });
    this.emit(controlPlaneId);
  }

  applyStreamEvent(controlPlaneId: string, event: AiSessionStreamEvent): AiSessionStreamApplyResult {
    const current = this.profile(controlPlaneId);
    const instanceId = event.payload.meta.instanceId;
    const entry = current.snapshot?.instances.find((candidate) => candidate.instanceId === instanceId);
    const { result, entry: replacement } = applyControlPlaneAiSessionStreamEvent(entry, event);
    if (result.kind !== 'applied') return result;
    const instances = current.snapshot?.instances ?? [];
    const index = instances.findIndex((candidate) => candidate.instanceId === instanceId);
    const nextInstances = index < 0 ? [...instances, replacement!] : instances.map((candidate, candidateIndex) => (
      candidateIndex === index ? replacement! : candidate
    ));
    const affectedSessionKeys = new Set([
      ...(entry?.aiSessions.sessions ?? []),
      ...(replacement?.aiSessions.sessions ?? []),
    ].map((session) => mobileSessionSubscriptionKey(controlPlaneId, instanceId, session.id)));
    this.replaceSnapshot(controlPlaneId, {
      updatedAt: result.projection.lastEventAt,
      instances: nextInstances,
    }, affectedSessionKeys, false);
    this.applyTerminalAuthoritiesFromEvent(controlPlaneId, entry, replacement, event);
    return result;
  }

  activeMessageNeedsRecovery(controlPlaneId: string, instanceId: string, sessionId: string, deferred?: AiSessionMessagePosition) {
    const positioned = this.positionedMessages.get(mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId));
    return positioned?.head.needsRecovery(deferred?.streamId === positioned.streamId ? deferred : undefined) ?? false;
  }

  restoreActiveMessage(controlPlaneId: string, instanceId: string, sessionId: string, snapshot: ActiveMessage) {
    if (snapshot.position.offset !== snapshot.text.length) return;
    const identity = { instanceId, sessionId, turnId: snapshot.turnId, itemId: snapshot.itemId };
    const positioned = this.positionedMessage(controlPlaneId, identity, snapshot.position, new Date().toISOString());
    if (!positioned) return;
    positioned.head.restore(snapshot.text);
    this.publishPositionedMessage(controlPlaneId, positioned.head, positioned.at);
  }

  private positionedMessage(controlPlaneId: string, identity: AiSessionPositionedMessage['identity'], position: AiSessionMessagePosition, at: string) {
    const { instanceId, sessionId, turnId } = identity;
    const owner = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    if (position.streamId !== this.messageStreamId(controlPlaneId, instanceId)
      || this.terminalTurnAuthorities.get(owner, turnId)) return;
    const session = this.session(controlPlaneId, instanceId, sessionId);
    if (aiSessionActiveMessageDisposition(session, identity) === 'discard') return;
    const current = this.positionedMessages.get(owner);
    const head = AiSessionPositionedMessage.select(current?.streamId === position.streamId ? current.head : undefined, identity, position.itemSequence);
    if (!head) return;
    const next = { head, streamId: position.streamId, at };
    this.positionedMessages.set(owner, next);
    return next;
  }

  private publishPositionedMessage(controlPlaneId: string, head: AiSessionPositionedMessage, at: string) {
    const { instanceId, sessionId } = head.identity;
    if (!head.text || aiSessionActiveMessageDisposition(this.session(controlPlaneId, instanceId, sessionId), head.identity) !== 'apply') return;
    const existing = this.profile(controlPlaneId).messages[aiSessionMessageKey(head.identity)];
    const next = positionedMessageValue(head, at, existing);
    if (next !== existing) return this.publishMessage(controlPlaneId, next);
    return existing;
  }

  appendMessageDelta(controlPlaneId: string, event: AiSessionMessageDeltaEvent, options: { replay?: boolean; position?: AiSessionMessagePosition } = {}) {
    const current = this.profile(controlPlaneId);
    const identity = {
      instanceId: event.instanceId,
      sessionId: event.sessionId,
      turnId: event.turnId,
      itemId: event.itemId,
    };
    const key = aiSessionMessageKey(identity);
    const existingMessage = current.messages[key];
    if (options.position) {
      const positioned = this.positionedMessage(controlPlaneId, identity, options.position, event.generatedAt);
      if (!positioned) return existingMessage;
      positioned.head.append(options.position.offset, event.delta);
      return this.publishPositionedMessage(controlPlaneId, positioned.head, positioned.at);
    }
    if (options.replay && existingMessage?.receivedAt && event.generatedAt <= existingMessage.receivedAt) return existingMessage;
    const authority = this.terminalTurnAuthorities.get(
      mobileTerminalAuthorityKey(controlPlaneId, event.instanceId, event.sessionId),
      event.turnId,
    ) ?? this.terminalTurnAuthorities.get(
      mobileTerminalAuthorityKey(controlPlaneId, event.instanceId, event.sessionId),
      MOBILE_TERMINAL_TURN_WILDCARD,
    );
    if (authority && (!authority.itemId || authority.itemId !== event.itemId)) return existingMessage;
    const existing = existingMessage ?? {
      ...identity,
      receivedText: '',
      status: 'streaming' as const,
      updatedAt: event.generatedAt,
    };
    let updated = existing;
    if (authority) {
      if (!existing.receivedText) {
        updated = { ...existing, receivedText: event.delta, updatedAt: event.generatedAt };
      } else if (event.delta === existing.receivedText || event.delta === existing.authoritativeText) {
        updated = existing;
      } else if (event.delta.length > existing.receivedText.length && event.delta.startsWith(existing.receivedText)) {
        updated = { ...existing, receivedText: event.delta, updatedAt: event.generatedAt };
      }
    } else {
      const action = reconcileAiSessionMessageDelta(existing, event.delta);
      if (action === 'replace') {
        updated = {
          ...existing,
          receivedText: event.delta,
          status: 'streaming',
          receivedAt: event.generatedAt,
          settledAt: undefined,
          updatedAt: event.generatedAt,
        };
      } else if (action === 'append') {
        updated = appendAiSessionMessageDelta(existing, event.delta, event.generatedAt);
      }
    }
    return this.publishMessage(controlPlaneId, updated);
  }

  private publishMessage(controlPlaneId: string, updated: MobileStreamingMessage) {
    const current = this.profile(controlPlaneId);
    const key = aiSessionMessageKey(updated);
    const candidateMessages = {
      ...current.messages,
      [key]: { ...updated, receivedText: updated.receivedText.slice(0, 200_000) },
    };
    const turnKey = mobileMessageTurnKey(updated);
    const indexedTurns = this.messageTurnsByControlPlane.get(controlPlaneId) ?? indexMessageTurns(current.messages);
    const addsTurn = !indexedTurns.has(turnKey);
    const messages = addsTurn ? trimMobileStreamingMessages(candidateMessages) : candidateMessages;
    if (!this.messageTurnsByControlPlane.has(controlPlaneId) || addsTurn) {
      this.messageTurnsByControlPlane.set(controlPlaneId, indexMessageTurns(messages));
    }
    this.profiles.set(controlPlaneId, { ...current, messages });
    const affectedSessions = new Set([mobileSessionSubscriptionKey(controlPlaneId, updated.instanceId, updated.sessionId)]);
    if (addsTurn) {
      for (const [previousKey, previous] of Object.entries(current.messages)) {
        if (!messages[previousKey]) {
          affectedSessions.add(mobileSessionSubscriptionKey(controlPlaneId, previous.instanceId, previous.sessionId));
        }
      }
    }
    for (const sessionKey of affectedSessions) this.sessionViewCache.delete(sessionKey);
    this.emit(controlPlaneId);
    for (const sessionKey of affectedSessions) {
      for (const listener of this.sessionListeners.get(sessionKey) ?? []) listener();
    }
    return messages[key];
  }

  applyTimelineItem(controlPlaneId: string, event: AiSessionTimelineItemEvent) {
    const key = mobileTimelineTurnKey(controlPlaneId, event.instanceId, event.sessionId, event.item.turnId);
    if (this.evictedTimelineItemIds.get(key)?.has(event.item.id)) return;
    const pendingKey = mobileTimelineItemKey(controlPlaneId, event.instanceId, event.sessionId, event.item.turnId, event.item.id);
    const pending = this.pendingTimelineDeltas.get(pendingKey);
    const combinedOutput = pending && event.item.type === 'activity' && pending.field === 'output'
      ? `${event.item.output || ''}${pending.delta}`
      : undefined;
    const item = combinedOutput !== undefined && combinedOutput.length <= MOBILE_TIMELINE_ACTIVITY_OUTPUT_LIMIT
      ? { ...event.item, output: combinedOutput }
      : event.item;
    this.pendingTimelineDeltas.delete(pendingKey);
    const items = this.liveTimelineItems.get(key) ?? new Map<string, AiSessionTimelineItem>();
    items.set(event.item.id, item);
    while (items.size > MOBILE_TIMELINE_ITEMS_PER_TURN) {
      const itemId = items.keys().next().value as string;
      items.delete(itemId);
      const evicted = this.evictedTimelineItemIds.get(key) ?? new Set<string>();
      evicted.add(itemId);
      while (evicted.size > MOBILE_TIMELINE_ITEMS_PER_TURN) evicted.delete(evicted.values().next().value as string);
      this.evictedTimelineItemIds.set(key, evicted);
    }
    this.liveTimelineItems.delete(key);
    this.liveTimelineItems.set(key, items);
    while (this.liveTimelineItems.size > MOBILE_TIMELINE_TURN_LIMIT) {
      const oldestKey = this.liveTimelineItems.keys().next().value as string;
      this.liveTimelineItems.delete(oldestKey);
      this.evictedTimelineItemIds.delete(oldestKey);
    }
    this.notifyTimelineSession(controlPlaneId, event.instanceId, event.sessionId);
  }

  applyTimelineItemDelta(controlPlaneId: string, event: AiSessionTimelineItemDeltaEvent) {
    const turnKey = mobileTimelineTurnKey(controlPlaneId, event.instanceId, event.sessionId, event.turnId);
    const current = this.liveTimelineItems.get(turnKey)?.get(event.itemId);
    const stored = [...this.timelineStates.values()]
      .filter((state) => state.controlPlaneId === controlPlaneId
        && state.instanceId === event.instanceId
        && state.sessionId === event.sessionId)
      .flatMap((state) => state.items)
      .find((item) => item.id === event.itemId);
    const activity = current?.type === 'activity'
      ? current
      : stored?.type === 'activity'
        ? stored
        : undefined;
    if (activity) {
      const output = `${activity.output || ''}${event.delta}`;
      if (output.length > MOBILE_TIMELINE_ACTIVITY_OUTPUT_LIMIT) return false;
      const pendingKey = mobileTimelineItemKey(controlPlaneId, event.instanceId, event.sessionId, event.turnId, event.itemId);
      this.pendingTimelineDeltas.delete(pendingKey);
      this.applyTimelineItem(controlPlaneId, {
        instanceId: event.instanceId,
        ...(event.nodeId ? { nodeId: event.nodeId } : {}),
        sessionId: event.sessionId,
        providerSessionId: event.providerSessionId || '',
        generatedAt: event.generatedAt,
        item: { ...activity, output },
      });
      return true;
    }
    const pendingKey = mobileTimelineItemKey(controlPlaneId, event.instanceId, event.sessionId, event.turnId, event.itemId);
    const pending = this.pendingTimelineDeltas.get(pendingKey);
    const delta = `${pending?.delta || ''}${event.delta}`;
    if (delta.length > MOBILE_TIMELINE_ACTIVITY_OUTPUT_LIMIT) return false;
    this.pendingTimelineDeltas.set(pendingKey, { ...event, delta });
    while (this.pendingTimelineDeltas.size > MOBILE_PENDING_TIMELINE_DELTA_LIMIT) {
      this.pendingTimelineDeltas.delete(this.pendingTimelineDeltas.keys().next().value as string);
    }
    return true;
  }

  private timelineRevisions(controlPlaneId: string, instanceId: string, sessionId: string) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    let revisions = this.timelineItemRevisions.get(key);
    if (!revisions) {
      revisions = new Map();
      this.timelineItemRevisions.set(key, revisions);
    }
    return revisions;
  }

  private applyTimelineRevisions(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    items: readonly AiSessionTimelineVersionedItem[],
    removed: readonly string[] = [],
  ) {
    const revisions = this.timelineRevisions(controlPlaneId, instanceId, sessionId);
    for (const entry of items) revisions.set(entry.item.id, entry.revision);
    for (const id of removed) revisions.delete(id);
  }

  private replaceTimelineRevisions(controlPlaneId: string, instanceId: string, sessionId: string, items: readonly AiSessionTimelineVersionedItem[]) {
    const revisions = this.timelineRevisions(controlPlaneId, instanceId, sessionId);
    revisions.clear();
    for (const entry of items) revisions.set(entry.item.id, entry.revision);
  }

  private sessionTimelineStates(controlPlaneId: string, instanceId: string, sessionId: string) {
    const prefix = `${JSON.stringify([controlPlaneId, instanceId, sessionId]).slice(0, -1)},`;
    return [...this.timelineStates.entries()].filter(([key]) => key.startsWith(prefix));
  }

  timelineSyncItems(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    turns: readonly Pick<AiSessionTurn, 'id' | 'providerTurnId'>[],
  ): AiSessionTimelineItemRevision[] {
    const revisions = this.timelineRevisions(controlPlaneId, instanceId, sessionId);
    const states = this.sessionTimelineStates(controlPlaneId, instanceId, sessionId);
    const available = new Set(states.flatMap(([, state]) => state.items.map((item) => item.id)));
    const order = this.timelineSessionOrder.get(mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId))
      || turns.flatMap((turn) => this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn)?.items.map((item) => item.id) || []);
    const known: AiSessionTimelineItemRevision[] = [];
    for (const id of order) {
      const revision = revisions.get(id);
      if (!revision || !available.has(id)) continue;
      known.push({ id, revision });
    }
    return known.length > 10_000 ? [] : known;
  }

  turnTimelineSyncItems(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>,
  ): AiSessionTimelineItemRevision[] {
    const revisions = this.timelineRevisions(controlPlaneId, instanceId, sessionId);
    const state = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    const known: AiSessionTimelineItemRevision[] = [];
    for (const id of state?.authoritativeItemIds ?? []) {
      const revision = revisions.get(id);
      if (revision) known.push({ id, revision });
    }
    return known.length > 10_000 ? [] : known;
  }

  beginTurnTimeline(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>) {
    const current = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    this.setTurnTimeline(controlPlaneId, instanceId, sessionId, turn, {
      status: 'loading',
      items: current?.items ?? [],
      ...(current?.revision ? { revision: current.revision } : {}),
    });
  }

  resolveTurnTimeline(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>, snapshot: readonly AiSessionTimelineItem[], revision?: string) {
    const identities = mobileTurnIdentities(turn);
    const items = mergeAiSessionTimelineItems(snapshot, this.liveItemsForTurn(controlPlaneId, instanceId, sessionId, identities));
    for (const identity of identities) {
      const key = mobileTimelineTurnKey(controlPlaneId, instanceId, sessionId, identity);
      this.liveTimelineItems.delete(key);
      this.evictedTimelineItemIds.delete(key);
    }
    this.setTurnTimeline(controlPlaneId, instanceId, sessionId, turn, {
      status: 'ready',
      items,
      ...(revision ? { revision } : {}),
    }, snapshot.map((item) => item.id));
  }

  resolveTurnTimelineNotModified(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>, revision: string) {
    const current = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    this.setTurnTimeline(controlPlaneId, instanceId, sessionId, turn, {
      status: 'ready',
      items: current?.items ?? [],
      revision,
    });
  }

  resolveTurnTimelineSyncSnapshot(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>,
    items: readonly AiSessionTimelineVersionedItem[],
    revision: string,
  ) {
    const current = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    const revisions = this.timelineRevisions(controlPlaneId, instanceId, sessionId);
    for (const item of current?.items ?? []) revisions.delete(item.id);
    this.applyTimelineRevisions(controlPlaneId, instanceId, sessionId, items);
    this.resolveTurnTimeline(controlPlaneId, instanceId, sessionId, turn, items.map((entry) => entry.item), revision);
  }

  applyTurnTimelineSyncDelta(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>,
    delta: Extract<AiSessionTimelineSyncRead, { kind: 'delta' }>,
  ) {
    this.applyTimelineRevisions(controlPlaneId, instanceId, sessionId, delta.upserted, delta.removed);
    const current = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    const existing = new Map((current?.items ?? []).map((item) => [item.id, item]));
    const upserted = new Map(delta.upserted.map((entry) => [entry.item.id, entry.item]));
    const items = mobileTimelineOrderAfterDelta(current?.authoritativeItemIds ?? [], delta)
      .map((id) => upserted.get(id) ?? existing.get(id))
      .filter((item): item is AiSessionTimelineItem => Boolean(item));
    this.resolveTurnTimeline(controlPlaneId, instanceId, sessionId, turn, items, delta.revision);
  }

  timelineSessionRevision(controlPlaneId: string, instanceId: string, sessionId: string) {
    return this.timelineSessionRevisions.get(mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId));
  }

  resolveSessionTimeline(controlPlaneId: string, instanceId: string, sessionId: string, turns: readonly Pick<AiSessionTurn, 'id' | 'providerTurnId'>[], items: readonly AiSessionTimelineItem[], revision: string) {
    this.timelineSessionRevisions.set(mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId), revision);
    for (const turn of turns) {
      const identities = new Set(mobileTurnIdentities(turn));
      this.resolveTurnTimeline(controlPlaneId, instanceId, sessionId, turn, items.filter((item) => identities.has(item.turnId)), revision);
    }
  }

  resolveSessionTimelineSyncSnapshot(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    turns: readonly Pick<AiSessionTurn, 'id' | 'providerTurnId'>[],
    items: readonly AiSessionTimelineVersionedItem[],
    revision: string,
  ) {
    this.replaceTimelineRevisions(controlPlaneId, instanceId, sessionId, items);
    this.timelineSessionOrder.set(
      mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId),
      items.map((entry) => entry.item.id),
    );
    this.timelineSessionRevisions.set(mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId), revision);
    for (const turn of turns) {
      const identities = new Set(mobileTurnIdentities(turn));
      this.resolveTurnTimeline(
        controlPlaneId,
        instanceId,
        sessionId,
        turn,
        items.filter((entry) => identities.has(entry.item.turnId)).map((entry) => entry.item),
        revision,
      );
    }
  }

  applySessionTimelineSyncDelta(
    controlPlaneId: string,
    instanceId: string,
    sessionId: string,
    turns: readonly Pick<AiSessionTurn, 'id' | 'providerTurnId'>[],
    delta: Extract<AiSessionTimelineSyncRead, { kind: 'delta' }>,
  ) {
    this.applyTimelineRevisions(controlPlaneId, instanceId, sessionId, delta.upserted, delta.removed);
    const sessionKey = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    const previousOrder = this.timelineSessionOrder.get(sessionKey) ?? turns.flatMap((turn) => (
      this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn)?.items.map((item) => item.id) ?? []
    ));
    const order = mobileTimelineOrderAfterDelta(previousOrder, delta);
    this.timelineSessionOrder.set(sessionKey, order);
    this.timelineSessionRevisions.set(sessionKey, delta.revision);

    const ownerById = new Map<string, Pick<AiSessionTurn, 'id' | 'providerTurnId'>>();
    for (const turn of turns) {
      const state = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
      for (const item of state?.items ?? []) ownerById.set(item.id, turn);
    }
    const upsertedByTurn = new Map<string, Map<string, AiSessionTimelineItem>>();
    for (const entry of delta.upserted) {
      const turn = turns.find((candidate) => mobileTurnIdentities(candidate).includes(entry.item.turnId));
      if (!turn) continue;
      ownerById.set(entry.item.id, turn);
      const bucket = upsertedByTurn.get(turn.id) ?? new Map<string, AiSessionTimelineItem>();
      bucket.set(entry.item.id, entry.item);
      upsertedByTurn.set(turn.id, bucket);
    }

    const ownerKeyById = new Map([...ownerById].map(([id, turn]) => [id, turn.id]));
    const affected = new Set<string>();
    for (const id of delta.removed) {
      const owner = ownerById.get(id);
      if (owner) affected.add(owner.id);
    }
    for (const entry of delta.upserted) {
      const owner = ownerById.get(entry.item.id);
      if (owner) affected.add(owner.id);
    }
    for (const turn of turns) {
      const state = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
      const expected = order.filter((id) => ownerKeyById.get(id) === turn.id);
      const current = state?.items.map((item) => item.id) ?? [];
      if (expected.length !== current.length || expected.some((id, index) => id !== current[index])) affected.add(turn.id);
    }

    for (const turn of turns) {
      if (!affected.has(turn.id)) continue;
      const state = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
      const existing = new Map((state?.items ?? []).map((item) => [item.id, item]));
      const upserted = upsertedByTurn.get(turn.id);
      const expected = order.filter((id) => ownerKeyById.get(id) === turn.id);
      const items = expected
        .map((id) => upserted?.get(id) ?? existing.get(id))
        .filter((item): item is AiSessionTimelineItem => Boolean(item));
      this.resolveTurnTimeline(controlPlaneId, instanceId, sessionId, turn, items, delta.revision);
    }

    for (const turn of turns) {
      if (affected.has(turn.id)) continue;
      const key = mobileTimelineTurnKey(controlPlaneId, instanceId, sessionId, turn.id);
      const state = this.timelineStates.get(key);
      if (!state) continue;
      this.timelineStates.set(key, {
        ...state,
        status: 'ready',
        revision: delta.revision,
        error: undefined,
      });
    }
    this.notifyTimelineSession(controlPlaneId, instanceId, sessionId);
  }

  resolveSessionTimelineNotModified(controlPlaneId: string, instanceId: string, sessionId: string, revision: string) {
    const sessionKey = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    this.timelineSessionRevisions.set(sessionKey, revision);
    const prefix = `${JSON.stringify([controlPlaneId, instanceId, sessionId]).slice(0, -1)},`;
    for (const [key, state] of this.timelineStates) {
      if (!key.startsWith(prefix)) continue;
      this.timelineStates.set(key, { ...state, status: 'ready', revision, error: undefined });
    }
    this.notifyTimelineSession(controlPlaneId, instanceId, sessionId);
  }

  rejectTurnTimeline(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>, error: string) {
    const current = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    this.setTurnTimeline(controlPlaneId, instanceId, sessionId, turn, {
      status: 'error',
      items: current?.items ?? [],
      error,
      ...(current?.revision ? { revision: current.revision } : {}),
    });
  }

  retryTurnTimeline(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>) {
    const current = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    this.timelineRecoveryRevisions.set(controlPlaneId, this.timelineRecoveryRevision(controlPlaneId) + 1);
    this.setTurnTimeline(controlPlaneId, instanceId, sessionId, turn, {
      status: 'stale',
      items: current?.items ?? [],
      ...(current?.revision ? { revision: current.revision } : {}),
    });
  }

  timelineTurnState(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>): MobileTurnTimelineState {
    const stored = this.storedTimelineState(controlPlaneId, instanceId, sessionId, turn);
    return {
      status: stored?.status ?? 'idle',
      items: mergeAiSessionTimelineItems(stored?.items ?? [], this.liveItemsForTurn(controlPlaneId, instanceId, sessionId, mobileTurnIdentities(turn))),
      ...(stored?.error ? { error: stored.error } : {}),
      ...(stored?.revision ? { revision: stored.revision } : {}),
    };
  }

  realtimeTurnTimelineItems(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>) {
    return mergeAiSessionTimelineItems([], this.liveItemsForTurn(controlPlaneId, instanceId, sessionId, mobileTurnIdentities(turn)));
  }

  recoverTimelines(controlPlaneId: string) {
    this.clearPendingTimelineDeltas(controlPlaneId);
    const affected = new Set<string>();
    for (const [key, state] of this.timelineStates) {
      if (state.controlPlaneId !== controlPlaneId || !['ready', 'loading'].includes(state.status)) continue;
      this.timelineStates.set(key, { ...state, status: 'stale' });
      affected.add(mobileSessionSubscriptionKey(controlPlaneId, state.instanceId, state.sessionId));
    }
    this.timelineRecoveryRevisions.set(controlPlaneId, this.timelineRecoveryRevision(controlPlaneId) + 1);
    this.invalidateSessions(affected);
    this.emitSessions(affected);
  }

  clearProfile(controlPlaneId: string) {
    for (const key of this.positionedMessages.keys()) {
      if ((JSON.parse(key) as [string])[0] === controlPlaneId) this.positionedMessages.delete(key);
    }
    const instances = this.snapshot(controlPlaneId)?.instances || [];
    const deleted = this.profiles.delete(controlPlaneId);
    for (const instance of instances) {
      this.conversations.clearInstance(mobileConversationInstanceKey(controlPlaneId, instance.instanceId));
    }
    this.messageTurnsByControlPlane.delete(controlPlaneId);
    this.terminalTurnAuthorities.deleteWhere((key) => terminalAuthorityKeyOwner(key) === controlPlaneId);
    this.timelineRecoveryRevisions.delete(controlPlaneId);
    for (const [key, state] of this.timelineStates) if (state.controlPlaneId === controlPlaneId) this.timelineStates.delete(key);
    const timelinePrefix = `${JSON.stringify([controlPlaneId]).slice(0, -1)},`;
    for (const key of this.timelineSessionRevisions.keys()) if (key.startsWith(timelinePrefix)) this.timelineSessionRevisions.delete(key);
    for (const key of this.timelineSessionOrder.keys()) if (key.startsWith(timelinePrefix)) this.timelineSessionOrder.delete(key);
    for (const key of this.timelineItemRevisions.keys()) if (key.startsWith(timelinePrefix)) this.timelineItemRevisions.delete(key);
    for (const key of this.liveTimelineItems.keys()) if (key.startsWith(timelinePrefix)) this.liveTimelineItems.delete(key);
    for (const key of this.evictedTimelineItemIds.keys()) if (key.startsWith(timelinePrefix)) this.evictedTimelineItemIds.delete(key);
    this.clearPendingTimelineDeltas(controlPlaneId);
    this.generations.set(controlPlaneId, this.generation(controlPlaneId) + 1);
    if (deleted) {
      this.invalidateControlPlaneSessions(controlPlaneId);
      this.emit(controlPlaneId);
      this.emitSnapshot(controlPlaneId);
      this.emitControlPlaneSessions(controlPlaneId);
    }
    return deleted;
  }

  private clearPendingTimelineDeltas(controlPlaneId: string) {
    const prefix = `${JSON.stringify([controlPlaneId]).slice(0, -1)},`;
    for (const key of this.pendingTimelineDeltas.keys()) {
      if (key.startsWith(prefix)) this.pendingTimelineDeltas.delete(key);
    }
  }

  subscribe(controlPlaneId: string, listener: Listener) {
    const listeners = this.listeners.get(controlPlaneId) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(controlPlaneId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(controlPlaneId);
    };
  }

  subscribeSnapshot(controlPlaneId: string, listener: Listener) {
    const listeners = this.snapshotListeners.get(controlPlaneId) ?? new Set<Listener>();
    listeners.add(listener);
    this.snapshotListeners.set(controlPlaneId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.snapshotListeners.delete(controlPlaneId);
    };
  }

  subscribeSession(controlPlaneId: string, instanceId: string, sessionId: string, listener: Listener) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    const listeners = this.sessionListeners.get(key) ?? new Set<Listener>();
    listeners.add(listener);
    this.sessionListeners.set(key, listeners);
    addIndex(this.sessionKeysByControlPlane, controlPlaneId, key);
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      this.sessionListeners.delete(key);
      removeIndex(this.sessionKeysByControlPlane, controlPlaneId, key);
    };
  }

  private emit(controlPlaneId: string) {
    for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
  }

  private emitSnapshot(controlPlaneId: string) {
    for (const listener of this.snapshotListeners.get(controlPlaneId) ?? []) listener();
  }

  private emitControlPlaneSessions(controlPlaneId: string) {
    for (const key of this.sessionKeysByControlPlane.get(controlPlaneId) ?? []) {
      for (const listener of this.sessionListeners.get(key) ?? []) listener();
    }
  }

  private emitSessions(keys: ReadonlySet<string>) {
    for (const key of keys) {
      for (const listener of this.sessionListeners.get(key) ?? []) listener();
    }
  }

  private recordSnapshotTerminalAuthorities(controlPlaneId: string, snapshot: ControlPlaneAiSessions) {
    for (const instance of snapshot.instances) {
      for (const session of instance.aiSessions.sessions) {
        this.recordTerminalAuthorityForSummary(controlPlaneId, instance.instanceId, session);
      }
    }
  }

  private recordTerminalAuthorityForSummary(
    controlPlaneId: string,
    instanceId: string,
    session: ControlPlaneAiSessionSummary,
  ) {
    const sessionKey = mobileTerminalAuthorityKey(controlPlaneId, instanceId, session.id);
    if (session.status !== 'idle' && session.status !== 'failed') {
      // A new non-terminal projection ends the previous compact terminal scope.
      this.terminalTurnAuthorities.deleteTurn(sessionKey, MOBILE_TERMINAL_TURN_WILDCARD);
      return;
    }
    const turn = session.turns?.find((candidate) => (
      candidate.lastMessageItemId && candidate.lastMessageItemId === session.lastMessageItemId
    )) ?? session.turns?.find((candidate) => candidate.id === session.activeTurnId) ?? session.turns?.at(-1);
    const itemId = turn?.lastMessageItemId ?? session.lastMessageItemId;
    if (!itemId) return;
    this.terminalTurnAuthorities.record(
      sessionKey,
      turn ? [turn.id, turn.providerTurnId] : [MOBILE_TERMINAL_TURN_WILDCARD],
      itemId,
      turn?.revision,
      turn?.completedAt ?? turn?.updatedAt ?? session.updatedAt,
    );
  }

  private applyTerminalAuthoritiesFromEvent(
    controlPlaneId: string,
    previousEntry: ControlPlaneAiSessions['instances'][number] | undefined,
    replacement: ControlPlaneAiSessions['instances'][number] | undefined,
    event: AiSessionStreamEvent,
  ) {
    const instanceId = event.payload.meta.instanceId;
    const belongsToInstance = (key: string) => (
      terminalAuthorityKeyOwner(key) === controlPlaneId
      && terminalAuthorityKeyInstance(key) === instanceId
    );
    if (previousEntry?.streamId !== replacement?.streamId) {
      this.terminalTurnAuthorities.deleteWhere(belongsToInstance);
    }
    if (!replacement) return;
    if (event.type === AiSessionEventType.Snapshot) {
      const sessions = event.payload.snapshot.sessions;
      const present = new Set(sessions.map((session) => session.id));
      this.terminalTurnAuthorities.deleteWhere((key) => (
        belongsToInstance(key) && !present.has(terminalAuthorityKeySession(key) || '')
      ));
      for (const session of sessions) this.recordTerminalAuthorityForSummary(controlPlaneId, instanceId, session);
      return;
    }
    if (event.type === AiSessionEventType.Patch) {
      for (const session of event.payload.upserted) {
        this.recordTerminalAuthorityForSummary(controlPlaneId, instanceId, session);
      }
      for (const sessionId of event.payload.removed) {
        this.terminalTurnAuthorities.delete(mobileTerminalAuthorityKey(controlPlaneId, instanceId, sessionId));
      }
      return;
    }
    if (event.type === AiSessionEventType.Removed) {
      for (const sessionId of event.payload.sessionIds) {
        this.terminalTurnAuthorities.delete(mobileTerminalAuthorityKey(controlPlaneId, instanceId, sessionId));
      }
    }
  }

  private storedTimelineState(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>) {
    return this.timelineStates.get(mobileTimelineTurnKey(controlPlaneId, instanceId, sessionId, turn.id));
  }

  private liveItemsForTurn(controlPlaneId: string, instanceId: string, sessionId: string, identities: readonly string[]) {
    return identities.flatMap((identity) => [...(this.liveTimelineItems.get(mobileTimelineTurnKey(controlPlaneId, instanceId, sessionId, identity))?.values() ?? [])]);
  }

  private setTurnTimeline(controlPlaneId: string, instanceId: string, sessionId: string, turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>, state: MobileTurnTimelineState, authoritativeItemIds?: readonly string[]) {
    const key = mobileTimelineTurnKey(controlPlaneId, instanceId, sessionId, turn.id);
    const order = authoritativeItemIds ?? this.timelineStates.get(key)?.authoritativeItemIds ?? [];
    this.timelineStates.delete(key);
    this.timelineStates.set(key, { ...state, controlPlaneId, instanceId, sessionId, authoritativeItemIds: order });
    while (this.timelineStates.size > MOBILE_TIMELINE_TURN_LIMIT) {
      const oldestKey = this.timelineStates.keys().next().value as string;
      this.timelineStates.delete(oldestKey);
      this.liveTimelineItems.delete(oldestKey);
      this.evictedTimelineItemIds.delete(oldestKey);
    }
    if (authoritativeItemIds) {
      const body = this.session(controlPlaneId, instanceId, sessionId)?.turns?.find((candidate) => candidate.id === turn.id);
      if (body) this.reconcileRunningTurnBody(controlPlaneId, instanceId, sessionId, body);
    }
    this.notifyTimelineSession(controlPlaneId, instanceId, sessionId);
  }

  private notifyTimelineSession(controlPlaneId: string, instanceId: string, sessionId: string) {
    const key = mobileSessionSubscriptionKey(controlPlaneId, instanceId, sessionId);
    this.sessionViewCache.delete(key);
    for (const listener of this.sessionListeners.get(key) ?? []) listener();
  }

  private invalidateSessions(keys: ReadonlySet<string>) {
    for (const key of keys) this.sessionViewCache.delete(key);
  }

  private invalidateControlPlaneSessions(controlPlaneId: string) {
    for (const key of this.sessionViewKeysByControlPlane.get(controlPlaneId) ?? []) {
      this.sessionViewCache.delete(key);
    }
    this.sessionViewKeysByControlPlane.delete(controlPlaneId);
  }
}

export const mobileAiSessionStore = new MobileAiSessionStore();

function preserveNewerAiSessionEntries(
  current: ControlPlaneAiSessions | undefined,
  incoming: ControlPlaneAiSessions,
): ControlPlaneAiSessions {
  if (!current) return incoming;
  let preserved = false;
  const instances = incoming.instances.map((entry) => {
    const existing = current.instances.find((candidate) => candidate.instanceId === entry.instanceId);
    if (!existing || existing.streamId !== entry.streamId) return entry;
    const existingRevision = existing.revision ?? 0;
    const incomingRevision = entry.revision ?? 0;
    if (existingRevision < incomingRevision) return entry;
    if (existingRevision === incomingRevision && (existing.lastEventAt ?? existing.aiSessions.updatedAt) <= (entry.lastEventAt ?? entry.aiSessions.updatedAt)) return entry;
    preserved = true;
    return existing;
  });
  return preserved ? {
    ...incoming,
    updatedAt: current.updatedAt > incoming.updatedAt ? current.updatedAt : incoming.updatedAt,
    instances,
  } : incoming;
}

function reconcileStreamingMessages(
  messages: Readonly<Record<string, MobileStreamingMessage>>,
  snapshot: ControlPlaneAiSessions,
  previous: ControlPlaneAiSessions | undefined,
  awaitingBody: (session: ControlPlaneAiSessionSummary, message: MobileStreamingMessage) => boolean,
) {
  const next: Record<string, MobileStreamingMessage> = {};
  for (const [key, message] of Object.entries(messages)) {
    const instance = snapshot.instances.find((entry) => entry.instanceId === message.instanceId);
    const previousInstance = previous?.instances.find((entry) => entry.instanceId === message.instanceId);
    if (previousInstance && previousInstance.streamId !== instance?.streamId) continue;
    const session = instance?.aiSessions.sessions.find((candidate) => candidate.id === message.sessionId);
    if (!session) continue;
    const turn = session.turns?.find((candidate) => aiSessionMessageMatchesTurn(message, candidate));
    const authoritativeText = turn?.lastMessageItemId === message.itemId ? turn.lastMessage : undefined;
    const status = aiSessionAuthoritativeMessageStatus(session, turn?.status);
    if (status !== 'streaming') {
      if ((status === 'complete' || status === 'failed') && awaitingBody(session, message)) {
        next[key] = { ...message, status, settledAt: message.settledAt ?? snapshot.updatedAt };
      }
      continue;
    }
    if (message.status === 'complete' || message.status === 'failed') continue;
    next[key] = {
      ...message,
      receivedText: authoritativeText ?? message.receivedText,
      authoritativeText: authoritativeText ?? message.authoritativeText,
      status,
      settledAt: undefined,
      updatedAt: snapshot.updatedAt,
    };
  }
  for (const instance of snapshot.instances) {
    for (const session of instance.aiSessions.sessions) {
      const turn = session.turns?.find((candidate) => candidate.id === session.activeTurnId) ?? session.turns?.at(-1);
      const itemId = turn?.lastMessageItemId ?? session.lastMessageItemId;
      const text = turn?.lastMessage ?? (turn ? undefined : session.lastMessage);
      if (!turn?.id || !itemId || text === undefined) continue;
      const identity = { instanceId: instance.instanceId, sessionId: session.id, turnId: turn.id, itemId };
      const key = aiSessionMessageKey(identity);
      if (next[key]) continue;
      const status = aiSessionAuthoritativeMessageStatus(session, turn.status);
      if (status !== 'streaming') continue;
      next[key] = {
        ...identity,
        receivedText: text,
        authoritativeText: text,
        status,
        receivedAt: snapshot.updatedAt,
        settledAt: status === 'streaming' ? undefined : snapshot.updatedAt,
        updatedAt: snapshot.updatedAt,
      };
    }
  }
  return next;
}

function positionedMessageValue(head: AiSessionPositionedMessage, at: string, existing?: MobileStreamingMessage): MobileStreamingMessage {
  const text = head.text.slice(0, 200_000);
  if (existing && (existing.receivedText === text || (existing.authoritativeText?.length ?? 0) >= text.length)) return existing;
  return { ...head.identity, receivedText: text, status: 'streaming', receivedAt: at, updatedAt: at };
}

export function trimMobileStreamingMessages(messages: Readonly<Record<string, MobileStreamingMessage>>) {
  const newestFirst = Object.entries(messages).sort(([, left], [, right]) => right.updatedAt.localeCompare(left.updatedAt));
  const retainedTurns = new Set<string>();
  for (const [, message] of newestFirst) {
    const turnKey = mobileMessageTurnKey(message);
    if (retainedTurns.has(turnKey)) continue;
    if (retainedTurns.size >= MOBILE_MESSAGE_TURN_LIMIT) break;
    retainedTurns.add(turnKey);
  }
  return Object.fromEntries(Object.entries(messages).filter(([, message]) => (
    retainedTurns.has(mobileMessageTurnKey(message))
  )));
}

function indexMessageTurns(messages: Readonly<Record<string, MobileStreamingMessage>>) {
  return new Set(Object.values(messages).map(mobileMessageTurnKey));
}

function mobileMessageTurnKey(message: Pick<MobileStreamingMessage, 'instanceId' | 'sessionId' | 'turnId'>) {
  return JSON.stringify([message.instanceId, message.sessionId, message.turnId]);
}

function mobileSessionSubscriptionKey(controlPlaneId: string, instanceId: string, sessionId: string) {
  return JSON.stringify([controlPlaneId, instanceId, sessionId]);
}

function mobileTerminalAuthorityKey(controlPlaneId: string, instanceId: string, sessionId: string) {
  return JSON.stringify([controlPlaneId, instanceId, sessionId]);
}

function terminalAuthorityKeyParts(key: string): string[] {
  try {
    const parsed = JSON.parse(key);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

function terminalAuthorityKeyOwner(key: string) {
  return terminalAuthorityKeyParts(key)[0];
}

function terminalAuthorityKeyInstance(key: string) {
  return terminalAuthorityKeyParts(key)[1];
}

function terminalAuthorityKeySession(key: string) {
  return terminalAuthorityKeyParts(key)[2];
}

function mobileConversationInstanceKey(controlPlaneId: string, instanceId: string) {
  return JSON.stringify([controlPlaneId, instanceId]);
}

function mobileTimelineTurnKey(controlPlaneId: string, instanceId: string, sessionId: string, turnId: string) {
  return JSON.stringify([controlPlaneId, instanceId, sessionId, turnId]);
}

function mobileTimelineItemKey(controlPlaneId: string, instanceId: string, sessionId: string, turnId: string, itemId: string) {
  return `${mobileTimelineTurnKey(controlPlaneId, instanceId, sessionId, turnId)}\u0000${itemId}`;
}

function mobileTurnIdentities(turn: Pick<AiSessionTurn, 'id' | 'providerTurnId'>) {
  return [...new Set([turn.id, turn.providerTurnId].filter((value): value is string => Boolean(value)))];
}

function mobileTimelineOrderAfterDelta(
  previousOrder: readonly string[],
  delta: Extract<AiSessionTimelineSyncRead, { kind: 'delta' }>,
) {
  if (delta.order) return delta.order;
  const removed = new Set(delta.removed);
  const order = previousOrder.filter((id) => !removed.has(id));
  const seen = new Set(order);
  for (const entry of delta.upserted) {
    if (seen.has(entry.item.id)) continue;
    seen.add(entry.item.id);
    order.push(entry.item.id);
  }
  return order;
}

function addIndex(index: Map<string, Set<string>>, owner: string, key: string) {
  const keys = index.get(owner) ?? new Set<string>();
  keys.add(key);
  index.set(owner, keys);
}

function removeIndex(index: Map<string, Set<string>>, owner: string, key: string) {
  const keys = index.get(owner);
  if (!keys) return;
  keys.delete(key);
  if (!keys.size) index.delete(owner);
}
