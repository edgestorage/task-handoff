import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import {
  aiSessionTimelineCapabilities,
  controlledInstanceTriggerCapabilities,
  type ControlledInstance,
} from "@task-handoff/protocol/control-plane";
import {
  SessionTriggerSourceAuthorizationInputSchema,
  SessionTriggerSourceAuthorizationResultSchema,
  type SessionTriggerSourceAuthorizationResult,
} from "@task-handoff/protocol/session-trigger-agent-tools";
import type { TriggerSourceRef, TriggerSourceV2 } from "@task-handoff/protocol/triggers";
import type { AiSessionProjectionReader } from "./events.ts";
import type { NodeAgentState } from "./state.ts";

type SessionTriggerSourceAuthorizationOptions = {
  state: NodeAgentState;
  destination: ControlledInstance;
  sessionId: string;
  source: TriggerSourceV2;
  sourceRef: TriggerSourceRef;
  aiSessionProjection?: AiSessionProjectionReader;
};

export function authorizeSessionTriggerAgentToolSource(
  options: SessionTriggerSourceAuthorizationOptions,
): SessionTriggerSourceAuthorizationResult {
  if (options.source.type !== "ai-session") {
    throw sourceError("TRIGGER_SOURCE_UNSUPPORTED", "sourceRef is only supported for ai-session trigger sources.", 400);
  }
  if (!controlledInstanceTriggerCapabilities(options.destination.capabilities).crossInstance) {
    throw sourceError(
      "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
      "The receiving instance does not support cross-instance session trigger sources.",
      409,
    );
  }
  if (options.sourceRef.instanceId === options.destination.id) {
    throw sourceError(
      "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
      "Cross-instance source authorization requires a different source instance.",
      409,
    );
  }

  const target = sessionSummary(options.destination, options.sessionId, options.aiSessionProjection);
  if (!target) {
    throw sourceError(
      "TRIGGER_TARGET_SESSION_NOT_FOUND",
      `Receiving AI Session ${options.sessionId} was not found.`,
      404,
    );
  }
  const sourceInstance = options.state.listInstances()
    .find((instance) => instance.id === options.sourceRef.instanceId);
  const source = sourceInstance
    ? sessionSummary(sourceInstance, options.sourceRef.sessionId, options.aiSessionProjection)
    : undefined;
  if (!sourceInstance || !source) {
    throw sourceError(
      "TRIGGER_SOURCE_SESSION_NOT_FOUND",
      `Source AI Session ${options.sourceRef.sessionId} was not found.`,
      404,
    );
  }
  if (!target.storyId || target.storyId !== source.storyId) {
    throw sourceError(
      "TRIGGER_SOURCE_DISCLOSURE_FORBIDDEN",
      "The receiving and source AI Sessions must belong to the same Story before source events can be disclosed.",
      403,
    );
  }
  if (options.source.events?.includes("message")) {
    const liveItemAgents = aiSessionTimelineCapabilities(sourceInstance.capabilities).liveItemAgents;
    if (!liveItemAgents.includes(source.agent)) {
      throw sourceError(
        "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED",
        `Source AI Session agent ${source.agent} does not provide authorized live message events.`,
        409,
      );
    }
  }
  return { authorized: true };
}

export function registerSessionTriggerSourceAuthorizationRoutes(
  app: FastifyInstance,
  state: NodeAgentState,
  options: { aiSessionProjection?: AiSessionProjectionReader } = {},
) {
  app.post("/api/node-agent/instances/:id/session-trigger-agent-tools/authorize", async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(160) }).parse(request.params);
    const destination = state.authenticateInstance(id, bearerToken(request.headers));
    const input = SessionTriggerSourceAuthorizationInputSchema.parse(request.body ?? {});
    return {
      data: SessionTriggerSourceAuthorizationResultSchema.parse(
        authorizeSessionTriggerAgentToolSource({
          state,
          destination,
          sessionId: input.sessionId,
          source: input.source,
          sourceRef: input.sourceRef,
          aiSessionProjection: options.aiSessionProjection,
        }),
      ),
    };
  });
}

function sessionSummary(
  instance: ControlledInstance,
  sessionId: string,
  projection?: AiSessionProjectionReader,
): AiSessionSummary | undefined {
  const snapshot = projection?.aiSessionSnapshot(instance.id) ?? instance.aiSessions;
  return snapshot.sessions.find((session) => session.id === sessionId);
}

function bearerToken(headers: { authorization?: string }) {
  return headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
}

function sourceError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}
