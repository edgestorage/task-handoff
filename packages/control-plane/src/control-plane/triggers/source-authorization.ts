import type { AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import {
  aiSessionTimelineCapabilities,
  controlledInstanceTriggerCapabilities,
  type ControlledInstance,
} from "@task-handoff/protocol/control-plane";
import type {
  SessionTrigger,
  TriggerSourceRef,
  TriggerSourceV2,
} from "@task-handoff/protocol/triggers";
import {
  instanceScopeAllows,
  type ControlPlaneActor,
} from "../auth/authorization.ts";

type SessionIndexEntry = {
  instanceId: string;
  session: AiSessionSummary;
};

type SessionIndex = {
  instances: Array<{
    instanceId: string;
    aiSessions: { sessions: AiSessionSummary[] };
  }>;
};

export type SessionTriggerSourceAuthorizationOptions = {
  source: TriggerSourceV2;
  sourceRef?: TriggerSourceRef;
  targetInstanceId: string;
  targetSessionId: string;
  actor?: ControlPlaneActor;
  listAiSessions: (options?: { refresh?: boolean }) => Promise<SessionIndex>;
  requireInstance: (instanceId: string) => Promise<ControlledInstance>;
};

export async function authorizeSessionTriggerSource(options: SessionTriggerSourceAuthorizationOptions) {
  if (options.source.type !== "ai-session") return;
  const sourceRef = options.sourceRef ?? {
    instanceId: options.targetInstanceId,
    sessionId: options.targetSessionId,
  };
  const crossInstance = sourceRef.instanceId !== options.targetInstanceId;
  if (crossInstance) {
    const destination = await options.requireInstance(options.targetInstanceId);
    if (!controlledInstanceTriggerCapabilities(destination.capabilities).crossInstance) {
      throw sourceError(
        "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
        "The receiving instance does not support cross-instance session trigger sources.",
        409,
      );
    }
  }

  const findSessions = async (refresh: boolean) => sessionIndex(await options.listAiSessions({ refresh }));
  let index = await findSessions(false);
  let target = index.get(sessionKey(options.targetInstanceId, options.targetSessionId));
  let source = index.get(sessionKey(sourceRef.instanceId, sourceRef.sessionId));
  if (!target || !source) {
    index = await findSessions(true);
    target = index.get(sessionKey(options.targetInstanceId, options.targetSessionId));
    source = index.get(sessionKey(sourceRef.instanceId, sourceRef.sessionId));
  }
  if (!target) {
    throw sourceError(
      "TRIGGER_TARGET_SESSION_NOT_FOUND",
      `Receiving AI Session ${options.targetSessionId} was not found.`,
      404,
    );
  }
  if (!source) {
    throw sourceError(
      "TRIGGER_SOURCE_SESSION_NOT_FOUND",
      `Source AI Session ${sourceRef.sessionId} was not found.`,
      404,
    );
  }
  if (sourceRef.sessionId !== options.targetSessionId || crossInstance) {
    await assertActorCanReadSource(options.actor, sourceRef, options.requireInstance);
    if (!target.session.storyId || target.session.storyId !== source.session.storyId) {
      throw sourceError(
        "TRIGGER_SOURCE_DISCLOSURE_FORBIDDEN",
        "The receiving and source AI Sessions must belong to the same Story before source events can be disclosed.",
        403,
      );
    }
  }

  if (options.source.events?.includes("message")) {
    const sourceInstance = await options.requireInstance(sourceRef.instanceId);
    if (!aiSessionTimelineCapabilities(sourceInstance.capabilities).liveItemAgents.includes(source.session.agent)) {
      throw sourceError(
        "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED",
        `Source AI Session agent ${source.session.agent} does not provide authorized live message events.`,
        409,
      );
    }
  }
}

export function sessionTriggerSourceRef(trigger: Pick<SessionTrigger, "target" | "source" | "sourceRef">) {
  if (trigger.source.type !== "ai-session") return undefined;
  return trigger.sourceRef;
}

async function assertActorCanReadSource(
  actor: ControlPlaneActor | undefined,
  sourceRef: TriggerSourceRef,
  requireInstance: (instanceId: string) => Promise<ControlledInstance>,
) {
  if (!actor || actor.type === "system") return;
  if (actor.type === "chat-bridge") {
    throw sourceError(
      "TRIGGER_SOURCE_SESSION_FORBIDDEN",
      "Chat bridge callers cannot disclose another AI Session as a trigger source.",
      403,
    );
  }
  if (!actor.permissionIds.includes("ai-sessions:read")) {
    throw sourceError(
      "TRIGGER_SOURCE_SESSION_FORBIDDEN",
      "Reading the selected source AI Session requires AI Session read permission.",
      403,
    );
  }
  const instance = await requireInstance(sourceRef.instanceId);
  if (!instanceScopeAllows(actor.nodeScope, actor.instanceScope, instance.id, instance.nodeId)) {
    throw sourceError(
      "TRIGGER_SOURCE_SESSION_FORBIDDEN",
      "The selected source AI Session is outside the caller's instance scope.",
      403,
    );
  }
}

function sessionIndex(index: SessionIndex) {
  const sessions = new Map<string, SessionIndexEntry>();
  for (const entry of index.instances) {
    for (const session of entry.aiSessions.sessions) {
      sessions.set(sessionKey(entry.instanceId, session.id), { instanceId: entry.instanceId, session });
    }
  }
  return sessions;
}

function sessionKey(instanceId: string, sessionId: string) {
  return `${instanceId}\u0000${sessionId}`;
}

function sourceError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}
