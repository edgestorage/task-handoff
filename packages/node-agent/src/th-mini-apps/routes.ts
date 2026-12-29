import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  ThMiniAppBridgeBindingSchema,
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppLifecycleInputSchema,
  ThMiniAppFrontendFileExpectationSchema,
  ThMiniAppOpenInputSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppUpdateInputSchema,
} from "@task-handoff/protocol/th-mini-app-internal";
import type { ThMiniAppService } from "./service.ts";
import type { ThMiniAppDebugService } from "./debug-service.ts";
import {
  TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER,
  ThMiniAppDebugHostRequestInputSchema,
} from "@task-handoff/protocol/th-mini-app-debug";
import {
  projectThMiniAppEventsPage,
  projectThMiniAppOpeningLease,
  projectThMiniAppRecord,
  projectThMiniAppSnapshot,
} from "./project.ts";
import {
  ThMiniAppAgentInvocationClaimInputSchema,
  ThMiniAppAgentInvocationResultInputSchema,
  ThMiniAppSessionWidgetDismissInputSchema,
} from "@task-handoff/protocol/th-mini-app-widget";
import { ThMiniAppStoreInstallCommandSchema } from "@task-handoff/protocol/th-mini-app-store-internal";

const InstanceParamsSchema = z.object({ id: z.string().trim().min(1).max(160) });
const InstanceSessionParamsSchema = InstanceParamsSchema.extend({
  sessionId: z.string().trim().min(1).max(160),
});
const AppParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
  appId: z.string().trim().min(1).max(160),
});
const FrontendFileParamsSchema = AppParamsSchema.extend({
  "*": z.string().trim().min(1).max(4_096),
});
const FrontendFileQuerySchema = ThMiniAppFrontendFileExpectationSchema.extend({
  revision: z.coerce.number().int().positive(),
});
const LeaseParamsSchema = AppParamsSchema.extend({ leaseId: z.string().trim().min(1).max(160) });
const BridgeParamsSchema = AppParamsSchema.extend({ sessionId: z.string().trim().min(1).max(160) });
const DebugRequestParamsSchema = AppParamsSchema.extend({ requestRef: z.string().trim().min(1).max(240) });
const DebugSessionParamsSchema = AppParamsSchema.extend({ debugSessionRef: z.string().trim().min(1).max(240) });
const DebugTargetParamsSchema = AppParamsSchema.extend({ targetRef: z.string().trim().min(1).max(240) });
const DebugSocketQuerySchema = z.object({ token: z.string().trim().min(1).max(512) });
const DebugRequestSchema = z.object({}).passthrough();
const TrustedDebugActorSchema = z.string().trim().min(1).max(240);
const TrustedDebugOriginSchema = z.string().url().max(4_096);
const EventsQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(1_000).optional(),
});
const BridgeStartSchema = ThMiniAppBridgeBindingSchema.pick({
  sessionId: true,
  actorRef: true,
  viewId: true,
}).extend({
  expectedRevision: z.number().int().positive(),
  frontendDigest: z.string().trim().min(1).max(128),
});
const BridgeRequestSchema = <T extends z.ZodType>(input: T) => z.object({ binding: ThMiniAppBridgeBindingSchema, input });
const BridgeInvokeRequestSchema = BridgeRequestSchema(ThMiniAppBridgeInvokeInputSchema);
const BridgeCancelRequestSchema = BridgeRequestSchema(ThMiniAppBridgeCancelInputSchema);
const BridgeCloseRequestSchema = z.object({ binding: ThMiniAppBridgeBindingSchema });

function sendFrontendError(reply: FastifyReply, error: unknown) {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  return reply.code(typeof record.statusCode === "number" ? record.statusCode : 400).send({
    error: {
      code: typeof record.code === "string" ? record.code : "TH_MINI_APP_FRONTEND_INVALID",
      message: error instanceof Error ? error.message : String(error),
      ...(record.details && typeof record.details === "object" && !Array.isArray(record.details) ? { details: record.details } : {}),
    },
  });
}

export function registerThMiniAppRoutes(
  app: FastifyInstance,
  thMiniApps: ThMiniAppService,
  options: { enabled: boolean; debug?: ThMiniAppDebugService },
) {
  if (!options.enabled) {
    const featureDisabled = async () => ({
      error: { code: "feature_disabled", message: "TH Mini Apps are disabled for this TaskHandoff deployment." },
    });
    app.all("/api/node-agent/instances/:id/th-mini-apps", async (_request, reply) => reply.code(403).send(await featureDisabled()));
    app.all("/api/node-agent/instances/:id/th-mini-apps/*", async (_request, reply) => reply.code(403).send(await featureDisabled()));
    return;
  }
  app.get("/api/node-agent/instances/:id/th-mini-apps", async (request) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    return { data: projectThMiniAppSnapshot(await thMiniApps.snapshot(id)) };
  });

  app.get("/api/node-agent/instances/:id/th-mini-apps/events", async (request) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    const { after, limit } = EventsQuerySchema.parse(request.query || {});
    return { data: projectThMiniAppEventsPage(await thMiniApps.eventsAfter(id, after, limit)) };
  });

  app.get("/api/node-agent/instances/:id/th-mini-apps/widgets", async (request) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    return { data: await thMiniApps.widgetEligibility(id) };
  });

  app.get("/api/node-agent/instances/:id/th-mini-apps/:appId/agent-tools", async (request) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    return { data: await thMiniApps.agentToolCatalog(id, appId) };
  });

  app.get("/api/node-agent/instances/:id/ai-sessions/:sessionId/th-mini-app-widget", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await thMiniApps.sessionWidget(id, sessionId) };
  });

  app.delete("/api/node-agent/instances/:id/ai-sessions/:sessionId/th-mini-app-widget", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    const input = ThMiniAppSessionWidgetDismissInputSchema.parse(request.body || {});
    return { data: await thMiniApps.dismissSessionWidget(id, sessionId, input.expectedRevision) };
  });

  app.get("/api/node-agent/instances/:id/ai-sessions/:sessionId/th-mini-app-widget/invocations", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await thMiniApps.agentInvocationSnapshot(id, sessionId) };
  });

  app.post("/api/node-agent/instances/:id/ai-sessions/:sessionId/th-mini-app-widget/invocations/claim", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return {
      data: await thMiniApps.claimAgentInvocation(
        id,
        sessionId,
        ThMiniAppAgentInvocationClaimInputSchema.parse({ ...(request.body as Record<string, unknown> || {}), sessionId }),
      ),
    };
  });

  app.post("/api/node-agent/instances/:id/ai-sessions/:sessionId/th-mini-app-widget/invocations/result", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await thMiniApps.completeAgentInvocation(id, sessionId, ThMiniAppAgentInvocationResultInputSchema.parse(request.body || {})) };
  });

  app.get("/api/node-agent/instances/:id/th-mini-apps/settings", async (request) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    return { data: await thMiniApps.settings(id) };
  });

  app.patch("/api/node-agent/instances/:id/th-mini-apps/settings", async (request) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    return { data: await thMiniApps.updateSettings(id, ThMiniAppSettingsUpdateInputSchema.parse(request.body || {})) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps", async (request, reply) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    const record = await thMiniApps.create(id, ThMiniAppCreateInputSchema.parse(request.body));
    return reply.code(201).send({ data: projectThMiniAppRecord(record) });
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/store/install", async (request, reply) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    const command = ThMiniAppStoreInstallCommandSchema.parse(request.body);
    const result = await thMiniApps.installFromStore(id, command);
    return reply.code(result.created && !result.replayed ? 201 : 200).send({
      data: {
        app: projectThMiniAppRecord(result.record),
        created: result.created,
        replayed: result.replayed,
      },
    });
  });

  app.patch("/api/node-agent/instances/:id/th-mini-apps/:appId", async (request) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    return { data: projectThMiniAppRecord(await thMiniApps.update(id, appId, ThMiniAppUpdateInputSchema.parse(request.body))) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/lifecycle", async (request) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    return { data: projectThMiniAppRecord(await thMiniApps.lifecycle(id, appId, ThMiniAppLifecycleInputSchema.parse(request.body))) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/clear-temporary", async (request) => {
    const { id } = InstanceParamsSchema.parse(request.params);
    return { data: { removed: (await thMiniApps.reconcileRetention(id, true)).length } };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/archive", async (request) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    return { data: projectThMiniAppRecord(await thMiniApps.archive(id, appId)) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/restore", async (request) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    return { data: projectThMiniAppRecord(await thMiniApps.restore(id, appId)) };
  });

  app.delete("/api/node-agent/instances/:id/th-mini-apps/:appId", async (request) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    await thMiniApps.remove(id, appId);
    return { data: { deleted: true } };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/bridge/sessions", async (request, reply) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    const input = BridgeStartSchema.parse(request.body);
    return reply.code(201).send({
      data: await thMiniApps.createBridgeSession(id, appId, input),
    });
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/invoke", async (request) => {
    const { id, appId, sessionId } = BridgeParamsSchema.parse(request.params);
    const { binding, input } = BridgeInvokeRequestSchema.parse(request.body);
    assertBridgePath(appId, sessionId, binding);
    return { data: await thMiniApps.invokeBridge(id, appId, binding, input) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/cancel", async (request) => {
    const { id, appId, sessionId } = BridgeParamsSchema.parse(request.params);
    const { binding, input } = BridgeCancelRequestSchema.parse(request.body);
    assertBridgePath(appId, sessionId, binding);
    return { data: await thMiniApps.cancelBridge(id, appId, binding, input) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/catalog", async (request) => {
    const { id, appId, sessionId } = BridgeParamsSchema.parse(request.params);
    const { binding } = BridgeCloseRequestSchema.parse(request.body);
    assertBridgePath(appId, sessionId, binding);
    return { data: await thMiniApps.catalogBridge(id, appId, binding) };
  });

  app.delete("/api/node-agent/instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId", async (request) => {
    const { id, appId, sessionId } = BridgeParamsSchema.parse(request.params);
    const { binding } = BridgeCloseRequestSchema.parse(request.body);
    assertBridgePath(appId, sessionId, binding);
    return { data: await thMiniApps.closeBridgeSession(id, appId, binding) };
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/openings", async (request, reply) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    const lease = await thMiniApps.acquireOpening(id, appId, ThMiniAppOpenInputSchema.parse(request.body));
    return reply.code(201).send({ data: projectThMiniAppOpeningLease(lease) });
  });

  app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/openings/:leaseId/renew", async (request) => {
    const { id, appId, leaseId } = LeaseParamsSchema.parse(request.params);
    return { data: projectThMiniAppOpeningLease(await thMiniApps.renewOpening(id, appId, leaseId)) };
  });

  app.delete("/api/node-agent/instances/:id/th-mini-apps/:appId/openings/:leaseId", async (request) => {
    const { id, appId, leaseId } = LeaseParamsSchema.parse(request.params);
    return { data: { released: await thMiniApps.releaseOpening(id, appId, leaseId) } };
  });

  if (options.debug) {
    const debug = options.debug;
    app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/requests", async (request, reply) => {
      const { id, appId } = AppParamsSchema.parse(request.params);
      const input = ThMiniAppDebugHostRequestInputSchema.parse(request.body || {});
      const debugRequest = await debug.requestHost(id, appId, input, trustedDebugActor(request));
      return reply.code(201).send({ data: debugRequest });
    });

    app.get("/api/node-agent/instances/:id/th-mini-apps/debug/requests", async (request) => {
      const { id } = InstanceParamsSchema.parse(request.params);
      return { data: debug.requestSnapshot(id, trustedDebugControlPlane(request)) };
    });

    app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/requests/:requestRef/claim", async (request) => {
      const { id, appId, requestRef } = DebugRequestParamsSchema.parse(request.params);
      return {
        data: debug.claim(
          id,
          appId,
          { ...DebugRequestSchema.parse(request.body || {}), requestRef },
          trustedDebugActor(request),
          trustedDebugControlPlane(request),
        ),
      };
    });

    app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/requests/:requestRef/deny", async (request) => {
      const { id, appId, requestRef } = DebugRequestParamsSchema.parse(request.params);
      return { data: debug.deny(id, appId, requestRef, trustedDebugControlPlane(request)) };
    });

    app.post("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/requests/:requestRef/activate", async (request) => {
      const { id, appId, requestRef } = DebugRequestParamsSchema.parse(request.params);
      const body = DebugRequestSchema.parse(request.body || {});
      return {
        data: await debug.activate(
          id,
          appId,
          { ...body, requestRef },
          trustedDebugActor(request),
          trustedDebugOrigin(request),
          trustedDebugControlPlane(request),
        ),
      };
    });

    app.delete("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/sessions/:debugSessionRef", async (request) => {
      const { id, appId, debugSessionRef } = DebugSessionParamsSchema.parse(request.params);
      const session = debug.session(debugSessionRef);
      if (!session || session.binding.instanceId !== id || session.binding.appId !== appId) {
        throw Object.assign(new Error("The TH Mini App debug session was not found."), {
          code: "TH_MINI_APP_DEBUG_SESSION_NOT_FOUND",
          statusCode: 404,
        });
      }
      return {
        data: {
          closed: debug.closeSession(
            debugSessionRef,
            "closed",
            trustedDebugActor(request),
            trustedDebugControlPlane(request),
          ),
        },
      };
    });

    app.get("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/host/:targetRef", { websocket: true }, (socket, request) => {
      try {
        const { id, appId, targetRef } = DebugTargetParamsSchema.parse(request.params);
        const { token } = DebugSocketQuerySchema.parse(request.query || {});
        debug.attachHostSocket({ instanceId: id, appId, targetRef, token, socket });
      } catch (error) {
        socket.close(4001, error instanceof Error ? error.message.slice(0, 120) : "TH Mini App debug host rejected.");
      }
    });

    app.get("/api/node-agent/instances/:id/th-mini-apps/:appId/debug/cdp/:targetRef", { websocket: true }, (socket, request) => {
      try {
        const { id, appId, targetRef } = DebugTargetParamsSchema.parse(request.params);
        const { token } = DebugSocketQuerySchema.parse(request.query || {});
        debug.attachCdpSocket({ instanceId: id, appId, targetRef, token, socket });
      } catch (error) {
        socket.close(4001, error instanceof Error ? error.message.slice(0, 120) : "TH Mini App CDP target rejected.");
      }
    });
  }

  app.get("/api/node-agent/instances/:id/th-mini-apps/:appId/frontend", async (request, reply) => {
    const { id, appId } = AppParamsSchema.parse(request.params);
    try {
      return { data: await thMiniApps.frontendDelivery(id, appId) };
    } catch (error) {
      return sendFrontendError(reply, error);
    }
  });

  app.get<{ Params: { id: string; appId: string; "*": string } }>(
    "/api/node-agent/instances/:id/th-mini-apps/:appId/frontend/files/*",
    async (request, reply) => {
      const { id, appId, "*": filePath } = FrontendFileParamsSchema.parse(request.params);
      const expected = FrontendFileQuerySchema.parse(request.query || {});
      try {
        const file = await thMiniApps.frontendFile(id, appId, filePath, expected);
        return reply
          .header("cache-control", "private, no-store")
          .header("content-type", file.contentType)
          .header("content-security-policy", "sandbox")
          .header("x-content-type-options", "nosniff")
          .header("x-th-mini-app-file-digest", file.digest)
          .send(file.bytes);
      } catch (error) {
        return sendFrontendError(reply, error);
      }
    },
  );
}

function assertBridgePath(appId: string, sessionId: string, binding: { appId: string; sessionId: string }) {
  if (binding.appId !== appId || binding.sessionId !== sessionId) {
    throw Object.assign(new Error("Bridge session identity does not match the requested route."), {
      code: "TH_MINI_APP_BRIDGE_SESSION_MISMATCH",
      statusCode: 404,
    });
  }
}

function trustedDebugActor(request: { headers: Record<string, unknown> }) {
  return TrustedDebugActorSchema.parse(request.headers["x-task-handoff-debug-actor-ref"]);
}

function trustedDebugOrigin(request: { headers: Record<string, unknown> }) {
  return TrustedDebugOriginSchema.parse(request.headers["x-task-handoff-debug-public-origin"]);
}

function trustedDebugControlPlane(request: { headers: Record<string, unknown> }) {
  return TrustedDebugActorSchema.parse(request.headers[TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER]);
}
