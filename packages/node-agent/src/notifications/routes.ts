import { isAiSessionRootSession, type AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import {
  NotificationChangedEvent, NotificationInvocationSchema, NotificationPolicyChangedEvent,
  NotificationPolicyMutationSchema, NodeNotificationQuerySchema,
  type NotificationScope,
} from "@task-handoff/protocol/node-notifications";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { NodeNotificationService } from "./service.ts";
import type { NodeNotificationStore } from "./store.ts";

type Session = Pick<AiSessionSummary, "id" | "lineage">;
const instanceParams = z.object({ id: z.string().min(1) });
const sendParams = instanceParams.extend({ sessionId: z.string().min(1) });
const policyPath = "/api/node-agent/settings/notifications";

export function registerNotificationRoutes(app: FastifyInstance, options: {
  store: NodeNotificationStore;
  authenticate: (instanceId: string, headers: Record<string, unknown>) => void;
  sessions: (instanceId: string) => readonly Session[];
  publish: (type: string, payload: { revision: number; notificationId?: string }, instanceId?: string) => void;
}) {
  const { store, sessions, publish } = options;
  const authorize = ({ instanceId, sessionId }: NotificationScope) => store.policy().enabled
    && sessions(instanceId).some((session) => session.id === sessionId && isAiSessionRootSession(session));
  const service = new NodeNotificationService({
    store, authorize,
    quota: { windowMs: 60_000, perSession: 5, perNode: 60 },
    published: ({ instanceId, revision, notificationId }) => publish(NotificationChangedEvent, { revision, notificationId }, instanceId),
  });
  app.get(policyPath, async () => ({ data: store.policy() }));
  app.patch(policyPath, async (request) => {
    const mutation = NotificationPolicyMutationSchema.safeParse(request.body);
    if (!mutation.success) throw Object.assign(new Error("Invalid node notification policy."), { statusCode: 400, code: "INVALID_NOTIFICATION_POLICY" });
    const data = store.updatePolicy(mutation.data);
    publish(NotificationPolicyChangedEvent, { revision: data.revision });
    return { data };
  });
  app.get("/api/node-agent/instances/:id/notifications", async (request) => {
    const { id } = instanceParams.parse(request.params);
    sessions(id);
    return { data: store.page({ instanceId: id, ...NodeNotificationQuerySchema.parse(request.query) }) };
  });
  app.post("/api/node-agent/instances/:id/ai-sessions/:sessionId/notifications", async (request) => {
    const { id, sessionId } = sendParams.parse(request.params);
    options.authenticate(id, request.headers);
    const { clientRequestId, input } = NotificationInvocationSchema.parse(request.body);
    return { data: service.send({ instanceId: id, sessionId, invocationId: clientRequestId }, input) };
  });
}
