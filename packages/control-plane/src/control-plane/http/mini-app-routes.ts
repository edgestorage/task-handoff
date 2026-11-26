import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  MiniAppBridgeAiSessionCreateInputSchema,
  MiniAppBridgeAiSessionListInputSchema,
  MiniAppBridgeAiSessionReadInputSchema,
  MiniAppBridgeAiSessionTurnReadInputSchema,
  MiniAppBridgeFileReadInputSchema,
  MiniAppBridgeScriptExecuteInputSchema,
  MiniAppBridgeScriptRunInputSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppCreateInputSchema,
  MiniAppFrontendFileExpectationSchema,
  MiniAppOpenInputSchema,
  MiniAppSettingsUpdateInputSchema,
  MiniAppUpdateInputSchema,
} from "@task-handoff/protocol/mini-apps";
import type { ControlPlaneService } from "../application/service.ts";
import { assertCan, type ControlPlaneActor } from "../auth/authorization.ts";
import { assertRequestInstanceVisible } from "./access-projection.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";

const MiniAppParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
  appId: z.string().trim().min(1).max(160),
}).strict();
const MiniAppLeaseParamsSchema = MiniAppParamsSchema.extend({
  leaseId: z.string().trim().min(1).max(160),
}).strict();
const MiniAppFileParamsSchema = MiniAppParamsSchema.extend({
  "*": z.string().min(1).max(4_096),
}).strict();
const MiniAppFileQuerySchema = MiniAppFrontendFileExpectationSchema.extend({
  revision: z.coerce.number().int().positive(),
}).strict();
const MiniAppEventsQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(1_000).optional(),
}).strict();
const MiniAppBridgeParamsSchema = MiniAppParamsSchema.extend({
  sessionId: z.string().trim().min(1).max(160),
}).strict();

function miniAppBridgeActorRef(actor: ControlPlaneActor | undefined) {
  if (!actor) {
    throw Object.assign(new Error("Authentication is required."), {
      statusCode: 401,
      code: "CONTROL_PLANE_AUTH_REQUIRED",
    });
  }
  const identity = actor.type === "user"
    ? ["user", actor.userId, actor.identityId]
    : actor.type === "cloud-account"
      ? ["cloud", actor.ownerAccountId, actor.accountId, actor.shareGrantId || "owner", actor.deviceSessionId]
      : actor.type === "system"
        ? ["system", actor.reason]
        : undefined;
  if (!identity) {
    throw Object.assign(new Error("Interactive Bridge access is not available for this actor."), {
      statusCode: 403,
      code: "MINI_APP_BRIDGE_ACTOR_UNSUPPORTED",
    });
  }
  return `actor_${crypto.createHash("sha256").update(identity.join("\0")).digest("hex").slice(0, 48)}`;
}

export function registerMiniAppRoutes(app: FastifyInstance, service: ControlPlaneService) {
  const authorizeBridge = async (request: Parameters<typeof controlPlaneRequestActor>[0]) => {
    const id = z.string().trim().min(1).max(160).parse((request.params as { id?: unknown }).id);
    const actor = controlPlaneRequestActor(request);
    if (!actor) return miniAppBridgeActorRef(actor);
    const instance = await assertRequestInstanceVisible(service, request, id);
    assertCan(actor, "interactive-access", { type: "instance", id, instanceId: id, nodeId: instance.nodeId });
    return miniAppBridgeActorRef(actor);
  };

  app.get("/api/controlled-instances/:id/mini-apps", async (request) => {
    const { id } = MiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.miniAppSnapshot(id) };
  });

  app.get("/api/controlled-instances/:id/mini-apps/events", async (request) => {
    const { id } = MiniAppParamsSchema.pick({ id: true }).parse(request.params);
    const { after, limit } = MiniAppEventsQuerySchema.parse(request.query || {});
    return { data: await service.miniAppEvents(id, after, limit) };
  });

  app.get("/api/controlled-instances/:id/mini-apps/settings", async (request) => {
    const { id } = MiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.miniAppSettings(id) };
  });

  app.patch("/api/controlled-instances/:id/mini-apps/settings", async (request) => {
    const { id } = MiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.updateMiniAppSettings(id, MiniAppSettingsUpdateInputSchema.parse(request.body || {})) };
  });

  app.post("/api/controlled-instances/:id/mini-apps", async (request, reply) => {
    const { id } = MiniAppParamsSchema.pick({ id: true }).parse(request.params);
    const record = await service.createMiniApp(id, MiniAppCreateInputSchema.parse(request.body));
    return reply.code(201).send({ data: record });
  });

  app.patch("/api/controlled-instances/:id/mini-apps/:appId", async (request) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    return { data: await service.updateMiniApp(id, appId, MiniAppUpdateInputSchema.parse(request.body)) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/archive", async (request) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    return { data: await service.archiveMiniApp(id, appId) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/restore", async (request) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    return { data: await service.restoreMiniApp(id, appId) };
  });

  app.delete("/api/controlled-instances/:id/mini-apps/:appId", async (request) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    return { data: await service.deleteMiniApp(id, appId) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/openings", async (request, reply) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    const lease = await service.acquireMiniAppOpening(id, appId, MiniAppOpenInputSchema.parse(request.body));
    return reply.code(201).send({ data: lease });
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/openings/:leaseId/renew", async (request) => {
    const { id, appId, leaseId } = MiniAppLeaseParamsSchema.parse(request.params);
    return { data: await service.renewMiniAppOpening(id, appId, leaseId) };
  });

  app.delete("/api/controlled-instances/:id/mini-apps/:appId/openings/:leaseId", async (request) => {
    const { id, appId, leaseId } = MiniAppLeaseParamsSchema.parse(request.params);
    return { data: await service.releaseMiniAppOpening(id, appId, leaseId) };
  });

  app.get("/api/controlled-instances/:id/mini-apps/:appId/frontend", async (request) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    return { data: await service.miniAppFrontendDelivery(id, appId) };
  });

  app.get<{ Params: { id: string; appId: string; "*": string } }>(
    "/api/controlled-instances/:id/mini-apps/:appId/frontend/files/*",
    async (request, reply) => {
      const { id, appId, "*": filePath } = MiniAppFileParamsSchema.parse(request.params);
      const expected = MiniAppFileQuerySchema.parse(request.query || {});
      const file = await service.miniAppFrontendFile(id, appId, filePath, expected);
      return reply
        .header("cache-control", "private, no-store")
        .header("content-type", file.contentType)
        .header("content-security-policy", "sandbox")
        .header("x-content-type-options", "nosniff")
        .header("x-mini-app-file-digest", file.digest || "")
        .send(file.bytes);
    },
  );

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request, reply) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    const input = MiniAppBridgeSessionCreateInputSchema.parse(request.body || {});
    const actorRef = miniAppBridgeActorRef(controlPlaneRequestActor(request));
    return reply.code(201).send({ data: await service.createMiniAppBridgeSession(id, appId, actorRef, input) });
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/files/read", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeFileReadInputSchema.parse(request.body || {});
    return { data: await service.readMiniAppBridgeFile(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/list", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeAiSessionListInputSchema.parse(request.body || {});
    return { data: await service.listMiniAppBridgeAiSessions(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/read", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeAiSessionReadInputSchema.parse(request.body || {});
    return { data: await service.readMiniAppBridgeAiSession(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/turns/read", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeAiSessionTurnReadInputSchema.parse(request.body || {});
    return { data: await service.readMiniAppBridgeAiSessionTurn(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/ai-sessions/create", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeAiSessionCreateInputSchema.parse(request.body || {});
    return { data: await service.createMiniAppBridgeAiSession(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/scripts/execute", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeScriptExecuteInputSchema.parse(request.body || {});
    return { data: await service.executeMiniAppBridgeScript(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/scripts/runs/read", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeScriptRunInputSchema.parse(request.body || {});
    return { data: await service.readMiniAppBridgeScriptRun(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/scripts/runs/cancel", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeScriptRunInputSchema.parse(request.body || {});
    return { data: await service.cancelMiniAppBridgeScriptRun(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.delete("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    return { data: await service.closeMiniAppBridgeSession(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request))) };
  });
}
