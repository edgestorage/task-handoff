import {
  TriggerRunChangedEventSchema,
  TriggerSessionChangedEventSchema,
  type SessionTrigger,
  type SessionTriggerDelta,
  type SessionTriggerSnapshot,
  type TriggerRunChangedEvent,
  type TriggerSessionChangedEvent,
} from "@task-handoff/protocol/triggers";

export type SessionTriggerProjection = {
  sessionId: string;
  revision: number;
  triggers: SessionTrigger[];
};

export type SessionTriggerRuntimeEvent =
  | { kind: "session"; payload: TriggerSessionChangedEvent }
  | { kind: "run"; payload: TriggerRunChangedEvent };

export function parseSessionTriggerRuntimeEvent(event: unknown): SessionTriggerRuntimeEvent | undefined {
  const session = TriggerSessionChangedEventSchema.safeParse(event);
  if (session.success) return { kind: "session", payload: session.data };
  const run = TriggerRunChangedEventSchema.safeParse(event);
  return run.success ? { kind: "run", payload: run.data } : undefined;
}

export function sessionTriggerProjection(snapshot: SessionTriggerSnapshot): SessionTriggerProjection {
  return {
    sessionId: snapshot.sessionId,
    revision: snapshot.revision,
    triggers: [...snapshot.triggers],
  };
}

export function applySessionTriggerDelta(
  projection: SessionTriggerProjection,
  delta: SessionTriggerDelta,
): SessionTriggerProjection {
  if (delta.sessionId !== projection.sessionId) {
    throw new Error(`Session trigger delta belongs to ${delta.sessionId}, not ${projection.sessionId}.`);
  }
  if (delta.revision < projection.revision) return projection;
  if (delta.syncRequired) {
    return {
      sessionId: projection.sessionId,
      revision: delta.revision,
      triggers: [...delta.upserts],
    };
  }
  const removed = new Set(delta.removedSessionTriggerIds);
  const upserts = new Map(delta.upserts.map((trigger) => [trigger.sessionTriggerId, trigger]));
  return {
    sessionId: projection.sessionId,
    revision: delta.revision,
    triggers: [
      ...projection.triggers.filter((trigger) => !removed.has(trigger.sessionTriggerId)).map((trigger) => upserts.get(trigger.sessionTriggerId) ?? trigger),
      ...[...upserts.values()].filter((trigger) => !projection.triggers.some((entry) => entry.sessionTriggerId === trigger.sessionTriggerId)),
    ],
  };
}

export function sessionTriggerRevisionGap(projection: SessionTriggerProjection, eventRevision: number) {
  return eventRevision > projection.revision + 1;
}
