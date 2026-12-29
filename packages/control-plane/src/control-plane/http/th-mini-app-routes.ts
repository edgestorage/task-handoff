import crypto from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppBridgeSessionCreateInputSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppEntryDocumentInputSchema,
  ThMiniAppFrontendFileExpectationSchema,
  ThMiniAppOpenInputSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppUpdateInputSchema,
} from "@task-handoff/protocol/th-mini-apps";
import {
  createThMiniAppBridgePortBootstrapScript,
  createThMiniAppStandaloneBootstrapScript,
  createThMiniAppElectronDebugBootstrapScript,
} from "@task-handoff/th-mini-app-protocol";
import {
  ThMiniAppAgentInvocationClaimInputSchema,
  ThMiniAppAgentInvocationResultInputSchema,
  ThMiniAppSessionWidgetDismissInputSchema,
} from "@task-handoff/protocol/th-mini-app-widget";
import {
  ThMiniAppCatalogSourceCreateInputSchema,
  ThMiniAppCatalogSourceUpdateInputSchema,
  ThMiniAppStoreInstallInputSchema,
} from "@task-handoff/protocol/th-mini-app-catalog";
import type { ControlPlaneService } from "../application/service.ts";
import { assertCan, type ControlPlaneActor } from "../auth/authorization.ts";
import { assertRequestInstanceVisible } from "./access-projection.ts";
import { PUBLIC_CONTROL_PLANE_ROUTE } from "./auth-boundary.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import { createThMiniAppEntryDocument, createThMiniAppEntryDocumentCsp } from "./th-mini-app-entry-document.ts";

const ThMiniAppParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
  appId: z.string().trim().min(1).max(160),
});
const InstanceSessionParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
  sessionId: z.string().trim().min(1).max(160),
});
const ThMiniAppLeaseParamsSchema = ThMiniAppParamsSchema.extend({
  leaseId: z.string().trim().min(1).max(160),
});
const ThMiniAppFileParamsSchema = ThMiniAppParamsSchema.extend({
  "*": z.string().min(1).max(4_096),
});
const ThMiniAppFileQuerySchema = ThMiniAppFrontendFileExpectationSchema.extend({
  revision: z.coerce.number().int().positive(),
});
const ThMiniAppEventsQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(1_000).optional(),
});
const ThMiniAppBridgeParamsSchema = ThMiniAppParamsSchema.extend({
  sessionId: z.string().trim().min(1).max(160),
});
const ThMiniAppRuntimeParamsSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  "*": z.string().min(1).max(4_096),
});
const ThMiniAppDebugRequestParamsSchema = ThMiniAppParamsSchema.extend({
  requestRef: z.string().trim().min(1).max(240),
});
const ThMiniAppDebugSessionParamsSchema = ThMiniAppParamsSchema.extend({
  debugSessionRef: z.string().trim().min(1).max(240),
});
const ThMiniAppDebugSocketParamsSchema = ThMiniAppParamsSchema.extend({
  targetRef: z.string().trim().min(1).max(240),
});
const ThMiniAppDebugSocketQuerySchema = z.object({
  token: z.string().trim().min(1).max(512),
});
const ThMiniAppCatalogSourceParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
});

function thMiniAppBridgeActorRef(actor: ControlPlaneActor | undefined) {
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
      code: "TH_MINI_APP_BRIDGE_ACTOR_UNSUPPORTED",
    });
  }
  return `actor_${crypto.createHash("sha256").update(identity.join("\0")).digest("hex").slice(0, 48)}`;
}

function firstHeader(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim() || undefined;
}

function thMiniAppRuntimeRootUrl(request: FastifyRequest, token: string) {
  const protocol = firstHeader(request.headers["x-forwarded-proto"]) || request.protocol;
  const host = firstHeader(request.headers["x-forwarded-host"]) || firstHeader(request.headers.host) || request.host;
  const origin = new URL(`${protocol}://${host}`).origin;
  return new URL(`/api/th-mini-app-runtime/${encodeURIComponent(token)}/`, `${origin}/`).toString();
}

function requestPublicOrigin(request: FastifyRequest) {
  const protocol = firstHeader(request.headers["x-forwarded-proto"]) || request.protocol;
  const host = firstHeader(request.headers["x-forwarded-host"]) || firstHeader(request.headers.host) || request.host;
  return new URL(`${protocol}://${host}`).origin;
}

export function registerThMiniAppRoutes(app: FastifyInstance, service: ControlPlaneService) {
  const authorizeBridge = async (request: Parameters<typeof controlPlaneRequestActor>[0]) => {
    const id = z.string().trim().min(1).max(160).parse((request.params as { id?: unknown }).id);
    const actor = controlPlaneRequestActor(request);
    if (!actor) return thMiniAppBridgeActorRef(actor);
    const instance = await assertRequestInstanceVisible(service, request, id);
    assertCan(actor, "interactive-access", { type: "instance", id, instanceId: id, nodeId: instance.nodeId });
    return thMiniAppBridgeActorRef(actor);
  };

  app.get("/api/th-mini-app-catalog", async () => {
    return { data: await service.thMiniAppCatalogSnapshot() };
  });

  app.post("/api/th-mini-app-catalog/sources", async (request, reply) => {
    const input = ThMiniAppCatalogSourceCreateInputSchema.parse(request.body || {});
    return reply.code(201).send({ data: await service.addThMiniAppCatalogSource(input) });
  });

  app.patch("/api/th-mini-app-catalog/sources/:id", async (request) => {
    const { id } = ThMiniAppCatalogSourceParamsSchema.parse(request.params);
    const input = ThMiniAppCatalogSourceUpdateInputSchema.parse(request.body || {});
    return { data: await service.updateThMiniAppCatalogSource(id, input) };
  });

  app.post("/api/th-mini-app-catalog/sources/:id/refresh", async (request) => {
    const { id } = ThMiniAppCatalogSourceParamsSchema.parse(request.params);
    return { data: await service.refreshThMiniAppCatalogSource(id) };
  });

  app.delete("/api/th-mini-app-catalog/sources/:id", async (request) => {
    const { id } = ThMiniAppCatalogSourceParamsSchema.parse(request.params);
    return { data: await service.removeThMiniAppCatalogSource(id) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/store/install", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    const input = ThMiniAppStoreInstallInputSchema.omit({ instanceId: true }).parse(request.body || {});
    return { data: await service.installThMiniAppFromStore(id, { ...input, instanceId: id }) };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.thMiniAppSnapshot(id) };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/events", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    const { after, limit } = ThMiniAppEventsQuerySchema.parse(request.query || {});
    return { data: await service.thMiniAppEvents(id, after, limit) };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/settings", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.thMiniAppSettings(id) };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/widgets", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.thMiniAppWidgetEligibility(id) };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/:appId/agent-tools", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.thMiniAppAgentToolCatalog(id, appId) };
  });

  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/th-mini-app-widget", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.thMiniAppSessionWidget(id, sessionId) };
  });

  app.delete("/api/controlled-instances/:id/ai-sessions/:sessionId/th-mini-app-widget", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.dismissThMiniAppSessionWidget(id, sessionId, ThMiniAppSessionWidgetDismissInputSchema.parse(request.body || {})) };
  });

  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/th-mini-app-widget/invocations", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.thMiniAppAgentInvocations(id, sessionId) };
  });

  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/th-mini-app-widget/invocations/claim", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.claimThMiniAppAgentInvocation(id, sessionId, ThMiniAppAgentInvocationClaimInputSchema.parse({ ...(request.body as Record<string, unknown> || {}), sessionId })) };
  });

  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/th-mini-app-widget/invocations/result", async (request) => {
    const { id, sessionId } = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.completeThMiniAppAgentInvocation(id, sessionId, ThMiniAppAgentInvocationResultInputSchema.parse(request.body || {})) };
  });

  app.patch("/api/controlled-instances/:id/th-mini-apps/settings", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.updateThMiniAppSettings(id, ThMiniAppSettingsUpdateInputSchema.parse(request.body || {})) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps", async (request, reply) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return reply.code(201).send({ data: await service.createThMiniApp(id, ThMiniAppCreateInputSchema.parse(request.body)) });
  });

  app.patch("/api/controlled-instances/:id/th-mini-apps/:appId", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.updateThMiniApp(id, appId, ThMiniAppUpdateInputSchema.parse(request.body)) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/lifecycle", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.changeThMiniAppLifecycle(id, appId, request.body) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/clear-temporary", async (request) => {
    const { id } = ThMiniAppParamsSchema.pick({ id: true }).parse(request.params);
    return { data: await service.clearTemporaryThMiniApps(id) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/archive", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.archiveThMiniApp(id, appId) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/restore", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.restoreThMiniApp(id, appId) };
  });

  app.delete("/api/controlled-instances/:id/th-mini-apps/:appId", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.deleteThMiniApp(id, appId) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/bridge/sessions", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request, reply) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    const actorRef = thMiniAppBridgeActorRef(controlPlaneRequestActor(request));
    const input = ThMiniAppBridgeSessionCreateInputSchema.parse(request.body || {});
    return reply.code(201).send({ data: await service.createThMiniAppBridgeSession(id, appId, actorRef, input) });
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/invoke", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = ThMiniAppBridgeParamsSchema.parse(request.params);
    const input = ThMiniAppBridgeInvokeInputSchema.parse(request.body || {});
    return { data: await service.invokeThMiniAppBridge(id, appId, sessionId, thMiniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/cancel", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = ThMiniAppBridgeParamsSchema.parse(request.params);
    const input = ThMiniAppBridgeCancelInputSchema.parse(request.body || {});
    return { data: await service.cancelThMiniAppBridge(id, appId, sessionId, thMiniAppBridgeActorRef(controlPlaneRequestActor(request)), input) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId/backend/catalog", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = ThMiniAppBridgeParamsSchema.parse(request.params);
    return { data: await service.catalogThMiniAppBridge(id, appId, sessionId, thMiniAppBridgeActorRef(controlPlaneRequestActor(request))) };
  });

  app.delete("/api/controlled-instances/:id/th-mini-apps/:appId/bridge/sessions/:sessionId", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, sessionId } = ThMiniAppBridgeParamsSchema.parse(request.params);
    return { data: await service.closeThMiniAppBridgeSession(id, appId, sessionId, thMiniAppBridgeActorRef(controlPlaneRequestActor(request))) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/openings", async (request, reply) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    const lease = await service.acquireThMiniAppOpening(id, appId, ThMiniAppOpenInputSchema.parse(request.body));
    await service.createThMiniAppFrontendRuntimeSession(lease);
    return reply.code(201).send({ data: lease });
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/openings/:leaseId/entry-document", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, leaseId } = ThMiniAppLeaseParamsSchema.parse(request.params);
    const entry = await service.authorizeThMiniAppEntryDocument(
      id,
      appId,
      leaseId,
      thMiniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ThMiniAppEntryDocumentInputSchema.parse(request.body || {}),
    );
    return { data: entry };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/debug/requests/:requestRef/claim", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, requestRef } = ThMiniAppDebugRequestParamsSchema.parse(request.params);
    return {
      data: await service.claimThMiniAppDebug(
        id,
        appId,
        requestRef,
        request.body || {},
        thMiniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ),
    };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/debug/requests/:requestRef/deny", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, requestRef } = ThMiniAppDebugRequestParamsSchema.parse(request.params);
    return { data: await service.denyThMiniAppDebug(id, appId, requestRef) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/debug/requests", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request, reply) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return reply.code(201).send({
      data: await service.createThMiniAppDebugRequest(
        id,
        appId,
        request.body || {},
        thMiniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ),
    });
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/debug/requests", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(160) }).parse(request.params);
    return { data: await service.thMiniAppDebugRequests(id) };
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/debug/requests/:requestRef/activate", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, requestRef } = ThMiniAppDebugRequestParamsSchema.parse(request.params);
    return {
      data: await service.activateThMiniAppDebug(
        id,
        appId,
        requestRef,
        request.body || {},
        thMiniAppBridgeActorRef(controlPlaneRequestActor(request)),
        requestPublicOrigin(request),
      ),
    };
  });

  app.delete("/api/controlled-instances/:id/th-mini-apps/:appId/debug/sessions/:debugSessionRef", {
    preHandler: async (request) => {
      await authorizeBridge(request);
    },
  }, async (request) => {
    const { id, appId, debugSessionRef } = ThMiniAppDebugSessionParamsSchema.parse(request.params);
    return {
      data: await service.closeThMiniAppDebugSession(
        id,
        appId,
        debugSessionRef,
        thMiniAppBridgeActorRef(controlPlaneRequestActor(request)),
      ),
    };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/:appId/debug/host/:targetRef", {
    websocket: true,
    config: PUBLIC_CONTROL_PLANE_ROUTE,
  }, async (socket, request) => {
    try {
      const { id, appId, targetRef } = ThMiniAppDebugSocketParamsSchema.parse(request.params);
      const { token } = ThMiniAppDebugSocketQuerySchema.parse(request.query || {});
      const query = new URLSearchParams({ token });
      await service.proxyNodeAgentWebSocket(
        id,
        socket as never,
        `/instances/${encodeURIComponent(id)}/th-mini-apps/${encodeURIComponent(appId)}/debug/host/${encodeURIComponent(targetRef)}?${query}`,
      );
    } catch {
      socket.close(1008, "TH App debug host is unavailable.");
    }
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/:appId/debug/cdp/:targetRef", {
    websocket: true,
    config: PUBLIC_CONTROL_PLANE_ROUTE,
  }, async (socket, request) => {
    try {
      const { id, appId, targetRef } = ThMiniAppDebugSocketParamsSchema.parse(request.params);
      const { token } = ThMiniAppDebugSocketQuerySchema.parse(request.query || {});
      const query = new URLSearchParams({ token });
      await service.proxyNodeAgentWebSocket(
        id,
        socket as never,
        `/instances/${encodeURIComponent(id)}/th-mini-apps/${encodeURIComponent(appId)}/debug/cdp/${encodeURIComponent(targetRef)}?${query}`,
      );
    } catch {
      socket.close(1008, "TH App CDP target is unavailable.");
    }
  });

  app.post("/api/controlled-instances/:id/th-mini-apps/:appId/openings/:leaseId/renew", async (request) => {
    const { id, appId, leaseId } = ThMiniAppLeaseParamsSchema.parse(request.params);
    const lease = await service.renewThMiniAppOpening(id, appId, leaseId);
    service.renewThMiniAppFrontendRuntimeSessions(leaseId, lease.expiresAt);
    return { data: lease };
  });

  app.delete("/api/controlled-instances/:id/th-mini-apps/:appId/openings/:leaseId", async (request) => {
    const { id, appId, leaseId } = ThMiniAppLeaseParamsSchema.parse(request.params);
    return { data: await service.releaseThMiniAppOpening(id, appId, leaseId) };
  });

  app.get("/api/controlled-instances/:id/th-mini-apps/:appId/frontend", async (request) => {
    const { id, appId } = ThMiniAppParamsSchema.parse(request.params);
    return { data: await service.thMiniAppFrontendDelivery(id, appId) };
  });

  app.get<{ Params: { id: string; appId: string; "*": string } }>(
    "/api/controlled-instances/:id/th-mini-apps/:appId/frontend/files/*",
    async (request, reply) => {
      const { id, appId, "*": filePath } = ThMiniAppFileParamsSchema.parse(request.params);
      const expected = ThMiniAppFileQuerySchema.parse(request.query || {});
      const file = await service.thMiniAppFrontendFile(id, appId, filePath, expected);
      return reply
        .header("cache-control", "private, no-store")
        .header("content-type", file.contentType)
        .header("content-security-policy", "sandbox")
        .header("x-content-type-options", "nosniff")
        .header("x-th-mini-app-file-digest", file.digest || "")
        .send(file.bytes);
    },
  );

  app.get<{ Params: { token: string; "*": string } }>(
    "/api/th-mini-app-runtime/:token/*",
    { config: PUBLIC_CONTROL_PLANE_ROUTE },
    async (request, reply) => {
      const { token, "*": filePath } = ThMiniAppRuntimeParamsSchema.parse(request.params);
      const file = await service.thMiniAppFrontendRuntimeFile(token, filePath);
      if (file.entryDocument) {
        const contentType = file.contentType.toLowerCase().split(";")[0]?.trim();
        if (contentType !== "text/html" && contentType !== "application/xhtml+xml") {
          throw Object.assign(new Error("The TH App entry file must be an HTML document."), {
            statusCode: 502,
            code: "TH_MINI_APP_ENTRY_NOT_HTML",
          });
        }
        const bridgeScript = file.entryDocument.capabilities && file.entryDocument.handshakeNonce
          ? file.entryDocument.bridgeTransport === "electron-debug"
            ? createThMiniAppElectronDebugBootstrapScript(
              file.entryDocument.backend ?? { available: false, methods: [], capabilities: [] },
              file.entryDocument.capabilities,
              file.entryDocument.handshakeNonce,
              file.entryDocument.agentTools,
              file.entryDocument.app,
            )
            : createThMiniAppBridgePortBootstrapScript(
              file.entryDocument.backend ?? { available: false, methods: [], capabilities: [] },
              file.entryDocument.capabilities,
              file.entryDocument.handshakeNonce,
              file.entryDocument.agentTools,
              file.entryDocument.app,
            )
          : createThMiniAppStandaloneBootstrapScript(file.entryDocument.app);
        const document = createThMiniAppEntryDocument(file.bytes.toString("utf8"), { bridgeScript });
        return reply
          .header("access-control-allow-origin", "*")
          .header("cache-control", "private, no-store")
          .header("content-type", "text/html; charset=utf-8")
          .header("content-security-policy", createThMiniAppEntryDocumentCsp(thMiniAppRuntimeRootUrl(request, token)))
          .header("cross-origin-resource-policy", "cross-origin")
          .header("referrer-policy", "no-referrer")
          .header("x-content-type-options", "nosniff")
          .header("x-th-mini-app-file-digest", file.digest || "")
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
        .header("x-th-mini-app-file-digest", file.digest || "")
        .send(file.bytes);
    },
  );
}
