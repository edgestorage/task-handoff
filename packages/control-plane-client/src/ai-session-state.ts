import {
  applyAiSessionStreamEvent,
  type AiSessionStreamApplyResult,
  type AiSessionStreamEvent,
  type AiSessionStatus,
  type AiSessionDetail,
  type AiSessionGoal,
  type AiSessionQueue,
  type AiSessionSummary,
  type AiSessionSummaryTurn,
  type AiSessionTurn,
  type AiSessionsState,
} from "@task-handoff/protocol/ai-sessions";
import type { ControlPlaneAiSessions } from "./ai-sessions.ts";

export type AiSessionStatusGroup = "waiting" | "problem" | "active" | "idle";
export type AiSessionStreamingMessageStatus = "streaming" | "complete" | "waiting" | "failed" | "interrupted";

export function waitForAiSessionAuthority(
  matches: () => boolean,
  subscribe: (notify: () => void) => () => void,
  timeoutMs = 1_200,
): Promise<boolean> {
  if (matches()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    const finish = (matched: boolean) => {
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(matched);
    };
    const check = () => { if (matches()) finish(true); };
    const timeout = setTimeout(() => finish(matches()), timeoutMs);
    unsubscribe = subscribe(check);
    check();
  });
}

export function aiSessionElapsedSeconds(
  startedAt: string | undefined,
  endedAt: string | undefined,
  active: boolean,
  now = Date.now(),
) {
  if (!startedAt || (!endedAt && !active)) return undefined;
  const startedAtMs = Date.parse(startedAt);
  const endedAtMs = endedAt ? Date.parse(endedAt) : now;
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs) || endedAtMs < startedAtMs) return undefined;
  return Math.floor((endedAtMs - startedAtMs) / 1_000);
}

export type AiSessionGoalClockAnchor = {
  seconds: number;
  observedAt: number;
  objective: string;
  status: AiSessionGoal["status"];
};

/**
 * Codex only persists goal usage at accounting boundaries (tool completion,
 * turn stop/abort). Keep the last authoritative snapshot as an anchor so the
 * UI can tick locally, and move the anchor only when that snapshot changes.
 * Periodic refreshes with unchanged usage must not rewind the local timer.
 */
export function updateAiSessionGoalClockAnchor(
  previous: AiSessionGoalClockAnchor | undefined,
  goal: Pick<AiSessionGoal, "objective" | "status" | "timeUsedSeconds"> | null | undefined,
  now = Date.now(),
): AiSessionGoalClockAnchor | undefined {
  if (!goal) return undefined;
  const seconds = Math.max(0, Math.floor(goal.timeUsedSeconds));
  if (
    !previous
    || previous.objective !== goal.objective
    || previous.status !== goal.status
    || previous.seconds !== seconds
  ) {
    return { seconds, observedAt: now, objective: goal.objective, status: goal.status };
  }
  return previous;
}

export function aiSessionGoalElapsedSeconds(
  goal: Pick<AiSessionGoal, "status" | "timeUsedSeconds"> | null | undefined,
  anchor: AiSessionGoalClockAnchor | undefined,
  now = Date.now(),
) {
  const snapshot = Math.max(0, Math.floor(goal?.timeUsedSeconds ?? 0));
  if (!goal || goal.status !== "active" || !anchor) return snapshot;
  return anchor.seconds + Math.max(0, Math.floor((now - anchor.observedAt) / 1_000));
}

export type AiSessionMessageIdentity = {
  instanceId: string;
  sessionId: string;
  turnId: string;
  itemId: string;
};

export function aiSessionMessageKey(identity: AiSessionMessageIdentity) {
  return JSON.stringify([identity.instanceId, identity.sessionId, identity.turnId, identity.itemId]);
}

export function appendAiSessionMessageDelta<T extends {
  receivedText: string;
  status: AiSessionStreamingMessageStatus;
  receivedAt?: string;
  settledAt?: string;
  updatedAt: string;
}>(current: T, delta: string, receivedAt: string): T {
  return {
    ...current,
    receivedText: current.receivedText + delta,
    status: "streaming",
    receivedAt,
    settledAt: undefined,
    updatedAt: receivedAt,
  };
}

export type AiSessionTerminalTurnAuthority = {
  itemId?: string;
  revision?: number;
  updatedAt?: string;
};

export type AiSessionMessageDeltaAction = "append" | "replace" | "ignore";

/**
 * Reconcile a text delta with the last authoritative Turn body. OpenCode can
 * emit a whole assistant part as one delta after the body already exposed that
 * text, so a repeated whole value is a replay and a longer value that starts
 * with the current text is a snapshot extension.
 */
export function reconcileAiSessionMessageDelta(
  current: { receivedText: string; authoritativeText?: string },
  delta: string,
): AiSessionMessageDeltaAction {
  if (current.authoritativeText === undefined) return "append";
  if (delta === current.receivedText || delta === current.authoritativeText) return "ignore";
  if (current.receivedText && delta.length > current.receivedText.length && delta.startsWith(current.receivedText)) {
    return "replace";
  }
  return "append";
}

export function aiSessionTerminalAuthorityIsOlder(
  authority: AiSessionTerminalTurnAuthority,
  revision: number | undefined,
  updatedAt: string | undefined,
): boolean {
  if (revision !== undefined && authority.revision !== undefined && revision !== authority.revision) {
    return revision < authority.revision;
  }
  if (updatedAt && authority.updatedAt && updatedAt !== authority.updatedAt) {
    return updatedAt < authority.updatedAt;
  }
  return false;
}

/** Per-session terminal Turn authority shared by the Web and mobile stores. */
export class AiSessionTerminalTurnAuthorityStore {
  private readonly authorities = new Map<string, Map<string, AiSessionTerminalTurnAuthority>>();

  get(sessionKey: string, turnId: string) {
    return this.authorities.get(sessionKey)?.get(turnId);
  }

  record(
    sessionKey: string,
    identities: readonly (string | undefined)[],
    itemId: string | undefined,
    revision: number | undefined,
    updatedAt: string | undefined,
  ) {
    const ids = [...new Set(identities.filter((value): value is string => Boolean(value)))];
    if (!ids.length) return;
    const byTurn = this.authorities.get(sessionKey) || new Map<string, AiSessionTerminalTurnAuthority>();
    const previous = ids.map((id) => byTurn.get(id)).find(Boolean);
    // A compact summary patch does not carry a Turn revision. Once a Turn body
    // has established the final item, keep that stronger identity instead of
    // letting a late summary downgrade it to an older assistant item.
    const keepStrongerItem = previous?.revision !== undefined && revision === undefined;
    const next: AiSessionTerminalTurnAuthority = {
      itemId: keepStrongerItem ? previous.itemId : itemId ?? previous?.itemId,
      revision: revision ?? previous?.revision,
      updatedAt: updatedAt ?? previous?.updatedAt,
    };
    for (const id of ids) byTurn.set(id, next);
    this.authorities.set(sessionKey, byTurn);
  }

  delete(sessionKey: string) {
    this.authorities.delete(sessionKey);
  }

  deleteTurn(sessionKey: string, turnId: string) {
    const byTurn = this.authorities.get(sessionKey);
    if (!byTurn) return;
    byTurn.delete(turnId);
    if (!byTurn.size) this.authorities.delete(sessionKey);
  }

  deleteWhere(predicate: (sessionKey: string) => boolean) {
    for (const key of this.authorities.keys()) {
      if (predicate(key)) this.authorities.delete(key);
    }
  }

  clear() {
    this.authorities.clear();
  }
}

export function aiSessionAuthoritativeMessageStatus(session: AiSessionSummary, turnStatus?: string): AiSessionStreamingMessageStatus {
  if (session.status === "failed" || turnStatus === "failed") return "failed";
  if (session.status === "waiting" || turnStatus === "waiting") return "waiting";
  if (session.status === "idle" || turnStatus === "completed") return "complete";
  return "streaming";
}

export function isAiSessionApprovalPending(session: AiSessionSummary) {
  return session.status === "waiting" && session.phase === "approval";
}

export function canInterruptAiSession(session: AiSessionSummary) {
  return Boolean(session.actions?.interrupt);
}

export function aiSessionStatusGroup(session: AiSessionSummary): AiSessionStatusGroup {
  if (session.status === "waiting") return "waiting";
  if (session.status === "failed") return "problem";
  if (session.status === "running") return "active";
  return "idle";
}

export function aiSessionPriority(session: AiSessionSummary) {
  if (session.status === "waiting") return 4;
  if (session.status === "failed") return 3;
  if (session.status === "running") return 2;
  if (session.status === "idle") return 1;
  return 0;
}

export function aiSessionStableSortKey(session: AiSessionSummary) {
  return [session.cwd || "", session.agent || "", session.providerSessionId || session.id].join("\u0000");
}

export function aiSessionLastUserMessageAt(session: AiSessionSummary) {
  if (session.lastUserMessageAt && Number.isFinite(Date.parse(session.lastUserMessageAt))) {
    return session.lastUserMessageAt;
  }
  let latestValue: string | undefined;
  let latestTime = 0;
  for (const turn of session.turns || []) {
    if (!turn.userPrompt?.trim() || !turn.startedAt) continue;
    const timestamp = Date.parse(turn.startedAt);
    if (!Number.isFinite(timestamp) || timestamp < latestTime) continue;
    latestValue = turn.startedAt;
    latestTime = timestamp;
  }
  if (latestValue) return latestValue;
  return session.userPrompt?.trim() && Number.isFinite(Date.parse(session.startedAt)) ? session.startedAt : undefined;
}

export function mergeAiSessionSummaryTurnsWithDetail(
  summaryTurns: readonly AiSessionSummaryTurn[] | undefined,
  detailTurns: readonly AiSessionTurn[] | undefined,
): Array<AiSessionSummaryTurn & Pick<AiSessionTurn, "userMessages">> | undefined {
  if (summaryTurns === undefined) return detailTurns?.map((turn) => ({ ...turn }));
  if (summaryTurns.length === 0) return [];
  if (!detailTurns?.length) return [...summaryTurns];
  const summaryById = new Map(summaryTurns.map((turn) => [turn.id, turn]));
  const merged = detailTurns.map((detail) => {
    const summary = summaryById.get(detail.id);
    if (!summary) return { ...detail };
    summaryById.delete(detail.id);
    return { ...summary, ...(detail.userMessages ? { userMessages: detail.userMessages } : {}) };
  });
  merged.push(...summaryTurns.filter((turn) => summaryById.has(turn.id)));
  return merged.slice(-50);
}

/**
 * Joins a compact list row with the latest cached HTTP detail. The detail may
 * belong to the previous revision while its replacement is loading, which
 * keeps one coherent detail snapshot visible instead of falling back to the
 * summary's intentionally empty detail fields. Older producers do not expose
 * detailRevision and still put the authoritative conversation fields in the
 * list row, so only enrich their Turn metadata.
 */
export function mergeAiSessionSummaryWithDetail<Summary extends AiSessionSummary>(
  summary: Summary,
  detail: AiSessionDetail | AiSessionStatus,
  turnBodies?: AiSessionStatus["turns"],
  detailIsCurrent = true,
): Summary {
  const legacyTurns = "turns" in detail ? detail.turns : undefined;
  const turns = turnBodies ?? legacyTurns;
  if (!summary.detailRevision) {
    const mergedTurns = mergeAiSessionSummaryTurnsWithDetail(summary.turns, turns);
    return { ...summary, turns: mergedTurns } as Summary;
  }
  return {
    ...summary,
    appBindingKeys: detail.appBindingKeys,
    cwd: detail.cwd,
    error: detail.error,
    providerMeta: detail.providerMeta,
    queue: detailIsCurrent ? detail.queue : mergeLiveQueueWithCachedItems(summary.queue, detail.queue),
    // The list projection never ships sub-agent rows either, so keep the
    // cached ones rendered until the newer detail replaces them.
    subAgents: detail.subAgents,
    turns,
  } as Summary;
}

/**
 * The compact list projection deliberately ships queue metadata only: revision,
 * pause state, and pending count stay live, while the items array is empty and
 * owned by the HTTP detail. When a mutation bumps the revision, the cached
 * detail turns stale for one round trip; reusing its items here keeps the queue
 * list mounted instead of letting the empty list summary unmount it and flash
 * the whole list. Revision-gated actions still read the live summary revision.
 */
function mergeLiveQueueWithCachedItems(live: AiSessionQueue, cached: AiSessionQueue): AiSessionQueue {
  if (!cached.items.length) return live;
  return {
    revision: live.revision,
    pendingCount: live.pendingCount,
    ...(live.paused ? { paused: true } : {}),
    items: cached.items,
  };
}

export function aiSessionLastUserMessageTime(session: AiSessionSummary) {
  const value = aiSessionLastUserMessageAt(session);
  return value ? Date.parse(value) : 0;
}

export function compareAiSessionsByLastUserMessage(left: AiSessionSummary, right: AiSessionSummary, sortByStatus = true) {
  if (sortByStatus) {
    const priorityDelta = aiSessionPriority(right) - aiSessionPriority(left);
    if (priorityDelta) return priorityDelta;
  }
  return aiSessionLastUserMessageTime(right) - aiSessionLastUserMessageTime(left);
}

export function sortedAiSessions<T extends AiSessionSummary>(sessions?: readonly T[]): T[] {
  return [...(sessions || [])].sort((left, right) => {
    const priorityDelta = aiSessionPriority(right) - aiSessionPriority(left);
    return priorityDelta || aiSessionStableSortKey(left).localeCompare(aiSessionStableSortKey(right));
  });
}

export function sortedAiSessionsByLastUserMessage<T extends AiSessionSummary>(sessions?: readonly T[], sortByStatus = true): T[] {
  return [...(sessions || [])].sort((left, right) => (
    compareAiSessionsByLastUserMessage(left, right, sortByStatus)
      || aiSessionStableSortKey(left).localeCompare(aiSessionStableSortKey(right))
  ));
}

export type AiSessionInboxEntry<T extends AiSessionSummary = AiSessionSummary> = {
  instanceId: string;
  instanceName?: string;
  session: T;
};

export function sortedAiSessionInboxEntries<T extends AiSessionSummary>(entries: readonly AiSessionInboxEntry<T>[]) {
  return [...entries].sort((left, right) => (
    compareAiSessionsByLastUserMessage(left.session, right.session, false)
      || left.instanceId.localeCompare(right.instanceId)
      || aiSessionStableSortKey(left.session).localeCompare(aiSessionStableSortKey(right.session))
  ));
}

export function redactedAiSessionError(session: Pick<AiSessionSummary, "status" | "error">) {
  if (session.status !== "failed" || !session.error) return undefined;
  return "Session failed. Open the desktop app for diagnostic details.";
}

type AiSessionDisplayPromptTurn = {
  userPrompt?: string;
  userMessages?: readonly { text: string; trigger?: { name?: string } }[];
};

export function aiSessionTurnDisplayPrompt(turn: AiSessionDisplayPromptTurn | undefined) {
  const messages = turn?.userMessages ?? [];
  const retained = messages
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join("\n\n");
  if (retained) return retained;
  const triggerName = messages
    .find((message) => message.trigger)?.trigger?.name?.trim();
  return triggerName || turn?.userPrompt?.trim() || "";
}

export type ControlPlaneAiSessionInstance = ControlPlaneAiSessions["instances"][number];

export function applyControlPlaneAiSessionStreamEvent(
  current: ControlPlaneAiSessionInstance | undefined,
  event: AiSessionStreamEvent,
): { result: AiSessionStreamApplyResult; entry?: ControlPlaneAiSessionInstance } {
  const projection: AiSessionsState | undefined = current ? {
    streamId: current.streamId,
    revision: current.revision ?? 0,
    lastEventAt: current.lastEventAt ?? current.aiSessions.updatedAt,
    snapshot: current.aiSessions,
  } : undefined;
  const result = applyAiSessionStreamEvent(projection, event);
  if (result.kind !== "applied") return { result, entry: current };
  return {
    result,
    entry: {
      instanceId: event.payload.meta.instanceId,
      streamId: result.projection.streamId,
      revision: result.projection.revision,
      lastEventAt: result.projection.lastEventAt,
      aiSessions: result.projection.snapshot,
    },
  };
}
