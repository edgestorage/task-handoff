import { shallowRef, type ShallowRef } from "vue";
import type {
  AiSessionPatchEvent,
  AiSessionRemovedEvent,
  AiSessionSnapshotEvent,
} from "../../api/types";
import type { AiSessionActiveMessageRead, AiSessionMessagePosition, AiSessionSummary, AiSessionsSnapshot, AiSessionTurn } from "@task-handoff/protocol/ai-sessions";
import {
  AiSessionPositionedMessage,
  AiSessionTerminalTurnAuthorityStore,
  aiSessionAuthoritativeMessageStatus,
  aiSessionMessageKey,
  aiSessionTerminalAuthorityIsOlder,
  appendAiSessionMessageDelta,
  reconcileAiSessionMessageDelta,
  type AiSessionStreamingMessageStatus,
} from "@task-handoff/control-plane-client";

export type StreamingMessageIdentity = {
  instanceId: string;
  sessionId: string;
  turnId: string;
  itemId: string;
};

export type StreamingMessageStatus = AiSessionStreamingMessageStatus;

export type StreamingMessageState = StreamingMessageIdentity & {
  key: string;
  streamId: string;
  receivedText: string;
  // The last complete text supplied by an authoritative Turn body. Message
  // deltas can arrive after that body (OpenCode emits a whole part at once),
  // so they must be reconciled against this snapshot instead of appended.
  authoritativeText?: string;
  status: StreamingMessageStatus;
  createdAt: string;
  receivedAt?: string;
  settledAt?: string;
  updatedAt: string;
};

export type StreamingMessageRef = ShallowRef<StreamingMessageState>;

export type StreamingMessagesStore = ReturnType<typeof createStreamingMessagesStore>;

type AuthoritativeMessage = {
  identity: StreamingMessageIdentity;
  streamId: string;
  text: string;
  status: StreamingMessageStatus;
  generatedAt?: string;
};

type AppendDeltaInput = {
  identity: StreamingMessageIdentity;
  streamId: string;
  delta: string;
  generatedAt?: string;
  replay?: boolean;
  position?: AiSessionMessagePosition;
};

type StreamingMessagesStoreOptions = {
  now?: () => string;
};

type AuthoritativeSnapshotInput = {
  instanceId: string;
  streamId: string;
  snapshot: AiSessionsSnapshot;
  generatedAt: string;
};

export function streamingMessageKey(identity: StreamingMessageIdentity) {
  return aiSessionMessageKey(identity);
}

export function messageMatchesTurn(
  message: Pick<StreamingMessageState, "turnId"> | undefined,
  turn: { id?: string; providerTurnId?: string },
) {
  const identities = [turn.id, turn.providerTurnId].filter((value): value is string => Boolean(value));
  return Boolean(message && identities.length && identities.includes(message.turnId));
}

export function streamingMessageMatchesTurn(
  message: Pick<StreamingMessageState, "turnId" | "status"> | undefined,
  turn: { id?: string; providerTurnId?: string },
) {
  return message?.status === "streaming" && messageMatchesTurn(message, turn);
}

export function createStreamingMessagesStore(options: StreamingMessagesStoreOptions = {}) {
  const now = options.now || (() => new Date().toISOString());
  const messages = new Map<string, StreamingMessageRef>();
  const keysByInstance = new Map<string, Set<string>>();
  const keysBySession = new Map<string, Set<string>>();
  const activeMessages = new Map<string, ShallowRef<StreamingMessageRef | undefined>>();
  const activeSessionKeysByInstance = new Map<string, Set<string>>();
  const activeStreams = new Map<string, string>();
  const positionedMessages = new Map<string, AiSessionPositionedMessage>();
  // A terminal Turn body owns the final item. Late deltas for an older item
  // must not reactivate it, and late replays of the final item's complete text
  // must not be appended to the authoritative snapshot.
  const terminalTurnAuthorities = new AiSessionTerminalTurnAuthorityStore();

  function message(identity: StreamingMessageIdentity) {
    return messages.get(streamingMessageKey(identity));
  }

  function activeMessage(instanceId: string, sessionId: string) {
    const sessionKey = streamingSessionKey(instanceId, sessionId);
    let active = activeMessages.get(sessionKey);
    if (!active) {
      active = shallowRef<StreamingMessageRef>();
      activeMessages.set(sessionKey, active);
      addIndex(activeSessionKeysByInstance, instanceId, sessionKey);
    }
    return active;
  }

  function appendDelta(input: AppendDeltaInput) {
    if (!input.delta) return message(input.identity);
    activateStream(input.identity.instanceId, input.streamId);
    const authority = terminalTurnAuthorities.get(streamingSessionKey(input.identity.instanceId, input.identity.sessionId), input.identity.turnId);
    if (input.position) {
      if (authority || input.position.streamId !== input.streamId) return message(input.identity);
      const head = positionedMessage(input.identity, input.position.itemSequence);
      if (!head) return message(input.identity);
      head.append(input.position.offset, input.delta);
      return exposePositionedMessage(head, input.streamId, input.generatedAt || now());
    }
    if (authority && (!authority.itemId || authority.itemId !== input.identity.itemId)) {
      // The Turn is terminal and another item owns the final response. A late
      // delta for an older assistant item must not replace or reactivate it.
      return message(input.identity);
    }
    const at = input.generatedAt || now();
    const entry = ensureMessage(input.identity, input.streamId, at);
    const current = entry.value;
    if (authority && current.status !== "streaming") {
      if (!current.receivedText) {
        entry.value = { ...current, receivedText: input.delta, updatedAt: at };
        return entry;
      }
      if (input.delta === current.receivedText || input.delta === current.authoritativeText) return entry;
      if (input.delta.length > current.receivedText.length && input.delta.startsWith(current.receivedText)) {
        entry.value = { ...current, receivedText: input.delta, updatedAt: at };
      }
      // A terminal authoritative item never resumes streaming. Full replays may
      // refresh its text, but later fragments must not append another copy.
      return entry;
    }
    // A demand transition loads an authoritative snapshot while the source
    // replays transient events after its cursor. Do not append replay that the
    // snapshot already incorporates.
    if (input.replay && current.receivedAt && at <= current.receivedAt) return entry;
    const action = reconcileAiSessionMessageDelta(current, input.delta);
    if (action === "ignore") return entry;
    if (action === "replace") {
      entry.value = {
        ...current,
        receivedText: input.delta,
        status: "streaming",
        receivedAt: at,
        settledAt: undefined,
        updatedAt: at,
      };
      return entry;
    }
    entry.value = appendAiSessionMessageDelta(current, input.delta, at);
    return entry;
  }

  function positionedMessage(identity: StreamingMessageIdentity, sequence: number) {
    const owner = streamingSessionKey(identity.instanceId, identity.sessionId);
    const head = AiSessionPositionedMessage.select(positionedMessages.get(owner), identity, sequence);
    if (head) positionedMessages.set(owner, head);
    return head;
  }

  function exposePositionedMessage(head: AiSessionPositionedMessage, streamId: string, at: string) {
    if (!head.text) return;
    const entry = ensureMessage(head.identity, streamId, at);
    if (entry.value.authoritativeText !== undefined && entry.value.authoritativeText.length >= head.text.length) return entry;
    if (entry.value.receivedText !== head.text) {
      entry.value = { ...entry.value, receivedText: head.text, authoritativeText: undefined, status: "streaming", receivedAt: at, updatedAt: at, settledAt: undefined };
    }
    activeMessage(head.identity.instanceId, head.identity.sessionId).value = entry;
    return entry;
  }

  function applyActiveMessage(instanceId: string, sessionId: string, streamId: string, snapshot: NonNullable<AiSessionActiveMessageRead["message"]>) {
    if (snapshot.position.streamId !== streamId || snapshot.position.offset !== snapshot.text.length
      || (activeStreams.has(instanceId) && activeStreams.get(instanceId) !== streamId)
      || terminalTurnAuthorities.get(streamingSessionKey(instanceId, sessionId), snapshot.turnId)) return false;
    activateStream(instanceId, streamId);
    const identity = { instanceId, sessionId, turnId: snapshot.turnId, itemId: snapshot.itemId };
    const head = positionedMessage(identity, snapshot.position.itemSequence);
    if (!head) return false;
    head.restore(snapshot.text);
    exposePositionedMessage(head, streamId, now());
    return true;
  }

  function activeMessageNeedsRecovery(instanceId: string, sessionId: string, deferred?: AiSessionMessagePosition) {
    const head = positionedMessages.get(streamingSessionKey(instanceId, sessionId));
    return head?.needsRecovery(deferred?.streamId === activeStreams.get(instanceId) ? deferred : undefined) ?? false;
  }

  function settlePositionedMessage(instanceId: string, sessionId: string, turnIds: ReadonlySet<string>) {
    const head = positionedMessages.get(streamingSessionKey(instanceId, sessionId));
    if (!head || !turnIds.has(head.identity.turnId)) return;
    head.settle();
  }

  function settleAuthoritative(input: AuthoritativeMessage) {
    activateStream(input.identity.instanceId, input.streamId);
    const at = input.generatedAt || now();
    const entry = ensureMessage(input.identity, input.streamId, at);
    const current = entry.value;
    entry.value = {
      ...current,
      receivedText: input.text,
      authoritativeText: input.text,
      status: input.status,
      receivedAt: at,
      settledAt: input.status === "streaming" ? undefined : at,
      updatedAt: at,
    };
    return entry;
  }

  function runningTurnMessageConflict(instanceId: string, sessionId: string, turn: AiSessionTurn) {
    if (turn.status !== "running" && turn.status !== "waiting") return undefined;
    if (!turn.lastMessageItemId || turn.lastMessage === undefined) return undefined;
    const active = activeMessage(instanceId, sessionId).value?.value;
    if (!active || !messageMatchesTurn(active, turn) || active.itemId === turn.lastMessageItemId) return undefined;
    return { active, itemId: turn.lastMessageItemId };
  }

  function applyAuthoritativeTurnBody(instanceId: string, sessionId: string, turn: AiSessionTurn, orderedItemIds: readonly string[] = []) {
    const ownerKey = streamingSessionKey(instanceId, sessionId);
    const identities = new Set([turn.id, turn.providerTurnId].filter((value): value is string => Boolean(value)));
    const candidates = [...(keysBySession.get(ownerKey) || [])]
      .map((key) => messages.get(key))
      .filter((entry): entry is StreamingMessageRef => Boolean(entry && identities.has(entry.value.turnId)));
    const active = activeMessage(instanceId, sessionId);
    const activeMatchesTurn = Boolean(active.value && identities.has(active.value.value.turnId));
    const terminal = turn.status === "completed" || turn.status === "failed";
    const existingAuthority = [...identities]
      .map((identity) => terminalTurnAuthorities.get(streamingSessionKey(instanceId, sessionId), identity))
      .find(Boolean);
    if (existingAuthority && (!terminal || aiSessionTerminalAuthorityIsOlder(
      existingAuthority,
      turn.revision,
      turn.completedAt || turn.updatedAt,
    ))) return false;
    if (terminal) {
      settlePositionedMessage(instanceId, sessionId, identities);
      terminalTurnAuthorities.record(ownerKey, [turn.id, turn.providerTurnId], turn.lastMessageItemId, turn.revision, turn.completedAt || turn.updatedAt);
    }
    const authoritativeItemId = turn.lastMessageItemId;
    const current = active.value?.value;
    const currentPosition = activeMatchesTurn && current ? orderedItemIds.indexOf(current.itemId) : -1;
    const bodyPosition = authoritativeItemId ? orderedItemIds.indexOf(authoritativeItemId) : -1;
    const bodySupersedesActive = currentPosition >= 0 && bodyPosition > currentPosition;
    let target = authoritativeItemId
      ? candidates.find((entry) => entry.value.itemId === authoritativeItemId)
      : candidates.sort((left, right) => right.value.updatedAt.localeCompare(left.value.updatedAt))[0];

    if (!target && authoritativeItemId && candidates.length && (!current || activeMatchesTurn)
      && (terminal || (bodySupersedesActive && turn.lastMessage !== undefined))) {
      const streamId = activeStreams.get(instanceId) || candidates[0]!.value.streamId;
      target = ensureMessage({ instanceId, sessionId, turnId: current?.turnId || turn.id, itemId: authoritativeItemId }, streamId, turn.updatedAt || now());
    }
    if (!target || (!terminal && turn.lastMessage === undefined)) return false;

    const generatedAt = turn.completedAt || turn.updatedAt || now();
    if (!terminal && target.value.receivedAt && generatedAt <= target.value.receivedAt) {
      if (bodySupersedesActive) active.value = target;
      return bodySupersedesActive;
    }
    settleAuthoritative({
      identity: target.value,
      streamId: target.value.streamId,
      text: turn.lastMessage || "",
      status: turn.status === "failed" ? "failed" : terminal ? "complete" : turn.status === "waiting" ? "waiting" : "streaming",
      generatedAt,
    });

    // A running Turn body can lag behind message-delta delivery because the
    // provider does not project the new assistant item until it completes.
    // Settle the item named by the body without reactivating it over a newer
    // item in the same Turn. A terminal body owns the final item selection.
    if (!active.value || active.value === target || bodySupersedesActive || (terminal && activeMatchesTurn)) active.value = target;
    return true;
  }

  function settleProjectedStatus(entry: StreamingMessageRef, status: StreamingMessageStatus, generatedAt: string) {
    const current = entry.value;
    entry.value = {
      ...current,
      status,
      settledAt: status === "streaming" ? undefined : generatedAt,
      updatedAt: generatedAt,
    };
  }

  function applySnapshot(payload: AiSessionSnapshotEvent) {
    applyAuthoritativeSnapshot({
      instanceId: payload.meta.instanceId,
      streamId: payload.meta.streamId,
      snapshot: payload.snapshot,
      generatedAt: payload.meta.generatedAt,
    });
  }

  function applyAuthoritativeSnapshot(input: AuthoritativeSnapshotInput) {
    activateStream(input.instanceId, input.streamId);
    const presentSessions = new Set(input.snapshot.sessions.map((session) => session.id));
    const missingSessions = new Set<string>();
    for (const key of keysByInstance.get(input.instanceId) || []) {
      const current = messages.get(key)?.value;
      if (current && !presentSessions.has(current.sessionId)) missingSessions.add(current.sessionId);
    }
    for (const sessionId of missingSessions) cleanupSession(input.instanceId, sessionId);
    for (const session of input.snapshot.sessions) {
      reconcileSession(input.instanceId, input.streamId, session, input.generatedAt);
    }
  }

  function applyPatch(payload: AiSessionPatchEvent) {
    activateStream(payload.meta.instanceId, payload.meta.streamId);
    for (const sessionId of payload.removed) cleanupSession(payload.meta.instanceId, sessionId);
    for (const session of payload.upserted) {
      reconcileSession(payload.meta.instanceId, payload.meta.streamId, session, payload.meta.generatedAt);
    }
  }

  function applyRemoved(payload: AiSessionRemovedEvent) {
    activateStream(payload.meta.instanceId, payload.meta.streamId);
    for (const sessionId of payload.sessionIds) cleanupSession(payload.meta.instanceId, sessionId);
  }

  function replaceStream(instanceId: string, streamId: string) {
    return activateStream(instanceId, streamId);
  }

  function cleanupSession(instanceId: string, sessionId: string) {
    const sessionKey = streamingSessionKey(instanceId, sessionId);
    terminalTurnAuthorities.delete(sessionKey);
    positionedMessages.delete(sessionKey);
    const keys = keysBySession.get(sessionKey);
    if (!keys) {
      dropActiveMessage(instanceId, sessionKey);
      return false;
    }
    for (const key of [...keys]) deleteMessage(key, false);
    dropActiveMessage(instanceId, sessionKey);
    return true;
  }

  function cleanupInstance(instanceId: string) {
    const keys = keysByInstance.get(instanceId);
    if (keys) {
      for (const key of [...keys]) deleteMessage(key, false);
    }
    for (const sessionKey of [...(activeSessionKeysByInstance.get(instanceId) || [])]) {
      dropActiveMessage(instanceId, sessionKey);
    }
    activeSessionKeysByInstance.delete(instanceId);
    activeStreams.delete(instanceId);
    for (const [owner, head] of positionedMessages) {
      if (head.identity.instanceId === instanceId) positionedMessages.delete(owner);
    }
    terminalTurnAuthorities.deleteWhere((key) => {
      const [owner] = JSON.parse(key) as [string, string];
      return owner === instanceId;
    });
  }

  function clear() {
    for (const active of activeMessages.values()) active.value = undefined;
    messages.clear();
    keysByInstance.clear();
    keysBySession.clear();
    activeMessages.clear();
    activeSessionKeysByInstance.clear();
    activeStreams.clear();
    positionedMessages.clear();
    terminalTurnAuthorities.clear();
  }

  function size() {
    return messages.size;
  }

  function ensureMessage(identity: StreamingMessageIdentity, streamId: string, at: string) {
    const key = streamingMessageKey(identity);
    const existing = messages.get(key);
    if (existing) return existing;
    const entry = shallowRef<StreamingMessageState>({
      ...identity,
      key,
      streamId,
      receivedText: "",
      status: "streaming",
      createdAt: at,
      updatedAt: at,
    });
    messages.set(key, entry);
    addIndex(keysByInstance, identity.instanceId, key);
    addIndex(keysBySession, streamingSessionKey(identity.instanceId, identity.sessionId), key);
    const active = activeMessage(identity.instanceId, identity.sessionId);
    if (active.value !== entry) active.value = entry;
    return entry;
  }

  function activateStream(instanceId: string, streamId: string) {
    const current = activeStreams.get(instanceId);
    if (current === streamId) return false;
    if (current !== undefined) {
      for (const [owner, head] of positionedMessages) {
        if (head.identity.instanceId === instanceId) positionedMessages.delete(owner);
      }
      for (const key of [...(keysByInstance.get(instanceId) || [])]) deleteMessage(key, false);
      clearActiveMessagesForInstance(instanceId);
      terminalTurnAuthorities.deleteWhere((key) => {
        const [owner] = JSON.parse(key) as [string, string];
        return owner === instanceId;
      });
    }
    activeStreams.set(instanceId, streamId);
    return current !== undefined;
  }

  function reconcileSession(instanceId: string, streamId: string, session: AiSessionSummary, generatedAt: string) {
    const owner = streamingSessionKey(instanceId, session.id);
    let target = reconciliationTarget(instanceId, session);
    const activeTurn = session.turns?.find((candidate) => candidate.id === session.activeTurnId)
      || session.turns?.at(-1);
    const turn = target
      ? session.turns?.find((candidate) =>
          candidate.id === target.value.turnId || candidate.providerTurnId === target.value.turnId,
        )
      : activeTurn;
    const authoritativeItemId = turn?.lastMessageItemId || session.lastMessageItemId;
    const status = aiSessionAuthoritativeMessageStatus(session, turn?.status);
    const terminal = status === "complete" || status === "failed";
    const authorityIdentities = new Set((turn
      ? [turn.id, turn.providerTurnId]
      : [target?.value.turnId, session.activeTurnId || session.latestTurnRef?.id]).filter((id): id is string => Boolean(id)));
    const authority = [...authorityIdentities].map((identity) => terminalTurnAuthorities.get(owner, identity)).find(Boolean);
    if (authority && (!terminal || (turn && aiSessionTerminalAuthorityIsOlder(
      authority, turn.revision, turn.completedAt || turn.updatedAt,
    )))) return;
    if (terminal) {
      const head = positionedMessages.get(owner);
      if (head && authoritativeItemId === head.identity.itemId) authorityIdentities.add(head.identity.turnId);
      settlePositionedMessage(instanceId, session.id, authorityIdentities);
      terminalTurnAuthorities.record(owner, [...authorityIdentities], authoritativeItemId ?? target?.value.itemId, turn?.revision, turn?.completedAt || turn?.updatedAt);
    }
    // The current list projection deliberately omits turns and compacts the
    // top-level lastMessage for previews. It may advance lifecycle state, but
    // it is not authoritative conversation content and must never replace the
    // complete text accumulated from message-delta events.
    if (session.turns === undefined) {
      if (target) {
        settleProjectedStatus(target, status, generatedAt);
      } else if (session.activeTurnId) {
        // Summary-only patches still establish an authoritative Turn boundary.
        // Keep the previous Turn cached for history, but never expose it as the
        // active response while the new Turn is waiting for its first delta.
        clearActiveMessage(streamingSessionKey(instanceId, session.id));
      }
      return;
    }
    const text = turn?.lastMessage ?? (activeTurn ? undefined : session.lastMessage);
    if (target?.value.itemId && authoritativeItemId && target.value.itemId !== authoritativeItemId) {
      if (status === "streaming") return;
      target = ensureMessage({
        instanceId,
        sessionId: session.id,
        turnId: target.value.turnId,
        itemId: authoritativeItemId,
      }, streamId, generatedAt);
      activeMessage(instanceId, session.id).value = target;
    }
    if (target?.value.itemId && !authoritativeItemId && status === "streaming") {
      return;
    }
    if (text === undefined) {
      if (!target) clearActiveMessage(streamingSessionKey(instanceId, session.id));
      return;
    }
    if (!target) {
      target = ensureMessage({
        instanceId,
        sessionId: session.id,
        turnId: activeTurn?.id || session.activeTurnId || "",
        itemId: authoritativeItemId || "",
      }, streamId, generatedAt);
    }
    settleAuthoritative({
      identity: target.value,
      streamId,
      text,
      status,
      generatedAt,
    });
  }

  function reconciliationTarget(instanceId: string, session: AiSessionSummary) {
    const keys = keysBySession.get(streamingSessionKey(instanceId, session.id));
    if (!keys?.size) return undefined;
    const candidates = [...keys]
      .map((key) => messages.get(key))
      .filter((entry): entry is StreamingMessageRef => Boolean(entry));
    const turnId = session.activeTurnId || session.turns?.at(-1)?.id || session.latestTurnRef?.id;
    const matching = turnId
      ? candidates.filter((entry) => {
          const turn = session.turns?.find((candidate) => candidate.id === turnId);
          return entry.value.turnId === turnId || entry.value.turnId === turn?.providerTurnId
            || (!session.activeTurnId && !session.turns && entry.value.itemId === session.lastMessageItemId);
        })
      : candidates;
    if (turnId && !matching.length) return undefined;
    return (matching.length ? matching : candidates).sort((left, right) =>
      right.value.updatedAt.localeCompare(left.value.updatedAt),
    )[0];
  }

  function deleteMessage(key: string, updateActive = true) {
    const entry = messages.get(key);
    const current = entry?.value;
    if (!current) return;
    messages.delete(key);
    removeIndex(keysByInstance, current.instanceId, key);
    const sessionKey = streamingSessionKey(current.instanceId, current.sessionId);
    removeIndex(keysBySession, sessionKey, key);
    const active = activeMessages.get(sessionKey);
    if (updateActive && active?.value === entry) {
      const replacementKey = [...(keysBySession.get(sessionKey) || [])].at(-1);
      active.value = replacementKey ? messages.get(replacementKey) : undefined;
    }
  }

  function clearActiveMessagesForInstance(instanceId: string) {
    for (const sessionKey of activeSessionKeysByInstance.get(instanceId) || []) {
      clearActiveMessage(sessionKey);
    }
  }

  function clearActiveMessage(sessionKey: string) {
    const active = activeMessages.get(sessionKey);
    if (active?.value) active.value = undefined;
  }

  function dropActiveMessage(instanceId: string, sessionKey: string) {
    clearActiveMessage(sessionKey);
    activeMessages.delete(sessionKey);
    removeIndex(activeSessionKeysByInstance, instanceId, sessionKey);
  }

  return {
    message,
    activeMessage,
    appendDelta,
    applyActiveMessage,
    activeMessageNeedsRecovery,
    runningTurnMessageConflict,
    applyAuthoritativeTurnBody,
    settleAuthoritative,
    applySnapshot,
    applyAuthoritativeSnapshot,
    applyPatch,
    applyRemoved,
    replaceStream,
    cleanupSession,
    cleanupInstance,
    clear,
    size,
  };
}

export function streamingSessionKey(instanceId: string, sessionId: string) {
  return JSON.stringify([instanceId, sessionId]);
}

function addIndex(index: Map<string, Set<string>>, owner: string, key: string) {
  const keys = index.get(owner) || new Set<string>();
  keys.add(key);
  index.set(owner, keys);
}

function removeIndex(index: Map<string, Set<string>>, owner: string, key: string) {
  const keys = index.get(owner);
  if (!keys) return;
  keys.delete(key);
  if (!keys.size) index.delete(owner);
}

const streamingMessagesStore = createStreamingMessagesStore();

export function useStreamingMessagesStore() {
  return streamingMessagesStore;
}
