import {
  TriggerRunChangedEventSchema,
  TriggerScriptRuntimeChangedEventSchema,
  TriggerSessionChangedEventSchema,
  type SessionTriggerDelta,
  type SessionTriggerSnapshot,
  type SessionTriggerView,
  type TriggerRunChangedEvent,
  type TriggerScriptRuntimeChangedEvent,
  type TriggerSessionChangedEvent,
} from "@task-handoff/protocol/triggers";

export type SessionTriggerProjection = {
  sessionId: string;
  revision: number;
  triggers: SessionTriggerView[];
};

export type SessionTriggerRuntimeEvent =
  | { kind: "session"; payload: TriggerSessionChangedEvent }
  | { kind: "run"; payload: TriggerRunChangedEvent }
  | { kind: "script-runtime"; payload: TriggerScriptRuntimeChangedEvent };

export function parseSessionTriggerRuntimeEvent(event: unknown): SessionTriggerRuntimeEvent | undefined {
  const session = TriggerSessionChangedEventSchema.safeParse(event);
  if (session.success) return { kind: "session", payload: session.data };
  const run = TriggerRunChangedEventSchema.safeParse(event);
  if (run.success) return { kind: "run", payload: run.data };
  const scriptRuntime = TriggerScriptRuntimeChangedEventSchema.safeParse(event);
  return scriptRuntime.success ? { kind: "script-runtime", payload: scriptRuntime.data } : undefined;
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

export function scriptTriggerRuntimeRevisionGap(
  trigger: SessionTriggerView | undefined,
  runtimeRevision: number,
) {
  return runtimeRevision > (trigger?.scriptRuntime?.revision ?? 0) + 1;
}

export function applyScriptTriggerRuntimeEvent(
  projection: SessionTriggerProjection,
  event: TriggerScriptRuntimeChangedEvent,
): SessionTriggerProjection {
  if (event.sessionId !== projection.sessionId) {
    throw new Error(`Script trigger runtime event belongs to ${event.sessionId}, not ${projection.sessionId}.`);
  }
  const triggerIndex = projection.triggers.findIndex((trigger) => trigger.sessionTriggerId === event.sessionTriggerId);
  if (triggerIndex < 0) return projection;
  const trigger = projection.triggers[triggerIndex];
  if (event.scriptRuntime.revision <= (trigger.scriptRuntime?.revision ?? 0)) return projection;
  return {
    ...projection,
    triggers: projection.triggers.map((entry, index) => (
      index === triggerIndex ? { ...entry, scriptRuntime: event.scriptRuntime } : entry
    )),
  };
}
