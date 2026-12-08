import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import type { SessionTrigger, TriggerSourceRef } from "@task-handoff/protocol/triggers";

type AiSessionSource = Extract<SessionTrigger["source"], { type: "ai-session" }>;
type SessionIdentity = Pick<AiSessionStatus, "id" | "storyId"> & { agent?: string };

export function observesAiSessionStatus(source: AiSessionSource) {
  return source.events === undefined || source.events.includes("status");
}

export function observesAiSessionMessage(source: AiSessionSource) {
  return source.events?.includes("message") === true;
}

export function sessionCanReadSource(target: SessionIdentity, source: SessionIdentity) {
  if (target.id === source.id) return true;
  return Boolean(target.storyId && source.storyId && target.storyId === source.storyId);
}

/**
 * Resolves the only source reference a local instance may persist for a new
 * exact AI Session listener. Missing selectors default to the receiving
 * session; they never fall back to observing the whole instance.
 */
export function resolveSessionTriggerSourceRef(input: {
  source: SessionTrigger["source"];
  sourceRef?: TriggerSourceRef;
  target: SessionIdentity;
  instanceId: string;
  allowCrossInstance?: boolean;
  resolveSessionById(sessionId: string): SessionIdentity | undefined;
  sourceSessionSupportsLiveMessages?(session: SessionIdentity): boolean;
}): TriggerSourceRef | undefined {
  if (input.source.type !== "ai-session") {
    if (input.sourceRef) {
      throw sourceError("TRIGGER_SOURCE_UNSUPPORTED", "sourceRef is only supported for ai-session trigger sources.", 400);
    }
    return undefined;
  }
  const sourceRef = input.sourceRef ?? { instanceId: input.instanceId, sessionId: input.target.id };
  if (sourceRef.instanceId !== input.instanceId) {
    if (input.allowCrossInstance !== true) {
      throw sourceError(
        "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
        "Cross-instance source sessions require an authorized Control Plane request.",
        409,
      );
    }
    if (!input.resolveSessionById(input.target.id)) {
      throw sourceError("TRIGGER_TARGET_SESSION_NOT_FOUND", `Receiving AI Session ${input.target.id} was not found.`, 404);
    }
    return sourceRef;
  }
  const target = input.resolveSessionById(input.target.id);
  if (!target) {
    throw sourceError("TRIGGER_TARGET_SESSION_NOT_FOUND", `Receiving AI Session ${input.target.id} was not found.`, 404);
  }
  const source = sourceRef.sessionId === target.id
    ? target
    : input.resolveSessionById(sourceRef.sessionId);
  if (!source) {
    throw sourceError("TRIGGER_SOURCE_SESSION_NOT_FOUND", `Source AI Session ${sourceRef.sessionId} was not found.`, 404);
  }
  if (source.id !== target.id && !sessionCanReadSource(target, source)) {
    throw sourceError(
      "TRIGGER_SOURCE_SESSION_FORBIDDEN",
      "The receiving AI Session is not authorized to read the selected source AI Session.",
      403,
    );
  }
  if (observesAiSessionMessage(input.source) && input.sourceSessionSupportsLiveMessages?.(source) !== true) {
    throw sourceError(
      "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED",
      `Source AI Session agent ${source.agent ?? "unknown"} does not provide authorized live message events.`,
      409,
    );
  }
  return sourceRef;
}

export function sourceError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}
