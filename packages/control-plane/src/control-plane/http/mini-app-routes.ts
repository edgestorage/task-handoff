import crypto from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeInvokeInputSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppCreateInputSchema,
  MiniAppEntryDocumentInputSchema,
  MiniAppFrontendFileExpectationSchema,
  MiniAppOpenInputSchema,
  MiniAppSettingsUpdateInputSchema,
  MiniAppUpdateInputSchema,
} from "@task-handoff/protocol/mini-apps";
import {
  createMiniAppBridgePortBootstrapScript,
  createMiniAppElectronDebugBootstrapScript,
} from "@task-handoff/mini-app-protocol";
import type { ControlPlaneService } from "../application/service.ts";
import { assertCan, type ControlPlaneActor } from "../auth/authorization.ts";
import { assertRequestInstanceVisible } from "./access-projection.ts";
import { PUBLIC_CONTROL_PLANE_ROUTE } from "./auth-boundary.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import { createMiniAppEntryDocument, createMiniAppEntryDocumentCsp } from "./mini-app-entry-document.ts";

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
const MiniAppRuntimeParamsSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  "*": z.string().min(1).max(4_096),
}).strict();
const MiniAppDebugRequestParamsSchema = MiniAppParamsSchema.extend({
  requestRef: z.string().trim().min(1).max(240),
}).strict();
const MiniAppDebugSessionParamsSchema = MiniAppParamsSchema.extend({
  debugSessionRef: z.string().trim().min(1).max(240),
}).strict();
const MiniAppDebugSocketParamsSchema = MiniAppParamsSchema.extend({
  targetRef: z.string().trim().min(1).max(240),
}).strict();
const MiniAppDebugSocketQuerySchema = z.object({
  token: z.string().trim().min(1).max(512),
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

function firstHeader(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim() || undefined;
}

function miniAppRuntimeRootUrl(request: FastifyRequest, token: string) {
  const protocol = firstHeader(request.headers["x-forwarded-proto"]) || request.protocol;
  const host = firstHeader(request.headers["x-forwarded-host"]) || firstHeader(request.headers.host) || request.host;
  const origin = new URL(`${protocol}://${host}`).origin;
  return new URL(`/api/mini-app-runtime/${encodeURIComponent(token)}/`, `${origin}/`).toString();
}

function requestPublicOrigin(request: FastifyRequest) {
  const protocol = firstHeader(request.headers["x-forwarded-proto"]) || request.protocol;
  const host = firstHeader(request.headers["x-forwarded-host"]) || firstHeader(request.headers.host) || request.host;
  return new URL(`${protocol}://${host}`).origin;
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
    return reply.code(201).send({ data: await service.createMiniApp(id, MiniAppCreateInputSchema.parse(request.body)) });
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

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request, reply) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    const actorRef = miniAppBridgeActorRef(controlPlaneRequestActor(request));
    const input = MiniAppBridgeSessionCreateInputSchema.parse(request.body || {});
    return reply.code(201).send({ data: await service.createMiniAppBridgeSession(id, appId, actorRef, input) });
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/backend/invoke", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeInvokeInputSchema.parse(request.body || {});
    return { data: await service.invokeMiniAppBridge(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/backend/cancel", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    const input = MiniAppBridgeCancelInputSchema.parse(request.body || {});
    return { data: await service.cancelMiniAppBridge(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId/backend/catalog", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    return { data: await service.catalogMiniAppBridge(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request))) };
  });

  app.delete("/api/controlled-instances/:id/mini-apps/:appId/bridge/sessions/:sessionId", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = MiniAppBridgeParamsSchema.parse(request.params);
    return { data: await service.closeMiniAppBridgeSession(id, appId, sessionId, miniAppBridgeActorRef(controlPlaneRequestActor(request))) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/openings", async (request, reply) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    const lease = await service.acquireMiniAppOpening(id, appId, MiniAppOpenInputSchema.parse(request.body));
    await service.createMiniAppFrontendRuntimeSession(lease);
    return reply.code(201).send({ data: lease });
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/openings/:leaseId/entry-document", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, leaseId } = MiniAppLeaseParamsSchema.parse(request.params);
    const entry = await service.authorizeMiniAppEntryDocument(
      id,
      appId,
      leaseId,
      miniAppBridgeActorRef(controlPlaneRequestActor(request)),
      MiniAppEntryDocumentInputSchema.parse(request.body || {}),
    );
    return { data: entry };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/debug/requests/:requestRef/claim", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, requestRef } = MiniAppDebugRequestParamsSchema.parse(request.params);
    return {
      data: await service.claimMiniAppDebug(
        id,
        appId,
        requestRef,
        request.body || {},
        miniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ),
    };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/debug/requests/:requestRef/deny", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, requestRef } = MiniAppDebugRequestParamsSchema.parse(request.params);
    return { data: await service.denyMiniAppDebug(id, appId, requestRef) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/debug/requests", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request, reply) => {
    const { id, appId } = MiniAppParamsSchema.parse(request.params);
    return reply.code(201).send({
      data: await service.createMiniAppDebugRequest(
        id,
        appId,
        request.body || {},
        miniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ),
    });
  });

  app.get("/api/controlled-instances/:id/mini-apps/debug/requests", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(160) }).strict().parse(request.params);
    return { data: await service.miniAppDebugRequests(id) };
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/debug/requests/:requestRef/activate", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, requestRef } = MiniAppDebugRequestParamsSchema.parse(request.params);
    return {
      data: await service.activateMiniAppDebug(
        id,
        appId,
        requestRef,
        request.body || {},
        miniAppBridgeActorRef(controlPlaneRequestActor(request)),
        requestPublicOrigin(request),
      ),
    };
  });

  app.delete("/api/controlled-instances/:id/mini-apps/:appId/debug/sessions/:debugSessionRef", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, debugSessionRef } = MiniAppDebugSessionParamsSchema.parse(request.params);
    return {
      data: await service.closeMiniAppDebugSession(
        id,
        appId,
        debugSessionRef,
        miniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ),
    };
  });

  app.get("/api/controlled-instances/:id/mini-apps/:appId/debug/host/:targetRef", {
    websocket: true,
    config: PUBLIC_CONTROL_PLANE_ROUTE,
  }, async (socket, request) => {
    try {
      const { id, appId, targetRef } = MiniAppDebugSocketParamsSchema.parse(request.params);
      const { token } = MiniAppDebugSocketQuerySchema.parse(request.query || {});
      const query = new URLSearchParams({ token });
      await service.proxyNodeAgentWebSocket(
        id,
        socket as never,
        `/instances/${encodeURIComponent(id)}/mini-apps/${encodeURIComponent(appId)}/debug/host/${encodeURIComponent(targetRef)}?${query}`,
      );
    } catch {
      socket.close(1008, "Mini app debug host is unavailable.");
    }
  });

  app.get("/api/controlled-instances/:id/mini-apps/:appId/debug/cdp/:targetRef", {
    websocket: true,
    config: PUBLIC_CONTROL_PLANE_ROUTE,
  }, async (socket, request) => {
    try {
      const { id, appId, targetRef } = MiniAppDebugSocketParamsSchema.parse(request.params);
      const { token } = MiniAppDebugSocketQuerySchema.parse(request.query || {});
      const query = new URLSearchParams({ token });
      await service.proxyNodeAgentWebSocket(
        id,
        socket as never,
        `/instances/${encodeURIComponent(id)}/mini-apps/${encodeURIComponent(appId)}/debug/cdp/${encodeURIComponent(targetRef)}?${query}`,
      );
    } catch {
      socket.close(1008, "Mini app CDP target is unavailable.");
    }
  });

  app.post("/api/controlled-instances/:id/mini-apps/:appId/openings/:leaseId/renew", async (request) => {
    const { id, appId, leaseId } = MiniAppLeaseParamsSchema.parse(request.params);
    const lease = await service.renewMiniAppOpening(id, appId, leaseId);
    service.renewMiniAppFrontendRuntimeSessions(leaseId, lease.expiresAt);
    return { data: lease };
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

  app.get<{ Params: { token: string; "*": string } }>(
    "/api/mini-app-runtime/:token/*",
    { config: PUBLIC_CONTROL_PLANE_ROUTE },
    async (request, reply) => {
      const { token, "*": filePath } = MiniAppRuntimeParamsSchema.parse(request.params);
      const file = await service.miniAppFrontendRuntimeFile(token, filePath);
      if (file.entryDocument) {
        const contentType = file.contentType.toLowerCase().split(";")[0]?.trim();
        if (contentType !== "text/html" && contentType !== "application/xhtml+xml") {
          throw Object.assign(new Error("The mini app entry file must be an HTML document."), {
            statusCode: 502,
            code: "MINI_APP_ENTRY_NOT_HTML",
          });
        }
        const bridgeScript = file.entryDocument.backend && file.entryDocument.capabilities && file.entryDocument.handshakeNonce
          ? file.entryDocument.bridgeTransport === "electron-debug"
            ? createMiniAppElectronDebugBootstrapScript(
              file.entryDocument.backend,
              file.entryDocument.capabilities,
              file.entryDocument.handshakeNonce,
            )
            : createMiniAppBridgePortBootstrapScript(
              file.entryDocument.backend,
              file.entryDocument.capabilities,
              file.entryDocument.handshakeNonce,
            )
          : undefined;
        const document = createMiniAppEntryDocument(file.bytes.toString("utf8"), { bridgeScript });
        return reply
          .header("access-control-allow-origin", "*")
          .header("cache-control", "private, no-store")
          .header("content-type", "text/html; charset=utf-8")
          .header("content-security-policy", createMiniAppEntryDocumentCsp(miniAppRuntimeRootUrl(request, token)))
          .header("cross-origin-resource-policy", "cross-origin")
          .header("referrer-policy", "no-referrer")
          .header("x-content-type-options", "nosniff")
          .header("x-mini-app-file-digest", file.digest || "")
          .send(document);
      }
      return reply
        .header("access-control-allow-origin", "*")
        .header("cache-control", "private, no-store")
        .header("content-type", file.contentType)
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("cross-origin-resource-policy", "cross-origin")
        .header("referrer-policy", "no-referrer")
        .header("x-content-type-options", "nosniff")
        .header("x-mini-app-file-digest", file.digest || "")
        .send(file.bytes);
    },
  );
}
