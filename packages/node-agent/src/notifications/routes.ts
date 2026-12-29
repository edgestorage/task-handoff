import { isAiSessionRootSession, type AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import {
  NotificationChangedEvent, NotificationExpiredEvent, NotificationInvocationSchema, NotificationPolicyChangedEvent,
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

export function createNodeNotifications(options: {
  store: NodeNotificationStore;
  authenticate: (instanceId: string, headers: Record<string, unknown>) => { config: { notificationToolsEnabled: boolean } };
  sessions: (instanceId: string) => readonly Session[];
  publish: (type: string, payload: { revision: number; notificationId?: string } | { expiredThrough: number }, instanceId?: string) => void;
}) {
  const { store, sessions, publish } = options;
  const authorize = ({ instanceId, sessionId }: NotificationScope) => store.policy().enabled
    && sessions(instanceId).some((session) => session.id === sessionId && isAiSessionRootSession(session));
  const service = new NodeNotificationService({
    store, authorize,
    quota: { windowMs: 60_000, perSession: 5, perNode: 60 },
    published: ({ instanceId, revision, notificationId }) => publish(NotificationChangedEvent, { revision, notificationId }, instanceId),
  });
  return { service, store, sessions, publish, authenticate: options.authenticate };
}

export function registerNotificationRoutes(app: FastifyInstance, options: ReturnType<typeof createNodeNotifications>) {
  const { store, sessions, publish, service } = options;
  const stop = store.watchExpiry((instanceId, expiredThrough) => publish(NotificationExpiredEvent, { expiredThrough }, instanceId));
  app.addHook("onClose", async () => stop());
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
    const instance = options.authenticate(id, request.headers);
    if (!instance.config.notificationToolsEnabled) {
      throw Object.assign(new Error("Notification tools are disabled for this instance."), { statusCode: 403, code: "AGENT_TOOL_DISABLED" });
    }
    const { clientRequestId, input } = NotificationInvocationSchema.parse(request.body);
    return { data: service.send({ instanceId: id, sessionId, invocationId: clientRequestId }, input) };
  });
}
